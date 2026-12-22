// dsh/index.js v3.2.0 — Native Zero-Dependency DeepSeek Harness (DSH) Cordis Plugin
//
// In-Place Mode (DEFAULT, mode: 'inplace'):
//   Reads DSH's internal `llm.adapters` Map and wraps each eligible provider adapter's
//   `resolveModel`, `prepareCall`, and `stream` methods in memory to inject `Auto`
//   directly into existing models' reasoning-effort dropdowns — ZERO duplicate provider groups,
//   ZERO `@liustack/modlens` group duplication, and 100% native `replayState` preservation.
//   Does NOT hook `llm.registerAdapter`, and NEVER modifies external bridge scripts on disk
//   (such as `WorkBuddyBridge/server.mjs`, credentials, or budget/TPD scripts).
//   If a future DSH version no longer exposes `llm.adapters` as a Map, logs a warning and stays
//   inactive (never silently spawns duplicate groups unless `mode: 'sibling'` is explicitly configured).
//
// v3.2.0 highlights:
// - Clean `Auto` label (no `(KV-Aware)` suffix; customizable via `config.autoLabel`).
// - Cross-model stale `'auto'` crash guard on 0/1-effort models in `prepareCall`.
// - Zero-copy streaming usage side-channel telemetry (`router.recordOutcome(...)`, inplace + sibling).
// - Loopback-socket + DSH connection-auth fenced `/dsh-auto-thinking/api` route for `dsh/client.js`.
// - Composer quick pill + popover + customizable native keyboard shortcuts (no `/thinking` slash command).
//
// Optional Sibling Mode (explicit opt-in via `mode: 'sibling'`):
//   Mounts separate `<Provider> (Auto Effort)` wrapper groups via `llm.registerAdapter`.
//
// Guarantees in BOTH modes:
// 1. Default `defaultToAuto: false` preserves every model's original `defaultEffort` (`Default` stays intact).
// 2. Manual selection (`Default` / `Off` / `Low` / `Medium` / `High` / `Max`) passes the exact `options`
//    object verbatim without calling the adaptive router.
// 3. Auxiliary calls (`options.purpose` set, e.g. session-title/compaction) bypass routing cleanly
//    and never forward literal `'auto'` upstream.
// 4. Main-conversation `options.system`, `options.tools`, `options.toolHistory`, and `options.sessionId`
//    are all observed by the KV-aware router.
// 5. Audit logging is OFF by default (`auditLog: true` or `KV_ROUTER_AUDIT_LOG=1` opt-in, with 5MB rotation).
// 6. Clean, reversible teardown on plugin disable/unload restores every decorated adapter safely.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAdaptiveRouter, PRESETS } from '../src/adaptive-effort.mjs'
import { extractSupportedEffortIds, mapLogicalEffortToSupported } from '../src/effort-map.mjs'

export const name = 'dsh-auto-thinking'
export const inject = ['llm']

const PLUGIN_VERSION = '3.2.0'
const API_ROUTE_PATH = '/dsh-auto-thinking/api'
const API_MAX_BODY_BYTES = 16 * 1024
const LOOPBACK_REFUSAL = 'request refused: this route answers same-origin loopback only'
const VALID_PRESETS = new Set(Object.keys(PRESETS))

export const KV_WRAPPED_SYMBOL = Symbol.for('kv-router.wrapped')
export const KV_INPLACE_SYMBOL = Symbol.for('kv-router.inplace-decorated')
const KV_ROUTED_SYMBOL = Symbol.for('kv-router.routed-options')
const ORIG_REASONING_META = new WeakMap()

const REGISTERED_WRAPPER_IDS = new Set()
const WRAPPER_SUFFIX = '-auto'
const DEFAULT_AUTO_LABEL = 'Auto'
const AUTO_EFFORT_OPTION = Object.freeze({
  id: 'auto',
  name: DEFAULT_AUTO_LABEL,
  description: 'KV-cache-aware adaptive reasoning effort (choose any other level for manual passthrough)',
})

function resolveAutoEffortOption(autoLabel) {
  const clean = typeof autoLabel === 'string' && autoLabel.trim() !== '' ? autoLabel.trim() : DEFAULT_AUTO_LABEL
  if (clean === DEFAULT_AUTO_LABEL) return AUTO_EFFORT_OPTION
  return Object.freeze({
    id: 'auto',
    name: clean,
    description: AUTO_EFFORT_OPTION.description,
  })
}

const SKIP_WRAPPER_ID_RE = /(?:-(?:auto|kvauto)$|^kv-auto-)/i
const OTHER_WRAPPER_ID_RE = /(?:^modlens-|-modlens$|^deepseek-modlens$)/i

/**
 * Check whether an upstream model declares >= 2 distinct non-'auto' reasoning efforts.
 */
export function hasRoutableEfforts(info) {
  return extractSupportedEffortIds(info?.reasoning?.efforts).length >= 2
}

function filterConcreteEfforts(efforts) {
  if (!Array.isArray(efforts)) return []
  return efforts.filter((e) => {
    if (!e) return false
    const id = typeof e === 'string' ? e : e.id
    return typeof id === 'string' && id.trim() !== '' && id.trim().toLowerCase() !== 'auto'
  })
}

function extractAdapterFromEntry(reg) {
  if (!reg || typeof reg !== 'object') return null
  return 'adapter' in reg ? reg.adapter : reg
}

