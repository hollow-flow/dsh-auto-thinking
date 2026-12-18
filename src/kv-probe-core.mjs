// kv-probe-core.mjs — Empirical KV Prefix Cache bucket-isolation probe core
// Shared by CLI (bin/kv-probe.mjs) and proxy diagnostics.
// Verifies via real cached_tokens hit-rate (NOT wall-clock latency) whether switching
// reasoning_effort invalidates the upstream prompt prefix cache.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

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
 * Build a deterministic, high-entropy synthetic system prefix (~2,400 tokens)
 * large enough to cross OpenAI (1024), Anthropic (1024-2048), and DeepSeek (64-512)
 * KV prefix cache activation thresholds without sending any private data.
 * Pass a fresh `nonce` per live probe run so consecutive runs never hit stale cross-bucket cache!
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

/**
 * Decide whether upstream shares KV Prefix Cache across reasoning_effort buckets.
 *
 * @param {{ warmup: ReturnType<typeof extractNormalizedUsage>, sameBucket: ReturnType<typeof extractNormalizedUsage>, crossBucket: ReturnType<typeof extractNormalizedUsage> }} samples
 * @returns {{ cacheSafe: boolean, kvBucketIsolated: boolean, verdict: string, sameBucketHitRate: number, crossBucketHitRate: number, recommendedConfig: object }}
 */
export function analyzeProbeResult({ warmup, sameBucket, crossBucket }) {
  const sameRate = Number((sameBucket?.hitRate ?? 0).toFixed(4))
  const crossRate = Number((crossBucket?.hitRate ?? 0).toFixed(4))

  // Case 1: Baseline same-bucket call did not show meaningful prefix caching at all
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

  // Case 2: Cross-bucket retained >= 70% of same-bucket cache hit rate -> shared cache!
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

  // Case 3: Same-bucket hit strongly, cross-bucket dropped sharply -> strict bucket isolation!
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

/**
 * Run a 3-shot live KV-Cache isolation probe against an OpenAI-compatible or Anthropic endpoint.
 */
export async function runLiveKvProbe({
  protocol = 'openai-chat',
  baseUrl,
  apiKey = '',
  model,
  effortA = 'low',
  effortB = 'high',
  timeoutMs = 30000,
  fetchImpl = globalThis.fetch,
}) {
  if (!baseUrl) throw new Error('baseUrl is required')
  if (!model) throw new Error('model is required')
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation unavailable')

  const cleanBase = baseUrl.replace(/\/+$/, '')
  const runNonce = crypto.randomUUID()
  const prefix = buildProbePrefix(9000, runNonce)

  async function callOnce(effort, tag) {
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
        const budget = effort === 'high' ? 2048 : 1024
        body = {
          model,
          max_tokens: budget + 64,
          system: [{ type: 'text', text: prefix, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: `Reply OK (${tag})` }],
          thinking: { type: 'enabled', budget_tokens: budget },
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
          max_output_tokens: 32,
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
          max_tokens: 24,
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

  const warmup = await callOnce(effortA, 'probe-1-warmup')
  const sameBucket = await callOnce(effortA, 'probe-2-same-bucket')
  const crossBucket = await callOnce(effortB, 'probe-3-cross-bucket')

  const analysis = analyzeProbeResult({
    warmup: warmup.usage,
    sameBucket: sameBucket.usage,
    crossBucket: crossBucket.usage,
  })

  return {
    ok: true,
    protocol,
    baseUrl: cleanBase,
    model,
    effortA,
    effortB,
    ...analysis,
    samples: { warmup, sameBucket, crossBucket },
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
