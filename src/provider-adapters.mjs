// provider-adapters.mjs v3.2.1 — 4-Protocol Normalization & Verified Parameter Legality
// Supports:
//   1. OpenAI Chat Completions (/v1/chat/completions) — GPT-5/o3/o4-mini, DeepSeek V4/V3.2, GLM-4.5+/5, Qwen3, Kimi K3, OpenRouter
//   2. OpenAI Responses API (/v1/responses) — GPT-5 / o3 / o4-mini / Codex (including previous_response_id chains)
//   3. Anthropic Messages API (/v1/messages) — Claude 3.7 / 4 / 4.5 / 4.6 (thinking-off tool-chain guard + headroom + sampling checks)
//   4. Google Gemini API (/v1beta/models/<model>:generateContent | :streamGenerateContent)
//
// Invariants:
// - Proxy defaults to strictAutoMode=true (only `:auto` / `x-kv-auto: 1` / `?kvAuto=1` / `effort: 'auto'` opt in)
// - Explicit client manual effort/thinking parameters ALWAYS pass through untouched (mutated: false)
// - Unknown/non-reasoning models (e.g. gpt-4o, gpt-4.1, kimi-k2-0905-preview) NEVER have reasoning_effort injected
// - NEVER reorder or mutate system/messages/cache_control prefix

import { stripAutoSuffix, hasPriorAssistant } from './adaptive-effort.mjs'

