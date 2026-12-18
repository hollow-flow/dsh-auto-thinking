#!/usr/bin/env node
// standalone-proxy.mjs v3.1.1 — Zero-Dependency Multi-Protocol KV-Aware Effort Proxy
// Supports OpenAI Chat (/v1/chat/completions), OpenAI Responses (/v1/responses),
// Anthropic Messages (/v1/messages), and Google Gemini (:generateContent / :streamGenerateContent).
//
// Safe Defaults (v3.0.1):
// - strictAutoMode defaults to TRUE (only `:auto`, `x-kv-auto: 1`, `?kvAuto=1`, or `effort: 'auto'` opt in)
// - Byte-identical passthrough (`Buffer.compare === 0`) for non-opted requests, explicit manual effort, and invalid JSON
// - Strips internal headers (`x-kv-auto`, `x-adaptive-bypass`) before forwarding upstream
// - Aborts upstream fetch immediately when client disconnects (prevents runaway SSE billing)
// - Strips stale `content-length` when streaming/decompressed to prevent truncation mismatches
// - Tracks OpenAI Responses `previous_response_id` chains via bounded LRU map

import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable, Transform } from 'node:stream'
import { createAdaptiveRouter } from './adaptive-effort.mjs'
import { detectProtocol, adaptHttpRequest } from './provider-adapters.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAX_RESPONSE_CHAINS = 500

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function sendJson(res, code, obj) {
  const s = JSON.stringify(obj)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) })
  res.end(s)
}

export function resolveUpstreamTarget(reqUrl, defaultUpstream, routes = {}) {
  const prefixes = Object.keys(routes || {}).sort((a, b) => b.length - a.length)
  for (const prefix of prefixes) {
    const normPrefix = prefix.replace(/\/+$/, '')
    if (!normPrefix) continue
    if (reqUrl === normPrefix || reqUrl.startsWith(normPrefix + '/') || reqUrl.startsWith(normPrefix + '?')) {
      const upstream = String(routes[prefix] || '').replace(/\/+$/, '')
      const strippedUrl = reqUrl.slice(normPrefix.length) || '/'
      const targetUrl =
        upstream.endsWith('/v1') && strippedUrl.startsWith('/v1/')
          ? upstream + strippedUrl.slice(3)
          : upstream + strippedUrl
      return { upstream, strippedUrl, targetUrl, routePrefix: normPrefix }
    }
  }

  const upstream = String(defaultUpstream || '').replace(/\/+$/, '')
  const targetUrl =
    upstream.endsWith('/v1') && reqUrl.startsWith('/v1/') ? upstream + reqUrl.slice(3) : upstream + reqUrl
  return { upstream, strippedUrl: reqUrl, targetUrl, routePrefix: '' }
}

/**
 * Create a standalone multi-protocol HTTP proxy server (exported for programmatic tests & CLI).
 */
