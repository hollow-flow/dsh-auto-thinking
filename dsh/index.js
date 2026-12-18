// dsh/index.js — Native Zero-Dependency DeepSeek Harness (DSH) Cordis Plugin
// Automatically discovers EVERY configured DSH provider (OpenAI/GPT, Anthropic/Claude,
// Google/Gemini, DeepSeek Official, WorkBuddy, Kimi, OpenRouter, custom llm-pi-ai relays)
// and mounts a zero-conflict "<Provider> (Auto Effort)" wrapper group with a native
// "Auto (KV-Aware)" reasoning effort option alongside all original manual effort levels.
//
// Zero-Conflict Guarantee:
// 1. Original upstream providers are NEVER modified.
// 2. Inside a wrapped "(Auto Effort)" model, selecting any manual effort (off/low/medium/high/max)
//    passes straight through to upstream with ZERO modification.
// 3. Selecting "Auto (KV-Aware)" (the wrapper default) runs KV-Cache-Aware Adaptive Effort Routing
//    and clamps the routed logical tier onto a verbatim upstream-declared effort ID.

import os from 'node:os'
import path from 'node:path'
import { createAdaptiveRouter } from '../src/adaptive-effort.mjs'
import { extractSupportedEffortIds, mapLogicalEffortToSupported } from '../src/effort-map.mjs'

export const name = 'kv-aware-effort-router'
export const inject = ['llm']

export const KV_WRAPPED_SYMBOL = Symbol.for('kv-router.wrapped')
const WRAPPER_SUFFIX = '-auto'
const AUTO_EFFORT_OPTION = Object.freeze({
  id: 'auto',
  name: 'Auto (KV-Aware)',
  description: 'KV-cache-aware adaptive reasoning effort (choose any other level for manual passthrough)',
})

const SKIP_WRAPPER_ID_RE = /(?:-(?:auto|kvauto)$|^kv-auto-)/i
const OTHER_WRAPPER_ID_RE = /(?:^modlens-|-modlens$|^deepseek-modlens$)/i

/**
 * Check whether an upstream model declares >= 2 distinct non-'auto' reasoning efforts.
 */
export function hasRoutableEfforts(info) {
  return extractSupportedEffortIds(info?.reasoning?.efforts).length >= 2
}

/**
 * Build wrapped ModelInfo with `Auto (KV-Aware)` prepended & deduplicated,
 * leaving upstream's original `efforts` array completely unmutated.
 */
export function withAutoEffortModelInfo(upstreamInfo, wrapperProviderId) {
  const origEfforts = Array.isArray(upstreamInfo?.reasoning?.efforts) ? upstreamInfo.reasoning.efforts : []
  const hasAutoAlready = origEfforts.some((e) => e && e.id === 'auto')
  const efforts = hasAutoAlready ? origEfforts.map((e) => ({ ...e })) : [AUTO_EFFORT_OPTION, ...origEfforts.map((e) => ({ ...e }))]
  return {
    ...upstreamInfo,
    provider: wrapperProviderId,
    reasoning: {
      ...upstreamInfo.reasoning,
      efforts,
      defaultEffort: 'auto',
    },
  }
}

/**
 * Shallow-only upstream source restoration.
 * NEVER deep-clones (no JSON.parse/stringify) and uses property descriptors so replayState,
 * own symbols, and non-enumerable properties survive 100% intact across multi-turn streams.
 */
function cloneWithOverride(obj, key, value) {
  const descriptors = Object.getOwnPropertyDescriptors(obj)
  descriptors[key] = { value, enumerable: true, writable: true, configurable: true }
  return Object.create(Object.getPrototypeOf(obj), descriptors)
}

export function restoreUpstreamSource(messages, wrapperId, upstreamId) {
  if (!Array.isArray(messages) || messages.length === 0) return messages
  let changed = false
  const out = messages.map((message) => {
    const source = message?.source
    if (message?.role !== 'assistant' || source?.kind !== 'model' || source.provider !== wrapperId) {
      return message
    }
    changed = true
    const nextSource = cloneWithOverride(source, 'provider', upstreamId)
    return cloneWithOverride(message, 'source', nextSource)
  })
  return changed ? out : messages
}

