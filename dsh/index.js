// dsh/index.js v3.0.1 — Native Zero-Dependency DeepSeek Harness (DSH) Cordis Plugin
// Automatically discovers configured DSH providers and mounts "<Provider> (Auto Effort)" wrapper groups
// with a native "Auto (KV-Aware)" reasoning effort option alongside all original manual effort levels.
//
// Guarantees:
// 1. Original upstream providers are NEVER modified.
// 2. Manual selection of any concrete effort level (off/low/medium/high/max) passes straight through untouched.
// 3. Auxiliary calls (`options.purpose` set, e.g. compaction/title) bypass routing cleanly (never forwarding literal 'auto').
// 4. Main-conversation `options.system`, `options.tools`, `options.toolHistory`, and `options.sessionId` are all passed into routing.
// 5. Outer `options.via` is preserved, `providerInfo()` returns pure `{ id, name }`, and discovery sweeps are debounced & incremental.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAdaptiveRouter } from '../src/adaptive-effort.mjs'
import { extractSupportedEffortIds, mapLogicalEffortToSupported } from '../src/effort-map.mjs'

export const name = 'kv-aware-effort-router'
export const inject = ['llm']

export const KV_WRAPPED_SYMBOL = Symbol.for('kv-router.wrapped')
const REGISTERED_WRAPPER_IDS = new Set()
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
 * Uses property descriptors so replayState, own symbols, non-enumerables, and #private class instances survive intact.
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