/**
 * Build ModelInfo with `Auto` (or custom `autoLabel`) prepended & deduplicated,
 * leaving the original `efforts` array completely unmutated.
 */
export function withAutoEffortModelInfo(upstreamInfo, providerId, { defaultToAuto = false, autoLabel } = {}) {
  const origEfforts = Array.isArray(upstreamInfo?.reasoning?.efforts) ? upstreamInfo.reasoning.efforts : []
  const concreteEfforts = filterConcreteEfforts(origEfforts)
  const hasAutoAlready = origEfforts.some((e) => e && String(typeof e === 'string' ? e : e.id || '').toLowerCase() === 'auto')
  const autoOpt = resolveAutoEffortOption(autoLabel)
  const efforts = hasAutoAlready
    ? origEfforts.map((e) => (typeof e === 'string' ? { id: e, name: e } : { ...e }))
    : [autoOpt, ...origEfforts.map((e) => (typeof e === 'string' ? { id: e, name: e } : { ...e }))]
  const enhanced = {
    ...upstreamInfo,
    provider: providerId ?? upstreamInfo.provider,
    reasoning: {
      ...upstreamInfo.reasoning,
      efforts,
      ...(defaultToAuto ? { defaultEffort: 'auto' } : {}),
    },
  }
  if (ORIG_REASONING_META.has(upstreamInfo)) {
    ORIG_REASONING_META.set(enhanced, ORIG_REASONING_META.get(upstreamInfo))
  } else {
    const rawDef = upstreamInfo?.reasoning?.defaultEffort
    ORIG_REASONING_META.set(enhanced, {
      origEfforts: concreteEfforts.map((e) => (typeof e === 'string' ? { id: e, name: e } : { ...e })),
      origDefault: rawDef && String(rawDef).toLowerCase() !== 'auto' ? rawDef : undefined,
    })
  }
  return enhanced
}

