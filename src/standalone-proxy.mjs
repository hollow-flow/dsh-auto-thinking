// standalone-adaptive-proxy.mjs — 零依赖通用 OpenAI 兼容自适应思考强度透明代理
// 适用场景：未安装 WorkBuddyBridge，而是直连其他支持 reasoning_effort 的 OpenAI 兼容上游时使用。
// 特点：原样透传 Authorization 头（不落盘任何 API Key），支持 SSE 流式响应，热加载 adaptive-effort.json。
//
// 启动示例：
//   UPSTREAM_BASE_URL=https://api.example.com/v1 PORT=18778 node standalone-adaptive-proxy.mjs

import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { createAdaptiveRouter } from './adaptive-effort.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOST = process.env.HOST || '127.0.0.1'
const PORT = Number(process.env.PORT || 18778)
const UPSTREAM = (process.env.UPSTREAM_BASE_URL || '').replace(/\/+$/, '')

if (!UPSTREAM) {
  console.error('[adaptive-proxy] 请先设置环境变量 UPSTREAM_BASE_URL（例如 https://your-provider/v1）')
  process.exit(1)
}

const ADAPTIVE = createAdaptiveRouter(HERE)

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

function buildTargetUrl(reqUrl) {
  // 若 UPSTREAM 已带 /v1 而请求也是 /v1/...，避免拼出 /v1/v1/...
  if (UPSTREAM.endsWith('/v1') && reqUrl.startsWith('/v1/')) {
    return UPSTREAM + reqUrl.slice(3)
  }
  return UPSTREAM + reqUrl
}

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = (req.url || '/').split('?')[0]
    if (req.method === 'GET' && urlPath === '/healthz') {
      return sendJson(res, 200, { ok: true, upstream: UPSTREAM, adaptive: true })
    }
    if (req.method === 'GET' && urlPath === '/v1/adaptive') {
      return sendJson(res, 200, ADAPTIVE.snapshot())
    }

    const rawBuf = req.method === 'GET' || req.method === 'HEAD' ? null : await readBody(req)
    let outBody = rawBuf
    const headers = {}
    for (const [k, v] of Object.entries(req.headers)) {
      const lk = k.toLowerCase()
      if (lk === 'host' || lk === 'content-length' || lk === 'connection' || lk === 'transfer-encoding') continue
      if (v !== undefined) headers[k] = v
    }

    if (req.method === 'POST' && urlPath.endsWith('/chat/completions') && rawBuf?.length) {
      const body = JSON.parse(rawBuf.toString('utf8'))
      const bypass = req.headers['x-adaptive-bypass'] === '1'
      if (!bypass && Array.isArray(body.messages)) {
        const decision = ADAPTIVE.route(body)
        if (decision.effort && decision.effort !== 'auto') {
          body.reasoning_effort = decision.effort
          if (body.reasoning && typeof body.reasoning === 'object') {
            body.reasoning.effort = decision.effort
          }
        }
        console.log(
          `[adaptive-proxy] model=${body.model} ${decision.requested ?? 'null'}->${decision.effort} (${decision.reason}) estTok=${decision.estTokens}`
        )
        outBody = Buffer.from(JSON.stringify(body), 'utf8')
      }
    }

    const target = buildTargetUrl(req.url || '/')
    const upstreamResp = await fetch(target, {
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
    console.error('[adaptive-proxy] error:', err?.message || err)
    if (!res.headersSent) {
      sendJson(res, 502, { error: { message: String(err?.message || err) } })
    } else {
      res.end()
    }
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[adaptive-proxy] listening on http://${HOST}:${PORT}/v1 -> ${UPSTREAM}`)
  console.log(`[adaptive-proxy] status endpoint: http://${HOST}:${PORT}/v1/adaptive`)
})