function shouldSkipProvider(id, config, ownProviders) {
  if (!id || typeof id !== 'string') return true
  if (ownProviders.has(id) || REGISTERED_WRAPPER_IDS.has(id)) return true
  if (SKIP_WRAPPER_ID_RE.test(id)) return true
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

  const configDir = config.configDir !== undefined ? config.configDir : path.join(os.homedir(), '.dsh')
  const logFile = configDir && config.auditLog !== false ? path.join(configDir, 'kv-router-dsh.log') : null
  const emitAudit = (entry) => {
    if (!logFile) return
    try {
      if (!fs.existsSync(configDir)) return
      fs.appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8')
    } catch {
      // Never impact live streaming on logging failure
    }
  }
  const router =
    routerInstance ||
    createAdaptiveRouter(configDir, {
      models: ['*'],
      ...(config.router || {}),
    })

  let active = true
  let retryTimer
  let debounceTimer
  let retryStep = 0
  let selfMutating = 0
  const RETRY_DELAYS_MS = [5_000, 30_000, 120_000]
  const debounceMs = typeof config.sweepDebounceMs === 'number' ? config.sweepDebounceMs : 150

  const ownProviders = new Set()
  const claimedElsewhere = new Set() // Y4: wrapperIds held by another registration (DUPLICATE_ADAPTER)
  const registrations = new Map() // upstreamId -> { providerId, registration, state, adapter }
  const probing = new Set()
  const probedCache = new Map() // upstreamId -> { hasAny: boolean }

  const deactivate = () => {
    active = false
    clearTimeout(retryTimer)
    clearTimeout(debounceTimer)
    retryTimer = undefined
    debounceTimer = undefined
    for (const [, current] of registrations) {
      REGISTERED_WRAPPER_IDS.delete(current.providerId)
      try {
        if (typeof current.registration === 'function') current.registration()
      } catch {
        // ignore teardown errors
      }
    }
    registrations.clear()
    ownProviders.clear()
    claimedElsewhere.clear()
    probing.clear()
    probedCache.clear()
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
    REGISTERED_WRAPPER_IDS.delete(current.providerId)
    probedCache.delete(upstream)
    selfMutating++
    try {
      if (typeof current.registration === 'function') current.registration()
    } catch (error) {
      console.error(`[kv-aware-effort-router] failed to unregister ${current.providerId}: ${error}`)
    } finally {
      selfMutating--
    }
  }

  const registerWrapper = (upstream, providerId, displayName) => {
    if (!activationCanCommit()) return false
    if (registrations.has(upstream)) return true
    if (claimedElsewhere.has(providerId)) {
      if (isRouted(providerId)) return false
      claimedElsewhere.delete(providerId)
    }

    const state = { displayName, retryPolicyKey: undefined }
    const adapter = {
      // Y2: Strictly match documented LlmProviderInfo { id, name } without undocumented extra fields
      providerInfo(provider) {
        return {
          id: provider,
          name: state.displayName,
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
        if (image && typeof image === 'object') {
          return { width: image.width, height: image.height, maxBytes: image.bytes }
        }
        return undefined
      },
      stream(options) {
        return (async function* () {
          const messages = restoreUpstreamSource(options.messages, providerId, upstream)
          const requestedEffort = options.reasoningEffort
          // Y1: Preserve outer wrapper's `via` if already set (prevents double-counting with modlens)
          const forwardedVia = options.via ?? providerId

          // R5: Auxiliary request (`options.purpose` non-empty, e.g. compaction/title) bypasses routing completely.
          // If reasoningEffort was 'auto', map cleanly to upstream defaultEffort so upstream never receives literal 'auto'.
          if (typeof options.purpose === 'string' && options.purpose.trim() !== '') {
            let passthroughEffort = requestedEffort
            if (passthroughEffort === 'auto') {
              try {
                const upstreamInfo = await llm.resolveModelInfo(upstream, options.model, options.signal)
                const fallbackDefault = upstreamInfo?.reasoning?.defaultEffort
                passthroughEffort = fallbackDefault && fallbackDefault !== 'auto' ? fallbackDefault : undefined
              } catch {
                passthroughEffort = undefined
              }
            }
            emitAudit({
              event: 'stream',
              mode: 'purpose_passthrough',
              provider: providerId,
              upstream,
              model: options.model,
              sessionId: options.sessionId || null,
              purpose: options.purpose,
              requestedEffort: requestedEffort ?? null,
              targetEffort: passthroughEffort ?? null,
              via: forwardedVia,
            })
            yield* llm.stream({
              ...options,
              provider: upstream,
              messages,
              reasoningEffort: passthroughEffort,
              via: forwardedVia,
            })
            return
          }

          // ZERO-CONFLICT MANUAL PASSTHROUGH:
          // If user picked any concrete effort level in UI (not 'auto'), forward verbatim without invoking router.
          if (requestedEffort !== undefined && requestedEffort !== 'auto') {
            emitAudit({
              event: 'stream',
              mode: 'manual_passthrough',
              provider: providerId,
              upstream,
              model: options.model,
              sessionId: options.sessionId || null,
              requestedEffort,
              targetEffort: requestedEffort,
              via: forwardedVia,
            })
            yield* llm.stream({
              ...options,
              provider: upstream,
              messages,
              via: forwardedVia,
            })
            return
          }

          // AUTO MODE (main conversation): pass options.system, options.tools, options.toolHistory, and options.sessionId!
          const upstreamInfo = await llm.resolveModelInfo(upstream, options.model, options.signal)
          const supportedEfforts = upstreamInfo?.reasoning?.efforts || []
          const routingMessages =
            typeof options.system === 'string' && options.system.length > 0
              ? [{ role: 'system', content: options.system }, ...messages]
              : messages

          const decision = router.route(
            {
              model: options.model,
              messages: routingMessages,
              tools: options.tools,
              toolHistory: options.toolHistory,
              max_tokens: options.maxTokens,
              reasoning_effort: 'auto',
            },
            {
              provider: upstream,
              forceAuto: true,
              sessionId: typeof options.sessionId === 'string' ? options.sessionId : undefined,
              supportedEfforts,
            },
          )

          let targetEffort = decision.effort
          if (!targetEffort || targetEffort === 'auto') {
            const fallback = mapLogicalEffortToSupported('low', supportedEfforts)
            targetEffort = fallback.effortId ?? upstreamInfo?.reasoning?.defaultEffort
          }

          emitAudit({
            event: 'stream',
            mode: 'auto_routed',
            provider: providerId,
            upstream,
            model: options.model,
            sessionId: options.sessionId || null,
            sessionKey: decision.sessionKey,
            requestedEffort: requestedEffort ?? 'auto',
            logicalEffort: decision.logicalEffort,
            targetEffort,
            reason: decision.reason,
            estTokens: decision.estTokens,
            msgs: decision.msgs,
            via: forwardedVia,
          })

          yield* llm.stream({
            ...options,
            provider: upstream,
            messages,
            reasoningEffort: targetEffort,
            via: forwardedVia,
          })
        })()
      },
    }

    Object.defineProperty(adapter, KV_WRAPPED_SYMBOL, {
      value: upstream,
      enumerable: false,
      configurable: false,
      writable: false,
    })

    selfMutating++
    try {
      const registration = llm.registerAdapter([providerId], adapter)
      registrations.set(upstream, { providerId, registration, state, adapter })
      ownProviders.add(providerId)
      REGISTERED_WRAPPER_IDS.add(providerId)
      emitAudit({ event: 'register', provider: providerId, upstream, displayName })
      return true
    } catch (error) {
      const duplicate =
        error?.code === 'DUPLICATE_ADAPTER' || /\balready registered\b|\bduplicate (adapter|provider)\b/i.test(String(error))
      if (duplicate) {
        // Y4: Explicitly record duplicate ownership instead of pretending we hold the registration
        claimedElsewhere.add(providerId)
        console.error(`[kv-aware-effort-router] ${providerId} already registered by another holder; tracking as claimedElsewhere`)
        return false
      }
      console.error(`[kv-aware-effort-router] registerAdapter skipped for ${providerId}: ${error}`)
      return false
    } finally {
      selfMutating--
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
    selfMutating++
    try {
      current.registration.replace([current.providerId])
    } catch {
      current.state.displayName = prevName
      if (!isRouted(current.providerId)) dropWrapper(upstream, current)
    } finally {
      selfMutating--
    }
  }

  const probeUpstreamHasRoutableModel = async (upstream) => {
    const models = await llm.listModels(upstream)
    if (!Array.isArray(models) || models.length === 0) return { ok: false, hasAny: false, empty: true }
    // Short-circuit on first routable model (Y3)
    for (const m of models) {
      try {
        const info = await llm.resolveModelInfo(upstream, m.id)
        if (hasRoutableEfforts(info)) {
          return { ok: true, hasAny: true }
        }
      } catch {
        // skip unresolvable model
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
      void sweep({ forceRefresh: true })
    }, RETRY_DELAYS_MS[retryStep])
    retryTimer.unref?.()
  }

  const sweepBody = async ({ targetProvider = null, forceRefresh = false } = {}) => {
    if (!activationCanCommit()) return false
    if (typeof llm.listProviders !== 'function') return false

    const providers = llm.listProviders()
    if (!active || !Array.isArray(providers)) return false

    const idOf = (info) => (typeof info === 'string' ? info : info?.id)
    const availableIds = new Set(providers.map(idOf).filter(Boolean))
    let unresolved = false

    // Release claimedElsewhere entries whose external holder vanished
    for (const pid of [...claimedElsewhere]) {
      if (!availableIds.has(pid)) claimedElsewhere.delete(pid)
    }

    // 1. Diff-unregister wrappers whose upstream vanished
    for (const [upstream, current] of [...registrations.entries()]) {
      if (!active) return false
      if (!availableIds.has(upstream)) {
        dropWrapper(upstream, current)
      }
    }

    // 2. Discover & reconcile target or active upstreams (Y3: incremental!)
    for (const info of providers) {
      if (!active) return false
      const id = idOf(info)
      if (targetProvider && id !== targetProvider) continue
      if (shouldSkipProvider(id, config, ownProviders)) continue
      if (probing.has(id)) continue

      const baseName = (typeof info === 'string' ? undefined : info?.name) ?? id
      const wrapperName = `${baseName} (Auto Effort)`
      const wrapperId = `${id}${WRAPPER_SUFFIX}`

      // Skip re-probing already-evaluated providers on unrelated adapters-updated events unless forced/targeted
      const needsProbe = forceRefresh || Boolean(targetProvider) || !probedCache.has(id)
      let probe = probedCache.get(id)

      if (needsProbe) {
        probing.add(id)
        try {
          probe = await probeUpstreamHasRoutableModel(id)
          if (probe.ok) {
            probedCache.set(id, probe)
          } else {
            // Provider returned 0 models (still initializing) -> do NOT cache negative result; retry on backoff
            probedCache.delete(id)
            unresolved = true
            probing.delete(id)
            continue
          }
        } catch (err) {
          probing.delete(id)
          unresolved = true
          emitAudit({ event: 'probe_error', provider: id, error: String(err?.message || err) })
          continue
        }
        probing.delete(id)
      }

      if (!activationCanCommit()) return false

      if (!probe?.hasAny) {
        const current = registrations.get(id)
        if (current) dropWrapper(id, current)
        emitAudit({ event: 'skip_no_routable_efforts', provider: id })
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

  const sweep = (opts = {}) => {
    sweepChain = sweepChain.then(async () => {
      if (!active) return
      try {
        const unresolved = await sweepBody(opts)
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

  const scheduleSweep = (opts = {}) => {
    if (!active || selfMutating > 0) return
    if (debounceMs <= 0) {
      return sweep(opts)
    }
    clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      void sweep(opts)
    }, debounceMs)
    debounceTimer.unref?.()
  }

  const onAdaptersUpdated = () => {
    if (selfMutating > 0) return
    retryStep = 0
    // Invalidate negative cache entries on topology updates so late-loading providers (e.g. llm-pi-ai) get picked up
    for (const [k, v] of [...probedCache.entries()]) {
      if (!v?.hasAny) probedCache.delete(k)
    }
    return scheduleSweep({})
  }

  const onModelsUpdated = (providerId) => {
    if (selfMutating > 0) return
    retryStep = 0
    if (typeof providerId === 'string' && providerId) {
      probedCache.delete(providerId)
      return scheduleSweep({ targetProvider: providerId, forceRefresh: true })
    }
    probedCache.clear()
    return scheduleSweep({ forceRefresh: true })
  }

  void sweep({ forceRefresh: true })
  if (typeof ctx.on === 'function') {
    ctx.on('llm/adapters-updated', onAdaptersUpdated)
    ctx.on('llm/models-updated', onModelsUpdated)
    ctx.on('settings/document-updated', onAdaptersUpdated)
    ctx.on('credentials/record-updated', onAdaptersUpdated)
    ctx.on('credentials/reference-updated', onAdaptersUpdated)
    ctx.on('dispose', deactivate)
  }

  return Object.assign(deactivate, {
    sweep: (opts) => sweep({ forceRefresh: true, ...(opts || {}) }),
    router,
    registrations,
    claimedElsewhere,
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