/**
 * Shallow-only upstream source restoration (used by sibling mode).
 * Preserves own property descriptors, own symbols, and non-enumerable properties on plain message/source objects,
 * while keeping nested `replayState` references (including class instances with `#private` fields) untouched by reference.
 * Note: `Object.create` does not copy `#private` slots on the target object itself — only call on plain message/source wrappers.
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

const DEFAULT_MAX_AUDIT_LOG_BYTES = 5 * 1024 * 1024

function isAutoEffort(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === 'auto'
}

function createAuditEmitter(config) {
  const configDir = config.configDir !== undefined ? config.configDir : path.join(os.homedir(), '.dsh')
  const envEnabled = process.env.KV_ROUTER_AUDIT_LOG === '1' || process.env.KV_ROUTER_AUDIT_LOG === 'true'
  let runtimeOverride = null
  let routerRef = null
  const isEnabled = () => {
    if (typeof runtimeOverride === 'boolean') return runtimeOverride
    if (config.auditLog === true) return true
    if (config.auditLog === false) return false
    if (envEnabled) return true
    if (routerRef && typeof routerRef.getConfig === 'function') {
      try {
        return routerRef.getConfig().auditLog === true
      } catch {
        return false
      }
    }
    return false
  }
  const logFile = configDir ? path.join(configDir, 'kv-router-dsh.log') : null
  const maxLogBytes =
    typeof config.maxLogBytes === 'number' && config.maxLogBytes > 0 ? config.maxLogBytes : DEFAULT_MAX_AUDIT_LOG_BYTES

  const emitAudit = (entry) => {
    if (!logFile || !isEnabled()) return
    try {
      if (!fs.existsSync(configDir)) return
      try {
        const st = fs.statSync(logFile)
        if (st.size >= maxLogBytes) {
          const rotated = `${logFile}.1`
          try {
            if (fs.existsSync(rotated)) fs.unlinkSync(rotated)
          } catch {
            // ignore unlink errors
          }
          fs.renameSync(logFile, rotated)
        }
      } catch {
        // logFile does not exist yet
      }
      fs.appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8')
    } catch {
      // Never impact live streaming on logging failure
    }
  }
  return {
    configDir,
    emitAudit,
    isEnabled,
    setOverride: (val) => {
      runtimeOverride = typeof val === 'boolean' ? val : null
    },
    setRouter: (r) => {
      routerRef = r
    },
  }
}

function extractUsageFromChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return null
  const candidate =
    chunk.usage || chunk.usageMetadata || chunk.response?.usage || (chunk.type === 'usage' ? chunk : null)
  if (!candidate || typeof candidate !== 'object') return null
  const hasTokenCount =
    typeof candidate.prompt_tokens === 'number' ||
    typeof candidate.input_tokens === 'number' ||
    typeof candidate.inputTokens === 'number' ||
    typeof candidate.promptTokens === 'number' ||
    typeof candidate.promptTokenCount === 'number' ||
    typeof candidate.input === 'number' ||
    typeof candidate.cacheReadTokens === 'number' ||
    typeof candidate.cacheWriteTokens === 'number'
  return hasTokenCount ? candidate : null
}

function wrapStreamWithUsageTelemetry(rawStream, meta, router) {
  if (!rawStream || typeof rawStream[Symbol.asyncIterator] !== 'function') {
    return rawStream
  }
  return (async function* () {
    let lastUsage = null
    for await (const chunk of rawStream) {
      const usage = extractUsageFromChunk(chunk)
      if (usage) lastUsage = usage
      yield chunk
    }
    if (lastUsage && typeof router?.recordOutcome === 'function') {
      try {
        router.recordOutcome({
          provider: meta.provider,
          model: meta.model,
          sessionKey: meta.sessionKey,
          effort: meta.effort,
          prevEffort: meta.prevEffort,
          estTokens: meta.estTokens,
          usage: lastUsage,
        })
      } catch {
        // Telemetry must never break stream completion
      }
    }
  })()
}

function resolveConfigDir(config = {}) {
  return config.configDir !== undefined ? config.configDir : path.join(os.homedir(), '.dsh')
}

function updateAdaptiveConfigFile(configDir, patch, router = null) {
  if (!configDir) {
    throw new Error('configDir is unavailable')
  }
  const cfgPath = path.join(configDir, 'adaptive-effort.json')
  let existing = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed
  } catch {
    existing = {}
  }
  const next = { ...existing, ...patch }
  fs.mkdirSync(configDir, { recursive: true })
  const tmpPath = `${cfgPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8')
  fs.renameSync(tmpPath, cfgPath)
  if (router && typeof router.reloadConfig === 'function') {
    router.reloadConfig()
  } else if (router && typeof router.getConfig === 'function') {
    router.getConfig()
  }
  return { cfgPath, config: next }
}

const LOOPBACK_IPV4_RE = /^127\.(?:\d{1,3}\.){2}\d{1,3}$/

function isLoopbackRemoteAddress(addr) {
  if (typeof addr !== 'string' || addr === '') return false
  if (addr === '::1') return true
  const candidate = addr.startsWith('::ffff:') ? addr.slice(7) : addr
  if (!LOOPBACK_IPV4_RE.test(candidate)) return false
  return candidate.split('.').every((part) => Number(part) <= 255)
}

function isLoopbackHost(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return (
    parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  )
}

export function isTrustedLoopbackRequest(req) {
  if (!isLoopbackRemoteAddress(req?.socket?.remoteAddress)) return false
  const host = req?.headers?.host
  if (typeof host !== 'string' || host === '') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (!isLoopbackHost(hostUrl.hostname)) return false
  if (req?.headers?.['sec-fetch-site'] === 'cross-site') return false
  const origin = req?.headers?.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

function getEnhancedProviders(handle) {
  const out = new Set()
  if (!handle) return []
  if (handle.decoratedAdapters instanceof Map) {
    for (const [, entry] of handle.decoratedAdapters.entries()) {
      for (const pid of entry?.providers || []) out.add(pid)
    }
  } else if (handle.registrations instanceof Map) {
    for (const [upstream] of handle.registrations.entries()) out.add(upstream)
  }
  return [...out]
}

function buildApiPayload(runtimeState, extra = null) {
  const cfg = runtimeState.router.getConfig()
  const snap = runtimeState.router.snapshot()
  const rawLabel = runtimeState.config?.autoLabel
  return {
    ok: true,
    version: PLUGIN_VERSION,
    mode: runtimeState.handle?.mode || 'inactive',
    providers: getEnhancedProviders(runtimeState.handle),
    config: {
      preset: cfg.preset || 'balanced',
      lockAfterFirstTurn: cfg.lockAfterFirstTurn !== false,
      auditLog: runtimeState.auditEmitter.isEnabled(),
      autoLabel: typeof rawLabel === 'string' && rawLabel.trim() !== '' ? rawLabel.trim() : DEFAULT_AUTO_LABEL,
      defaultToAuto: runtimeState.config?.defaultToAuto === true,
    },
    snapshot: snap,
    ...(extra || {}),
  }
}

function registerStatusApiRoute(scope, runtimeState) {
  const webServer = scope?.webServer
  if (!webServer || typeof webServer.register !== 'function') return () => {}
  const off = webServer.register({
    name: 'dsh-auto-thinking-api',
    kind: 'exact',
    path: API_ROUTE_PATH,
    handler: async (req, res) => {
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(body))
      }
      const connection =
        (typeof scope?.get === 'function' ? scope.get('connection') : undefined) ??
        (typeof runtimeState.ctx?.get === 'function' ? runtimeState.ctx.get('connection') : undefined)
      if (typeof connection?.requestRejection === 'function') {
        const rejection = connection.requestRejection(req)
        if (rejection !== undefined) {
          send(rejection, {
            error: rejection === 401 ? 'request refused: authentication required' : LOOPBACK_REFUSAL,
          })
          return
        }
      }
      if (!isTrustedLoopbackRequest(req)) {
        send(403, { error: LOOPBACK_REFUSAL })
        return
      }
      if (req.method === 'GET') {
        send(200, buildApiPayload(runtimeState))
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end()
        return
      }
      try {
        const chunks = []
        let total = 0
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          total += buf.length
          if (total > API_MAX_BODY_BYTES) {
            send(413, { error: 'payload too large (max 16KB)' })
            if (typeof req.destroy === 'function') req.destroy()
            return
          }
          chunks.push(buf)
        }
        const rawText = Buffer.concat(chunks).toString('utf8')
        const body = rawText ? JSON.parse(rawText) : {}
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          send(400, { error: 'request body must be a JSON object' })
          return
        }

        const patch = {}
        if (Object.hasOwn(body, 'preset')) {
          const p = typeof body.preset === 'string' ? body.preset.trim().toLowerCase() : ''
          if (!VALID_PRESETS.has(p)) {
            send(400, { error: 'invalid preset; expected fast, balanced, or deep' })
            return
          }
          patch.preset = p
        }
        if (Object.hasOwn(body, 'lockAfterFirstTurn')) {
          if (typeof body.lockAfterFirstTurn !== 'boolean') {
            send(400, { error: 'lockAfterFirstTurn must be a boolean' })
            return
          }
          patch.lockAfterFirstTurn = body.lockAfterFirstTurn
        }
        if (Object.hasOwn(body, 'auditLog')) {
          if (typeof body.auditLog !== 'boolean') {
            send(400, { error: 'auditLog must be a boolean' })
            return
          }
          patch.auditLog = body.auditLog
        }

        let cleared = false
        if (body.action === 'clearSessions') {
          runtimeState.router.clearSessions()
          cleared = true
        }

        if (Object.keys(patch).length > 0) {
          if (Object.hasOwn(patch, 'auditLog')) {
            runtimeState.auditEmitter.setOverride(patch.auditLog)
          }
          updateAdaptiveConfigFile(runtimeState.configDir, patch, runtimeState.router)
        }

        send(200, buildApiPayload(runtimeState, { cleared, updated: Object.keys(patch) }))
      } catch (error) {
        send(400, { error: String(error?.message || error) })
      }
    },
  })
  return typeof off === 'function' ? off : () => {}
}

function isProviderEligibleInPlace(id, config) {
  if (!id || typeof id !== 'string') return false
  if (REGISTERED_WRAPPER_IDS.has(id)) return false
  if (config.wrapOtherWrappers !== true && OTHER_WRAPPER_ID_RE.test(id)) return false
  if (Array.isArray(config.excludeProviders) && config.excludeProviders.includes(id)) return false
  if (Array.isArray(config.includeProviders) && config.includeProviders.length > 0 && !config.includeProviders.includes(id)) {
    return false
  }
  return true
}

function shouldSkipSiblingProvider(id, config, ownProviders) {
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

function markRoutedOptions(opts) {
  const copy = { ...opts }
  Object.defineProperty(copy, KV_ROUTED_SYMBOL, {
    value: true,
    enumerable: false,
    configurable: true,
    writable: false,
  })
  return copy
}

/**
 * In-Place Decorator Mode (v3.2 DEFAULT):
 * Injects `Auto` directly into existing & future DSH provider adapters with ZERO duplicate groups.
 */
