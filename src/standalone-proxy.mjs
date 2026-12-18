#!/usr/bin/env node
// standalone-proxy.mjs v3 — Zero-Dependency Multi-Protocol KV-Aware Effort Proxy
// Supports OpenAI Chat (/v1/chat/completions), OpenAI Responses (/v1/responses),
// Anthropic Messages (/v1/messages), and Google Gemini (:generateContent / :streamGenerateContent).
//
// Features:
// - Single upstream (UPSTREAM_BASE_URL) OR multi-upstream route prefixes (UPSTREAMS_JSON)
// - Byte-identical passthrough when bypassed (`x-adaptive-bypass: 1`) or non-`:auto` in strictAutoMode
// - Preserves Authorization / x-api-key headers in-flight (never persists API keys)
// - Full SSE streaming support + hot-reloaded adaptive-effort.json + /v1/adaptive telemetry
//
// Examples:
//   UPSTREAM_BASE_URL=https://api.openai.com/v1 PORT=18778 node src/standalone-proxy.mjs
//   UPSTREAM_BASE_URL=https://api.anthropic.com PORT=18779 node src/standalone-proxy.mjs
//   UPSTREAMS_JSON='{"/openai":"https://api.openai.com/v1","/anthropic":"https://api.anthropic.com","/gemini":"https://generativelanguage.googleapis.com"}' PORT=18778 node src/standalone-proxy.mjs

import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { createAdaptiveRouter } from './adaptive-effort.mjs'
import { detectProtocol, adaptHttpRequest } from './provider-adapters.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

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
  // Check multi-upstream prefix map first (longest prefix wins)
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
  strictAutoMode,
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  const adaptive = createAdaptiveRouter(configDir, routerOptions)

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/'
      const urlPath = rawUrl.split('?')[0]

      if (req.method === 'GET' && urlPath === '/healthz') {
        return sendJson(res, 200, {
          ok: true,
          version: 'v3',
          upstream: upstreamBaseUrl || null,
          routes: Object.keys(routes || {}),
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

      const headers = {}
      for (const [k, v] of Object.entries(req.headers)) {
        const lk = k.toLowerCase()
        if (
          lk === 'host' ||
          lk === 'content-length' ||
          lk === 'connection' ||
          lk === 'transfer-encoding' ||
          lk === 'x-kv-auto'
        ) {
          continue
        }
        if (v !== undefined) headers[k] = v
      }

      let outBody = rawBuf
      let forwardUrl = routeInfo.targetUrl
      const bypass = req.headers['x-adaptive-bypass'] === '1'
      const protocol = req.method === 'POST' ? detectProtocol(routeInfo.strippedUrl, req.headers) : null

      if (!bypass && protocol && rawBuf?.length) {
        const parsedBody = JSON.parse(rawBuf.toString('utf8'))
        const adapted = adaptHttpRequest({
          protocol,
          reqUrl: routeInfo.strippedUrl,
          headers: req.headers,
          body: parsedBody,
          router: adaptive,
          options: {
            provider: routeInfo.routePrefix ? routeInfo.routePrefix.replace(/^\//, '') : protocol,
            strictAutoMode,
          },
        })

        // Rebuild targetUrl cleanly if adapter stripped `:auto` or `?kvAuto=1` (e.g. Gemini)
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

      const upstreamResp = await fetchImpl(forwardUrl, {
        method: req.method,
        headers,
        body: outBody && outBody.length ? outBody : undefined,
      })

      const respHeaders = {}
      upstreamResp.headers.forEach((val, key) => {
        const lk = key.toLowerCase()
        if (lk === 'transfer-encoding' || lk === 'connection' || lk === 'content-encoding') return
        respHeaders[key] = val
      })
      res.writeHead(upstreamResp.status, respHeaders)

      if (upstreamResp.body) {
        Readable.fromWeb(upstreamResp.body).pipe(res)
      } else {
        res.end()
      }
    } catch (err) {
      if (logger?.error) logger.error('[adaptive-proxy] error:', err?.message || err)
      if (!res.headersSent) {
        sendJson(res, 502, { error: { message: String(err?.message || err) } })
      } else {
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
  const STRICT_AUTO = process.env.STRICT_AUTO_MODE === '1' || process.env.STRICT_AUTO_MODE === 'true'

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
    console.log(`[adaptive-proxy v3] listening on http://${HOST}:${PORT}`)
    if (UPSTREAM) console.log(`[adaptive-proxy v3] default upstream -> ${UPSTREAM}`)
    if (Object.keys(ROUTES).length) console.log(`[adaptive-proxy v3] multi-routes ->`, ROUTES)
    console.log(`[adaptive-proxy v3] strictAutoMode=${STRICT_AUTO} | telemetry: http://${HOST}:${PORT}/v1/adaptive`)
  })
}
