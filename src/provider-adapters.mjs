// provider-adapters.mjs — 4-Protocol Normalization & Strict Parameter Legality
// Supports:
//   1. OpenAI Chat Completions (/v1/chat/completions) — GPT-5/o3/o4-mini, DeepSeek, Kimi, Qwen, GLM, OpenRouter
//   2. OpenAI Responses API (/v1/responses) — GPT-5 / o3 / o4-mini / Codex
//   3. Anthropic Messages API (/v1/messages) — Claude 3.7 / 4 / 4.5 / 4.6
//   4. Google Gemini API (/v1beta/models/<model>:generateContent | :streamGenerateContent)
//
// Invariants:
// - NEVER reorder or mutate system/messages/cache_control prefix (zero KV cache pollution)
// - NEVER send invalid parameter values (e.g. OpenAI 'none' on o3, Anthropic budget_tokens >= max_tokens, Gemini 2.5 Pro budget=0)
// - When passthrough / bypassed -> returns { mutated: false } so caller forwards original raw bytes untouched

import { stripAutoSuffix, hasPriorAssistant } from './adaptive-effort.mjs'

const ANTHROPIC_EFFORT_ALLOWLIST_RE = /^claude-(?:opus|sonnet)-4-(?:5|6)(?:[-@.\w]*)$/i
const OPENAI_STRICT_REASONING_RE = /^(?:o1|o3|o4-mini|o4|gpt-5|codex)(?:[-.\w]*)$/i
const ENABLE_THINKING_MODEL_RE = /^(?:qwen3|qwq|glm-4\.5|glm-5|deepseek-v3\.2)(?:[-.\w]*)$/i
const GEMINI_3_RE = /^gemini-3(?:[-.\w]*)$/i
const GEMINI_25_PRO_RE = /^gemini-2\.5-pro(?:[-.\w]*)$/i

const ANTHROPIC_BUDGETS = Object.freeze({
  low: 1024,
  medium: 4096,
  high: 10240,
  max: 24576,
})

const GEMINI_25_BUDGETS = Object.freeze({
  none: 0,
  low: 1024,
  medium: 4096,
  high: 16384,
  max: 24576,
})

const GEMINI_3_LEVELS = Object.freeze({
  none: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'high',
})

const ENABLE_THINKING_BUDGETS = Object.freeze({
  low: 1024,
  medium: 4096,
  high: 12288,
  max: 24576,
})

/**
 * Safely parse Gemini paths so `:auto` never collides with `:generateContent` / `:streamGenerateContent`.
 * Also extracts `?kvAuto=1` query flag and strips both `:auto` and `kvAuto=1` from the forwarded path.
 */
export function parseGeminiRequestUrl(reqUrl, headers = {}) {
  const qIdx = reqUrl.indexOf('?')
  const pathOnly = qIdx >= 0 ? reqUrl.slice(0, qIdx) : reqUrl
  const rawQuery = qIdx >= 0 ? reqUrl.slice(qIdx + 1) : ''

  // Split on the LAST colon for the action (e.g., :generateContent or :streamGenerateContent)
  const m = pathOnly.match(/^(.*\/models\/)([^/]+):([A-Za-z0-9_]+)$/)
  if (!m) return null

  const [, prefix, rawModelSeg, action] = m
  if (!/^(?:stream)?generateContent$/i.test(action)) return null

  const { cleanModel, hasAutoSuffix } = stripAutoSuffix(rawModelSeg)

  const params = new URLSearchParams(rawQuery)
  const hasQueryAuto = params.get('kvAuto') === '1' || params.get('kvAuto') === 'true'
  if (params.has('kvAuto')) params.delete('kvAuto')
  const cleanQuery = params.toString()

  const headerAuto = String(headers['x-kv-auto'] || '').trim() === '1'
  const forceAuto = hasAutoSuffix || hasQueryAuto || headerAuto
  const cleanPath = `${prefix}${cleanModel}:${action}`
  const cleanUrl = cleanQuery ? `${cleanPath}?${cleanQuery}` : cleanPath

  return {
    protocol: 'gemini',
    rawModel: rawModelSeg,
    cleanModel,
    action,
    forceAuto,
    hasAutoSuffix,
    cleanUrl,
  }
}

/**
 * Identify protocol from HTTP method, URL, and headers.
 */