export function registerInPlaceAutoEffort(ctx, config = {}, routerInstance = null, internalOpts = null) {
  const llm = ctx?.llm
  if (!llm || !(llm.adapters instanceof Map)) {
    return Object.assign(() => {}, { sweep: async () => {}, router: routerInstance, decoratedAdapters: new Map(), mode: 'inactive' })
  }

  const auditEmitter = internalOpts?.auditEmitter || createAuditEmitter(config)
  const { configDir, emitAudit } = auditEmitter
  const router =
    routerInstance ||
    createAdaptiveRouter(configDir, {
      models: ['*'],
      ...(config.router || {}),
    })

  const defaultToAuto = config.defaultToAuto === true
  const autoLabel = config.autoLabel
  let active = true
  const DISPATCHED_OPTIONS = new WeakSet()
  const decoratedAdapters = new Map() // adapter -> { restore: () => void, providers: Set<string> }

  const invokeRawStream = (rawStreamFn, opts) => {
    if (opts && typeof opts === 'object') {
      DISPATCHED_OPTIONS.add(opts)
    }
    return rawStreamFn(opts)
  }

  const routeAndDispatch = (options, rawStreamFn, origEfforts, origDefault) => {
    if (!options || options[KV_ROUTED_SYMBOL]) {
      return rawStreamFn(options)
    }
    const provider = options.provider
    const requestedEffort = options.reasoningEffort

    // 1. Auxiliary request (`options.purpose` non-empty, e.g. session-title / compaction):
    //    Bypass routing completely; never forward literal 'auto' to upstream!
    if (typeof options.purpose === 'string' && options.purpose.trim() !== '') {
      let passthroughEffort = requestedEffort
      if (isAutoEffort(passthroughEffort)) {
        passthroughEffort = origDefault && !isAutoEffort(origDefault) ? origDefault : undefined
      }
      emitAudit({
        event: 'stream',
        mode: 'purpose_passthrough',
        inPlace: true,
        provider,
        model: options.model,
        sessionId: options.sessionId || null,
        purpose: options.purpose,
        requestedEffort: requestedEffort ?? null,
        targetEffort: passthroughEffort ?? null,
      })
      if (passthroughEffort === requestedEffort) {
        return invokeRawStream(rawStreamFn, markRoutedOptions(options))
      }
      const nextOpts = { ...options }
      if (passthroughEffort === undefined) delete nextOpts.reasoningEffort
      else nextOpts.reasoningEffort = passthroughEffort
      return invokeRawStream(rawStreamFn, markRoutedOptions(nextOpts))
    }

    // 2. Concrete manual effort (anything other than 'auto', including undefined/Provider Default):
    //    100% verbatim passthrough — exact same options object, zero clone, zero conflict!
    if (!isAutoEffort(requestedEffort)) {
      emitAudit({
        event: 'stream',
        mode: 'manual_passthrough',
        inPlace: true,
        provider,
        model: options.model,
        sessionId: options.sessionId || null,
        requestedEffort: requestedEffort ?? null,
        targetEffort: requestedEffort ?? null,
      })
      return invokeRawStream(rawStreamFn, options)
    }

    // 3. Auto mode: route with full system + tools + toolHistory + sessionId
    const messages = Array.isArray(options.messages) ? options.messages : []
    const routingMessages =
      typeof options.system === 'string' && options.system.length > 0
        ? [{ role: 'system', content: options.system }, ...messages]
        : messages

    const safeEfforts = filterConcreteEfforts(origEfforts)
    const safeDefault = origDefault && String(origDefault).toLowerCase() !== 'auto' ? origDefault : undefined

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
        provider,
        forceAuto: true,
        sessionId: typeof options.sessionId === 'string' ? options.sessionId : undefined,
        supportedEfforts: safeEfforts,
      },
    )

    let targetEffort = decision.effort
    if (!targetEffort || String(targetEffort).toLowerCase() === 'auto') {
      const fallback = mapLogicalEffortToSupported('low', safeEfforts)
      targetEffort = fallback.effortId ?? safeDefault
    }
    // Hard gate: NEVER forward literal 'auto' upstream (prevents HTTP 400 on bridges/APIs)
    if (typeof targetEffort === 'string' && targetEffort.toLowerCase() === 'auto') {
      targetEffort = undefined
    }

    emitAudit({
      event: 'stream',
      mode: 'auto_routed',
      inPlace: true,
      provider,
      model: options.model,
      sessionId: options.sessionId || null,
      sessionKey: decision.sessionKey,
      requestedEffort: 'auto',
      logicalEffort: decision.logicalEffort,
      targetEffort: targetEffort ?? null,
      reason: decision.reason,
      estTokens: decision.estTokens,
      msgs: decision.msgs,
    })

    const nextOpts = { ...options }
    if (targetEffort === undefined) delete nextOpts.reasoningEffort
    else nextOpts.reasoningEffort = targetEffort
    const rawStream = invokeRawStream(rawStreamFn, markRoutedOptions(nextOpts))
    return wrapStreamWithUsageTelemetry(
      rawStream,
      {
        provider,
        model: options.model,
        sessionKey: decision.sessionKey,
        effort: decision.logicalEffort || targetEffort,
        prevEffort: decision.prevEffort,
        estTokens: decision.estTokens,
      },
      router,
    )
  }

  const decorateAdapter = (adapter, providerIds = []) => {
    if (!active || !adapter || typeof adapter !== 'object') return false
    if (adapter[KV_WRAPPED_SYMBOL]) return false
    if (decoratedAdapters.has(adapter)) {
      const rec = decoratedAdapters.get(adapter)
      for (const pid of providerIds) {
        if (isProviderEligibleInPlace(pid, config)) rec.providers.add(pid)
      }
      return true
    }
    // F2: Prevent double-decoration across duplicate plugin instances / HMR reloads
    if (adapter[KV_INPLACE_SYMBOL]) return false

    const hadOwnResolve = Object.prototype.hasOwnProperty.call(adapter, 'resolveModel')
    const hadOwnPrepare = Object.prototype.hasOwnProperty.call(adapter, 'prepareCall')
    const hadOwnStream = Object.prototype.hasOwnProperty.call(adapter, 'stream')
    const origResolveModel = typeof adapter.resolveModel === 'function' ? adapter.resolveModel : null
    const origPrepareCall = typeof adapter.prepareCall === 'function' ? adapter.prepareCall : null
    const origStream = typeof adapter.stream === 'function' ? adapter.stream : null

    if (!origResolveModel && !origPrepareCall) return false

    let wrappedResolveModel = null
    let wrappedPrepareCall = null
    let wrappedStream = null

    if (origResolveModel) {
      wrappedResolveModel = async function kvInPlaceResolveModel(provider, model, signal) {
        const rawInfo = await origResolveModel.call(this, provider, model, signal)
        if (!active || !isProviderEligibleInPlace(provider, config) || !hasRoutableEfforts(rawInfo)) {
          return rawInfo
        }
        return withAutoEffortModelInfo(rawInfo, provider, { defaultToAuto, autoLabel })
      }
      adapter.resolveModel = wrappedResolveModel
    }

    if (origPrepareCall) {
      wrappedPrepareCall = async function kvInPlacePrepareCall(provider, model, signal) {
        const call = await origPrepareCall.call(this, provider, model, signal)
        if (!active || !call || !isProviderEligibleInPlace(provider, config)) {
          return call
        }
        let enhancedModel = call.model
        let origEfforts = null
        let origDefault = undefined

        if (ORIG_REASONING_META.has(call.model)) {
          // Prototype prepareCall delegated through our already-decorated resolveModel
          const meta = ORIG_REASONING_META.get(call.model)
          origEfforts = meta.origEfforts
          origDefault = meta.origDefault
        } else if (hasRoutableEfforts(call.model)) {
          origEfforts = filterConcreteEfforts(call.model?.reasoning?.efforts)
          const rawDef = call.model?.reasoning?.defaultEffort
          origDefault = rawDef && String(rawDef).toLowerCase() !== 'auto' ? rawDef : undefined
          enhancedModel = withAutoEffortModelInfo(call.model, provider, { defaultToAuto, autoLabel })
        } else {
          // Cross-model stale 'auto' crash guard: sanitize only literal 'auto' on 0/1-effort models,
          // while leaving non-'auto' requests 100% untouched (exact same object reference, zero clone).
          const rawStreamFn = call.stream
          if (typeof rawStreamFn !== 'function') return call
          const rawDef = call.model?.reasoning?.defaultEffort
          const fallbackEffort =
            rawDef && typeof rawDef === 'string' && !isAutoEffort(rawDef) ? rawDef : undefined
          return {
            ...call,
            stream: (options) => {
              if (!active || !options || options[KV_ROUTED_SYMBOL] || !isAutoEffort(options.reasoningEffort)) {
                return invokeRawStream(rawStreamFn, options)
              }
              emitAudit({
                event: 'stream',
                mode: 'stale_auto_guard',
                inPlace: true,
                provider,
                model: options.model,
                sessionId: options.sessionId || null,
                requestedEffort: options.reasoningEffort,
                targetEffort: fallbackEffort ?? null,
              })
              const nextOpts = { ...options }
              if (fallbackEffort === undefined) delete nextOpts.reasoningEffort
              else nextOpts.reasoningEffort = fallbackEffort
              return invokeRawStream(rawStreamFn, markRoutedOptions(nextOpts))
            },
          }
        }

        const rawStreamFn = call.stream
        return {
          ...call,
          model: enhancedModel,
          stream: (options) => routeAndDispatch(options, rawStreamFn, origEfforts, origDefault),
        }
      }
      adapter.prepareCall = wrappedPrepareCall
    }

    if (origStream) {
      wrappedStream = function kvInPlaceStream(options) {
        if (options && typeof options === 'object' && DISPATCHED_OPTIONS.has(options)) {
          DISPATCHED_OPTIONS.delete(options)
          return origStream.call(this, options)
        }
        if (!active || !options || options[KV_ROUTED_SYMBOL] || !isProviderEligibleInPlace(options.provider, config)) {
          return origStream.call(this, options)
        }
        // Fast synchronous passthrough when user chose a concrete manual effort (non-'auto')
        if (!isAutoEffort(options.reasoningEffort)) {
          if (typeof options.purpose === 'string' && options.purpose.trim() !== '') {
            emitAudit({
              event: 'stream',
              mode: 'purpose_passthrough',
              inPlace: true,
              provider: options.provider,
              model: options.model,
              sessionId: options.sessionId || null,
              purpose: options.purpose,
              requestedEffort: options.reasoningEffort ?? null,
              targetEffort: options.reasoningEffort ?? null,
            })
          } else {
            emitAudit({
              event: 'stream',
              mode: 'manual_passthrough',
              inPlace: true,
              provider: options.provider,
              model: options.model,
              sessionId: options.sessionId || null,
              requestedEffort: options.reasoningEffort ?? null,
              targetEffort: options.reasoningEffort ?? null,
            })
          }
          return origStream.call(this, options)
        }
        // Direct adapter.stream() call with reasoningEffort === 'auto'
        const self = this
        return (async function* () {
          let origEfforts = []
          let origDefault = undefined
          if (origResolveModel) {
            try {
              const rawInfo = await origResolveModel.call(self, options.provider, options.model, options.signal)
              origEfforts = filterConcreteEfforts(rawInfo?.reasoning?.efforts)
              const rawDef = rawInfo?.reasoning?.defaultEffort
              origDefault = rawDef && String(rawDef).toLowerCase() !== 'auto' ? rawDef : undefined
            } catch {
              // proceed with empty efforts fallback
            }
          }
          yield* routeAndDispatch(options, (o) => origStream.call(self, o), origEfforts, origDefault)
        })()
      }
      adapter.stream = wrappedStream
    }

    try {
      Object.defineProperty(adapter, KV_INPLACE_SYMBOL, {
        value: true,
        enumerable: false,
        configurable: true,
        writable: false,
      })
    } catch {
      // Frozen/non-extensible adapter: skip symbol marker safely
    }

    const restore = () => {
      let allOwned = true
      if (wrappedResolveModel) {
        if (adapter.resolveModel === wrappedResolveModel) {
          if (hadOwnResolve) adapter.resolveModel = origResolveModel
          else delete adapter.resolveModel
        } else {
          allOwned = false
        }
      }
      if (wrappedPrepareCall) {
        if (adapter.prepareCall === wrappedPrepareCall) {
          if (hadOwnPrepare) adapter.prepareCall = origPrepareCall
          else delete adapter.prepareCall
        } else {
          allOwned = false
        }
      }
      if (wrappedStream) {
        if (adapter.stream === wrappedStream) {
          if (hadOwnStream) adapter.stream = origStream
          else delete adapter.stream
        } else {
          allOwned = false
        }
      }
      if (allOwned) {
        try {
          delete adapter[KV_INPLACE_SYMBOL]
        } catch {
          // ignore
        }
      }
    }

    const providersSet = new Set(providerIds.filter((p) => isProviderEligibleInPlace(p, config)))
    decoratedAdapters.set(adapter, { restore, providers: providersSet })
    emitAudit({
      event: 'decorate_inplace',
      providers: [...providersSet],
    })
    return true
  }

  // NOTE (v3.1.1): We intentionally do NOT hook `llm.registerAdapter` (keeps DSH core service untouched).
  // Late-registered adapters are discovered cleanly via `llm/adapters-updated` + `sweep()`.

  const sweep = async () => {
    if (!active) return
    const newlyDecoratedProviders = []
    if (llm.adapters instanceof Map) {
      for (const [providerId, reg] of llm.adapters.entries()) {
        if (!isProviderEligibleInPlace(providerId, config)) continue
        const adapter = extractAdapterFromEntry(reg)
        if (!adapter) continue
        const existingRec = decoratedAdapters.get(adapter)
        const wasProviderTracked = Boolean(existingRec && existingRec.providers.has(providerId))
        if (decorateAdapter(adapter, [providerId]) && !wasProviderTracked) {
          newlyDecoratedProviders.push(providerId)
        }
      }
    }
    // Notify UI/catalog consumers so already-mounted providers refresh their effort dropdowns
    if (newlyDecoratedProviders.length > 0) {
      if (typeof ctx.emit === 'function') {
        for (const pid of newlyDecoratedProviders) {
          try {
            ctx.emit('llm/models-updated', pid)
          } catch {
            // ignore observer errors
          }
        }
      }
      if (typeof llm.emitAdaptersUpdated === 'function') {
        try {
          llm.emitAdaptersUpdated()
        } catch {
          // ignore
        }
      }
    }
  }

  const onAdaptersUpdated = () => {
    if (!active) return
    const newlyTrackedProviders = []
    if (llm.adapters instanceof Map) {
      for (const [providerId, reg] of llm.adapters.entries()) {
        if (!isProviderEligibleInPlace(providerId, config)) continue
        const adapter = extractAdapterFromEntry(reg)
        if (!adapter) continue
        const rec = decoratedAdapters.get(adapter)
        if (!rec || !rec.providers.has(providerId)) {
          if (decorateAdapter(adapter, [providerId])) {
            newlyTrackedProviders.push(providerId)
          }
        }
      }
    }
    if (newlyTrackedProviders.length > 0 && typeof ctx.emit === 'function') {
      for (const pid of newlyTrackedProviders) {
        try {
          ctx.emit('llm/models-updated', pid)
        } catch {
          // ignore observer errors
        }
      }
    }
  }

  const deactivate = () => {
    if (!active && decoratedAdapters.size === 0) return
    active = false
    const restoredProviders = new Set()
    for (const [, entry] of decoratedAdapters) {
      for (const pid of entry.providers) restoredProviders.add(pid)
    }
    for (const [, entry] of decoratedAdapters) {
      try {
        entry.restore()
      } catch {
        // ignore teardown errors
      }
    }
    decoratedAdapters.clear()
    if (restoredProviders.size > 0) {
      if (typeof ctx.emit === 'function') {
        for (const pid of restoredProviders) {
          try {
            ctx.emit('llm/models-updated', pid)
          } catch {
            // ignore observer errors
          }
        }
      }
      if (typeof llm.emitAdaptersUpdated === 'function') {
        try {
          llm.emitAdaptersUpdated()
        } catch {
          // ignore
        }
      }
    }
  }

  void sweep()
  if (typeof ctx.on === 'function') {
    ctx.on('llm/adapters-updated', onAdaptersUpdated)
    ctx.on('dispose', deactivate)
  }

  return Object.assign(deactivate, {
    sweep,
    router,
    decoratedAdapters,
    mode: 'inplace',
  })
}

