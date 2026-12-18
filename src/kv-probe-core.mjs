// kv-probe-core.mjs v3.0.1 — Empirical KV Prefix Cache bucket-isolation probe core
// Shared by CLI (bin/kv-probe.mjs) and diagnostics.
// Verifies via real cached_tokens hit-rate across BOTH:
//   1. effort switch (`low` <-> `high`)
//   2. thinking toggle (`off/none/minimal` <-> `high`)
// using >=3 alternating repeats (A->A->B, B->B->A, A->A->B) with fresh cold nonces per repeat.
//
// Protocol-accurate details:
// - Anthropic: places `cache_control: { type: 'ephemeral' }` on `messages` (multi-turn prefix),
//   because Anthropic invalidates `messages` cache (not `system`/`tools` cache) when thinking changes.
// - OpenAI Chat reasoning models (o1/o3/o4/gpt-5/codex): uses `max_completion_tokens` (never `max_tokens`).

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const OPENAI_REASONING_CHAT_RE = /^(?:o1|o3|o4|gpt-5|codex)(?:[-.\w]*)$/i
const OPENAI_SUPPORTS_NONE_RE = /^(?:gpt-5\.[1-9]|gpt-[6-9])(?:[-.\w]*)$/i
const OPENAI_SUPPORTS_MINIMAL_RE = /^gpt-5(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/i

/**
 * Normalize prompt token & cached token counts across OpenAI Chat, OpenAI Responses,
 * Anthropic Messages, DeepSeek, and Google Gemini response payloads.
 */
export function extractNormalizedUsage(payload) {
  if (!payload || typeof payload !== 'object') {
    return { promptTokens: 0, cachedTokens: 0, hitRate: 0, raw: null }
  }
  const u = payload.usage || payload.usageMetadata || payload.response?.usage || null
  if (!u || typeof u !== 'object') {
    return { promptTokens: 0, cachedTokens: 0, hitRate: 0, raw: null }
  }

  // Anthropic Messages: uses input_tokens (NOT prompt_tokens) + cache_read/cache_creation
  if (
    typeof u.input_tokens === 'number' &&
    typeof u.prompt_tokens !== 'number' &&
    (typeof u.cache_read_input_tokens === 'number' || typeof u.cache_creation_input_tokens === 'number')
  ) {
    const input = Number(u.input_tokens || 0)
    const cacheRead = Number(u.cache_read_input_tokens || 0)
    const cacheCreate = Number(u.cache_creation_input_tokens || 0)
    const totalPrompt = input + cacheRead + cacheCreate
    return {
      promptTokens: totalPrompt,
      cachedTokens: cacheRead,
      hitRate: totalPrompt > 0 ? cacheRead / totalPrompt : 0,
      raw: u,
    }
  }

  // Gemini usageMetadata
  if (typeof u.promptTokenCount === 'number') {
    const totalPrompt = Number(u.promptTokenCount || 0)
    const cached = Number(u.cachedContentTokenCount || 0)
    return {
      promptTokens: totalPrompt,
      cachedTokens: cached,
      hitRate: totalPrompt > 0 ? cached / totalPrompt : 0,
      raw: u,
    }
  }

  // OpenAI Chat / DeepSeek / Hybrid Relays / OpenAI Responses
  const totalPrompt = Number(u.prompt_tokens ?? u.input_tokens ?? 0)
  const cached = Math.max(
    Number(u.prompt_tokens_details?.cached_tokens ?? 0),
    Number(u.input_tokens_details?.cached_tokens ?? 0),
    Number(u.prompt_cache_hit_tokens ?? 0),
    Number(u.cache_read_input_tokens ?? 0),
    Number(u.cached_tokens ?? 0),
  )
  return {
    promptTokens: totalPrompt,
    cachedTokens: cached,
    hitRate: totalPrompt > 0 ? cached / totalPrompt : 0,
    raw: u,
  }
}

/**
 * Build a deterministic, high-entropy synthetic prefix (~2,400 tokens)
 * large enough to cross OpenAI (1024), Anthropic (1024-2048), and DeepSeek (64-512)
 * KV prefix cache activation thresholds without sending any private data.
 */
export function buildProbePrefix(targetChars = 9000, nonce = '') {
  const chunks = [
    'You are an automated cache-behavior verification assistant. Reply with ONLY the single word OK.',
    nonce ? `Probe-Run-Nonce: ${nonce}` : 'Reference specification block for deterministic prefix caching probe:',
  ]
  let idx = 1
  while (chunks.join('\n').length < targetChars) {
    chunks.push(
      `[SECTION-${String(idx).padStart(3, '0')}] Deterministic architecture invariant #${idx}: ` +
        `requests sharing identical byte prefixes across turns should reuse KV tensors unless ` +
        `reasoning_effort partitions the upstream prefix cache key (checksum=0x${((idx * 2654435761) >>> 0).toString(16).padStart(8, '0')}).`,
    )
    idx++
  }
  return chunks.join('\n')
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Decide whether upstream shares KV Prefix Cache across reasoning_effort buckets.
 */
export function analyzeProbeResult({ warmup, sameBucket, crossBucket }) {
  const sameRate = Number((sameBucket?.hitRate ?? 0).toFixed(4))
  const crossRate = Number((crossBucket?.hitRate ?? 0).toFixed(4))

  if (sameRate < 0.35) {
    return {
      cacheSafe: false,
      kvBucketIsolated: true,
      verdict: 'inconclusive_no_cache_observed',
      sameBucketHitRate: sameRate,
      crossBucketHitRate: crossRate,
      recommendedConfig: {
        kvBucketIsolated: true,
        plannerExecutorMode: 'off',
        cacheProtectTokens: 24000,
      },
    }
  }

  if (crossRate >= sameRate * 0.7 && crossRate >= 0.35) {
    return {
      cacheSafe: true,
      kvBucketIsolated: false,
      verdict: 'cache_shared_across_efforts',
      sameBucketHitRate: sameRate,
      crossBucketHitRate: crossRate,
      recommendedConfig: {
        kvBucketIsolated: false,
        plannerExecutorMode: 'conservative',
        cacheProtectTokens: 24000,
      },
    }
  }

  return {
    cacheSafe: false,
    kvBucketIsolated: true,
    verdict: 'cache_isolated_by_effort',
    sameBucketHitRate: sameRate,
    crossBucketHitRate: crossRate,
    recommendedConfig: {
      kvBucketIsolated: true,
      plannerExecutorMode: 'off',
      cacheProtectTokens: 24000,
    },
  }
}

function resolveOffEffortForModel(protocol, model, explicitOffEffort) {
  if (explicitOffEffort) return explicitOffEffort
  if (protocol === 'anthropic-messages') return 'off'
  const m = String(model || '')
  if (OPENAI_SUPPORTS_NONE_RE.test(m)) return 'none'
  if (OPENAI_SUPPORTS_MINIMAL_RE.test(m)) return 'minimal'
  if (OPENAI_REASONING_CHAT_RE.test(m)) return 'low'
  return 'none'
}

/**
 * Run a statistically grounded live KV-Cache isolation probe:
 * - Tests BOTH `lowToHigh` (effortA <-> effortB) AND `offToOn` (offEffort <-> effortB, when distinct)
 * - Runs `repeats` alternating trials per transition (default 3: A->A->B, B->B->A, A->A->B) with fresh cold nonces
 * - Anthropic puts `cache_control` on `messages` (multi-turn conversation prefix)
 * - OpenAI Chat reasoning models use `max_completion_tokens`
 */
export async function runLiveKvProbe({
  protocol = 'openai-chat',
  baseUrl,
  apiKey = '',
  model,
  effortA = 'low',
  effortB = 'high',
  offEffort = '',
  repeats = 3,
  includeOffToggle = true,
  timeoutMs = 30000,
  fetchImpl = globalThis.fetch,
}) {
  if (!baseUrl) throw new Error('baseUrl is required')
  if (!model) throw new Error('model is required')
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation unavailable')

  const cleanBase = baseUrl.replace(/\/+$/, '')
  const numRepeats = Math.max(1, Number(repeats || 3))
  const isOpenAIReasoningChat = protocol === 'openai-chat' && OPENAI_REASONING_CHAT_RE.test(model)
  const effectiveOff = resolveOffEffortForModel(protocol, model, offEffort)

  async function callOnce(prefix, effort, tag) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const started = Date.now()
    try {
      let url
      let headers
      let body

      if (protocol === 'anthropic-messages') {
        url = cleanBase.endsWith('/v1') ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`
        headers = {
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
          ...(apiKey ? { 'x-api-key': apiKey } : {}),
        }
        const isOff = effort === 'off' || effort === 'none'
        const budget = effort === 'high' ? 2048 : 1024
        body = {
          model,
          max_tokens: isOff ? 64 : budget + 1024,
          system: 'You are an automated cache-behavior verification assistant. Reply with ONLY OK.',
          // R7: Place cache_control on `messages` (multi-turn conversation prefix), NOT only `system`!
          messages: [
            { role: 'user', content: [{ type: 'text', text: prefix, cache_control: { type: 'ephemeral' } }] },
            { role: 'assistant', content: [{ type: 'text', text: 'Acknowledged.' }] },
            { role: 'user', content: `Reply OK (${tag})` },
          ],
          ...(isOff ? {} : { thinking: { type: 'enabled', budget_tokens: budget } }),
        }
      } else if (protocol === 'openai-responses') {
        url = cleanBase.endsWith('/v1') ? `${cleanBase}/responses` : `${cleanBase}/v1/responses`
        headers = {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        }
        body = {
          model,
          instructions: prefix,
          input: [{ role: 'user', content: `Reply OK (${tag})` }],
          max_output_tokens: 64,
          reasoning: { effort },
        }
      } else {
        url = cleanBase.endsWith('/v1') ? `${cleanBase}/chat/completions` : `${cleanBase}/v1/chat/completions`
        headers = {
          'content-type': 'application/json',
          'x-adaptive-bypass': '1',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        }
        body = {
          model,
          messages: [
            { role: 'system', content: prefix },
            { role: 'user', content: `Reply OK (${tag})` },
          ],
          ...(isOpenAIReasoningChat ? { max_completion_tokens: 64 } : { max_tokens: 24 }),
          stream: false,
          reasoning_effort: effort,
        }
      }

      const resp = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      const elapsedMs = Date.now() - started
      const text = await resp.text()
      let json = null
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} during ${tag} (${effort}): ${text.slice(0, 220)}`)
      }
      return {
        effort,
        tag,
        elapsedMs,
        status: resp.status,
        usage: extractNormalizedUsage(json),
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async function probeTransition(label, firstEffort, secondEffort) {
    const trials = []
    for (let i = 0; i < numRepeats; i++) {
      // Alternate order across repeats: even -> A,A,B; odd -> B,B,A
      const baseEff = i % 2 === 0 ? firstEffort : secondEffort
      const crossEff = i % 2 === 0 ? secondEffort : firstEffort
      const prefix = buildProbePrefix(9000, crypto.randomUUID())
      const warmup = await callOnce(prefix, baseEff, `${label}-r${i + 1}-warmup`)
      const sameBucket = await callOnce(prefix, baseEff, `${label}-r${i + 1}-same`)
      const crossBucket = await callOnce(prefix, crossEff, `${label}-r${i + 1}-cross`)
      const trialAnalysis = analyzeProbeResult({
        warmup: warmup.usage,
        sameBucket: sameBucket.usage,
        crossBucket: crossBucket.usage,
      })
      trials.push({
        repeat: i + 1,
        order: `${baseEff}->${baseEff}->${crossEff}`,
        ...trialAnalysis,
        samples: { warmup, sameBucket, crossBucket },
      })
    }

    const medSame = median(trials.map((t) => t.sameBucketHitRate))
    const medCross = median(trials.map((t) => t.crossBucketHitRate))
    const agg = analyzeProbeResult({
      warmup: { hitRate: 0 },
      sameBucket: { hitRate: medSame },
      crossBucket: { hitRate: medCross },
    })
    return {
      label,
      efforts: [firstEffort, secondEffort],
      repeats: numRepeats,
      ...agg,
      trials,
    }
  }

  const lowToHigh = await probeTransition('low-high', effortA, effortB)

  let offToOn = null
  const shouldRunOffToggle = includeOffToggle && effectiveOff && effectiveOff !== effortA && effectiveOff !== effortB
  if (shouldRunOffToggle) {
    try {
      offToOn = await probeTransition('off-on', effectiveOff, effortB)
    } catch (err) {
      // Some endpoints reject 'none'/'off' on certain models — record transparently instead of crashing entire probe
      offToOn = {
        label: 'off-on',
        efforts: [effectiveOff, effortB],
        skipped: true,
        error: err?.message || String(err),
      }
    }
  }

  // Combine verdicts conservatively: BOTH lowToHigh AND offToOn (if run & not skipped) must be cacheSafe!
  const evaluated = [lowToHigh, ...(offToOn && !offToOn.skipped ? [offToOn] : [])]
  const anyIsolated = evaluated.some((t) => t.verdict === 'cache_isolated_by_effort')
  const anyInconclusive = evaluated.some((t) => t.verdict === 'inconclusive_no_cache_observed')
  const allShared = evaluated.every((t) => t.cacheSafe === true)

  const verdict = anyIsolated
    ? 'cache_isolated_by_effort'
    : allShared
      ? 'cache_shared_across_efforts'
      : anyInconclusive
        ? 'inconclusive_no_cache_observed'
        : 'cache_isolated_by_effort'
  const cacheSafe = verdict === 'cache_shared_across_efforts'

  const sameBucketHitRate = Number(Math.min(...evaluated.map((t) => t.sameBucketHitRate)).toFixed(4))
  const crossBucketHitRate = Number(Math.min(...evaluated.map((t) => t.crossBucketHitRate)).toFixed(4))
  const recommendedConfig = {
    kvBucketIsolated: !cacheSafe,
    plannerExecutorMode: cacheSafe ? 'conservative' : 'off',
    cacheProtectTokens: 24000,
  }

  return {
    ok: true,
    protocol,
    baseUrl: cleanBase,
    model,
    effortA,
    effortB,
    offEffort: effectiveOff,
    repeats: numRepeats,
    cacheSafe,
    kvBucketIsolated: !cacheSafe,
    verdict,
    sameBucketHitRate,
    crossBucketHitRate,
    recommendedConfig,
    transitions: { lowToHigh, offToOn },
    // Backwards-compatible first-trial samples summary
    samples: lowToHigh.trials[0]?.samples || null,
    probedAt: new Date().toISOString(),
  }
}

/**
 * Atomically persist a kv-probe verdict directly into a router-loadable adaptive-effort.json
 * (either at top-level or scoped under `providerProfiles[providerKey]`).
 */
export function applyProbeToConfigFile(configPath, probeReport, providerKey = '') {
  let existing = {}
  try {
    existing = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  } catch {
    existing = {}
  }
  const rec = probeReport?.recommendedConfig || {
    kvBucketIsolated: probeReport?.cacheSafe !== true,
    plannerExecutorMode: probeReport?.cacheSafe === true ? 'conservative' : 'off',
    cacheProtectTokens: 24000,
  }
  const next = { ...existing }
  if (providerKey) {
    next.providerProfiles = {
      ...(existing.providerProfiles && typeof existing.providerProfiles === 'object' ? existing.providerProfiles : {}),
      [providerKey]: {
        ...(existing.providerProfiles?.[providerKey] || {}),
        ...rec,
      },
    }
  } else {
    Object.assign(next, rec)
  }
  const dir = path.dirname(configPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${configPath}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8')
  fs.renameSync(tmpPath, configPath)
  return next
}
