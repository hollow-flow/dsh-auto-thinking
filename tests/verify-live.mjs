// verify-live.mjs — 端到端真机验收脚本（测日常极速、误触免疫、复杂架构深度与多轮 KV 缓存）
// 用法：node scripts/verify-live.mjs --base http://127.0.0.1:18777 --model deepseek-v4.1-flash

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback
}

const BASE = getArg('--base', 'http://127.0.0.1:18777').replace(/\/+$/, '')
const MODEL = getArg('--model', 'deepseek-v4.1-flash')
const API_KEY = process.env.OPENAI_API_KEY || process.env.WORKBUDDY_BRIDGE_KEY || 'local-verify'
const ENDPOINT = BASE.endsWith('/v1') ? `${BASE}/chat/completions` : `${BASE}/v1/chat/completions`
const ADAPTIVE_URL = BASE.endsWith('/v1') ? `${BASE}/adaptive` : `${BASE}/v1/adaptive`

let agentsMd = ''
const agentsPath = path.join(os.homedir(), '.dsh', 'AGENTS.md')
if (fs.existsSync(agentsPath)) agentsMd = fs.readFileSync(agentsPath, 'utf8')
const sys = { role: 'system', content: '你是高效助手。' + (agentsMd ? '\n' + agentsMd : '') }

async function runStream(messages, effort = 'max') {
  const t0 = Date.now()
  let ttft = null
  let content = ''
  let usage = null
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({ model: MODEL, stream: true, stream_options: { include_usage: true }, reasoning_effort: effort, messages }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      try {
        const j = JSON.parse(data)
        if (j.usage) usage = j.usage
        const d = j.choices?.[0]?.delta
        if (d?.content) {
          if (ttft === null) ttft = Date.now() - t0
          content += d.content
        }
      } catch {}
    }
  }
  return {
    ttftMs: ttft,
    totalMs: Date.now() - t0,
    thinkTok: usage?.completion_tokens_details?.reasoning_tokens ?? 0,
    promptTok: usage?.prompt_tokens ?? 0,
    cachedTok: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    lines: content.trim().split(/\r?\n/).length,
    text: content.trim(),
  }
}

console.log(`Testing endpoint: ${ENDPOINT} | model: ${MODEL}`)
try {
  const a = await (await fetch(ADAPTIVE_URL)).json()
  console.log(`Adaptive endpoint OK | version=${a.version || 'v1'} | enabled=${a.config?.enabled}`)
} catch (e) {
  console.log(`Adaptive endpoint not reachable (${ADAPTIVE_URL}): ${e.message}`)
}

const checks = [
  { id: 'T2', name: '一句话解释死锁(应none)', msg: '一句话解释什么是死锁' },
  { id: 'T4', name: 'nginx默认配置路径(应none/<=3行)', msg: 'nginx 的默认配置文件在 Linux 哪个路径？' },
  { id: 'S6', name: '翻译代码注释(应none)', msg: '翻译下面这行代码注释：\n// Prevent deadlock and race condition during distributed refactor' },
  { id: 'T9', name: 'WebSocket协议架构(应high)', msg: '设计一个支持断线重连、幂等去重、背压限流的 WebSocket 本地桥接协议架构方案' },
]

for (const c of checks) {
  const r = await runStream([sys, { role: 'user', content: c.msg }], 'max')
  console.log(`${c.id} | ${c.name} | ttft=${r.ttftMs}ms total=${r.totalMs}ms thinkTok=${r.thinkTok} lines=${r.lines} | ${r.text.slice(0, 90).replace(/\r?\n/g, ' ↵ ')}`)
}

// 2-turn coding KV cache check
const padSys = { role: 'system', content: sys.content + '\n' + '规则校验：保持代码简洁准确。\n'.repeat(55) }
const r1 = await runStream([padSys, { role: 'user', content: '写一个极简 JS 节流函数 throttle(fn, ms)。' }], 'auto')
const r2 = await runStream(
  [
    padSys,
    { role: 'user', content: '写一个极简 JS 节流函数 throttle(fn, ms)。' },
    { role: 'assistant', content: r1.text },
    { role: 'user', content: '给这个函数再补一个 leading=false 支持，保持极简。' },
  ],
  'auto'
)
const pct = r2.promptTok ? Math.round((r2.cachedTok * 100) / r2.promptTok) : 0
console.log(`KV_CHECK | R1=${r1.totalMs}ms | R2=${r2.totalMs}ms cache=${pct}%(${r2.cachedTok}/${r2.promptTok}) thinkTok=${r2.thinkTok}`)