/**
 * Legacy Sibling Wrapper Mode (opt-in via `config.mode = 'sibling'`):
 * Registers separate `<Provider> (Auto Effort)` provider groups via `llm.registerAdapter`.
 */
export function registerSiblingAutoEffortProviders(ctx, config = {}, routerInstance = null, internalOpts = null) {
  const llm = ctx?.llm
  if (!llm || typeof llm.registerAdapter !== 'function' || typeof llm.stream !== 'function') {
    return () => {}
  }

  const auditEmitter = internalOpts?.auditEmitter || createAuditEmitter(config)
  const { configDir, emitAudit } = auditEmitter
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
  const claimedElsewhere = new Set()
  const registrations = new Map()
  const probing = new Set()
  const probedCache = new Map()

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
        // ignore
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
      console.error(`[dsh-auto-thinking] failed to unregister ${current.providerId}: ${error}`)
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
      providerInfo(provider) {
        return { id: provider, name: state.displayName }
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
        const resolved = await Promise.allSettled(listed.map((m) => llm.resolveModelInfo(upstream, m.id, signal)))
        const out = []
        for (let i = 0; i < listed.length; i++) {
          const outcome = resolved[i]
          if (outcome.status !== 'fulfilled') continue
          const info = outcome.value
          if (!hasRoutableEfforts(info)) continue
          out.push({
            ...withAutoEffortModelInfo(info, providerId, {
              defaultToAuto: config.defaultToAuto !== false,
              autoLabel: config.autoLabel,
            }),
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
        return {
          ...withAutoEffortModelInfo(info, providerId, {
            defaultToAuto: config.defaultToAuto !== false,
            autoLabel: config.autoLabel,
          }),
          id: model,
        }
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
          const forwardedVia = options.via ?? providerId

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
              inPlace: false,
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

          if (requestedEffort !== undefined && requestedEffort !== 'auto') {
            emitAudit({
              event: 'stream',
              mode: 'manual_passthrough',
              inPlace: false,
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

          const upstreamInfo = await llm.resolveModelInfo(upstream, options.model, options.signal)
          const supportedEfforts = filterConcreteEfforts(upstreamInfo?.reasoning?.efforts)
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
          if (!targetEffort || String(targetEffort).toLowerCase() === 'auto') {
            const fallback = mapLogicalEffortToSupported('low', supportedEfforts)
            const rawDef = upstreamInfo?.reasoning?.defaultEffort
            targetEffort = fallback.effortId ?? (rawDef && String(rawDef).toLowerCase() !== 'auto' ? rawDef : undefined)
          }
          if (typeof targetEffort === 'string' && targetEffort.toLowerCase() === 'auto') {
            targetEffort = undefined
          }

          emitAudit({
            event: 'stream',
            mode: 'auto_routed',
            inPlace: false,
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

          const rawStream = llm.stream({
            ...options,
            provider: upstream,
            messages,
            reasoningEffort: targetEffort,
            via: forwardedVia,
          })
          yield* wrapStreamWithUsageTelemetry(
            rawStream,
            {
              provider: upstream,
              model: options.model,
              sessionKey: decision.sessionKey,
              effort: decision.logicalEffort || targetEffort,
              prevEffort: decision.prevEffort,
              estTokens: decision.estTokens,
            },
            router,
          )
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
        claimedElsewhere.add(providerId)
        console.error(`[dsh-auto-thinking] ${providerId} already registered by another holder; tracking as claimedElsewhere`)
        return false
      }
      console.error(`[dsh-auto-thinking] registerAdapter skipped for ${providerId}: ${error}`)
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

    for (const pid of [...claimedElsewhere]) {
      if (!availableIds.has(pid)) claimedElsewhere.delete(pid)
    }

    for (const [upstream, current] of [...registrations.entries()]) {
      if (!active) return false
      if (!availableIds.has(upstream)) {
        dropWrapper(upstream, current)
      }
    }

    for (const info of providers) {
      if (!active) return false
      const id = idOf(info)
      if (targetProvider && id !== targetProvider) continue
      if (shouldSkipSiblingProvider(id, config, ownProviders)) continue
      if (probing.has(id)) continue

      const baseName = (typeof info === 'string' ? undefined : info?.name) ?? id
      const wrapperName = `${baseName} (Auto Effort)`
      const wrapperId = `${id}${WRAPPER_SUFFIX}`

      const needsProbe = forceRefresh || Boolean(targetProvider) || !probedCache.has(id)
      let probe = probedCache.get(id)

      if (needsProbe) {
        probing.add(id)
        try {
          probe = await probeUpstreamHasRoutableModel(id)
          if (probe.ok) {
            probedCache.set(id, probe)
          } else {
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
          console.error(`[dsh-auto-thinking] discovery sweep error: ${error}`)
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
    mode: 'sibling',
  })
}

/**
 * Primary plugin mounting helper.
 * Defaults to `mode: 'inplace'` (reads DSH's internal `llm.adapters` Map and wraps each eligible adapter's
 * `resolveModel` / `prepareCall` / `stream` in memory without hooking `llm.registerAdapter`).
 * If `llm.adapters` is not exposed as a Map, logs a warning and stays inactive instead of silently spawning
 * duplicate groups — users must explicitly opt into `config.mode = 'sibling'` for separate groups.
 */
export function registerAutoEffortProviders(ctx, config = {}, routerInstance = null, internalOpts = null) {
  if (config.mode === 'sibling') {
    return registerSiblingAutoEffortProviders(ctx, config, routerInstance, internalOpts)
  }
  const llm = ctx?.llm
  if (!llm || !(llm.adapters instanceof Map)) {
    const warn = typeof ctx?.logger?.warn === 'function' ? ctx.logger.warn.bind(ctx.logger) : console.warn
    warn(
      '[dsh-auto-thinking] In-place mode requires DSH internal llm.adapters Map (not exposed in this runtime). Plugin stays inactive with zero duplicate groups; set mode: "sibling" explicitly to opt into separate provider groups.',
    )
    return Object.assign(() => {}, {
      sweep: async () => {},
      router: routerInstance,
      decoratedAdapters: new Map(),
      mode: 'inactive',
    })
  }
  return registerInPlaceAutoEffort(ctx, config, routerInstance, internalOpts)
}

export function apply(ctx, config = {}) {
  if (config.enabled === false) return

  const configDir = resolveConfigDir(config)
  const auditEmitter = createAuditEmitter(config)
  const router = createAdaptiveRouter(configDir, {
    models: ['*'],
    ...(config.router || {}),
  })
  auditEmitter.setRouter(router)
  const runtimeState = {
    ctx,
    handle: null,
    router,
    configDir,
    auditEmitter,
    config,
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['llm'], (scope) => {
      const handle = registerAutoEffortProviders(scope, config, router, { auditEmitter })
      runtimeState.handle = handle
      return () => {
        if (runtimeState.handle === handle) runtimeState.handle = null
        handle()
      }
    })
    ctx.inject(['webServer'], (scope) => {
      const off = registerStatusApiRoute(scope, runtimeState)
      if (typeof scope.effect === 'function') {
        scope.effect(() => off, 'dsh-auto-thinking: /dsh-auto-thinking/api route')
      } else {
        return off
      }
    })
    return
  }

  const handle = registerAutoEffortProviders(ctx, config, router, { auditEmitter })
  runtimeState.handle = handle
  return handle
}

// Backwards-compatible library re-exports for programmatic consumers
export {
  createAdaptiveRouter,
  estimateRequestTokens,
  classifyShortPrompt,
  stripAutoSuffix,
  detectUserRetryFeedback,
  PRESETS,
} from '../src/adaptive-effort.mjs'
export { mapLogicalEffortToSupported, extractSupportedEffortIds } from '../src/effort-map.mjs'
export { adaptHttpRequest, detectProtocol, parseGeminiRequestUrl } from '../src/provider-adapters.mjs'
export { runLiveKvProbe, analyzeProbeResult, extractNormalizedUsage } from '../src/kv-probe-core.mjs'