export function createProxyServer({
  upstreamBaseUrl = '',
  routes = {},
  configDir = HERE,
  routerOptions = null,
  strictAutoMode, // Defect #7: leave undefined by default so adaptive-effort.json is honored (router DEFAULTS.strictAutoMode is true)
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  const adaptive = createAdaptiveRouter(configDir, routerOptions)
  const responseChainMap = new Map() // response.id -> root chain sessionKey

  function rememberResponseId(respId, chainId) {
    if (!respId || !chainId) return
    if (responseChainMap.has(respId)) responseChainMap.delete(respId)
    responseChainMap.set(respId, chainId)
    while (responseChainMap.size > MAX_RESPONSE_CHAINS) {
      responseChainMap.delete(responseChainMap.keys().next().value)
    }
  }

  function extractResponseIdFromText(text) {
    const m = text.match(/"id"\s*:\s*"(resp_[A-Za-z0-9_-]+)"/)
    return m ? m[1] : null
  }

  const server = http.createServer(async (req, res) => {
    const abortCtrl = new AbortController()
    const abortUpstream = () => {
      if (!res.writableEnded && !abortCtrl.signal.aborted) {
        abortCtrl.abort()
      }
    }
    req.on('aborted', abortUpstream)
    res.on('close', abortUpstream)

    try {
      const rawUrl = req.url || '/'
      const urlPath = rawUrl.split('?')[0]

      if (req.method === 'GET' && urlPath === '/healthz') {
        return sendJson(res, 200, {
          ok: true,
          version: 'v3.1.1',
          upstream: upstreamBaseUrl || null,
          routes: Object.keys(routes || {}),
          strictAutoMode: strictAutoMode ?? adaptive.getConfig().strictAutoMode,
          adaptive: true,
        })
      }
      if (req.method === 'GET' && urlPath === '/v1/adaptive') {
        return sendJson(res, 200, adaptive.snapshot())
      }

      const rawBuf = req.method === 'GET' || req.method === 'HEAD' ? null : await readBody(req)
      const routeInfo = resolveUpstreamTarget(rawUrl, upstreamBaseUrl, routes)
      if (!routeInfo.upstream) {
        return sendJson(res, 500, { error: { message: 'No upstream configured for route' } })
      }

      // Y8: Strip hop-by-hop headers AND internal router headers (x-kv-auto, x-adaptive-bypass)
      const headers = {}
      for (const [k, v] of Object.entries(req.headers)) {
        const lk = k.toLowerCase()
        if (
          lk === 'host' ||
          lk === 'content-length' ||
          lk === 'connection' ||
          lk === 'transfer-encoding' ||
          lk === 'x-kv-auto' ||
          lk === 'x-adaptive-bypass'
        ) {
          continue
        }
        if (v !== undefined) headers[k] = v
      }

      let outBody = rawBuf
      let forwardUrl = routeInfo.targetUrl
      const bypass = req.headers['x-adaptive-bypass'] === '1'
      const protocol = req.method === 'POST' ? detectProtocol(routeInfo.strippedUrl, req.headers) : null
      let responsesChainId = null

      if (!bypass && protocol && rawBuf?.length) {
        // Y8: Invalid JSON passes through untouched (never return 502 on non-JSON payloads)
        let parsedBody = null
        try {
          parsedBody = JSON.parse(rawBuf.toString('utf8'))
        } catch {
          parsedBody = null
        }

        if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) {
          let resolvedChainId = ''
          if (protocol === 'openai-responses' && typeof parsedBody.previous_response_id === 'string') {
            resolvedChainId = responseChainMap.get(parsedBody.previous_response_id) || ''
          }

          const adapted = adaptHttpRequest({
            protocol,
            reqUrl: routeInfo.strippedUrl,
            headers: req.headers,
            body: parsedBody,
            router: adaptive,
            options: {
              provider: routeInfo.routePrefix ? routeInfo.routePrefix.replace(/^\//, '') : protocol,
              strictAutoMode,
              responseChainId: resolvedChainId,
            },
          })

          if (protocol === 'openai-responses' && adapted.decision?.sessionKey) {
            responsesChainId = resolvedChainId || adapted.decision.sessionKey
          }

          if (adapted.targetUrl !== routeInfo.strippedUrl) {
            const u = routeInfo.upstream
            forwardUrl =
              u.endsWith('/v1') && adapted.targetUrl.startsWith('/v1/')
                ? u + adapted.targetUrl.slice(3)
                : u + adapted.targetUrl
          }

          if (adapted.mutated) {
            outBody = Buffer.from(JSON.stringify(adapted.body), 'utf8')
            const d = adapted.decision
            if (d && logger?.log) {
              logger.log(
                `[adaptive-proxy] proto=${protocol} model=${d.model} ${d.requested ?? 'null'}->${d.effort} (${d.reason}) estTok=${d.estTokens}`,
              )
            }
          }
        }
      }

      const upstreamResp = await fetchImpl(forwardUrl, {
        method: req.method,
        headers,
        body: outBody && outBody.length ? outBody : undefined,
        signal: abortCtrl.signal,
      })

      // Y8: Omit transfer-encoding, connection, content-encoding, AND content-length when streaming/decompressed
      const respHeaders = {}
      const hadContentEncoding = upstreamResp.headers.has('content-encoding')
      upstreamResp.headers.forEach((val, key) => {
        const lk = key.toLowerCase()
        if (lk === 'transfer-encoding' || lk === 'connection' || lk === 'content-encoding') return
        if (lk === 'content-length' && (hadContentEncoding || upstreamResp.body)) return
        respHeaders[key] = val
      })
      res.writeHead(upstreamResp.status, respHeaders)

      if (upstreamResp.body) {
        const nodeStream = Readable.fromWeb(upstreamResp.body)
        if (responsesChainId) {
          let captured = false
          let sniffBuf = ''
          const sniffer = new Transform({
            transform(chunk, _enc, cb) {
              if (!captured && sniffBuf.length < 4096) {
                sniffBuf += chunk.toString('utf8')
                const rid = extractResponseIdFromText(sniffBuf)
                if (rid) {
                  captured = true
                  rememberResponseId(rid, responsesChainId)
                }
              }
              cb(null, chunk)
            },
          })
          nodeStream.on('error', () => {
            if (!res.writableEnded) res.end()
          })
          nodeStream.pipe(sniffer).pipe(res)
        } else {
          nodeStream.on('error', () => {
            if (!res.writableEnded) res.end()
          })
          nodeStream.pipe(res)
        }
      } else {
        res.end()
      }
    } catch (err) {
      if (abortCtrl.signal.aborted || err?.name === 'AbortError') {
        if (!res.writableEnded) res.end()
        return
      }
      if (logger?.error) logger.error('[adaptive-proxy] error:', err?.message || err)
      if (!res.headersSent) {
        sendJson(res, 502, { error: { message: String(err?.message || err) } })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  })

  return { server, adaptive }
}

// CLI entrypoint when invoked directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const HOST = process.env.HOST || '127.0.0.1'
  const PORT = Number(process.env.PORT || 18778)
  const UPSTREAM = (process.env.UPSTREAM_BASE_URL || '').replace(/\/+$/, '')
  let ROUTES = {}
  if (process.env.UPSTREAMS_JSON) {
    try {
      ROUTES = JSON.parse(process.env.UPSTREAMS_JSON)
    } catch (e) {
      console.error('[adaptive-proxy] Invalid UPSTREAMS_JSON:', e.message)
      process.exit(1)
    }
  }
  // R2/Defect #7: honor explicit STRICT_AUTO_MODE env if set; otherwise leave undefined so router DEFAULTS (true) or adaptive-effort.json applies
  const STRICT_AUTO =
    process.env.STRICT_AUTO_MODE !== undefined
      ? !['0', 'false'].includes(String(process.env.STRICT_AUTO_MODE).trim().toLowerCase())
      : undefined

  if (!UPSTREAM && Object.keys(ROUTES).length === 0) {
    console.error(
      '[adaptive-proxy] Set UPSTREAM_BASE_URL (e.g. https://api.openai.com/v1) or UPSTREAMS_JSON before starting.',
    )
    process.exit(1)
  }

  const { server } = createProxyServer({
    upstreamBaseUrl: UPSTREAM,
    routes: ROUTES,
    strictAutoMode: STRICT_AUTO,
  })

  server.listen(PORT, HOST, () => {
    console.log(`[adaptive-proxy v3.1.1] listening on http://${HOST}:${PORT}`)
    if (UPSTREAM) console.log(`[adaptive-proxy v3.1.1] default upstream -> ${UPSTREAM}`)
    if (Object.keys(ROUTES).length) console.log(`[adaptive-proxy v3.1.1] multi-routes ->`, ROUTES)
    console.log(`[adaptive-proxy v3.1.1] strictAutoMode=${STRICT_AUTO} | telemetry: http://${HOST}:${PORT}/v1/adaptive`)
  })
}