export function detectProtocol(reqUrl, headers = {}) {
  const pathOnly = (reqUrl || '/').split('?')[0]
  if (pathOnly.endsWith('/chat/completions')) return 'openai-chat'
  if (pathOnly.endsWith('/responses')) return 'openai-responses'
  if (pathOnly.endsWith('/messages')) return 'anthropic-messages'
  if (parseGeminiRequestUrl(reqUrl, headers)) return 'gemini'
  return null
}

/**
 * Determine sub-dialect for OpenAI Chat Completions bodies.
 */
export function detectOpenAIChatDialect(model, body, opts = {}) {
  if (opts.dialect) return opts.dialect
  const m = String(model || '')
  const allowPair = opts.allowModelPairSwitch === true || process.env.KV_ALLOW_MODEL_PAIR === '1'
  if (allowPair && /^(?:deepseek-chat|deepseek-reasoner)$/i.test(m)) return 'model-pair'
  if (body?.reasoning && typeof body.reasoning === 'object' && !('reasoning_effort' in body)) return 'openrouter'
  if (/^(?:openai|anthropic|google|deepseek|qwen)\//i.test(m)) return 'openrouter'
  if (ENABLE_THINKING_MODEL_RE.test(m) || typeof body?.enable_thinking === 'boolean') return 'enable-thinking'
  if (OPENAI_STRICT_REASONING_RE.test(m)) return 'openai'
  return 'deepseek'
}

function normalizeOpenAIResponsesMessages(body) {
  const messages = []
  if (typeof body.instructions === 'string' && body.instructions.trim()) {
    messages.push({ role: 'system', content: body.instructions })
  }
  if (typeof body.input === 'string') {
    messages.push({ role: 'user', content: body.input })
    return messages
  }
  if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (!item || typeof item !== 'object') continue
      if (item.type === 'function_call_output') {
        messages.push({
          role: 'tool',
          type: 'function_call_output',
          call_id: item.call_id,
          status: item.status,
          output: item.output,
          content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? ''),
        })
      } else if (item.type === 'function_call') {
        messages.push({ role: 'assistant', type: 'function_call', content: '' })
      } else if (item.role) {
        messages.push({ role: item.role, content: item.content ?? '' })
      }
    }
  }
  return messages
}

function normalizeAnthropicMessages(body) {
  const messages = []
  if (body.system) {
    messages.push({ role: 'system', content: body.system })
  }
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (!m || typeof m !== 'object') continue
      messages.push(m)
    }
  }
  return messages
}

function normalizeGeminiMessages(body) {
  const messages = []
  if (body.systemInstruction?.parts) {
    const sysTxt = body.systemInstruction.parts.map((p) => p?.text || '').filter(Boolean).join('\n')
    if (sysTxt) messages.push({ role: 'system', content: sysTxt })
  }
  if (Array.isArray(body.contents)) {
    for (const c of body.contents) {
      if (!c || typeof c !== 'object') continue
      const parts = Array.isArray(c.parts) ? c.parts : []
      const hasFnResp = parts.some((p) => p && p.functionResponse)
      if (hasFnResp) {
        messages.push({ role: 'tool', parts, content: '' })
      } else {
        const role = c.role === 'model' ? 'assistant' : 'user'
        const txt = parts.map((p) => p?.text || '').filter(Boolean).join('\n')
        messages.push({ role, content: txt })
      }
    }
  }
  return messages
}

function hasHeaderAuto(headers = {}) {
  const v = String(headers['x-kv-auto'] || '').trim().toLowerCase()
  return v === '1' || v === 'true'
}

/**
 * Route and adapt an HTTP request across all 4 supported protocols.
 *
 * @returns {{ protocol: string, mutated: boolean, body: object, targetUrl: string, decision: object|null }}
 */