function shouldSkipProvider(info, id, config, ownProviders) {
  if (!id || typeof id !== 'string') return true
  if (ownProviders.has(id)) return true
  if (SKIP_WRAPPER_ID_RE.test(id)) return true
  if (info && typeof info === 'object' && info.__kv?.role === 'wrapper') return true
  if (config.wrapOtherWrappers !== true && OTHER_WRAPPER_ID_RE.test(id)) return true
  if (Array.isArray(config.excludeProviders) && config.excludeProviders.includes(id)) return true
  if (Array.isArray(config.includeProviders) && config.includeProviders.length > 0 && !config.includeProviders.includes(id)) {
    return true
  }
  return false
}

function policyKey(policy) {
  return policy === undefined ? undefined : JSON.stringify(policy)
}

export function registerAutoEffortProviders(ctx, config = {}, routerInstance = null) {
  const llm = ctx?.llm
  if (!llm || typeof llm.registerAdapter !== 'function' || typeof llm.stream !== 'function') {
    return () => {}
  }

  const configDir = config.configDir || path.join(os.homedir(), '.dsh')
  const router =
    routerInstance ||
    createAdaptiveRouter(configDir, {
      models: ['*'],
      ...(config.router || {}),
    })

  let active = true
  let retryTimer
  let retryStep = 0
  const RETRY_DELAYS_MS = [5_000, 30_000, 120_000]

  const ownProviders = new Set()
  const registrations = new Map() // upstreamId -> { providerId, registration, state }
  const probing = new Set()

  const deactivate = () => {
    active = false
    clearTimeout(retryTimer)
    retryTimer = undefined
    for (const [, current] of registrations) {
      try {
        if (typeof current.registration === 'function') current.registration()
      } catch {
        // ignore teardown errors
      }
    }
    registrations.clear()
    ownProviders.clear()
    probing.clear()
  }

  const activationCanCommit = () => {
    if (!active) return false
    if (typeof ctx.effect !== 'function') return true
    try {
      const release = ctx.effect(() => {})
      if (typeof release === 'function') release()
      return active
    } catch (error) {
      const inactive =
        error?.code === 'INACTIVE_EFFECT' || /cannot create effect on inactive context/i.test(String(error?.message ?? error))
      if (!inactive) throw error
      deactivate()
      return false
    }
  }

  const isRouted = (providerId) => {
    if (typeof llm.listProviders !== 'function') return false
    try {
      return llm.listProviders().some((info) => (typeof info === 'string' ? info : info?.id) === providerId)
    } catch {
      return false
    }
  }

  const dropWrapper = (upstream, current) => {
    registrations.delete(upstream)
    ownProviders.delete(current.providerId)
    try {
      if (typeof current.registration === 'function') current.registration()
    } catch (error) {
      console.error(`[kv-aware-effort-router] failed to unregister ${current.providerId}: ${error}`)
    }
  }

  const registerWrapper = (upstream, providerId, displayName) => {
    if (!activationCanCommit()) return false
    if (registrations.has(upstream)) return true

    const state = { displayName, retryPolicyKey: undefined }
    const adapter = {
      providerInfo(provider) {
        return {
          id: provider,
          name: state.displayName,
          __kv: { role: 'wrapper', target: upstream },
        }
      },
      providerRetryPolicy() {
        if (typeof llm.providerRetryPolicy !== 'function') return undefined
        const policy = llm.providerRetryPolicy(upstream)
        state.retryPolicyKey = policyKey(policy)
        return policy
      },
      async listModels(_provider, signal) {
        const listed = await llm.listModels(upstream, signal)
        if (!Array.isArray(listed) || listed.length === 0) return []
        const resolved = await Promise.allSettled(
          listed.map((m) => llm.resolveModelInfo(upstream, m.id, signal)),
        )
        const out = []
        for (let i = 0; i < listed.length; i++) {
          const outcome = resolved[i]
          if (outcome.status !== 'fulfilled') continue
          const info = outcome.value
          if (!hasRoutableEfforts(info)) continue
          out.push({
            ...withAutoEffortModelInfo(info, providerId),
            name: `${info.name ?? listed[i].name ?? listed[i].id} (Auto)`,
          })
        }
        return out
      },
      async resolveModel(_provider, model, signal) {
        const info = await llm.resolveModelInfo(upstream, model, signal)
        if (!hasRoutableEfforts(info)) {
          throw new Error(
            `Model "${model}" on provider "${upstream}" has fewer than 2 reasoning effort levels and cannot use Auto Effort.`,
          )
        }
        return { ...withAutoEffortModelInfo(info, providerId), id: model }
      },
      async prepareCall(provider, model, signal) {
        return {
          model: await this.resolveModel(provider, model, signal),
          stream: (options) => this.stream(options),
        }
      },
      imageRequestPricing(_provider, model) {
        if (typeof llm.imageRequestPricing === 'function') {
          try {
            return llm.imageRequestPricing(upstream, model)
          } catch {
            return undefined
          }
        }
        return undefined
      },
      imageRequestTarget(_provider, model, image) {
        if (typeof llm.imageRequestTarget === 'function') {
          return llm.imageRequestTarget(upstream, model, image)
        }
        return undefined
      },
      stream(options) {
        return (async function* () {
          const messages = restoreUpstreamSource(options.messages, providerId, upstream)
          const requestedEffort = options.reasoningEffort

          // ZERO-CONFLICT MANUAL PASSTHROUGH:
          // If the user explicitly picked any concrete effort level in the UI (not 'auto'),
          // forward verbatim to upstream without invoking the adaptive router!
          if (requestedEffort !== undefined && requestedEffort !== 'auto') {
            yield* llm.stream({
              ...options,
              provider: upstream,
              messages,
              via: providerId,
            })
            return
          }

          // AUTO MODE: resolve upstream model's exact declared efforts and route safely
          const upstreamInfo = await llm.resolveModelInfo(upstream, options.model, options.signal)
          const supportedEfforts = upstreamInfo?.reasoning?.efforts || []
          const decision = router.route(
            {
              model: options.model,
              messages,
              tools: options.tools,
              max_tokens: options.maxTokens,
              reasoning_effort: 'auto',
            },
            {
              provider: upstream,
              forceAuto: true,
              supportedEfforts,
            },
          )

          let targetEffort = decision.effort
          if (!targetEffort || targetEffort === 'auto') {
            const fallback = mapLogicalEffortToSupported('low', supportedEfforts)
            targetEffort = fallback.effortId ?? upstreamInfo?.reasoning?.defaultEffort
          }

          yield* llm.stream({
            ...options,
            provider: upstream,
            messages,
            reasoningEffort: targetEffort,
            via: providerId,
          })
        })()
      },
    }

    // Non-enumerable symbol marker to guarantee cross-plugin double-wrap immunity
    Object.defineProperty(adapter, KV_WRAPPED_SYMBOL, {
      value: upstream,
      enumerable: false,
      configurable: false,
      writable: false,
    })

    try {
      const registration = llm.registerAdapter([providerId], adapter)
      registrations.set(upstream, { providerId, registration, state, adapter })
      ownProviders.add(providerId)
      return true
    } catch (error) {
      const duplicate =
        error?.code === 'DUPLICATE_ADAPTER' || /\balready registered\b|\bduplicate (adapter|provider)\b/i.test(String(error))
      if (duplicate) return true
      console.error(`[kv-aware-effort-router] registerAdapter skipped for ${providerId}: ${error}`)
      return false
    }
  }

  const refreshWrapper = (upstream, displayName) => {
    const current = registrations.get(upstream)
    if (!current || typeof current.registration?.replace !== 'function') return
    let nextPolicyKey
    try {
      nextPolicyKey = typeof llm.providerRetryPolicy === 'function' ? policyKey(llm.providerRetryPolicy(upstream)) : undefined
    } catch {
      dropWrapper(upstream, current)
      return
    }
    if (current.state.displayName === displayName && current.state.retryPolicyKey === nextPolicyKey) return
    const prevName = current.state.displayName
    current.state.displayName = displayName
    try {
      current.registration.replace([current.providerId])
    } catch {
      current.state.displayName = prevName
      if (!isRouted(current.providerId)) dropWrapper(upstream, current)
    }
  }

  const probeUpstreamHasRoutableModel = async (upstream) => {
    const models = await llm.listModels(upstream)
    if (!Array.isArray(models) || models.length === 0) return { ok: true, hasAny: false }
    const resolved = await Promise.allSettled(models.map((m) => llm.resolveModelInfo(upstream, m.id)))
    for (const r of resolved) {
      if (r.status === 'fulfilled' && hasRoutableEfforts(r.value)) {
        return { ok: true, hasAny: true }
      }
    }
    return { ok: true, hasAny: false }
  }

  let sweepChain = Promise.resolve()
  const scheduleRetry = () => {
    if (!active || retryTimer !== undefined || retryStep >= RETRY_DELAYS_MS.length) return
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      retryStep += 1
      void sweep()
    }, RETRY_DELAYS_MS[retryStep])
    retryTimer.unref?.()
  }

  const sweepBody = async () => {
    if (!activationCanCommit()) return false
    if (typeof llm.listProviders !== 'function') return false

    const providers = llm.listProviders()
    if (!active || !Array.isArray(providers)) return false

    const idOf = (info) => (typeof info === 'string' ? info : info?.id)
    const availableIds = new Set(providers.map(idOf).filter(Boolean))
    let unresolved = false

    // 1. Diff-unregister wrappers whose upstream vanished
    for (const [upstream, current] of [...registrations.entries()]) {
      if (!active) return false
      if (!availableIds.has(upstream)) {
        dropWrapper(upstream, current)
      }
    }

    // 2. Discover & reconcile active upstreams
    for (const info of providers) {
      if (!active) return false
      const id = idOf(info)
      if (shouldSkipProvider(info, id, config, ownProviders)) continue
      if (probing.has(id)) continue

      // Check existing adapter object symbol if runtime exposes adapters map
      const existingAdapter = llm.adapters?.get?.(id)?.adapter
      if (existingAdapter && existingAdapter[KV_WRAPPED_SYMBOL]) continue

      const baseName = (typeof info === 'string' ? undefined : info?.name) ?? id
      const wrapperName = `${baseName} (Auto Effort)`
      const wrapperId = `${id}${WRAPPER_SUFFIX}`

      probing.add(id)
      let probe
      try {
        probe = await probeUpstreamHasRoutableModel(id)
      } catch {
        probing.delete(id)
        unresolved = true
        continue
      }
      probing.delete(id)

      if (!activationCanCommit()) return false

      if (!probe.hasAny) {
        // Upstream dropped below 2 efforts: actively unregister stale wrapper
        const current = registrations.get(id)
        if (current) dropWrapper(id, current)
        continue
      }

      if (registrations.has(id)) {
        refreshWrapper(id, wrapperName)
      } else {
        registerWrapper(id, wrapperId, wrapperName)
      }
    }

    return unresolved
  }

  const sweep = () => {
    sweepChain = sweepChain.then(async () => {
      if (!active) return
      try {
        const unresolved = await sweepBody()
        if (unresolved) scheduleRetry()
      } catch (error) {
        if (active) {
          console.error(`[kv-aware-effort-router] discovery sweep error: ${error}`)
          scheduleRetry()
        }
      }
    })
    return sweepChain
  }

  const onAdaptersUpdated = () => {
    retryStep = 0
    void sweep()
  }

  void sweep()
  if (typeof ctx.on === 'function') {
    ctx.on('llm/adapters-updated', onAdaptersUpdated)
    ctx.on('llm/models-updated', onAdaptersUpdated)
  }

  return Object.assign(deactivate, {
    sweep,
    router,
    registrations,
  })
}

export function apply(ctx, config = {}) {
  if (config.enabled === false) return
  if (typeof ctx.inject === 'function') {
    ctx.inject(['llm'], (scope) => registerAutoEffortProviders(scope, config))
  } else {
    return registerAutoEffortProviders(ctx, config)
  }
}

// Backwards-compatible library re-exports for programmatic consumers
export { createAdaptiveRouter, estimateRequestTokens, classifyShortPrompt, stripAutoSuffix } from '../src/adaptive-effort.mjs'
export { mapLogicalEffortToSupported, extractSupportedEffortIds } from '../src/effort-map.mjs'
export { adaptHttpRequest, detectProtocol, parseGeminiRequestUrl } from '../src/provider-adapters.mjs'
export { runLiveKvProbe, analyzeProbeResult, extractNormalizedUsage } from '../src/kv-probe-core.mjs'