const ANTHROPIC_EFFORT_ALLOWLIST_RE = /^claude-(?:opus|sonnet)-4-(?:5|6|7)(?:[-@.\w]*)$/i
const OPENAI_NO_EFFORT_MODEL_RE = /^(?:o1-(?:mini|preview)|gpt-5-chat)(?:[-.\w]*)$/i
const OPENAI_STRICT_REASONING_RE = /^(?:o1|o3|o4-mini|o4|gpt-5|codex)(?:[-.\w]*)$/i
const OPENAI_HIGH_ONLY_RE = /^gpt-5-pro(?:$|[-.:])/i
const OPENAI_SUPPORTS_NONE_RE = /^(?:gpt-5\.[1-9]|gpt-[6-9])(?:[-.\w]*)$/i
const OPENAI_SUPPORTS_MINIMAL_RE = /^gpt-5(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/i
const GLM_THINKING_RE = /^glm-(?:4\.[5-9]|5)(?:[-.\w]*)$/i
const DEEPSEEK_V32_THINKING_RE = /^deepseek-v3\.2(?:[-.\w]*)$/i
const ENABLE_THINKING_MODEL_RE = /^(?:qwen3|qwq)(?:[-.\w]*)$/i
const DEEPSEEK_EFFORT_MODEL_RE = /^(?:deepseek-v4|minimax-m3|step-5|hy4|kimi-k3|k3(?:\.\d+)?(?:-|$)|kimi-for-coding)/i
const MAX_EFFORT_ALLOWLIST_RE = /^(?:deepseek-v4|minimax-m3|kimi-k3|k3\.1)/i
const OPENROUTER_MODEL_RE = /^(?:openai|anthropic|google|deepseek|qwen|x-ai|meta-llama|moonshotai|z-ai)\//i

const GEMINI_THINKING_SUPPORTED_RE = /^gemini-(?:2\.5|3|4|2\.0-flash-thinking)(?:[-.\w]*)$/i
const GEMINI_3_RE = /^gemini-(?:3|4)(?:[-.\w]*)$/i
const GEMINI_30_PRO_RE = /^gemini-3(?:\.0)?-pro(?:[-.\w]*)$/i
const GEMINI_31_PRO_RE = /^gemini-(?:3\.[1-9]|4(?:\.\d+)?)-pro(?:[-.\w]*)$/i
const GEMINI_25_PRO_RE = /^gemini-2\.5-pro(?:[-.\w]*)$/i

const ANTHROPIC_BUDGETS = Object.freeze({
  low: 1024,
  medium: 4096,
  high: 10240,
  max: 24576,
})
const ANTHROPIC_MIN_OUTPUT_RESERVE = 1024

const GEMINI_25_BUDGETS = Object.freeze({
  none: 0,
  low: 1024,
  medium: 4096,
  high: 16384,
  max: 24576,
})

const GEMINI_3_FLASH_LEVELS = Object.freeze({
  none: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'high',
})

const GEMINI_30_PRO_LEVELS = Object.freeze({
  none: 'low', // Gemini 3.0 Pro only supports low/high (rejects minimal & medium)
  low: 'low',
  medium: 'high',
  high: 'high',
  max: 'high',
})

const GEMINI_31_PRO_LEVELS = Object.freeze({
  none: 'low', // Gemini 3.1+ Pro supports low/medium/high (rejects minimal)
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
 * R1: Map logical effort to a strictly legal OpenAI reasoning_effort value.
 * NEVER deletes the parameter on 'none' (deleting falls back to OpenAI default 'medium').
 */
export function mapOpenAIReasoningEffort(cleanModel, logicalEff, options = {}) {
  const m = String(cleanModel || '')
  // OpenAI gpt-5-pro only accepts reasoning effort = 'high' (rejects low/medium/minimal/none/xhigh)
  if (OPENAI_HIGH_ONLY_RE.test(m)) return 'high'
  if (logicalEff === 'none') {
    if (OPENAI_SUPPORTS_NONE_RE.test(m) && !/(?:-pro|-codex)(?:$|-)/i.test(m)) return 'none'
    if (OPENAI_SUPPORTS_MINIMAL_RE.test(m)) return 'minimal'
    return 'low'
  }
  if (logicalEff === 'max') return options.allowXhigh ? 'xhigh' : 'high'
  if (logicalEff === 'low' || logicalEff === 'medium' || logicalEff === 'high') return logicalEff
  return 'low'
}

/**
 * Safely parse Gemini paths so `:auto` never collides with `:generateContent` / `:streamGenerateContent`.
 * Also extracts `?kvAuto=1` query flag and strips both `:auto` and `kvAuto=1` from the forwarded path.
 */
export function parseGeminiRequestUrl(reqUrl, headers = {}) {
  const qIdx = reqUrl.indexOf('?')
  const pathOnly = qIdx >= 0 ? reqUrl.slice(0, qIdx) : reqUrl
  const rawQuery = qIdx >= 0 ? reqUrl.slice(qIdx + 1) : ''

  const m = pathOnly.match(/^(.*\/models\/)([^/]+):([A-Za-z0-9_]+)$/)
  if (!m) return null

  const [, prefix, rawModelSeg, action] = m
  if (!/^(?:stream)?generateContent$/i.test(action)) return null

  const { cleanModel, hasAutoSuffix } = stripAutoSuffix(rawModelSeg)

  const params = new URLSearchParams(rawQuery)
  const hasQueryAuto = params.get('kvAuto') === '1' || params.get('kvAuto') === 'true'
  if (params.has('kvAuto')) params.delete('kvAuto')
  const cleanQuery = params.toString()

  const headerAuto = hasHeaderAuto(headers)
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
 * Identify protocol from HTTP URL and headers.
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
 * R2/Defect #6: Extract and strip `?kvAuto=1|true` query parameter across ALL protocols.
 */
export function extractAndStripQueryAuto(reqUrl) {
  const raw = String(reqUrl || '')
  const qIdx = raw.indexOf('?')
  if (qIdx < 0) return { cleanUrl: raw, hasQueryAuto: false }
  const pathOnly = raw.slice(0, qIdx)
  const rawQuery = raw.slice(qIdx + 1)
  const params = new URLSearchParams(rawQuery)
  const val = String(params.get('kvAuto') || '').trim().toLowerCase()
  const hasQueryAuto = val === '1' || val === 'true'
  if (params.has('kvAuto')) params.delete('kvAuto')
  const cleanQuery = params.toString()
  return { cleanUrl: cleanQuery ? `${pathOnly}?${cleanQuery}` : pathOnly, hasQueryAuto }
}

/**
 * Determine sub-dialect for OpenAI Chat Completions bodies.
 * Returns 'unknown' for unrecognized/non-reasoning models (including o1-mini/o1-preview/gpt-5-chat)
 * so we NEVER inject invalid reasoning_effort!
 */
export function detectOpenAIChatDialect(model, body, opts = {}) {
  if (opts.dialect) return opts.dialect
  const m = String(model || '')
  if (OPENAI_NO_EFFORT_MODEL_RE.test(m)) return 'unknown'
  const allowPair = opts.allowModelPairSwitch === true || process.env.KV_ALLOW_MODEL_PAIR === '1'
  if (allowPair && /^(?:deepseek-chat|deepseek-reasoner)$/i.test(m)) return 'model-pair'
  if (OPENROUTER_MODEL_RE.test(m)) return 'openrouter'
  if (GLM_THINKING_RE.test(m)) return 'glm-thinking'
  if (DEEPSEEK_V32_THINKING_RE.test(m)) {
    return typeof body?.enable_thinking === 'boolean' ? 'enable-thinking' : 'glm-thinking'
  }
  if (ENABLE_THINKING_MODEL_RE.test(m) || typeof body?.enable_thinking === 'boolean') return 'enable-thinking'
  if (body?.reasoning && typeof body.reasoning === 'object' && !('reasoning_effort' in body)) return 'openrouter'
  if (OPENAI_STRICT_REASONING_RE.test(m)) return 'openai'
  if (DEEPSEEK_EFFORT_MODEL_RE.test(m)) return 'deepseek-effort'
  return 'unknown'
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
  const v = String(headers['x-kv-auto'] || headers['X-Kv-Auto'] || '').trim().toLowerCase()
  return v === '1' || v === 'true'
}

function extractHeaderSessionId(headers = {}, options = {}) {
  return (
    (typeof options.sessionId === 'string' && options.sessionId.trim()) ||
    String(headers['x-session-id'] || headers['X-Session-Id'] || headers['x-conversation-id'] || '').trim() ||
    ''
  )
}

function isAutoValue(v) {
  return typeof v === 'string' && v.trim().toLowerCase() === 'auto'
}

/**
 * R6: Detect whether the active tool-use loop (all assistant messages since the last non-tool user message)
 * contains any `tool_use` turn lacking a leading `thinking` / `redacted_thinking` block.
 * Once a fresh non-tool user message arrives, a new turn begins and thinking may be enabled safely.
 */
export function anthropicLastAssistantMissingThinking(messages) {
  if (!Array.isArray(messages)) return false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m || typeof m !== 'object') continue
    if (m.role === 'user') {
      const blocks = Array.isArray(m.content) ? m.content : []
      const isToolResultTurn = blocks.some((b) => b && b.type === 'tool_result')
      if (!isToolResultTurn) return false // reached start of current turn -> no thinking-less tool_use in active loop
      continue
    }
    if (m.role === 'assistant') {
      const blocks = Array.isArray(m.content) ? m.content : []
      const hasToolUse = blocks.some((b) => b && b.type === 'tool_use')
      if (!hasToolUse) continue
      const first = blocks[0]
      const startsWithThinking = first && (first.type === 'thinking' || first.type === 'redacted_thinking')
      if (!startsWithThinking) return true
    }
  }
  return false
}

function hasExplicitManualOpenAIChatEffort(body) {
  if (body.reasoning_effort !== undefined && body.reasoning_effort !== null && String(body.reasoning_effort).toLowerCase() !== 'auto') {
    return true
  }
  if (body.reasoning && typeof body.reasoning === 'object') {
    if (body.reasoning.effort !== undefined && String(body.reasoning.effort).toLowerCase() !== 'auto') return true
    if (body.reasoning.enabled === false) return true
  }
  if (typeof body.enable_thinking === 'boolean') return true
  if (body.thinking && typeof body.thinking === 'object' && (body.thinking.type === 'enabled' || body.thinking.type === 'disabled')) {
    return true
  }
  return false
}

function hasExplicitManualAnthropicEffort(body) {
  if (body.thinking && typeof body.thinking === 'object') {
    if (body.thinking.type === 'enabled' || body.thinking.type === 'disabled' || body.thinking.type === 'adaptive') {
      return true
    }
    if (typeof body.thinking.budget_tokens === 'number') return true
  }
  if (
    body.output_config &&
    typeof body.output_config === 'object' &&
    body.output_config.effort !== undefined &&
    String(body.output_config.effort).toLowerCase() !== 'auto'
  ) {
    return true
  }
  return false
}

function hasExplicitManualGeminiEffort(body) {
  const tc = body.generationConfig?.thinkingConfig
  if (!tc || typeof tc !== 'object') return false
  return tc.thinkingBudget !== undefined || tc.thinkingLevel !== undefined
}

function resolveStrictAuto(options, router) {
  if (typeof options.strictAutoMode === 'boolean') return options.strictAutoMode
  const cfg = router?.getConfig?.()
  if (typeof cfg?.strictAutoMode === 'boolean') return cfg.strictAutoMode
  return true
}

/**
 * Route and adapt an HTTP request across all 4 supported protocols.
 *
 * @returns {{ protocol: string, mutated: boolean, body: object, targetUrl: string, decision: object|null, dialect?: string }}
 */
export function adaptHttpRequest({ protocol, reqUrl, headers = {}, body, router, options = {} }) {
  const forceHeaderAuto = hasHeaderAuto(headers)
  const { cleanUrl: queryStrippedUrl, hasQueryAuto } = extractAndStripQueryAuto(reqUrl)
  const strictAutoMode = resolveStrictAuto(options, router)
  const sessionId = extractHeaderSessionId(headers, options)

  if (protocol === 'openai-chat') {
    const { cleanModel, hasAutoSuffix } = stripAutoSuffix(body.model)
    const forceAuto =
      forceHeaderAuto ||
      hasQueryAuto ||
      hasAutoSuffix ||
      isAutoValue(body.reasoning_effort) ||
      isAutoValue(body.reasoning?.effort)

    // R2: Client explicit manual effort (without :auto opt-in) ALWAYS passes through untouched
    if (!forceAuto && hasExplicitManualOpenAIChatEffort(body)) {
      return {
        protocol,
        mutated: false,
        body,
        targetUrl: queryStrippedUrl,
        decision: {
          effort: body.reasoning_effort ?? body.reasoning?.effort ?? null,
          logicalEffort: null,
          changed: false,
          reason: 'client_explicit_manual_passthrough',
          model: cleanModel,
        },
      }
    }

    const dialect = detectOpenAIChatDialect(cleanModel, body, options)
    // R1/R2: NEVER inject reasoning_effort into unknown/non-reasoning/no-effort models (gpt-4o, o1-mini, o1-preview, kimi-k2, etc.)
    if (dialect === 'unknown') {
      if (!hasAutoSuffix) {
        return {
          protocol,
          mutated: false,
          body,
          targetUrl: queryStrippedUrl,
          dialect,
          decision: { effort: null, logicalEffort: null, changed: false, reason: 'unsupported_model_passthrough', model: cleanModel },
        }
      }
      // If user explicitly appended `:auto` to an unknown/no-effort model, strip `:auto` cleanly without injecting unsupported params
      return {
        protocol,
        mutated: true,
        body: { ...body, model: cleanModel },
        targetUrl: queryStrippedUrl,
        dialect,
        decision: { effort: null, logicalEffort: null, changed: true, reason: 'unsupported_model_strip_auto_only', model: cleanModel },
      }
    }

    const decision = router.route(body, {
      provider: options.provider || 'openai-chat',
      forceAuto,
      strictAutoMode,
      sessionId,
      configOverrides: options.configOverrides,
    })

    if (decision.reason === 'passthrough' && !hasAutoSuffix) {
      return { protocol, mutated: false, body, targetUrl: queryStrippedUrl, decision, dialect }
    }

    const out = { ...body, model: cleanModel }
    const eff = decision.logicalEffort || decision.effort

    if (dialect === 'openai') {
      // R1: NEVER delete reasoning_effort on 'none' (omitting defaults to medium!)
      const mapped = mapOpenAIReasoningEffort(cleanModel, eff, options)
      out.reasoning_effort = mapped
      if (out.reasoning && typeof out.reasoning === 'object') {
        out.reasoning = { ...out.reasoning, effort: mapped }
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
    } else if (dialect === 'glm-thinking') {
      // Y11: GLM-4.5+/5 & DeepSeek-V3.2 use thinking: { type: 'enabled' | 'disabled' }
      delete out.reasoning_effort
      delete out.enable_thinking
      if (eff && !isAutoValue(eff)) {
        out.thinking = { type: eff === 'none' ? 'disabled' : 'enabled' }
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
    } else if (dialect === 'deepseek-effort') {
      if (eff && eff !== 'auto') {
        const safeEff = eff === 'max' && !MAX_EFFORT_ALLOWLIST_RE.test(cleanModel) ? 'high' : eff
        out.reasoning_effort = safeEff
        if (out.reasoning && typeof out.reasoning === 'object') {
          out.reasoning = { ...out.reasoning, effort: safeEff }
        }
      }
    }

    return { protocol, mutated: true, body: out, targetUrl: queryStrippedUrl, decision, dialect }
  }

  if (protocol === 'openai-responses') {
    const { cleanModel, hasAutoSuffix } = stripAutoSuffix(body.model)
    const forceAuto = forceHeaderAuto || hasQueryAuto || hasAutoSuffix || isAutoValue(body.reasoning?.effort)

    // R2: Client explicit reasoning.effort (without :auto opt-in) passes through untouched
    if (!forceAuto && body.reasoning?.effort !== undefined && String(body.reasoning.effort).toLowerCase() !== 'auto') {
      return {
        protocol,
        mutated: false,
        body,
        targetUrl: queryStrippedUrl,
        decision: {
          effort: body.reasoning.effort,
          logicalEffort: null,
          changed: false,
          reason: 'client_explicit_manual_passthrough',
          model: cleanModel,
        },
      }
    }

    // R1/R2: Non-reasoning or no-effort models (gpt-4o, o1-mini, o1-preview, gpt-5-chat) pass through without injecting reasoning
    if ((OPENAI_NO_EFFORT_MODEL_RE.test(cleanModel) || !OPENAI_STRICT_REASONING_RE.test(cleanModel)) && !options.allowNonReasoningResponses) {
      if (!hasAutoSuffix) {
        return {
          protocol,
          mutated: false,
          body,
          targetUrl: queryStrippedUrl,
          decision: { effort: null, logicalEffort: null, changed: false, reason: 'unsupported_model_passthrough', model: cleanModel },
        }
      }
      return {
        protocol,
        mutated: true,
        body: { ...body, model: cleanModel },
        targetUrl: queryStrippedUrl,
        decision: { effort: null, logicalEffort: null, changed: true, reason: 'unsupported_model_strip_auto_only', model: cleanModel },
      }
    }

    const normalizedMessages = normalizeOpenAIResponsesMessages(body)
    const proxyBody = {
      model: body.model,
      messages: normalizedMessages,
      tools: body.tools,
      max_output_tokens: body.max_output_tokens,
      reasoning: body.reasoning,
      prompt_cache_key: body.prompt_cache_key,
      previous_response_id: body.previous_response_id,
    }
    const decision = router.route(proxyBody, {
      provider: options.provider || 'openai-responses',
      forceAuto,
      strictAutoMode,
      sessionId,
      responseChainId: options.responseChainId,
      configOverrides: options.configOverrides,
    })

    if (decision.reason === 'passthrough' && !hasAutoSuffix) {
      return { protocol, mutated: false, body, targetUrl: queryStrippedUrl, decision }
    }

    const out = { ...body, model: cleanModel }
    const eff = decision.logicalEffort || decision.effort

    // R1: NEVER delete `reasoning` on 'none' (omitting defaults to medium!)
    const mapped = mapOpenAIReasoningEffort(cleanModel, eff, options)
    out.reasoning = { ...(out.reasoning || {}), effort: mapped }

    // Preserve encrypted reasoning replay when store === false so multi-turn KV continuity survives
    if (out.store === false && mapped !== 'none') {
      const inc = Array.isArray(out.include) ? [...out.include] : []
      if (!inc.includes('reasoning.encrypted_content')) {
        inc.push('reasoning.encrypted_content')
      }
      out.include = inc
    }

    return { protocol, mutated: true, body: out, targetUrl: queryStrippedUrl, decision }
  }

  if (protocol === 'anthropic-messages') {
    const { cleanModel, hasAutoSuffix } = stripAutoSuffix(body.model)
    const existingEffort = body.output_config?.effort ?? (body.thinking?.type === 'disabled' ? 'none' : null)
    const forceAuto =
      forceHeaderAuto ||
      hasQueryAuto ||
      hasAutoSuffix ||
      isAutoValue(existingEffort) ||
      isAutoValue(body.thinking?.type)

    // R2: Client explicit thinking (enabled/disabled/adaptive/budget_tokens) or output_config.effort passes through untouched
    if (!forceAuto && hasExplicitManualAnthropicEffort(body)) {
      return {
        protocol,
        mutated: false,
        body,
        targetUrl: queryStrippedUrl,
        decision: {
          effort: existingEffort,
          logicalEffort: null,
          changed: false,
          reason: 'client_explicit_manual_passthrough',
          model: cleanModel,
        },
      }
    }

    const normalizedMessages = normalizeAnthropicMessages(body)
    const missingPriorThinking = anthropicLastAssistantMissingThinking(body.messages)
    const proxyBody = {
      model: body.model,
      messages: normalizedMessages,
      tools: body.tools,
      max_tokens: body.max_tokens,
      reasoning_effort: forceAuto ? 'auto' : existingEffort,
    }
    const decision = router.route(proxyBody, {
      provider: options.provider || 'anthropic-messages',
      forceAuto,
      strictAutoMode,
      sessionId,
      forbidEnableThinkingMidToolChain: missingPriorThinking,
      configOverrides: options.configOverrides,
    })

    if (decision.reason === 'passthrough' && !hasAutoSuffix) {
      return { protocol, mutated: false, body, targetUrl: queryStrippedUrl, decision }
    }

    // Shallow copy ONLY — NEVER reorder or touch system/messages/cache_control!
    const out = { ...body, model: cleanModel }
    const eff = decision.logicalEffort || decision.effort
    const isAllowlistedEffort = ANTHROPIC_EFFORT_ALLOWLIST_RE.test(cleanModel)
    const forcedToolChoice = out.tool_choice && (out.tool_choice.type === 'any' || out.tool_choice.type === 'tool')

    // R6/Defect #5 & Final Blocker #1:
    // 1. Strip any non-standard thinking.type (such as `{ type: 'auto' }` / `{ type: 'AUTO' }`) so it NEVER leaks upstream -> 400.
    // 2. If prior assistant tool_use in active loop lacks a thinking block, unconditionally strip `thinking`.
    if (out.thinking && !['enabled', 'disabled', 'adaptive'].includes(out.thinking.type)) {
      delete out.thinking
    }
    if (missingPriorThinking) {
      delete out.thinking
    }

    if (eff === 'none' || forcedToolChoice) {
      delete out.thinking
      if (out.output_config && typeof out.output_config === 'object') {
        const nextOc = { ...out.output_config }
        delete nextOc.effort
        if (Object.keys(nextOc).length === 0) delete out.output_config
        else out.output_config = nextOc
      }
      if (forcedToolChoice && eff !== 'none') {
        decision.reason = 'anthropic_forced_tool_choice_no_thinking'
      }
    } else if (isAllowlistedEffort && (options.preferAnthropicOutputConfig || body.output_config?.effort !== undefined)) {
      const mapped = eff === 'max' ? 'max' : eff
      out.output_config = { ...(out.output_config || {}), effort: mapped }
      if (missingPriorThinking) {
        delete out.thinking
      } else if (!out.thinking) {
        out.thinking = { type: 'adaptive' }
      }
      if (out.thinking) {
        if (out.temperature !== undefined && out.temperature !== 1) delete out.temperature
        delete out.top_k
        delete out.top_p
      }
    } else if (missingPriorThinking) {
      delete out.thinking
    } else {
      const targetBudget = ANTHROPIC_BUDGETS[eff] || 1024
      const maxTok = typeof out.max_tokens === 'number' ? out.max_tokens : null
      // R6: Reserve >= 1024 output tokens; if max_tokens < 2048, we cannot fit >=1024 budget + >=1024 output -> omit thinking
      if (maxTok !== null && maxTok < 1024 + ANTHROPIC_MIN_OUTPUT_RESERVE) {
        delete out.thinking
      } else {
        const maxAllowedBudget = maxTok !== null ? maxTok - ANTHROPIC_MIN_OUTPUT_RESERVE : targetBudget
        const clampedBudget = Math.max(1024, Math.min(targetBudget, maxAllowedBudget))
        out.thinking = { type: 'enabled', budget_tokens: clampedBudget }
        // Y6: Anthropic rejects temperature !== 1, top_k, and out-of-range top_p when extended thinking is enabled
        if (out.temperature !== undefined && out.temperature !== 1) delete out.temperature
        delete out.top_k
        delete out.top_p
      }
    }

    return { protocol, mutated: true, body: out, targetUrl: queryStrippedUrl, decision }
  }

  if (protocol === 'gemini') {
    const parsed = parseGeminiRequestUrl(reqUrl, headers)
    if (!parsed) {
      return { protocol, mutated: false, body, targetUrl: reqUrl, decision: null }
    }

    // R2: Client explicit thinkingConfig (without :auto opt-in) passes through untouched
    if (!parsed.forceAuto && hasExplicitManualGeminiEffort(body)) {
      return {
        protocol,
        mutated: false,
        body,
        targetUrl: parsed.cleanUrl,
        decision: { effort: null, logicalEffort: null, changed: false, reason: 'client_explicit_manual_passthrough', model: parsed.cleanModel },
      }
    }

    // Y5: Non-thinking Gemini models (1.5 / 2.0-flash etc.) MUST NOT receive thinkingConfig!
    if (!GEMINI_THINKING_SUPPORTED_RE.test(parsed.cleanModel)) {
      return {
        protocol,
        mutated: false,
        body,
        targetUrl: parsed.cleanUrl,
        decision: { effort: null, logicalEffort: null, changed: parsed.hasAutoSuffix, reason: 'unsupported_gemini_model_passthrough', model: parsed.cleanModel },
      }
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
      strictAutoMode,
      sessionId,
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
      // Y5/Defect #8: Gemini 3.0 Pro only supports low/high; Gemini 3.1+ Pro adds medium; Flash supports minimal
      const table = GEMINI_30_PRO_RE.test(parsed.cleanModel)
        ? GEMINI_30_PRO_LEVELS
        : GEMINI_31_PRO_RE.test(parsed.cleanModel)
          ? GEMINI_31_PRO_LEVELS
          : GEMINI_3_FLASH_LEVELS
      thinkCfg.thinkingLevel = table[eff] || 'low'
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