export function adaptHttpRequest({ protocol, reqUrl, headers = {}, body, router, options = {} }) {
  const forceHeaderAuto = hasHeaderAuto(headers)

  if (protocol === 'openai-chat') {
    const { cleanModel, hasAutoSuffix } = stripAutoSuffix(body.model)
    const forceAuto = forceHeaderAuto || hasAutoSuffix || body.reasoning_effort === 'auto' || body.reasoning?.effort === 'auto'
    const decision = router.route(body, {
      provider: options.provider || 'openai-chat',
      forceAuto,
      strictAutoMode: options.strictAutoMode,
      configOverrides: options.configOverrides,
    })

    if (decision.reason === 'passthrough' && !hasAutoSuffix) {
      return { protocol, mutated: false, body, targetUrl: reqUrl, decision }
    }

    const out = { ...body, model: cleanModel }
    const dialect = detectOpenAIChatDialect(cleanModel, body, options)
    const eff = decision.logicalEffort || decision.effort

    if (dialect === 'openai') {
      // OpenAI o1/o3/o4-mini/gpt-5: omit reasoning_effort when logical effort is 'none' (prevents 400)
      if (eff === 'none') {
        delete out.reasoning_effort
        delete out.reasoning
      } else {
        out.reasoning_effort = eff === 'max' ? (options.allowXhigh ? 'xhigh' : 'high') : eff
        if (out.reasoning && typeof out.reasoning === 'object') {
          out.reasoning = { ...out.reasoning, effort: out.reasoning_effort }
        }
      }
    } else if (dialect === 'openrouter') {
      if (eff === 'none') {
        out.reasoning = { ...(out.reasoning || {}), enabled: false }
        delete out.reasoning.effort
        delete out.reasoning_effort
      } else {
        const mapped = eff === 'max' ? 'high' : eff
        out.reasoning = { ...(out.reasoning || {}), effort: mapped }
        delete out.reasoning_effort
      }
    } else if (dialect === 'enable-thinking') {
      delete out.reasoning_effort
      if (eff === 'none') {
        out.enable_thinking = false
        delete out.thinking_budget
      } else {
        out.enable_thinking = true
        if (options.includeThinkingBudget !== false && ENABLE_THINKING_BUDGETS[eff]) {
          out.thinking_budget = ENABLE_THINKING_BUDGETS[eff]
        }
      }
    } else if (dialect === 'model-pair') {
      // Model-pair switching (deepseek-chat <-> deepseek-reasoner) is ONLY allowed on cold-start Turn 1!
      delete out.reasoning_effort
      if (!hasPriorAssistant(body.messages || [])) {
        out.model = eff === 'none' || eff === 'low' ? 'deepseek-chat' : 'deepseek-reasoner'
      }
    } else {
      // DeepSeek V4.1 / WorkBuddy / Kimi / MiniMax / Step / generic OpenAI-compatible
      if (eff && eff !== 'auto') {
        out.reasoning_effort = eff
        if (out.reasoning && typeof out.reasoning === 'object') {
          out.reasoning = { ...out.reasoning, effort: eff }
        }
      }
    }

    return { protocol, mutated: true, body: out, targetUrl: reqUrl, decision, dialect }
  }

  if (protocol === 'openai-responses') {
    const { cleanModel, hasAutoSuffix } = stripAutoSuffix(body.model)
    const normalizedMessages = normalizeOpenAIResponsesMessages(body)
    const forceAuto = forceHeaderAuto || hasAutoSuffix || body.reasoning?.effort === 'auto'
    const proxyBody = {
      model: body.model,
      messages: normalizedMessages,
      tools: body.tools,
      max_output_tokens: body.max_output_tokens,
      reasoning: body.reasoning,
    }
    const decision = router.route(proxyBody, {
      provider: options.provider || 'openai-responses',
      forceAuto,
      strictAutoMode: options.strictAutoMode,
      configOverrides: options.configOverrides,
    })

    if (decision.reason === 'passthrough' && !hasAutoSuffix) {
      return { protocol, mutated: false, body, targetUrl: reqUrl, decision }
    }

    const out = { ...body, model: cleanModel }
    const eff = decision.logicalEffort || decision.effort

    if (eff === 'none') {
      // Strictly omit `reasoning` field on OpenAI Responses (never send { effort: 'none' } -> 400)
      delete out.reasoning
    } else {
      const mapped = eff === 'max' ? (options.allowXhigh ? 'xhigh' : 'high') : eff
      out.reasoning = { ...(out.reasoning || {}), effort: mapped }
      // Preserve encrypted reasoning replay when store === false so multi-turn KV continuity survives
      if (out.store === false) {
        const inc = Array.isArray(out.include) ? [...out.include] : []
        if (!inc.includes('reasoning.encrypted_content')) {
          inc.push('reasoning.encrypted_content')
        }
        out.include = inc
      }
    }

    return { protocol, mutated: true, body: out, targetUrl: reqUrl, decision }
  }

  if (protocol === 'anthropic-messages') {
    const { cleanModel, hasAutoSuffix } = stripAutoSuffix(body.model)
    const normalizedMessages = normalizeAnthropicMessages(body)
    const existingEffort = body.output_config?.effort ?? (body.thinking?.type === 'disabled' ? 'none' : null)
    const forceAuto = forceHeaderAuto || hasAutoSuffix || existingEffort === 'auto'
    const proxyBody = {
      model: body.model,
      messages: normalizedMessages,
      tools: body.tools,
      max_tokens: body.max_tokens,
      reasoning_effort: existingEffort,
    }
    const decision = router.route(proxyBody, {
      provider: options.provider || 'anthropic-messages',
      forceAuto,
      strictAutoMode: options.strictAutoMode,
      configOverrides: options.configOverrides,
    })

    if (decision.reason === 'passthrough' && !hasAutoSuffix) {
      return { protocol, mutated: false, body, targetUrl: reqUrl, decision }
    }

    // Shallow copy ONLY — NEVER reorder or touch system/messages/cache_control!
    const out = { ...body, model: cleanModel }
    const eff = decision.logicalEffort || decision.effort
    const isAllowlistedEffort = ANTHROPIC_EFFORT_ALLOWLIST_RE.test(cleanModel)

    if (eff === 'none') {
      // Strictly remove thinking block completely (never budget_tokens: 0)
      delete out.thinking
      if (out.output_config && typeof out.output_config === 'object') {
        const nextOc = { ...out.output_config }
        delete nextOc.effort
        if (Object.keys(nextOc).length === 0) delete out.output_config
        else out.output_config = nextOc
      }
    } else if (isAllowlistedEffort && (options.preferAnthropicOutputConfig || body.output_config?.effort !== undefined)) {
      const mapped = eff === 'max' ? 'max' : eff
      out.output_config = { ...(out.output_config || {}), effort: mapped }
      // Keep thinking intact or enable adaptive if caller didn't disable it
    } else {
      const targetBudget = ANTHROPIC_BUDGETS[eff] || 1024
      const maxTok = typeof out.max_tokens === 'number' ? out.max_tokens : null
      if (maxTok !== null && maxTok <= 1024) {
        // Cannot satisfy 1024 <= budget_tokens < max_tokens without 400 -> omit thinking safely
        delete out.thinking
      } else {
        const clampedBudget = maxTok !== null ? Math.max(1024, Math.min(targetBudget, maxTok - 1)) : targetBudget
        out.thinking = { type: 'enabled', budget_tokens: clampedBudget }
        // Anthropic rejects temperature !== 1 when extended thinking is enabled
        if (out.temperature !== undefined && out.temperature !== 1) {
          delete out.temperature
        }
      }
    }

    return { protocol, mutated: true, body: out, targetUrl: reqUrl, decision }
  }

  if (protocol === 'gemini') {
    const parsed = parseGeminiRequestUrl(reqUrl, headers)
    if (!parsed) {
      return { protocol, mutated: false, body, targetUrl: reqUrl, decision: null }
    }
    const normalizedMessages = normalizeGeminiMessages(body)
    const proxyBody = {
      model: parsed.cleanModel,
      messages: normalizedMessages,
      tools: body.tools,
      max_tokens: body.generationConfig?.maxOutputTokens,
      reasoning_effort: parsed.forceAuto ? 'auto' : null,
    }
    const decision = router.route(proxyBody, {
      provider: options.provider || 'gemini',
      forceAuto: parsed.forceAuto,
      strictAutoMode: options.strictAutoMode,
      configOverrides: options.configOverrides,
    })

    if (decision.reason === 'passthrough' && !parsed.forceAuto) {
      return { protocol, mutated: false, body, targetUrl: parsed.cleanUrl, decision }
    }

    const out = { ...body }
    const genCfg = { ...(out.generationConfig || {}) }
    const thinkCfg = { ...(genCfg.thinkingConfig || {}) }
    const eff = decision.logicalEffort || decision.effort

    if (GEMINI_3_RE.test(parsed.cleanModel)) {
      delete thinkCfg.thinkingBudget
      thinkCfg.thinkingLevel = GEMINI_3_LEVELS[eff] || 'low'
    } else if (GEMINI_25_PRO_RE.test(parsed.cleanModel)) {
      // Gemini 2.5 Pro forbids thinkingBudget === 0 (min 128)
      delete thinkCfg.thinkingLevel
      const rawBudget = GEMINI_25_BUDGETS[eff] ?? 1024
      thinkCfg.thinkingBudget = Math.max(128, rawBudget)
    } else {
      delete thinkCfg.thinkingLevel
      thinkCfg.thinkingBudget = GEMINI_25_BUDGETS[eff] ?? 1024
    }

    genCfg.thinkingConfig = thinkCfg
    out.generationConfig = genCfg

    return { protocol, mutated: true, body: out, targetUrl: parsed.cleanUrl, decision }
  }

  return { protocol: protocol || 'unknown', mutated: false, body, targetUrl: reqUrl, decision: null }
}
