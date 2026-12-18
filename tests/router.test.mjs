// tests/router.test.mjs — 28-case zero-cost adversarial regression suite (~20ms)
// Usage: npm test   OR   node tests/router.test.mjs [directory-containing-adaptive-effort.mjs]

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(HERE, '../src')
const modUrl = pathToFileURL(path.join(targetDir, 'adaptive-effort.mjs')).href

const { createAdaptiveRouter } = await import(modUrl)
const router = createAdaptiveRouter(targetDir)
const model = router.snapshot().config.models?.[0] || 'deepseek-v4.1-flash'
const sys = { role: 'system', content: '你是高效助手。' }

const suite = [
  // Core & false-positive traps (T1–T9)
  { id: 'T1', exp: 'none', text: '在吗' },
  { id: 'T2', exp: 'none', text: '一句话解释什么是死锁' },
  { id: 'T3', exp: 'none', text: '并发和并行有什么区别？' },
  { id: 'T4', exp: 'none', text: 'nginx 的默认配置文件在 Linux 哪个路径？' },
  { id: 'T5', exp: 'none', text: '把下面这段话翻译成自然简洁的中文：\nArtificial intelligence assistants are rapidly evolving from simple question-answering tools into persistent collaborators that can coordinate across desktop and mobile environments. When latency is low and responses stay concise, users naturally integrate these tools into their daily workflows without friction or fatigue.' },
  { id: 'T6', exp: ['low', 'high'], text: '每个并发 worker 处理一条请求阻塞 50ms，要稳定达到 1000 QPS 至少需要多少个 worker？给公式和答案' },
  { id: 'T7', exp: 'none', text: '给一行 PowerShell 命令：把 a.txt 里独立单词 foo 替换成 bar，但不能把 foobar 改坏' },
  { id: 'T8', exp: 'low', text: '写一个 Python 函数，在 Windows 下线程安全地把 dict 原子写入 JSON 文件' },
  { id: 'T9', exp: 'high', text: '设计一个支持断线重连、幂等去重、背压限流的 WebSocket 本地桥接协议架构方案' },

  // 8 adversarial "looks complex, actually simple" cases (must stay none)
  { id: 'S1', exp: 'none', text: '分布式锁是干嘛的？' },
  { id: 'S2', exp: 'none', text: '重构这个词英文怎么说' },
  { id: 'S3', exp: 'none', text: 'Redis 和 Memcached 有什么区别？' },
  { id: 'S4', exp: 'none', text: '一句话通俗解释什么是背压' },
  { id: 'S5', exp: 'none', text: 'Tailscale 一直开着费电不' },
  { id: 'S6', exp: 'none', text: '翻译下面这行代码注释：\n// Prevent deadlock and race condition during distributed refactor' },
  { id: 'S7', exp: 'none', text: 'MySQL 默认端口是多少？' },
  { id: 'S8', exp: 'none', text: '总结一下这段话的核心意思：高并发系统常遇到缓存击穿和雪崩，可以通过限流降级保护下游。' },

  // 8 adversarial "paraphrased / looks simple, actually complex" cases (must escalate to high)
  { id: 'C1', exp: 'high', text: '帮我规划一个多端离线同步机制，要处理冲突合并、增量拉取、弱网重试和本地持久化' },
  { id: 'C2', exp: 'high', text: '对比三种并发模型（多线程/协程/事件循环）在 I/O 密集型网关里的技术选型建议' },
  { id: 'C3', exp: 'high', text: '设计一个订单超时自动取消的调度器方案，要求幂等、防重复扣款、宕机可恢复' },
  { id: 'C4', exp: 'high', text: '请给出一个支持灰度发布、回滚和指标监控的配置中心方案，并输出核心表结构 schema 和时序图' },
  { id: 'C5', exp: 'high', text: '我的 Go 服务偶发卡死：\nInvalidOperationException: Deadlock detected\n  at worker.cs:142' },
  { id: 'C6', exp: 'high', text: '对高并发下的令牌桶和漏桶做个数学复杂度与突发流量推导证明' },
  { id: 'C7', exp: 'high', text: '重构这个单机任务队列使其支持多节点分片消费：1. 保证消息不丢 2. 避免重复执行 3. 节点挂了自动转移' },
  { id: 'C8', exp: 'high', text: '优化这段慢查询 SQL 并设计合理的联合索引策略以应对千万级分页与并发写入' },

  // Incremental code-edit follow-ups (must stay in low bucket)
  { id: 'INC1', exp: 'low', text: '给这个函数再补一个 leading=false 支持，保持极简。' },
  { id: 'INC2', exp: 'low', text: '再给刚才的 throttle 补一个 flush() 立即触发待执行回调。' },
]

let pass = 0
let fail = 0
for (const tc of suite) {
  const d = router.route({ model, reasoning_effort: 'auto', messages: [sys, { role: 'user', content: tc.text }] })
  const ok = Array.isArray(tc.exp) ? tc.exp.includes(d.effort) : d.effort === tc.exp
  if (ok) pass++
  else {
    fail++
    console.error(`FAIL | ${tc.id} | exp=${tc.exp} got=${d.effort} (${d.reason})`)
  }
}

// Lock-after-first-turn invariance (T10 — v3.0.1 primary KV-safe strategy)
const d10a = router.route({ model, reasoning_effort: 'auto', messages: [sys, { role: 'user', content: '简要给个高并发限流架构设计要点' }] })
const d10b = router.route({
  model,
  reasoning_effort: 'auto',
  messages: [
    sys,
    { role: 'user', content: '简要给个高并发限流架构设计要点' },
    { role: 'assistant', content: '令牌桶+熔断。' },
    { role: 'user', content: '好的，谢谢，端口默认是多少？' },
  ],
})
const ok10 = d10a.effort === 'high' && d10b.effort === 'high' && d10b.reason === 'session_first_turn_lock' && d10a.sessionKey === d10b.sessionKey
if (!ok10) {
  fail++
  console.error(`FAIL | T10_LOCK | r1=${d10a.effort} r2=${d10b.effort} (${d10b.reason}) sameKey=${d10a.sessionKey === d10b.sessionKey}`)
} else {
  pass++
}

const total = suite.length + 1
if (fail === 0) {
  console.log(`ALL PASSED (${pass}/${total}, fail=0) | target=${targetDir}`)
} else {
  console.error(`FAILED (${pass}/${total}, fail=${fail})`)
  process.exit(1)
}
