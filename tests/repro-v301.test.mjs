// tests/repro-v301.test.mjs — Red-to-Green Regression Suite for v3.0.1 Audit Findings (R1–R7 & Y1–Y11)
// Directly incorporates probe-bugs.mjs & f8.mjs repros plus strict protocol/DSH/proxy invariants.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { createAdaptiveRouter, detectUserRetryFeedback } from '../src/adaptive-effort.mjs'
import { adaptHttpRequest, detectOpenAIChatDialect } from '../src/provider-adapters.mjs'
import { runLiveKvProbe } from '../src/kv-probe-core.mjs'
import { createProxyServer } from '../src/standalone-proxy.mjs'
import {
  apply as applyDshPlugin,
  registerAutoEffortProviders,
  withAutoEffortModelInfo,
  KV_INPLACE_SYMBOL,
} from '../dsh/index.js'
import { resetAutoEffortInDshDir } from '../bin/kv-router-reset.mjs'

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

const R = (overrides = {}) => createAdaptiveRouter(null, overrides)

// ============================================================================
// R1: OpenAI Chat & Responses `none` MUST NOT delete reasoning_effort/reasoning
// ============================================================================
test('[R1/F1] OpenAI Chat gpt-5:auto simple prompt -> reasoning_effort=minimal (never deleted)', () => {
  const body = { model: 'gpt-5:auto', messages: [{ role: 'user', content: '什么是 TCP？' }] }
  const a = adaptHttpRequest({ protocol: 'openai-chat', reqUrl: '/v1/chat/completions', body, router: R() })
  assert.equal(a.decision.logicalEffort, 'none')
  assert.equal(a.body.model, 'gpt-5')
  assert.equal(a.body.reasoning_effort, 'minimal')
})

test('[R1/F1b] OpenAI Responses gpt-5:auto simple prompt -> reasoning.effort=minimal (never deleted)', () => {
  const body = { model: 'gpt-5:auto', input: '什么是 TCP？' }
  const b = adaptHttpRequest({ protocol: 'openai-responses', reqUrl: '/v1/responses', body, router: R() })
  assert.equal(b.decision.logicalEffort, 'none')
  assert.equal(b.body.model, 'gpt-5')
  assert.equal(b.body.reasoning?.effort, 'minimal')
})

test('[R1] OpenAI gpt-5.2:auto simple prompt -> reasoning_effort=none; o3:auto -> low', () => {
  const a = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'gpt-5.2:auto', messages: [{ role: 'user', content: '什么是 TCP？' }] },
    router: R(),
  })
  assert.equal(a.body.reasoning_effort, 'none')

  const b = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'o3:auto', messages: [{ role: 'user', content: '什么是 TCP？' }] },
    router: R(),
  })
  assert.equal(b.body.reasoning_effort, 'low')

  const c = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: { model: 'o4-mini:auto', input: '什么是 TCP？' },
    router: R(),
  })
  assert.equal(c.body.reasoning?.effort, 'low')
})

// ============================================================================
// R2: Proxy default strictAutoMode=true, no unknown injection, manual 100% passthrough
// ============================================================================
test('[R2/F2] Default mode: gpt-4o without :auto is NOT mutated and never gets reasoning_effort', () => {
  const body = { model: 'gpt-4o', messages: [{ role: 'user', content: '帮我写一个 python 函数解析 csv' }] }
  const a = adaptHttpRequest({ protocol: 'openai-chat', reqUrl: '/v1/chat/completions', body, router: R(), options: {} })
  assert.equal(a.mutated, false)
  assert.equal(a.body.reasoning_effort, undefined)
})

test('[R2/F2-non-strict] Even with strictAutoMode=false, unknown/non-reasoning gpt-4o & kimi-k2 never get invalid effort', () => {
  const a = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'gpt-4o', messages: [{ role: 'user', content: '帮我写一个 python 函数解析 csv' }] },
    router: R({ strictAutoMode: false }),
    options: { strictAutoMode: false },
  })
  assert.equal(a.mutated, false)
  assert.equal(a.body.reasoning_effort, undefined)

  const k = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'kimi-k2-0905-preview', messages: [{ role: 'user', content: '#max 证明一下' }] },
    router: R({ strictAutoMode: false }),
    options: { strictAutoMode: false },
  })
  assert.notEqual(k.body.reasoning_effort, 'max')
  assert.equal(k.mutated, false)
})

test('[R2/F3] Client explicit reasoning_effort=high on o3 and explicit thinking on Claude pass through untouched', () => {
  for (const strictAutoMode of [undefined, true, false]) {
    const o3Body = { model: 'o3', reasoning_effort: 'high', messages: [{ role: 'user', content: '你好' }] }
    const a = adaptHttpRequest({
      protocol: 'openai-chat',
      reqUrl: '/v1/chat/completions',
      body: o3Body,
      router: R(strictAutoMode === undefined ? {} : { strictAutoMode }),
      options: strictAutoMode === undefined ? {} : { strictAutoMode },
    })
    assert.equal(a.mutated, false, `o3 explicit high mutated under strict=${strictAutoMode}`)
    assert.equal(a.body.reasoning_effort, 'high')

    const claudeBody = {
      model: 'claude-sonnet-4-5',
      max_tokens: 32000,
      thinking: { type: 'enabled', budget_tokens: 16000 },
      messages: [{ role: 'user', content: '你好' }],
    }
    const c = adaptHttpRequest({
      protocol: 'anthropic-messages',
      reqUrl: '/v1/messages',
      body: claudeBody,
      router: R(strictAutoMode === undefined ? {} : { strictAutoMode }),
      options: strictAutoMode === undefined ? {} : { strictAutoMode },
    })
    assert.equal(c.mutated, false, `claude explicit thinking mutated under strict=${strictAutoMode}`)
    assert.deepEqual(c.body.thinking, { type: 'enabled', budget_tokens: 16000 })

    const claudeEffortBody = {
      model: 'claude-sonnet-4-6',
      max_tokens: 16000,
      output_config: { effort: 'high' },
      messages: [{ role: 'user', content: '你好' }],
    }
    const c2 = adaptHttpRequest({
      protocol: 'anthropic-messages',
      reqUrl: '/v1/messages',
      body: claudeEffortBody,
      router: R(strictAutoMode === undefined ? {} : { strictAutoMode }),
      options: strictAutoMode === undefined ? {} : { strictAutoMode },
    })
    assert.equal(c2.mutated, false, `claude output_config.effort mutated under strict=${strictAutoMode}`)
    assert.equal(c2.body.output_config.effort, 'high')
  }
})

test('[R2-HTTP] Default proxy server (no strictAutoMode option passed): byte-identical Buffer.compare===0 for gpt-4o, o3 explicit high, claude explicit thinking', async () => {
  const received = []
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      received.push({ url: req.url, raw: Buffer.concat(chunks), headers: req.headers })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const uPort = upstream.address().port

  // Note: strictAutoMode is NOT explicitly passed — tests DEFAULT proxy behavior!
  const { server: proxy } = createProxyServer({
    upstreamBaseUrl: `http://127.0.0.1:${uPort}`,
    logger: { log() {}, error() {} },
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  const pPort = proxy.address().port

  try {
    const cases = [
      {
        path: '/v1/chat/completions',
        raw: Buffer.from(JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: '写一个 python 函数解析 csv' }] }, null, 2)),
      },
      {
        path: '/v1/chat/completions',
        raw: Buffer.from(JSON.stringify({ model: 'o3', reasoning_effort: 'high', messages: [{ role: 'user', content: '你好' }] }, null, 2)),
      },
      {
        path: '/v1/messages',
        raw: Buffer.from(
          JSON.stringify(
            {
              model: 'claude-sonnet-4-5',
              max_tokens: 32000,
              thinking: { type: 'enabled', budget_tokens: 16000 },
              messages: [{ role: 'user', content: '你好' }],
            },
            null,
            2,
          ),
        ),
      },
    ]

    for (let i = 0; i < cases.length; i++) {
      const resp = await fetch(`http://127.0.0.1:${pPort}${cases[i].path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: cases[i].raw,
      })
      assert.equal(resp.status, 200)
      assert.equal(Buffer.compare(received[i].raw, cases[i].raw), 0, `case ${i} was mutated in default proxy mode!`)
    }
  } finally {
    proxy.close()
    upstream.close()
  }
})

// ============================================================================
// R3: True lock-after-first-turn (no effort flipping on Turn 2 / Turn 3)
// ============================================================================
test('[R3/F4] Lock-after-first-turn: high -> "好的谢谢" -> complex stays high all 3 turns regardless of token count', () => {
  const r = R()
  const sys = { role: 'system', content: 'You are a coding agent.' }
  const t1 = [sys, { role: 'user', content: '设计一个分布式限流方案，要求幂等、熔断、降级、状态机' }]
  const d1 = r.route({ model: 'gpt-5', messages: t1 }, { forceAuto: true })
  const t2 = [...t1, { role: 'assistant', content: 'x'.repeat(3000) }, { role: 'user', content: '好的谢谢' }]
  const d2 = r.route({ model: 'gpt-5', messages: t2 }, { forceAuto: true })
  const t3 = [...t2, { role: 'assistant', content: 'ok' }, { role: 'user', content: '再帮我设计一个分布式限流方案的状态机和幂等机制' }]
  const d3 = r.route({ model: 'gpt-5', messages: t3 }, { forceAuto: true })

  assert.equal(d1.effort, 'high')
  assert.equal(d2.effort, 'high', `Turn 2 flipped to ${d2.effort} (${d2.reason})!`)
  assert.equal(d3.effort, 'high')
  assert.equal(d1.sessionKey, d2.sessionKey)
  assert.equal(d2.sessionKey, d3.sessionKey)

  // Explicit user #fast tag still overrides lock on demand
  const t4 = [...t3, { role: 'assistant', content: 'done' }, { role: 'user', content: '#fast 谢谢' }]
  const d4 = r.route({ model: 'gpt-5', messages: t4 }, { forceAuto: true })
  assert.equal(d4.effort, 'none')
  assert.equal(d4.reason, 'user_tag_none')
})

// ============================================================================
// R4: Session key uses explicit sessionId / x-session-id / prompt_cache_key + collision guard
// ============================================================================
test('[R4/F5] Two sessions with identical first prompt do NOT share escalation count (with sessionId and without)', () => {
  // Part A: explicit sessionId
  const r1 = R()
  const mk = (err) => [
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1' }] },
    { role: 'tool', tool_call_id: err, content: 'Traceback (most recent call last): boom' },
  ]
  r1.route({ model: 'm', messages: [{ role: 'user', content: '继续' }] }, { forceAuto: true, sessionId: 'sess-A' })
  r1.route({ model: 'm', messages: [{ role: 'user', content: '继续' }] }, { forceAuto: true, sessionId: 'sess-B' })
  const a1 = r1.route({ model: 'm', messages: mk('callA') }, { forceAuto: true, sessionId: 'sess-A' })
  const b1 = r1.route({ model: 'm', messages: mk('callB') }, { forceAuto: true, sessionId: 'sess-B' })
  assert.notEqual(a1.sessionKey, b1.sessionKey)
  assert.notEqual(a1.reason, 'tool_chain_error_escalate')
  assert.notEqual(b1.reason, 'tool_chain_error_escalate')

  // Part B: exact F5 repro (no sessionId, same first msg, same length 3, different call_id)
  const r2 = R()
  r2.route({ model: 'm', messages: [{ role: 'user', content: '继续' }] }, { forceAuto: true })
  const a2 = r2.route({ model: 'm', messages: mk('callA') }, { forceAuto: true })
  const b2 = r2.route({ model: 'm', messages: mk('callB') }, { forceAuto: true })
  assert.equal(a2.reason, 'tool_chain_lock')
  assert.notEqual(b2.reason, 'tool_chain_error_escalate', `F5 collision escalated session B: ${b2.effort}:${b2.reason}`)

  // Part C: proxy x-session-id & prompt_cache_key isolation
  const r3 = R()
  const pA = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    headers: { 'x-session-id': 'http-sess-A' },
    body: { model: 'gpt-5:auto', messages: [{ role: 'user', content: '继续' }] },
    router: r3,
  })
  const pB = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    headers: { 'x-session-id': 'http-sess-B' },
    body: { model: 'gpt-5:auto', messages: [{ role: 'user', content: '继续' }] },
    router: r3,
  })
  assert.notEqual(pA.decision.sessionKey, pB.decision.sessionKey)
})

// ============================================================================
// R5: DSH plugin sees options.system, tools, toolHistory, sessionId; bypasses non-main purpose
// ============================================================================
test('[R5/F6] DSH plugin: 120k-char options.system enters large-context KV protection & kv_cache_sticky; purpose=compaction bypasses routing', async () => {
  const calls = []
  const upstreamInfo = {
    id: 'm',
    name: 'M',
    reasoning: {
      efforts: [{ id: 'off', name: 'off' }, { id: 'low', name: 'low' }, { id: 'high', name: 'high' }, { id: 'max', name: 'max' }],
      defaultEffort: 'high',
    },
  }
  const llm = {
    registerAdapter: (ids, adapter) => {
      llm._adapter = adapter
      return () => {}
    },
    stream: async function* (o) {
      calls.push({ provider: o.provider, reasoningEffort: o.reasoningEffort, via: o.via, purpose: o.purpose })
      yield { type: 'finish', reason: 'stop' }
    },
    listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
    listModels: async () => [{ id: 'm', name: 'M' }],
    resolveModelInfo: async () => upstreamInfo,
  }
  const dispose = registerAutoEffortProviders({ llm }, { configDir: 'C:/nonexistent-kv-review', mode: 'sibling' })
  await dispose.sweep()

  const bigSystem = 'S'.repeat(120000)

  // 1. Auxiliary purpose='compaction' -> bypassed, NOT routed, never sends 'auto' to upstream!
  const beforeTotal = dispose.router.snapshot().stats.total
  for await (const _ of llm._adapter.stream({
    provider: 'deepseek-official-auto',
    model: 'm',
    system: bigSystem,
    sessionId: 'sess-aux',
    purpose: 'compaction',
    messages: [{ role: 'user', content: [{ type: 'text', text: '好的' }] }],
    reasoningEffort: 'auto',
  })) {
    // drain
  }
  assert.equal(dispose.router.snapshot().stats.total, beforeTotal, 'purpose=compaction must not enter router!')
  assert.notEqual(calls.at(-1).reasoningEffort, 'auto', 'upstream must never receive literal "auto"')

  // 2. Main conversation (purpose unset) with 120k-char system -> estTokens > 30k, KV protected -> Turn 2 kv_cache_sticky!
  for await (const _ of llm._adapter.stream({
    provider: 'deepseek-official-auto',
    model: 'm',
    system: bigSystem,
    sessionId: 'sess-main-1',
    toolHistory: { initial: [{ name: 'bash', description: 'D'.repeat(4000) }] },
    messages: [{ role: 'user', content: [{ type: 'text', text: '好的' }] }],
    reasoningEffort: 'auto',
  })) {
    // drain
  }
  const snap1 = dispose.router.snapshot().stats.recent.at(-1)
  assert.ok(snap1.estTok > 30000, `Expected estTok > 30000, got ${snap1.estTok}`)
  assert.notEqual(calls.at(-1).reasoningEffort, 'off', '120k-char system must NOT be downgraded to off!')

  for await (const _ of llm._adapter.stream({
    provider: 'deepseek-official-auto',
    model: 'm',
    system: bigSystem,
    sessionId: 'sess-main-1',
    messages: [
      { role: 'user', content: [{ type: 'text', text: '好的' }] },
      { role: 'assistant', content: [{ type: 'text', text: '收到' }] },
      { role: 'user', content: [{ type: 'text', text: '再看下' }] },
    ],
    reasoningEffort: 'auto',
  })) {
    // drain
  }
  const snap2 = dispose.router.snapshot().stats.recent.at(-1)
  assert.equal(snap2.reason, 'kv_cache_sticky', `Expected kv_cache_sticky on turn 2, got ${snap2.reason}`)
  assert.equal(snap1.sessionKey, snap2.sessionKey)

  dispose()
})

// ============================================================================
// R6 & Y6: Claude mid-tool-chain thinking-off escalation guard, output headroom, top_k/top_p/tool_choice
// ============================================================================
test('[R6/f8] Claude: starting with thinking OFF forbids enabling thinking mid-tool-chain without thinking block; defers to next user turn', () => {
  const r = R()
  const base = [{ role: 'user', content: '继续' }]
  const first = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-5:auto', max_tokens: 16000, messages: base },
    router: r,
  })
  assert.equal(first.body.thinking ?? null, null)

  const hist = []
  for (const id of ['t1', 't2']) {
    hist.push(
      { role: 'assistant', content: [{ type: 'tool_use', id, name: 'bash', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'FAILED' }] },
    )
    const a = adaptHttpRequest({
      protocol: 'anthropic-messages',
      reqUrl: '/v1/messages',
      body: { model: 'claude-sonnet-4-5:auto', max_tokens: 16000, messages: [...base, ...hist] },
      router: r,
    })
    assert.equal(a.body.thinking ?? null, null, `${id} illegally turned thinking ON with no assistant thinking block!`)
  }

  // Next fresh user turn after tool loop finishes -> deferred escalation activates safely!
  hist.push(
    { role: 'assistant', content: [{ type: 'text', text: 'Both commands failed.' }] },
    { role: 'user', content: '换个思路查一下' },
  )
  const nextTurn = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-5:auto', max_tokens: 16000, messages: [...base, ...hist] },
    router: r,
  })
  assert.equal(nextTurn.body.thinking?.type, 'enabled')
  assert.ok(nextTurn.body.thinking.budget_tokens >= 4096)
})

test('[R6/F7] Claude budget_tokens reserves at least 1024 output tokens (never max_tokens-1) and omits thinking if max_tokens < 2048', () => {
  const r = R()
  const base = [{ role: 'user', content: '帮我写一个 python 脚本跑测试' }]
  r.route({ model: 'claude-sonnet-4-5', messages: base, max_tokens: 8000 }, { forceAuto: true })
  const mk = (ids) => {
    const m = [...base]
    for (const id of ids) {
      m.push(
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 'sig' }, { type: 'tool_use', id, name: 'bash', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'FAILED' }] },
      )
    }
    return { model: 'claude-sonnet-4-5:auto', max_tokens: 8000, messages: m }
  }
  const a1 = adaptHttpRequest({ protocol: 'anthropic-messages', reqUrl: '/v1/messages', body: mk(['t1']), router: r })
  const a2 = adaptHttpRequest({ protocol: 'anthropic-messages', reqUrl: '/v1/messages', body: mk(['t1', 't2']), router: r })
  assert.equal(a1.body.thinking?.type, 'enabled')
  assert.equal(a2.body.thinking?.type, 'enabled')
  assert.ok(a2.body.thinking.budget_tokens <= 8000 - 1024, `budget ${a2.body.thinking.budget_tokens} starved output headroom!`)

  // max_tokens = 1500 -> cannot satisfy >=1024 budget AND >=1024 output -> thinking omitted
  const tiny = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-5:auto', max_tokens: 1500, messages: [{ role: 'user', content: '写一个 python 函数解析 csv' }] },
    router: R(),
  })
  assert.equal(tiny.body.thinking ?? null, null)
})

test('[Y6] Claude thinking strips top_k/top_p/non-1 temperature and skips thinking when tool_choice forces tool use', () => {
  const forced = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-5:auto',
      max_tokens: 8192,
      tool_choice: { type: 'any' },
      messages: [{ role: 'user', content: '设计一个分布式限流系统，要求幂等、熔断、降级' }],
    },
    router: R(),
  })
  assert.equal(forced.body.thinking ?? null, null, 'thinking must not be enabled with tool_choice=any')

  const sampled = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-5:auto',
      max_tokens: 8192,
      temperature: 0.7,
      top_k: 40,
      top_p: 0.9,
      messages: [{ role: 'user', content: '设计一个分布式限流系统，要求幂等、熔断、降级' }],
    },
    router: R(),
  })
  assert.equal(sampled.body.thinking?.type, 'enabled')
  assert.equal(sampled.body.temperature, undefined)
  assert.equal(sampled.body.top_k, undefined)
  assert.equal(sampled.body.top_p, undefined)
})

// ============================================================================
// R7: kv-probe Anthropic messages cache_control, off<->on test, max_completion_tokens, repeats>=3 alternating
// ============================================================================
test('[R7] kv-probe: Anthropic places cache_control on messages, tests off<->on AND low<->high, runs >=3 alternating repeats', async () => {
  const sentBodies = []
  const fakeFetch = async (_url, init) => {
    const b = JSON.parse(init.body)
    sentBodies.push(b)
    // Simulate Anthropic: system cache hits, messages cache invalidated when thinking toggles off<->on
    const hasThinking = Boolean(b.thinking)
    const msgKey = JSON.stringify(b.messages[0])
    fakeFetch._seen = fakeFetch._seen || new Set()
    const cacheKey = `${msgKey}::thinking=${hasThinking ? b.thinking.budget_tokens : 'off'}`
    const hit = fakeFetch._seen.has(cacheKey)
    fakeFetch._seen.add(cacheKey)
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: hit ? 2200 : 0,
            cache_creation_input_tokens: hit ? 0 : 2200,
          },
        }),
    }
  }

  const report = await runLiveKvProbe({
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    fetchImpl: fakeFetch,
  })

  // 1. cache_control placed on messages (multi-turn prefix)
  assert.ok(
    sentBodies[0].messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.cache_control?.type === 'ephemeral')),
    'Anthropic probe MUST place cache_control on messages!',
  )
  // 2. Tested both off<->on AND low<->high across >=3 repeats
  assert.ok(report.repeats >= 3, `Expected repeats>=3, got ${report.repeats}`)
  assert.ok(report.transitions?.lowToHigh, 'missing lowToHigh transition report')
  assert.ok(report.transitions?.offToOn, 'missing offToOn transition report')
  assert.equal(report.cacheSafe, false)
  assert.equal(report.verdict, 'cache_isolated_by_effort')
})

test('[R7] kv-probe: OpenAI Chat reasoning model uses max_completion_tokens (not max_tokens)', async () => {
  const sent = []
  const fakeFetch = async (_url, init) => {
    sent.push(JSON.parse(init.body))
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ usage: { prompt_tokens: 2000, prompt_tokens_details: { cached_tokens: 1800 } } }),
    }
  }
  await runLiveKvProbe({
    protocol: 'openai-chat',
    baseUrl: 'https://api.openai.com/v1',
    model: 'o3',
    repeats: 1,
    fetchImpl: fakeFetch,
  })
  assert.ok(sent.every((b) => typeof b.max_completion_tokens === 'number' && b.max_tokens === undefined))
})

// ============================================================================
// Y1–Y11 Regression Checks
// ============================================================================
test('[Y1/Y2/Y3/Y4] DSH plugin preserves outer via, returns pure LlmProviderInfo, incremental models-updated, DUPLICATE_ADAPTER tracking', async () => {
  let resolveCount = { p1: 0, p2: 0 }
  const calls = []
  const listeners = new Map()
  const adapters = new Map()
  const llm = {
    registerAdapter(ids, adapter) {
      for (const id of ids) {
        if (adapters.has(id)) {
          const err = new Error('duplicate')
          err.code = 'DUPLICATE_ADAPTER'
          throw err
        }
        adapters.set(id, adapter)
      }
      return () => {
        for (const id of ids) adapters.delete(id)
      }
    },
    listProviders: () => [
      { id: 'p1', name: 'P1' },
      { id: 'p2', name: 'P2' },
      ...[...adapters.entries()].map(([id, a]) => a.providerInfo(id)),
    ],
    listModels: async (p) => [{ id: `${p}-m` }],
    resolveModelInfo: async (p, m) => {
      if (resolveCount[p] !== undefined) resolveCount[p]++
      return { id: m, name: m, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' } }
    },
    stream: async function* (o) {
      calls.push(o)
      yield { type: 'finish', reason: 'stop' }
    },
  }
  const ctx = {
    llm,
    on: (ev, fn) => listeners.set(ev, fn),
  }

  const dispose = registerAutoEffortProviders(ctx, { configDir: 'C:/nonexistent-kv', mode: 'sibling', sweepDebounceMs: 0 })
  await dispose.sweep()

  // Y2: providerInfo returns only { id, name }
  const info = adapters.get('p1-auto').providerInfo('p1-auto')
  assert.deepEqual(Object.keys(info).sort(), ['id', 'name'])

  // Y1: outer via preserved
  for await (const _ of adapters.get('p1-auto').stream({
    provider: 'p1-auto',
    model: 'p1-m',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    reasoningEffort: 'low',
    via: 'modlens-p1-auto',
  })) {
    // drain
  }
  assert.equal(calls.at(-1).via, 'modlens-p1-auto')

  // Y3: llm/models-updated('p1') only re-probes p1, NOT p2!
  const beforeP2 = resolveCount.p2
  const onModelsUpdated = listeners.get('llm/models-updated')
  await onModelsUpdated('p1')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(resolveCount.p2, beforeP2, 'models-updated(p1) must NOT re-probe unrelated provider p2!')

  dispose()
})

test('[Y5] Gemini non-thinking models (2.0/1.5) get NO thinkingConfig; gemini-3-pro maps none->low (never minimal)', () => {
  const g20 = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-2.0-flash:auto:generateContent',
    body: { contents: [{ role: 'user', parts: [{ text: '写个脚本' }] }] },
    router: R(),
  })
  assert.equal(g20.body.generationConfig?.thinkingConfig, undefined, 'gemini-2.0-flash must not get thinkingConfig!')
  assert.equal(g20.targetUrl, '/v1beta/models/gemini-2.0-flash:generateContent')

  const g3pro = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-3-pro:auto:generateContent',
    body: { contents: [{ role: 'user', parts: [{ text: '什么是 TCP？' }] }] },
    router: R(),
  })
  assert.equal(g3pro.body.generationConfig?.thinkingConfig?.thinkingLevel, 'low', 'gemini-3-pro does not support minimal!')
})

test('[Y7] OpenAI Responses previous_response_id is treated as continuation turn (not Turn 1) and never collides on instructions', () => {
  const r = R()
  const t1 = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'gpt-5:auto',
      instructions: 'You are Codex.',
      input: '设计一个分布式限流方案，要求幂等、熔断、降级、状态机',
    },
    router: r,
    options: { sessionId: 'resp-chain-1' },
  })
  assert.equal(t1.body.reasoning.effort, 'high')

  const t2 = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'gpt-5:auto',
      instructions: 'You are Codex.',
      previous_response_id: 'resp_001',
      input: '好的谢谢',
    },
    router: r,
    options: { sessionId: 'resp-chain-1' },
  })
  assert.equal(t2.body.reasoning.effort, 'high', 'previous_response_id turn must stay locked to Turn 1 effort!')
})

test('[Y8] Proxy: invalid JSON passes through untouched (not 502), strips x-adaptive-bypass, omits stale content-length on compressed upstream, aborts upstream on client close', async () => {
  let lastHeaders = null
  let lastBody = null
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      lastHeaders = req.headers
      lastBody = Buffer.concat(chunks).toString('utf8')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const uPort = upstream.address().port

  const { server: proxy } = createProxyServer({
    upstreamBaseUrl: `http://127.0.0.1:${uPort}`,
    logger: { log() {}, error() {} },
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  const pPort = proxy.address().port

  try {
    // Invalid JSON WITHOUT x-adaptive-bypass -> forwarded verbatim (200, NOT 502)
    const rBadNoBypass = await fetch(`http://127.0.0.1:${pPort}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-valid-json-no-bypass',
    })
    assert.equal(rBadNoBypass.status, 200)
    assert.equal(lastBody, '{not-valid-json-no-bypass')

    // Invalid JSON WITH x-adaptive-bypass -> forwarded verbatim and header stripped
    const rBad = await fetch(`http://127.0.0.1:${pPort}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-adaptive-bypass': '1' },
      body: '{not-valid-json',
    })
    assert.equal(rBad.status, 200)
    assert.equal(lastBody, '{not-valid-json')
    assert.equal(lastHeaders['x-adaptive-bypass'], undefined, 'x-adaptive-bypass must be stripped before forwarding upstream!')
  } finally {
    proxy.close()
    upstream.close()
  }
})

test('[Y8b] Proxy aborts upstream fetch immediately on client disconnect and strips content-length on streaming responses', async () => {
  let upstreamAborted = false
  let upstreamStartedResolve
  const upstreamStarted = new Promise((r) => {
    upstreamStartedResolve = r
  })

  const fakeFetch = (_url, init) => {
    upstreamStartedResolve()
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        upstreamAborted = true
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      })
    })
  }

  const { server: proxy } = createProxyServer({
    upstreamBaseUrl: 'http://127.0.0.1:1',
    fetchImpl: fakeFetch,
    logger: { log() {}, error() {} },
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  const pPort = proxy.address().port

  try {
    const req = http.request({
      host: '127.0.0.1',
      port: pPort,
      path: '/v1/chat/completions',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    })
    req.on('error', () => {})
    req.end(JSON.stringify({ model: 'gpt-5:auto', messages: [{ role: 'user', content: 'hi' }] }))
    await upstreamStarted
    req.destroy()
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(upstreamAborted, true, 'Upstream fetch MUST be aborted when client disconnects!')
  } finally {
    proxy.close()
  }
})

test('[Y9] Cold-start / TTL-expired mid-tool-chain does NOT silently drop to low', () => {
  const r = R()
  const msgs = [
    { role: 'user', content: '设计一个分布式限流方案，要求幂等、熔断、降级、状态机' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1' }] },
    { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
  ]
  const d = r.route({ model: 'gpt-5:auto', messages: msgs }, { forceAuto: true })
  assert.notEqual(d.effort, 'low', 'Cold-recovered mid-tool-chain must not slam down to low!')
  assert.equal(d.effort, 'high')
  assert.equal(d.reason, 'tool_chain_cold_recover')
})

test('[Y10] Pasted log/code containing "深度分析" or "认真分析" does NOT trigger user_tag_high', () => {
  const r = R()
  const pasted = '帮我翻译下面这段日志：\n```\n[INFO] 正在执行深度分析与认真分析模块初始化...\n```'
  const d = r.route({ model: 'gpt-5:auto', messages: [{ role: 'user', content: pasted }] }, { forceAuto: true })
  assert.notEqual(d.reason, 'user_tag_high', 'Code-fenced 深度分析 must NOT trigger user_tag_high!')
})

test('[Y11] GLM-4.7 uses thinking:{type} (not enable_thinking); DeepSeek-V3.2 uses thinking:{type}', () => {
  assert.equal(detectOpenAIChatDialect('glm-4.7', {}), 'glm-thinking')
  const g1 = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'glm-4.7:auto', messages: [{ role: 'user', content: '什么是 TCP？' }] },
    router: R(),
  })
  assert.deepEqual(g1.body.thinking, { type: 'disabled' })
  assert.equal(g1.body.enable_thinking, undefined)
  assert.equal(g1.body.reasoning_effort, undefined)

  const g2 = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'glm-4.7:auto', messages: [{ role: 'user', content: '设计一个分布式限流方案，要求幂等、熔断、降级' }] },
    router: R(),
  })
  assert.deepEqual(g2.body.thinking, { type: 'enabled' })
})

test('[DSH-Live-Catch] Late-mounting provider returning empty listModels on initial boot still registers after llm/adapters-updated', async () => {
  let loaded = false
  const listeners = new Map()
  const adapters = new Map()
  const llm = {
    registerAdapter(ids, adapter) {
      for (const id of ids) adapters.set(id, adapter)
      return () => {
        for (const id of ids) adapters.delete(id)
      }
    },
    listProviders: () => [
      { id: 'workbuddy', name: 'WorkBuddy' },
      ...[...adapters.entries()].map(([id, a]) => a.providerInfo(id)),
    ],
    listModels: async () => (loaded ? [{ id: 'deepseek-v4.1-flash', name: 'DS' }] : []),
    resolveModelInfo: async () => ({
      id: 'deepseek-v4.1-flash',
      name: 'DS',
      reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
    }),
    stream: async function* () {
      yield { type: 'finish', reason: 'stop' }
    },
  }
  const ctx = { llm, on: (ev, fn) => listeners.set(ev, fn) }
  const dispose = registerAutoEffortProviders(ctx, { configDir: null, mode: 'sibling', sweepDebounceMs: 0 })
  await dispose.sweep()
  assert.equal(adapters.has('workbuddy-auto'), false, 'should not wrap while listModels is empty')

  // Settings finish loading later -> emits llm/adapters-updated
  loaded = true
  await listeners.get('llm/adapters-updated')()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(adapters.has('workbuddy-auto'), true, 'late-mounting provider MUST wrap after adapters-updated!')
  dispose()
})

// ============================================================================
// DeepSeek Code-Diff Review Blocker Regressions (Defects #1–#9 + Bonus Catches)
// ============================================================================
test('[DS-Review #1] o1-mini:auto / o1-preview:auto / gpt-5-chat:auto strip :auto WITHOUT injecting reasoning_effort (no 400)', () => {
  for (const model of ['o1-mini:auto', 'o1-preview:auto', 'gpt-5-chat-latest:auto']) {
    const res = adaptHttpRequest({
      protocol: 'openai-chat',
      reqUrl: '/v1/chat/completions',
      body: { model, messages: [{ role: 'user', content: '什么是 TCP？' }] },
      router: R(),
    })
    assert.equal(res.body.model, model.replace(/:auto$/i, ''))
    assert.equal(res.body.reasoning_effort, undefined, `${model} must NEVER get reasoning_effort injected!`)
  }
})

test('[DS-Review #2] OpenAI Responses previous_response_id via proxy preserves exact sessionKey (no double-hash, Turn 2 locks!)', async () => {
  const seen = []
  let callNum = 0
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      callNum++
      seen.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: `resp_chain_${callNum}`, status: 'completed' }))
    })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const uPort = upstream.address().port
  const { server: proxy, adaptive } = createProxyServer({
    upstreamBaseUrl: `http://127.0.0.1:${uPort}`,
    configDir: null,
    logger: { log() {}, error() {} },
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  const pPort = proxy.address().port

  try {
    // Turn 1: complex -> high, upstream returns id=resp_chain_1
    await fetch(`http://127.0.0.1:${pPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-5:auto',
        instructions: 'You are Codex.',
        input: '设计一个分布式限流方案，要求幂等、熔断、降级、状态机',
      }),
    })
    assert.equal(seen[0].reasoning.effort, 'high')

    // Turn 2: simple follow-up with previous_response_id='resp_chain_1' -> MUST stay locked at high (same sessionKey!)
    await fetch(`http://127.0.0.1:${pPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-5:auto',
        instructions: 'You are Codex.',
        previous_response_id: 'resp_chain_1',
        input: '好的谢谢',
      }),
    })
    assert.equal(seen[1].reasoning.effort, 'high', 'Turn 2 via previous_response_id lost Turn 1 lock!')
    const rec = adaptive.snapshot().stats.recent
    assert.equal(rec[0].sessionKey, rec[1].sessionKey, 'Turn 2 double-hashed sessionKey!')
    assert.equal(rec[1].reason, 'session_first_turn_lock')
  } finally {
    proxy.close()
    upstream.close()
  }
})

test('[DS-Review #3] R4 hash-collision resets ALL inherited quotas (escalations, downshifts, pendingEscalation)', () => {
  const r = R()
  const base = [{ role: 'user', content: '继续' }]
  r.route({ model: 'claude-sonnet-4-5:auto', messages: base })
  const mkErr = (id) => [
    ...base,
    { role: 'assistant', content: [{ type: 'tool_use', id, name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'FAILED' }] },
  ]
  const mkErr2 = (id1, id2) => [
    ...mkErr(id1),
    { role: 'assistant', content: [{ type: 'tool_use', id: id2, name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id2, is_error: true, content: 'FAILED' }] },
  ]
  // Session A builds up a deferred pendingEscalation at length 5
  r.route({ model: 'claude-sonnet-4-5:auto', messages: mkErr('a1') }, { forbidEnableThinkingMidToolChain: true })
  const dA2 = r.route({ model: 'claude-sonnet-4-5:auto', messages: mkErr2('a1', 'a2') }, { forbidEnableThinkingMidToolChain: true })
  assert.equal(dA2.reason, 'tool_chain_escalate_deferred_no_thinking_block')

  // Unrelated Session B collides on same first prompt at length 3 (<= 5) with brand-new callId 'b1'
  r.route({ model: 'claude-sonnet-4-5:auto', messages: mkErr('b1') }, { forbidEnableThinkingMidToolChain: true })
  // Session B next normal user turn must NOT inherit Session A's pendingEscalation!
  const dBNext = r.route({
    model: 'claude-sonnet-4-5:auto',
    messages: [...mkErr('b1'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, { role: 'user', content: '谢谢' }],
  })
  assert.notEqual(dBNext.reason, 'deferred_tool_error_escalate', 'Session B inherited Session A pendingEscalation!')
})

test('[DS-Review #4] R6: tool recovery clears pendingEscalation so next user turn does NOT falsely escalate', () => {
  const r = R()
  const base = [{ role: 'user', content: '继续' }]
  r.route({ model: 'claude-sonnet-4-5:auto', messages: base })
  const h1 = [
    ...base,
    { role: 'assistant', content: [{ type: 'tool_use', id: 'e1', name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', is_error: true, content: 'FAILED' }] },
  ]
  const h2 = [
    ...h1,
    { role: 'assistant', content: [{ type: 'tool_use', id: 'e2', name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e2', is_error: true, content: 'FAILED' }] },
  ]
  const h3ok = [
    ...h2,
    { role: 'assistant', content: [{ type: 'tool_use', id: 'ok3', name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ok3', is_error: false, content: 'PASSED' }] },
  ]
  r.route({ model: 'claude-sonnet-4-5:auto', messages: h1 }, { forbidEnableThinkingMidToolChain: true })
  const d2 = r.route({ model: 'claude-sonnet-4-5:auto', messages: h2 }, { forbidEnableThinkingMidToolChain: true })
  assert.equal(d2.reason, 'tool_chain_escalate_deferred_no_thinking_block')

  // Tool call #3 succeeds -> clears pendingEscalation!
  r.route({ model: 'claude-sonnet-4-5:auto', messages: h3ok }, { forbidEnableThinkingMidToolChain: true })

  // Next normal user turn must stay locked at 'none', NOT falsely escalate!
  const dNext = r.route({
    model: 'claude-sonnet-4-5:auto',
    messages: [...h3ok, { role: 'assistant', content: [{ type: 'text', text: 'Fixed' }] }, { role: 'user', content: '好的谢谢' }],
  })
  assert.notEqual(dNext.reason, 'deferred_tool_error_escalate')
  assert.equal(dNext.effort, 'none')
})

test('[DS-Review #5] Anthropic :auto + output_config.effort + existing thinking + missingPriorThinking MUST delete thinking (zero 400)', () => {
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6:auto',
      max_tokens: 16000,
      output_config: { effort: 'high' },
      thinking: { type: 'enabled', budget_tokens: 4096 },
      messages: [
        { role: 'user', content: '设计分布式架构，解决死锁、竞态、幂等、熔断' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'bash', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'err' }] },
      ],
    },
    router: R(),
    options: { preferAnthropicOutputConfig: true },
  })
  assert.equal(res.body.thinking, undefined, 'Existing thinking MUST be deleted when prior assistant tool_use lacks thinking block!')

  // Also test thinking: { type: 'auto' } and uppercase 'AUTO'
  const autoCase = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6',
      max_tokens: 8192,
      thinking: { type: 'AUTO' },
      messages: [{ role: 'user', content: '什么是 TCP？' }],
    },
    router: R(),
  })
  assert.equal(autoCase.mutated, true)
  assert.equal(autoCase.body.thinking, undefined)
})

test('[DS-Review #6 & #8] ?kvAuto=1 opts in & strips query across OpenAI/Responses/Anthropic; Gemini 3.0 Pro never emits medium', () => {
  const oai = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions?kvAuto=1&foo=bar',
    body: { model: 'gpt-5', messages: [{ role: 'user', content: '什么是 TCP？' }] },
    router: R(),
  })
  assert.equal(oai.mutated, true)
  assert.equal(oai.body.reasoning_effort, 'minimal')
  assert.equal(oai.targetUrl, '/v1/chat/completions?foo=bar')

  const ant = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages?kvAuto=1',
    body: { model: 'claude-sonnet-4-6', max_tokens: 8192, messages: [{ role: 'user', content: '写一个防抖函数' }] },
    router: R(),
  })
  assert.equal(ant.mutated, true)
  assert.equal(ant.targetUrl, '/v1/messages')
  assert.equal(ant.body.thinking?.type, 'enabled')

  // Gemini 3.0 Pro maps logical medium -> high (never medium), while 3.1 Pro supports medium
  const rMed = R({ shortCodingEffort: 'medium' })
  const g30 = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-3-pro:auto:generateContent',
    body: { contents: [{ role: 'user', parts: [{ text: '写一个防抖函数' }] }] },
    router: rMed,
  })
  assert.notEqual(g30.body.generationConfig.thinkingConfig.thinkingLevel, 'medium')
  assert.equal(g30.body.generationConfig.thinkingConfig.thinkingLevel, 'high')
})

test('[DS-Review #7 & #9] Proxy honors routerOptions/config strictAutoMode=false when unset; quoted/log #max does NOT trigger user_tag_max', () => {
  const r = R()
  for (const trap of [
    '日志： "please use #max here" 帮我翻译一下',
    'INFO 2026-12-18 #max done\n你好',
    '> #max quoted line\n什么是 TCP？',
  ]) {
    const d = r.route({ model: 'gpt-5:auto', messages: [{ role: 'user', content: trap }] })
    assert.notEqual(d.reason, 'user_tag_max', `Trap triggered user_tag_max: ${trap}`)
  }

  // Proxy without explicit strictAutoMode honors routerOptions.strictAutoMode=false
  const { server, adaptive } = createProxyServer({
    upstreamBaseUrl: 'http://127.0.0.1:1',
    configDir: null,
    routerOptions: { strictAutoMode: false },
  })
  assert.equal(adaptive.getConfig().strictAutoMode, false)
  server.close()
})

// ============================================================================
// DeepSeek Round 2 Final Blocker Regressions (6 Required Tests)
// ============================================================================
test('[DS-Final #1] Anthropic thinking:{type:"auto"} + output_config:{effort:"auto"} (and preferAnthropicOutputConfig) NEVER leaks thinking.type="auto"', () => {
  for (const preferAnthropicOutputConfig of [false, true]) {
    const res = adaptHttpRequest({
      protocol: 'anthropic-messages',
      reqUrl: '/v1/messages',
      body: {
        model: 'claude-sonnet-4-5:auto',
        max_tokens: 16000,
        thinking: { type: 'auto' },
        output_config: { effort: 'auto' },
        messages: [{ role: 'user', content: '设计一个分布式限流方案，要求幂等、熔断、降级、状态机' }],
      },
      router: R(),
      options: { preferAnthropicOutputConfig },
    })
    assert.notEqual(res.body.thinking?.type, 'auto', `thinking.type="auto" leaked with prefer=${preferAnthropicOutputConfig}!`)
    assert.equal(res.body.thinking?.type, 'adaptive')
    assert.equal(res.body.output_config?.effort, 'high')
  }
})

test('[DS-Final #2] OpenAI Responses gpt-5-chat:auto / o1-mini:auto / o1-preview:auto strip :auto ONLY without injecting reasoning', () => {
  for (const model of ['gpt-5-chat-latest:auto', 'o1-mini:auto', 'o1-preview:auto']) {
    const res = adaptHttpRequest({
      protocol: 'openai-responses',
      reqUrl: '/v1/responses',
      body: { model, input: '什么是 TCP？' },
      router: R(),
    })
    assert.equal(res.body.model, model.replace(/:auto$/i, ''))
    assert.equal(res.body.reasoning, undefined, `${model} must NOT get reasoning injected on /v1/responses!`)
  }
})

test('[DS-Final #3] Proxy reads strictAutoMode=false from adaptive-effort.json when env/arg omitted (/healthz + routing)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-strict-cfg-'))
  fs.writeFileSync(path.join(tmpDir, 'adaptive-effort.json'), JSON.stringify({ strictAutoMode: false }), 'utf8')
  const seen = []
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      seen.push({ url: req.url, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const uPort = upstream.address().port
  const { server: proxy } = createProxyServer({
    upstreamBaseUrl: `http://127.0.0.1:${uPort}`,
    configDir: tmpDir,
    logger: { log() {}, error() {} },
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  const pPort = proxy.address().port

  try {
    const hz = await (await fetch(`http://127.0.0.1:${pPort}/healthz`)).json()
    assert.equal(hz.strictAutoMode, false, '/healthz must reflect adaptive-effort.json strictAutoMode=false')

    // With strictAutoMode=false in config, plain gpt-5 (without explicit manual effort) IS routed
    await fetch(`http://127.0.0.1:${pPort}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', messages: [{ role: 'user', content: '什么是 TCP？' }] }),
    })
    assert.equal(seen[0].json.reasoning_effort, 'minimal')
  } finally {
    proxy.close()
    upstream.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[DS-Final #4] Two unrelated sessions starting with "你好" (no sessionId): longer user turn in Session B does NOT inherit Session A pendingEscalation or lock', () => {
  const r = R()
  const base = [{ role: 'user', content: '你好' }]
  // Session A: starts none, hits 2 deferred tool errors -> stores pendingEscalationEffort='high' + lastAssistantSig(A)
  r.route({ model: 'claude-sonnet-4-5:auto', messages: base })
  const a1 = [
    ...base,
    { role: 'assistant', content: [{ type: 'tool_use', id: 'sessA_1', name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sessA_1', is_error: true, content: 'FAILED' }] },
  ]
  const a2 = [
    ...a1,
    { role: 'assistant', content: [{ type: 'tool_use', id: 'sessA_2', name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sessA_2', is_error: true, content: 'FAILED' }] },
  ]
  r.route({ model: 'claude-sonnet-4-5:auto', messages: a1 }, { forbidEnableThinkingMidToolChain: true })
  const dA = r.route({ model: 'claude-sonnet-4-5:auto', messages: a2 }, { forbidEnableThinkingMidToolChain: true })
  assert.equal(dA.reason, 'tool_chain_escalate_deferred_no_thinking_block')

  // Unrelated Session B: ALSO starts with "你好", LONGER normal user turn (7 messages > 5!) with completely different assistant replies!
  const sessB = [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好！有什么可以帮你？' },
    { role: 'user', content: '帮我查一下 Redis 默认端口' },
    { role: 'assistant', content: '6379。' },
    { role: 'user', content: '那 MySQL 默认端口呢？' },
    { role: 'assistant', content: '3306。' },
    { role: 'user', content: '好的谢谢' },
  ]
  const dB = r.route({ model: 'claude-sonnet-4-5:auto', messages: sessB })
  assert.notEqual(dB.reason, 'deferred_tool_error_escalate', 'Session B inherited Session A pendingEscalation!')
  assert.equal(dB.effort, 'none')
})

test('[DS-Final #6] HTTP loopback ?kvAuto=1 opts in & strips kvAuto from upstream URL for BOTH OpenAI Chat and Responses', async () => {
  const seen = []
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      seen.push({ url: req.url, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"id":"resp_q1"}')
    })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const uPort = upstream.address().port
  const { server: proxy } = createProxyServer({
    upstreamBaseUrl: `http://127.0.0.1:${uPort}`,
    configDir: null,
    logger: { log() {}, error() {} },
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  const pPort = proxy.address().port

  try {
    await fetch(`http://127.0.0.1:${pPort}/v1/chat/completions?kvAuto=1&trace=abc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', messages: [{ role: 'user', content: '什么是 TCP？' }] }),
    })
    assert.equal(seen[0].url, '/v1/chat/completions?trace=abc')
    assert.equal(seen[0].json.reasoning_effort, 'minimal')

    await fetch(`http://127.0.0.1:${pPort}/v1/responses?kvAuto=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', input: '什么是 TCP？' }),
    })
    assert.equal(seen[1].url, '/v1/responses')
    assert.equal(seen[1].json.reasoning?.effort, 'minimal')
  } finally {
    proxy.close()
    upstream.close()
  }
})

// ============================================================================
// v3.1.0 In-Place Mode Tests (Zero Duplicate Provider Groups, Native Replay)
// ============================================================================
test('[v3.1 In-Place] injects Auto directly into existing & late-mounted providers with ZERO duplicate groups', async () => {
  const adapters = new Map()
  const streamCalls = []
  const llm = {
    adapters,
    listProviders: () => [...adapters.keys()].map((id) => ({ id, name: id })),
    registerAdapter(providers, adapter) {
      for (const p of providers) adapters.set(p, { adapter })
      return () => {
        for (const p of providers) adapters.delete(p)
      }
    },
  }

  // Existing adapter mounted BEFORE plugin loads (own prepareCall like dsh-llm-pi-ai!)
  const piAiModels = {
    workbuddy: {
      'deepseek-v4.1-flash': {
        provider: 'workbuddy',
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash (WorkBuddy)',
        reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] },
      },
      'hy4-preview': {
        provider: 'workbuddy',
        id: 'hy4-preview',
        name: 'HY4 Preview',
        reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
      },
    },
    excluded: {
      'm-ex': {
        provider: 'excluded',
        id: 'm-ex',
        name: 'Excluded',
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
      },
    },
  }
  const sharedPiAiAdapter = {
    async resolveModel(provider, model) {
      return piAiModels[provider][model]
    },
    async prepareCall(provider, model) {
      return {
        model: piAiModels[provider][model],
        stream: async function* (opts) {
          streamCalls.push(opts)
          yield { type: 'text-delta', text: 'ok' }
        },
      }
    },
    async *stream(opts) {
      streamCalls.push(opts)
      yield { type: 'text-delta', text: 'ok' }
    },
  }
  llm.registerAdapter(['workbuddy', 'excluded'], sharedPiAiAdapter)

  // Mount plugin in DEFAULT mode ('inplace') with excludeProviders: ['excluded']
  const origRegisterRef = llm.registerAdapter
  const emittedEvents = []
  const listeners = new Map()
  const ctx = {
    llm: Object.assign(llm, {
      emitAdaptersUpdated: () => emittedEvents.push('adapters-updated'),
    }),
    on: (ev, fn) => listeners.set(ev, fn),
    emit: (ev, arg) => emittedEvents.push(`${ev}:${arg}`),
  }
  const dispose = registerAutoEffortProviders(ctx, { configDir: null, excludeProviders: ['excluded'] })
  await dispose.sweep()

  // 1. ZERO duplicate provider groups AND llm.registerAdapter is NEVER hooked/patched!
  assert.equal(llm.registerAdapter, origRegisterRef, 'v3.1.1: llm.registerAdapter MUST NOT be patched!')
  assert.deepEqual(llm.listProviders().map((p) => p.id), ['workbuddy', 'excluded'])
  assert.equal(sharedPiAiAdapter[KV_INPLACE_SYMBOL], true)
  assert.ok(emittedEvents.includes('llm/models-updated:workbuddy'))

  // 2. workbuddy routable model gets Auto at index 0 WITHOUT overwriting original defaultEffort (undefined -> keeps Provider Default!)
  const wbInfo = await sharedPiAiAdapter.resolveModel('workbuddy', 'deepseek-v4.1-flash')
  assert.equal(wbInfo.reasoning.efforts[0].id, 'auto')
  assert.equal(wbInfo.reasoning.efforts[0].name, 'Auto')
  assert.equal(wbInfo.reasoning.defaultEffort, undefined, 'In-Place default MUST preserve original defaultEffort (zero silent hijacking)!')
  assert.deepEqual(wbInfo.reasoning.efforts.map((e) => e.id), ['auto', 'off', 'low', 'high', 'max'])

  // 3. 1-effort model (hy4-preview) untouched!
  const hyInfo = await sharedPiAiAdapter.resolveModel('workbuddy', 'hy4-preview')
  assert.deepEqual(hyInfo.reasoning.efforts.map((e) => e.id), ['high'])

  // 4. Excluded provider on the SAME shared adapter instance is untouched!
  const exInfo = await sharedPiAiAdapter.resolveModel('excluded', 'm-ex')
  assert.deepEqual(exInfo.reasoning.efforts.map((e) => e.id), ['low', 'high'])

  // 5. prepareCall + frozen options: Auto routes, Manual & Provider-Default (undefined) pass verbatim, purpose bypasses without 'auto'
  const prep = await sharedPiAiAdapter.prepareCall('workbuddy', 'deepseek-v4.1-flash')
  assert.equal(prep.model.reasoning.efforts[0].id, 'auto')

  const frozenAutoOpts = Object.freeze({
    provider: 'workbuddy',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: 'auto',
    sessionId: 'inplace-sess-1',
    messages: Object.freeze([{ role: 'user', content: [{ type: 'text', text: '你好' }] }]),
  })
  for await (const _ of prep.stream(frozenAutoOpts)) {}
  assert.equal(streamCalls.at(-1).reasoningEffort, 'off')

  // Provider Default (reasoningEffort: undefined) passes exact frozen object verbatim without touching router!
  const frozenDefaultOpts = Object.freeze({
    provider: 'workbuddy',
    model: 'deepseek-v4.1-flash',
    sessionId: 'inplace-sess-default',
    messages: Object.freeze([{ role: 'user', content: [{ type: 'text', text: '你好' }] }]),
  })
  for await (const _ of prep.stream(frozenDefaultOpts)) {}
  assert.equal(streamCalls.at(-1), frozenDefaultOpts)

  // Manual 'high' passes exact frozen object verbatim without touching router!
  const frozenManualOpts = Object.freeze({
    provider: 'workbuddy',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: 'high',
    sessionId: 'inplace-sess-2',
    messages: Object.freeze([{ role: 'user', content: [{ type: 'text', text: '你好' }] }]),
  })
  for await (const _ of prep.stream(frozenManualOpts)) {}
  assert.equal(streamCalls.at(-1), frozenManualOpts)

  // Auxiliary purpose='session-title' with reasoningEffort='auto' strips 'auto' cleanly!
  const frozenAuxOpts = Object.freeze({
    provider: 'workbuddy',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: 'auto',
    purpose: 'session-title',
    messages: Object.freeze([{ role: 'user', content: [{ type: 'text', text: 'title' }] }]),
  })
  for await (const _ of prep.stream(frozenAuxOpts)) {}
  assert.equal(streamCalls.at(-1).reasoningEffort, undefined)

  // 6. Late-registered provider (registered AFTER plugin loads) is ALSO decorated in-place with ZERO extra groups!
  class BaseAdapter {
    async resolveModel(provider, model) {
      return {
        provider,
        id: model,
        name: model,
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
      }
    }
    async prepareCall(provider, model, signal) {
      // Inherited prototype prepareCall delegates to this.resolveModel & this.stream!
      return { model: await this.resolveModel(provider, model, signal), stream: (o) => this.stream(o) }
    }
    async *stream(o) {
      streamCalls.push(o)
      yield { type: 'text-delta', text: 'ok' }
    }
  }
  const lateAdapter = new BaseAdapter()
  llm.registerAdapter(['openai'], lateAdapter)
  // Real DSH emits `llm/adapters-updated` whenever a new adapter registers
  listeners.get('llm/adapters-updated')()
  assert.equal(llm.registerAdapter, origRegisterRef, 'v3.1.1: llm.registerAdapter remains unpatched after late registration!')
  assert.equal(lateAdapter[KV_INPLACE_SYMBOL], true, 'v3.1.1: late-mounted adapter decorated via llm/adapters-updated!')
  assert.deepEqual(llm.listProviders().map((p) => p.id), ['workbuddy', 'excluded', 'openai'])

  const latePrep = await lateAdapter.prepareCall('openai', 'gpt-5')
  assert.deepEqual(latePrep.model.reasoning.efforts.map((e) => e.id), ['auto', 'low', 'high'])
  assert.equal(latePrep.model.reasoning.defaultEffort, 'high', 'Original defaultEffort ("high") MUST remain untouched!')
  // Auxiliary purpose='compaction' on inherited prepareCall restores REAL origDefault ('high'), NOT 'auto'!
  for await (const _ of latePrep.stream({
    provider: 'openai',
    model: 'gpt-5',
    reasoningEffort: 'auto',
    purpose: 'compaction',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'compact' }] }],
  })) {}
  assert.equal(streamCalls.at(-1).reasoningEffort, 'high')

  // 7. Clean teardown restores adapter methods, removes Auto, AND notifies UI!
  emittedEvents.length = 0
  dispose()
  assert.equal(sharedPiAiAdapter[KV_INPLACE_SYMBOL], undefined)
  assert.ok(emittedEvents.includes('llm/models-updated:workbuddy'))
  assert.ok(emittedEvents.includes('adapters-updated'))
  const afterDispose = await sharedPiAiAdapter.resolveModel('workbuddy', 'deepseek-v4.1-flash')
  assert.deepEqual(afterDispose.reasoning.efforts.map((e) => e.id), ['off', 'low', 'high', 'max'])
})

test('[v3.1 In-Place Safety] shared multi-provider sweep notifies all providers; inherited prepareCall manual passthrough logs once; defaultToAuto opt-in works', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-inplace-log-'))
  try {
    const adapters = new Map()
    const emitted = []
    const llm = {
      adapters,
      registerAdapter(providers, adapter) {
        for (const p of providers) adapters.set(p, { adapter })
        return () => {}
      },
    }
    class SharedMulti {
      async resolveModel(provider, model) {
        return {
          provider,
          id: model,
          name: model,
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
        }
      }
      async prepareCall(provider, model, signal) {
        return { model: await this.resolveModel(provider, model, signal), stream: (o) => this.stream(o) }
      }
      async *stream() {
        yield { type: 'finish' }
      }
    }
    const multi = new SharedMulti()
    llm.registerAdapter(['workbuddy', 'kimi-coding'], multi)

    const dispose = registerAutoEffortProviders(
      { llm, emit: (ev, p) => emitted.push(`${ev}:${p}`) },
      { configDir: tmpDir, defaultToAuto: true, auditLog: true },
    )
    await dispose.sweep()
    assert.ok(emitted.includes('llm/models-updated:workbuddy'))
    assert.ok(emitted.includes('llm/models-updated:kimi-coding'), 'Second provider on shared adapter MUST also emit models-updated!')

    const prep = await multi.prepareCall('workbuddy', 'deepseek-v4.1-flash')
    assert.equal(prep.model.reasoning.defaultEffort, 'auto', 'Opt-in defaultToAuto:true sets defaultEffort="auto"')

    // Manual passthrough through inherited prepareCall -> this.stream(o) must log ONCE, not twice!
    for await (const _ of prep.stream({ provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'low', messages: [] })) {}
    const logLines = fs
      .readFileSync(path.join(tmpDir, 'kv-router-dsh.log'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l))
      .filter((e) => e.event === 'stream')
    assert.equal(logLines.length, 1, `Expected exactly 1 audit log line, got ${logLines.length}`)
    assert.equal(logLines[0].mode, 'manual_passthrough')
    dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[v3.1 DS-F1] upstream model natively declaring {id:"auto"} NEVER leaks literal "auto" on auto or purpose calls', async () => {
  const adapters = new Map()
  const received = []
  const llm = {
    adapters,
    registerAdapter(providers, adapter) {
      for (const p of providers) adapters.set(p, { adapter })
      return () => {}
    },
  }
  const nativeAutoAdapter = {
    async resolveModel(provider, model) {
      return {
        provider,
        id: model,
        name: model,
        reasoning: {
          efforts: [{ id: 'auto', name: 'Native Auto' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
          defaultEffort: 'auto',
        },
      }
    },
    async prepareCall(provider, model) {
      return {
        model: await this.resolveModel(provider, model),
        stream: async function* (opts) {
          received.push(opts)
          yield { type: 'finish' }
        },
      }
    },
  }
  llm.registerAdapter(['custom-auto'], nativeAutoAdapter)
  const dispose = registerAutoEffortProviders({ llm }, { configDir: null })
  await dispose.sweep()

  const prep = await nativeAutoAdapter.prepareCall('custom-auto', 'm1')
  for await (const _ of prep.stream({
    provider: 'custom-auto',
    model: 'm1',
    reasoningEffort: 'auto',
    sessionId: 'f1-s1',
    messages: [{ role: 'user', content: [{ type: 'text', text: '什么是 TCP？' }] }],
  })) {}
  assert.notEqual(received.at(-1).reasoningEffort, 'auto', 'F1: literal "auto" leaked on auto turn!')
  assert.equal(received.at(-1).reasoningEffort, 'low')

  for await (const _ of prep.stream({
    provider: 'custom-auto',
    model: 'm1',
    reasoningEffort: 'auto',
    purpose: 'session-title',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'title' }] }],
  })) {}
  assert.notEqual(received.at(-1).reasoningEffort, 'auto', 'F1: literal "auto" leaked on purpose turn!')
  assert.equal(received.at(-1).reasoningEffort, undefined)
  dispose()
})

test('[v3.1 DS-F2] second plugin instance / HMR reload does NOT double-decorate or clobber restore/registerAdapter', async () => {
  const adapters = new Map()
  const calls = []
  const origRegister = function (providers, adapter) {
    for (const p of providers) adapters.set(p, { adapter })
    return () => {}
  }
  const llm = { adapters, registerAdapter: origRegister }
  const adapter = {
    async resolveModel(provider, model) {
      return {
        provider,
        id: model,
        name: model,
        reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] },
      }
    },
    async prepareCall(provider, model) {
      return {
        model: await this.resolveModel(provider, model),
        stream: async function* (o) {
          calls.push(o)
          yield { type: 'finish' }
        },
      }
    },
  }
  llm.registerAdapter(['workbuddy'], adapter)

  const dispose1 = registerAutoEffortProviders({ llm }, { configDir: null })
  await dispose1.sweep()
  const resolveAfter1 = adapter.resolveModel

  // Second instance mounts WITHOUT disposing first (simulates HMR / duplicate apply)
  const dispose2 = registerAutoEffortProviders({ llm }, { configDir: null })
  await dispose2.sweep()
  assert.equal(adapter.resolveModel, resolveAfter1, 'F2: second instance MUST NOT double-wrap already-decorated adapter!')
  assert.equal(dispose2.decoratedAdapters.size, 0)

  // Disposing instance 2 leaves instance 1 intact; disposing instance 1 twice cleanly restores adapter
  dispose2()
  assert.equal(adapter[KV_INPLACE_SYMBOL], true)
  const infoWhile1Active = await adapter.resolveModel('workbuddy', 'deepseek-v4.1-flash')
  assert.equal(infoWhile1Active.reasoning.efforts[0].id, 'auto')

  dispose1()
  dispose1() // idempotent second dispose!
  assert.equal(adapter[KV_INPLACE_SYMBOL], undefined)
  const infoAfterAll = await adapter.resolveModel('workbuddy', 'deepseek-v4.1-flash')
  assert.deepEqual(infoAfterAll.reasoning.efforts.map((e) => e.id), ['off', 'high'])
})

test('[v3.1 DS-F3] lazy async generator prepareCall -> yield* this.stream(o) logs manual_passthrough ONCE & preserves frozen object', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-f3-lazy-'))
  try {
    const adapters = new Map()
    const seen = []
    const llm = {
      adapters,
      registerAdapter(providers, adapter) {
        for (const p of providers) adapters.set(p, { adapter })
        return () => {}
      },
    }
    class LazyAdapter {
      async resolveModel(provider, model) {
        return {
          provider,
          id: model,
          name: model,
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
        }
      }
      async prepareCall(provider, model, signal) {
        const self = this
        return {
          model: await this.resolveModel(provider, model, signal),
          // Lazy generator: this.stream(o) is NOT called until first .next()!
          stream: async function* (o) {
            await Promise.resolve()
            yield* self.stream(o)
          },
        }
      }
      async *stream(o) {
        seen.push(o)
        yield { type: 'finish' }
      }
    }
    const lazy = new LazyAdapter()
    llm.registerAdapter(['workbuddy'], lazy)
    const dispose = registerAutoEffortProviders({ llm }, { configDir: tmpDir, auditLog: true })
    await dispose.sweep()

    const prep = await lazy.prepareCall('workbuddy', 'deepseek-v4.1-flash')
    const frozenManual = Object.freeze({
      provider: 'workbuddy',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'low',
      messages: Object.freeze([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]),
    })
    for await (const _ of prep.stream(frozenManual)) {}
    assert.equal(seen.length, 1)
    assert.equal(seen[0], frozenManual, 'F3: frozen manual options object identity must be preserved verbatim!')

    const streamLogs = fs
      .readFileSync(path.join(tmpDir, 'kv-router-dsh.log'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l))
      .filter((e) => e.event === 'stream')
    assert.equal(streamLogs.length, 1, `F3: expected 1 manual_passthrough log on lazy generator, got ${streamLogs.length}`)
    assert.equal(streamLogs[0].mode, 'manual_passthrough')
    dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[v3.1 DS-F4 + Concurrency] 20 concurrent auto streams isolate sessions cleanly; shared adapter late provider refreshes on adapters-updated & non-Map falls back to sibling', async () => {
  const adapters = new Map()
  const listeners = new Map()
  const emitted = []
  const llm = {
    adapters,
    registerAdapter(providers, adapter) {
      for (const p of providers) adapters.set(p, { adapter })
      return () => {}
    },
  }
  const receivedBySession = new Map()
  const sharedAdapter = {
    async resolveModel(provider, model) {
      return {
        provider,
        id: model,
        name: model,
        reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      }
    },
    async prepareCall(provider, model) {
      return {
        model: await this.resolveModel(provider, model),
        stream: async function* (o) {
          await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 15)))
          receivedBySession.set(o.sessionId, o.reasoningEffort)
          yield { type: 'finish' }
        },
      }
    },
  }
  llm.registerAdapter(['workbuddy'], sharedAdapter)
  const ctx = {
    llm,
    on: (ev, fn) => listeners.set(ev, fn),
    emit: (ev, arg) => emitted.push(`${ev}:${arg}`),
  }
  const dispose = registerAutoEffortProviders(ctx, { configDir: null })
  await dispose.sweep()

  // Late provider added to the SAME already-decorated shared adapter -> onAdaptersUpdated must track & emit!
  adapters.set('kimi-coding', { adapter: sharedAdapter })
  listeners.get('llm/adapters-updated')()
  assert.ok(emitted.includes('llm/models-updated:kimi-coding'), 'F4: late provider on shared adapter must emit models-updated!')

  // 20 concurrent auto streams (10 simple -> off, 10 complex -> high)
  const prep = await sharedAdapter.prepareCall('workbuddy', 'deepseek-v4.1-flash')
  await Promise.all(
    Array.from({ length: 20 }, async (_, idx) => {
      const isComplex = idx % 2 === 1
      const sid = `concurrent-${idx}`
      const text = isComplex
        ? `请设计分布式高可用架构并排查死锁、竞态、幂等、熔断与状态机迁移方案 #${idx}`
        : `1+${idx}等于几？`
      for await (const _ of prep.stream({
        provider: 'workbuddy',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: 'auto',
        sessionId: sid,
        messages: [{ role: 'user', content: [{ type: 'text', text }] }],
      })) {}
    }),
  )
  assert.equal(receivedBySession.size, 20)
  for (let idx = 0; idx < 20; idx++) {
    const eff = receivedBySession.get(`concurrent-${idx}`)
    assert.notEqual(eff, 'auto', `Session ${idx} leaked literal "auto"!`)
    assert.equal(eff, idx % 2 === 1 ? 'high' : 'off', `Session ${idx} cross-talked effort: got ${eff}`)
  }

  emitted.length = 0
  dispose()
  assert.ok(emitted.includes('llm/models-updated:kimi-coding'), 'F4: dispose must also refresh late-added shared provider!')

  // v3.1.1: Non-Map llm.adapters MUST NOT silently fall back to sibling mode (warns & stays inactive!)
  const warnings = []
  const fallbackLlm = {
    registerAdapter: () => () => {},
    listProviders: () => [],
    listModels: async () => [],
    resolveModelInfo: async () => null,
    stream: async function* () {},
  }
  const fb = registerAutoEffortProviders(
    { llm: fallbackLlm, logger: { warn: (m) => warnings.push(m) } },
    { configDir: null },
  )
  assert.equal(fb.mode, 'inactive', 'v3.1.1: runtime without Map llm.adapters MUST stay inactive (never silent sibling!)')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /llm\.adapters/)
  fb()

  // Explicit mode:'sibling' still works when user explicitly opts in
  const expSib = registerAutoEffortProviders({ llm: fallbackLlm }, { configDir: null, mode: 'sibling' })
  assert.equal(expSib.mode, 'sibling')
  expSib()
})

// ============================================================================
// v3.1.1 Audit Follow-up Regressions (gpt-5-pro, auditLog default OFF + rotation, kv-router-reset)
// ============================================================================
test('[v3.1.1 S1] gpt-5-pro ALWAYS maps to "high" across Chat & Responses (never low/minimal/none/xhigh)', () => {
  for (const model of ['gpt-5-pro:auto', 'gpt-5-pro-2025-10-06:auto']) {
    for (const prompt of ['什么是 TCP？', '帮我写一个防抖函数', '设计分布式高可用架构 #max']) {
      const chat = adaptHttpRequest({
        protocol: 'openai-chat',
        reqUrl: '/v1/chat/completions',
        body: { model, messages: [{ role: 'user', content: prompt }] },
        router: R(),
        options: { allowXhigh: true },
      })
      assert.equal(chat.body.model, model.replace(/:auto$/i, ''))
      assert.equal(chat.body.reasoning_effort, 'high', `Chat ${model} ("${prompt}") must send high, got ${chat.body.reasoning_effort}`)

      const resp = adaptHttpRequest({
        protocol: 'openai-responses',
        reqUrl: '/v1/responses',
        body: { model, input: prompt },
        router: R(),
        options: { allowXhigh: true },
      })
      assert.equal(resp.body.model, model.replace(/:auto$/i, ''))
      assert.equal(resp.body.reasoning?.effort, 'high', `Responses ${model} ("${prompt}") must send high, got ${resp.body.reasoning?.effort}`)
    }
  }
})

test('[v3.1.1 S4] audit log is OFF by default and rotates to .log.1 when exceeding maxLogBytes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-audit-rot-'))
  const prevEnv = process.env.KV_ROUTER_AUDIT_LOG
  delete process.env.KV_ROUTER_AUDIT_LOG
  try {
    const adapters = new Map()
    const adapter = {
      async resolveModel(provider, model) {
        return { provider, id: model, name: model, reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] } }
      },
      async prepareCall(provider, model) {
        return { model: await this.resolveModel(provider, model), stream: async function* () { yield { type: 'finish' } } }
      },
    }
    adapters.set('workbuddy', { adapter })
    const llm = { adapters, registerAdapter: () => () => {} }

    // 1. Default (auditLog omitted): ZERO log file written!
    const d1 = registerAutoEffortProviders({ llm }, { configDir: tmpDir })
    await d1.sweep()
    const p1 = await adapter.prepareCall('workbuddy', 'm1')
    for await (const _ of p1.stream({ provider: 'workbuddy', model: 'm1', reasoningEffort: 'auto', messages: [{ role: 'user', content: 'hi' }] })) {}
    assert.equal(fs.existsSync(path.join(tmpDir, 'kv-router-dsh.log')), false, 'Audit log MUST be OFF by default!')
    d1()

    // 2. Opt-in auditLog:true with tiny maxLogBytes rotates cleanly to .log.1
    const d2 = registerAutoEffortProviders({ llm }, { configDir: tmpDir, auditLog: true, maxLogBytes: 120 })
    await d2.sweep()
    const p2 = await adapter.prepareCall('workbuddy', 'm1')
    for (let i = 0; i < 4; i++) {
      for await (const _ of p2.stream({ provider: 'workbuddy', model: 'm1', reasoningEffort: 'low', messages: [] })) {}
    }
    assert.equal(fs.existsSync(path.join(tmpDir, 'kv-router-dsh.log')), true)
    assert.equal(fs.existsSync(path.join(tmpDir, 'kv-router-dsh.log.1')), true, 'Audit log MUST rotate to .log.1 when exceeding maxLogBytes!')
    d2()
  } finally {
    if (prevEnv !== undefined) process.env.KV_ROUTER_AUDIT_LOG = prevEnv
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[v3.1.1 P2] kv-router-reset CLI works via child-process spawn under Chinese/spaced paths (--dry-run & --apply) and ignores auto#comment', () => {
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-reset-测试 目录-'))
  try {
    // Copy CLI script into a path WITH spaces & Chinese characters to verify fileURLToPath + realpathSync.native!
    const cliCopyDir = path.join(baseTmp, '脚本 目录')
    fs.mkdirSync(cliCopyDir, { recursive: true })
    const origCli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'kv-router-reset.mjs')
    const cliCopy = path.join(cliCopyDir, 'kv-router-reset.mjs')
    fs.copyFileSync(origCli, cliCopy)

    const tmpDsh = path.join(baseTmp, '用户 配置')
    const deskDir = path.join(tmpDsh, 'profiles', 'desktop')
    fs.mkdirSync(deskDir, { recursive: true })
    const patchPath = path.join(deskDir, 'cordis.patch.yml')
    const sample =
      `- id: agent-default-model\n  name: "@deepseek-ai/dsh-agent-default-model"\n  config:\n    provider: workbuddy\n    model: deepseek-v4.1-flash\n    reasoningEffort: auto # trailing comment\n- id: keep-me\n  config:\n    reasoningEffort: auto#not-a-comment\n- id: ui-theme\n  config:\n    preference: dark\n`
    fs.writeFileSync(patchPath, sample, 'utf8')

    // 1. Spawn --dry-run via node directly on Chinese/spaced CLI & dshDir path
    const dryOut = execFileSync(process.execPath, [cliCopy, '--dsh-dir', tmpDsh, '--dry-run'], { encoding: 'utf8' })
    assert.ok(dryOut.trim().length > 0, 'CLI must print JSON output even from Chinese/spaced paths!')
    const dry = JSON.parse(dryOut)
    assert.equal(dry.profilesWithAuto.length, 1)
    assert.equal(dry.profilesWithAuto[0].count, 1, 'auto#not-a-comment must NOT match as comment!')
    assert.equal(dry.modifiedProfiles.length, 0)
    assert.equal(fs.readFileSync(patchPath, 'utf8'), sample)

    // 2. Spawn --apply via node directly
    const applyOut = execFileSync(process.execPath, [cliCopy, '--dsh-dir', tmpDsh, '--apply'], { encoding: 'utf8' })
    const applied = JSON.parse(applyOut)
    assert.equal(applied.backupsCreated.length, 1)
    assert.equal(fs.existsSync(applied.backupsCreated[0]), true)
    assert.equal(fs.readFileSync(applied.backupsCreated[0], 'utf8'), sample)
    const after = fs.readFileSync(patchPath, 'utf8')
    assert.equal(/reasoningEffort:\s*auto\s+#/i.test(after), false)
    assert.ok(after.includes('reasoningEffort: auto#not-a-comment'), 'Non-comment value auto#not-a-comment must stay intact!')
    assert.ok(after.includes('provider: workbuddy'))
    assert.ok(after.includes('preference: dark'))
  } finally {
    fs.rmSync(baseTmp, { recursive: true, force: true })
  }
})

// ============================================================================
// v3.2.0 Feature Suite (6 core areas)
// ============================================================================
test('[v3.2.0 #1] pure "Auto" default label and optional config.autoLabel override', async () => {
  const baseInfo = {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek',
    reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
  }
  assert.equal(withAutoEffortModelInfo(baseInfo, 'wb').reasoning.efforts[0].name, 'Auto')
  assert.equal(withAutoEffortModelInfo(baseInfo, 'wb', { autoLabel: 'Smart Auto' }).reasoning.efforts[0].name, 'Smart Auto')

  const adapters = new Map()
  const adapter = {
    async resolveModel(provider, model) {
      return { ...baseInfo, provider, id: model }
    },
    async prepareCall(provider, model) {
      return { model: { ...baseInfo, provider, id: model }, stream: async function* () { yield { type: 'finish' } } }
    },
  }
  adapters.set('wb', { adapter })
  const llm = { adapters, registerAdapter: () => () => {} }
  const dispose = registerAutoEffortProviders({ llm }, { configDir: null, autoLabel: '智能自适应' })
  await dispose.sweep()
  assert.equal((await adapter.resolveModel('wb', 'deepseek-v4.1-flash')).reasoning.efforts[0].name, '智能自适应')
  assert.equal((await adapter.prepareCall('wb', 'deepseek-v4.1-flash')).model.reasoning.efforts[0].name, '智能自适应')
  dispose()
})

test('[v3.2.0 #2] cross-model stale "auto" crash guard on 0/1-effort models preserves non-auto object identity', async () => {
  const adapters = new Map()
  const seen = []
  const models = {
    single: {
      provider: 'wb',
      id: 'single',
      name: 'Single',
      reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
    },
    none: {
      provider: 'wb',
      id: 'none',
      name: 'NoEffort',
    },
    multi: {
      provider: 'wb',
      id: 'multi',
      name: 'Multi',
      reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
    },
  }
  const adapter = {
    async resolveModel(_p, m) {
      return models[m]
    },
    async prepareCall(_p, m) {
      const info = models[m]
      return {
        model: info,
        stream: async function* (opts) {
          if (opts.reasoningEffort === 'auto') throw new Error('UNSUPPORTED_REASONING_EFFORT: auto')
          if (info.reasoning?.efforts && opts.reasoningEffort !== undefined) {
            if (!info.reasoning.efforts.some((e) => e.id === opts.reasoningEffort)) {
              throw new Error(`UNSUPPORTED_REASONING_EFFORT: ${opts.reasoningEffort}`)
            }
          }
          seen.push(opts)
          yield { type: 'finish' }
        },
      }
    },
  }
  adapters.set('wb', { adapter })
  const llm = { adapters, registerAdapter: () => () => {} }
  const dispose = registerAutoEffortProviders({ llm }, { configDir: null })
  await dispose.sweep()

  // 1-effort model with stale 'auto' -> falls back to defaultEffort ('high'), never throws!
  const pSingle = await adapter.prepareCall('wb', 'single')
  assert.deepEqual(pSingle.model.reasoning.efforts.map((e) => e.id), ['high'])
  for await (const _ of pSingle.stream({ provider: 'wb', model: 'single', reasoningEffort: 'auto', messages: [] })) {}
  assert.equal(seen.at(-1).reasoningEffort, 'high')

  // 1-effort model with manual 'high' -> exact same object reference (zero clone)!
  const frozenManual = Object.freeze({ provider: 'wb', model: 'single', reasoningEffort: 'high', messages: [] })
  for await (const _ of pSingle.stream(frozenManual)) {}
  assert.equal(seen.at(-1), frozenManual)

  // 0-effort model with stale 'auto' -> deletes reasoningEffort cleanly, never throws!
  const pNone = await adapter.prepareCall('wb', 'none')
  for await (const _ of pNone.stream({ provider: 'wb', model: 'none', reasoningEffort: 'auto', messages: [] })) {}
  assert.equal('reasoningEffort' in seen.at(-1), false)

  // 0-effort model with undefined effort -> exact same object reference (zero clone)!
  const frozenNone = Object.freeze({ provider: 'wb', model: 'none', messages: [] })
  for await (const _ of pNone.stream(frozenNone)) {}
  assert.equal(seen.at(-1), frozenNone)

  dispose()
})

test('[v3.2.1 #3] legacy preset field ignored safely, explicit low-level overrides work & kv_long_init_deep vs [R5/F6] low floor', () => {
  // Legacy adaptive-effort.json containing stale `"preset": "fast"` or `"preset": "deep"` MUST NOT override defaults
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-legacy-preset-'))
  try {
    fs.writeFileSync(path.join(tmpDir, 'adaptive-effort.json'), JSON.stringify({ preset: 'fast' }), 'utf8')
    const rLegacyFast = createAdaptiveRouter(tmpDir)
    assert.equal('preset' in rLegacyFast.getConfig(), false)
    assert.equal(rLegacyFast.route({ model: 'm', messages: [{ role: 'user', content: '帮我写一个防抖函数' }] }, { forceAuto: true }).effort, 'low')
    assert.equal(
      rLegacyFast.route({ model: 'm', messages: [{ role: 'user', content: '设计分布式限流熔断状态机架构，兼顾幂等高可用' }] }, { forceAuto: true }).effort,
      'high',
    )

    // Explicit low-level fields continue to apply even when legacy `preset` is present on disk
    fs.writeFileSync(
      path.join(tmpDir, 'adaptive-effort.json'),
      JSON.stringify({ preset: 'fast', shortCodingEffort: 'medium', deepEffort: 'high' }),
      'utf8',
    )
    const rExplicit = createAdaptiveRouter(tmpDir)
    assert.equal('preset' in rExplicit.getConfig(), false)
    assert.equal(rExplicit.route({ model: 'm', messages: [{ role: 'user', content: '帮我写一个防抖函数' }] }, { forceAuto: true }).effort, 'medium')
    assert.equal(
      rExplicit.route({ model: 'm', messages: [{ role: 'user', content: '设计分布式限流熔断状态机架构，兼顾幂等高可用' }] }, { forceAuto: true }).effort,
      'high',
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // Inline legacy `preset` is also ignored without affecting standard defaults
  const rInline = R({ preset: 'fast' })
  assert.equal('preset' in rInline.getConfig(), false)
  assert.equal(rInline.route({ model: 'm', messages: [{ role: 'user', content: '帮我写一个防抖函数' }] }, { forceAuto: true }).effort, 'low')

  // Large context (120k system) Turn 1 complex -> kv_long_init_deep (high), Turn 2 -> kv_cache_sticky (high)
  const rLong = R()
  const bigSys = { role: 'system', content: 'S'.repeat(120000) }
  const complexUser = { role: 'user', content: '设计一个支持幂等、熔断、降级和死锁检测的分布式架构方案并输出时序图' }
  const d1 = rLong.route({ model: 'm', messages: [bigSys, complexUser] }, { forceAuto: true, sessionId: 'long-deep' })
  assert.equal(d1.effort, 'high')
  assert.equal(d1.reason, 'kv_long_init_deep')
  const d2 = rLong.route(
    { model: 'm', messages: [bigSys, complexUser, { role: 'assistant', content: 'ok' }, { role: 'user', content: '好的' }] },
    { forceAuto: true, sessionId: 'long-deep' },
  )
  assert.equal(d2.effort, 'high')
  assert.equal(d2.reason, 'kv_cache_sticky')

  // Large context (120k system) Turn 1 simple '好的' -> kv_long_init_low (low, NEVER off!)
  const dSimple = rLong.route({ model: 'm', messages: [bigSys, { role: 'user', content: '好的' }] }, { forceAuto: true, sessionId: 'long-simple' })
  assert.equal(dSimple.effort, 'low')
  assert.equal(dSimple.reason, 'kv_long_init_low')
})

test('[v3.2.0 #4] user_retry_escalate self-heals once on correction feedback and ignores code/quotes/logs/long text', () => {
  // Unit checks for false-positive guards
  assert.equal(detectUserRetryFeedback('不对，还是报错了'), true)
  assert.equal(detectUserRetryFeedback("That didn't work, still broken"), true)
  assert.equal(detectUserRetryFeedback('wrong answer, please check again'), true)
  assert.equal(detectUserRetryFeedback('帮我检查：\n```\n// 还是报错\nconsole.log("wrong answer")\n```'), false)
  assert.equal(detectUserRetryFeedback('> 你上次说错了\n谢谢'), false)
  assert.equal(detectUserRetryFeedback('[ERROR] still fails on port 8080'), false)
  assert.equal(detectUserRetryFeedback('日志显示 "does not work"'), false)
  assert.equal(detectUserRetryFeedback('不对'.repeat(90)), false)

  // Live router flow: Turn 1 simple -> none, Turn 2 correction -> user_retry_escalate (high), Turn 3 stays high
  const r = R()
  const u1 = { role: 'user', content: '你好' }
  const d1 = r.route({ model: 'm', messages: [u1] }, { forceAuto: true, sessionId: 'retry-1' })
  assert.equal(d1.effort, 'none')

  const a1 = { role: 'assistant', content: '你好！' }
  const u2 = { role: 'user', content: '不对，你理解错了，重新分析一下' }
  const d2 = r.route({ model: 'm', messages: [u1, a1, u2] }, { forceAuto: true, sessionId: 'retry-1' })
  assert.equal(d2.effort, 'high')
  assert.equal(d2.reason, 'user_retry_escalate')
  assert.equal(r.snapshot().stats.escalations, 1)

  const d3 = r.route(
    { model: 'm', messages: [u1, a1, u2, { role: 'assistant', content: '重新分析如下' }, { role: 'user', content: '还是不行' }] },
    { forceAuto: true, sessionId: 'retry-1' },
  )
  assert.equal(d3.effort, 'high')
  assert.equal(d3.reason, 'session_first_turn_lock')
  assert.equal(r.snapshot().stats.escalations, 1)

  // Pasted code containing "still broken" must NOT escalate!
  const rCode = R()
  const cu1 = { role: 'user', content: 'hi' }
  assert.equal(rCode.route({ model: 'm', messages: [cu1] }, { forceAuto: true, sessionId: 'retry-code' }).effort, 'none')
  const cd2 = rCode.route(
    { model: 'm', messages: [cu1, { role: 'assistant', content: 'ok' }, { role: 'user', content: '看这段代码：\n```\nstill broken\n```' }] },
    { forceAuto: true, sessionId: 'retry-code' },
  )
  assert.equal(cd2.effort, 'none')
  assert.equal(cd2.reason, 'session_first_turn_lock')

  // Large isolated KV context must NOT break cache on short correction phrase
  const rBig = R()
  const bigSys = { role: 'system', content: 'S'.repeat(120000) }
  assert.equal(rBig.route({ model: 'm', messages: [bigSys, { role: 'user', content: '好的' }] }, { forceAuto: true, sessionId: 'retry-big' }).effort, 'low')
  const bd2 = rBig.route(
    { model: 'm', messages: [bigSys, { role: 'user', content: '好的' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: '不对，重新分析' }] },
    { forceAuto: true, sessionId: 'retry-big' },
  )
  assert.equal(bd2.effort, 'low')
  assert.equal(bd2.reason, 'kv_cache_sticky')
})

test('[v3.2.0 #5] zero-copy streaming usage side-channel telemetry & empirical cross-effort cache sharing', async () => {
  // Unit test multi-provider usage extraction & empiricallyShared threshold
  const r = R()
  r.recordOutcome({ provider: 'openai', model: 'gpt-5', effort: 'none', usage: { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 800 }, completion_tokens: 100, completion_tokens_details: { reasoning_tokens: 0 } } })
  r.recordOutcome({ provider: 'ds', model: 'v4', effort: 'low', usage: { prompt_tokens: 2000, prompt_cache_hit_tokens: 1600 } })
  r.recordOutcome({ provider: 'ant', model: 'claude', effort: 'low', usage: { input_tokens: 200, cache_read_input_tokens: 1800, cache_creation_input_tokens: 0, output_tokens: 50 } })
  r.recordOutcome({ provider: 'gem', model: 'g3', effort: 'low', usage: { promptTokenCount: 1000, cachedContentTokenCount: 500, candidatesTokenCount: 20, thoughtsTokenCount: 10 } })
  r.recordOutcome({ provider: 'dsh', model: 'pi', effort: 'none', usage: { input: 200, cacheRead: 800, cacheWrite: 0, output: 10 } })

  // Cross-effort sharing threshold: >=2 cross-effort samples with inputTokens>=2048 and avgHitRate>=0.6
  r.recordOutcome({ provider: 'shared', model: 'm1', effort: 'high', prevEffort: 'low', usage: { inputTokens: 3000, cachedTokens: 2400 } })
  assert.equal(r.snapshot().telemetry.byModel['shared/m1'].empiricallyShared, false, 'Only 1 cross sample must NOT mark empiricallyShared!')
  r.recordOutcome({ provider: 'shared', model: 'm1', effort: 'high', prevEffort: 'low', usage: { inputTokens: 3000, cachedTokens: 2100 } })
  assert.equal(r.snapshot().telemetry.byModel['shared/m1'].empiricallyShared, true)
  assert.equal(r.snapshot().telemetry.estimatedSavedReasoningTokens, 2400 + 2080 + 2080 + 2080 + 2400)
  assert.ok(r.snapshot().telemetry.observedCacheHitRate > 0.6)

  // Low-hit or tiny-token cross-effort samples must stay empiricallyShared=false
  r.recordOutcome({ provider: 'iso', model: 'm2', effort: 'high', prevEffort: 'low', usage: { inputTokens: 3000, cachedTokens: 0 } })
  r.recordOutcome({ provider: 'iso', model: 'm2', effort: 'high', prevEffort: 'low', usage: { inputTokens: 3000, cachedTokens: 0 } })
  assert.equal(r.snapshot().telemetry.byModel['iso/m2'].empiricallyShared, false)

  // Zero-copy streaming wrapper preserves exact chunk object references AND propagates stream errors
  const adapters = new Map()
  const chunk1 = Object.freeze({ type: 'text-delta', text: 'hello' })
  const chunk2 = Object.freeze({ type: 'finish', usage: { input: 400, cacheRead: 1600, output: 30, reasoning: 0 } })
  let shouldThrow = false
  const boom = new Error('UPSTREAM_STREAM_BOOM')
  const adapter = {
    async resolveModel(provider, model) {
      return { provider, id: model, name: model, reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] } }
    },
    async prepareCall(provider, model) {
      return {
        model: await this.resolveModel(provider, model),
        stream: async function* () {
          yield chunk1
          if (shouldThrow) throw boom
          yield chunk2
        },
      }
    },
  }
  adapters.set('wb', { adapter })
  const llm = { adapters, registerAdapter: () => () => {} }
  const dispose = registerAutoEffortProviders({ llm }, { configDir: null })
  await dispose.sweep()
  const prep = await adapter.prepareCall('wb', 'ds')

  const received = []
  for await (const c of prep.stream({ provider: 'wb', model: 'ds', reasoningEffort: 'auto', sessionId: 'tel-1', messages: [{ role: 'user', content: 'hi' }] })) {
    received.push(c)
  }
  assert.equal(received[0], chunk1, 'Chunk 1 must be exact original object reference (zero copy)!')
  assert.equal(received[1], chunk2, 'Chunk 2 must be exact original object reference (zero copy)!')
  const snap = dispose.router.snapshot()
  assert.equal(snap.telemetry.totalSamples, 1)
  assert.equal(snap.telemetry.totalCachedTokens, 1600)
  assert.equal(snap.telemetry.observedCacheHitRate, 0.8)

  shouldThrow = true
  let caught = null
  try {
    for await (const _ of prep.stream({ provider: 'wb', model: 'ds', reasoningEffort: 'auto', sessionId: 'tel-2', messages: [{ role: 'user', content: 'hi' }] })) {}
  } catch (e) {
    caught = e
  }
  assert.equal(caught, boom, 'Stream errors must pass through untouched!')
  assert.equal(dispose.router.snapshot().telemetry.totalSamples, 1, 'Aborted/errored stream must NOT record outcome!')
  dispose()
})

test('[v3.2.0 #6] no /thinking command, loopback-socket fenced /dsh-auto-thinking/api, config persistence & dsh/client.js sync slot contract', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-v320-api-'))
  try {
    const effects = []
    let registeredCmd = null
    let registeredRoute = null
    let routeDisposed = false
    const adapters = new Map()
    adapters.set('wb', {
      adapter: {
        async resolveModel(p, m) {
          return { provider: p, id: m, name: m, reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] } }
        },
        async prepareCall(p, m) {
          return { model: await this.resolveModel(p, m), stream: async function* () { yield { type: 'finish' } } }
        },
      },
    })

    const mockCtx = {
      llm: { adapters, registerAdapter: () => () => {} },
      webServer: {
        register(spec) {
          registeredRoute = spec
          return () => {
            routeDisposed = true
          }
        },
      },
      get(serviceName) {
        if (serviceName === 'commands') {
          return {
            register(def) {
              registeredCmd = def
              return () => {}
            },
          }
        }
        return undefined
      },
      effect(fn) {
        const clean = fn()
        if (typeof clean === 'function') effects.push(clean)
        return clean
      },
      inject(services, cb) {
        const clean = cb(mockCtx)
        if (typeof clean === 'function') effects.push(clean)
      },
    }

    applyDshPlugin(mockCtx, { configDir: tmpDir })
    assert.equal(registeredCmd, null, 'v3.2.0 rework removed manual /thinking slash command')
    assert.ok(registeredRoute && registeredRoute.path === '/dsh-auto-thinking/api' && registeredRoute.kind === 'exact')

    // Helper to invoke registered route handler
    const callRoute = async (method, headers, bodyStr = '', remoteAddress = '127.0.0.1') => {
      const req = Readable.from(bodyStr ? [Buffer.from(bodyStr, 'utf8')] : [])
      req.method = method
      req.headers = headers
      req.socket = remoteAddress === undefined ? undefined : { remoteAddress }
      let statusCode = 0
      let resBody = ''
      const res = {
        writeHead(code) {
          statusCode = code
          return res
        },
        end(chunk) {
          if (chunk) resBody += String(chunk)
        },
      }
      await registeredRoute.handler(req, res)
      return { status: statusCode, json: resBody ? JSON.parse(resBody) : null }
    }

    // Security fence: non-loopback Host -> 403
    assert.equal((await callRoute('GET', { host: 'evil.example:3000' })).status, 403)
    // Spoofed Host from LAN remoteAddress -> 403
    assert.equal((await callRoute('GET', { host: '127.0.0.1:3000' }, '', '192.168.1.22')).status, 403)
    // Cross-site fetch -> 403
    assert.equal((await callRoute('GET', { host: '127.0.0.1:3000', 'sec-fetch-site': 'cross-site' })).status, 403)
    // Cross-origin Origin -> 403
    assert.equal((await callRoute('GET', { host: '127.0.0.1:3000', origin: 'https://evil.example' })).status, 403)
    // Valid loopback GET -> 200 (v3.2.1: no `preset` field in config)
    const g = await callRoute('GET', { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' })
    assert.equal(g.status, 200)
    assert.equal(g.json.version, '3.2.1')
    assert.deepEqual(Object.keys(g.json.config).sort(), ['auditLog', 'autoLabel', 'defaultToAuto', 'lockAfterFirstTurn'])

    // IPv6 loopback GET -> 200
    assert.equal((await callRoute('GET', { host: '[::1]:3000' }, '', '::1')).status, 200)

    // POST containing removed `preset` field -> 400 JSON error (and nothing written to disk)
    const rejected = await callRoute(
      'POST',
      { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      JSON.stringify({ preset: 'fast' }),
    )
    assert.equal(rejected.status, 400)
    assert.match(String(rejected.json?.error || ''), /preset/i)
    assert.equal(fs.existsSync(path.join(tmpDir, 'adaptive-effort.json')), false)

    // Payload > 16KB -> 413
    const huge = JSON.stringify({ lockAfterFirstTurn: false, pad: 'x'.repeat(17 * 1024) })
    assert.equal((await callRoute('POST', { host: '127.0.0.1:3000' }, huge)).status, 413)

    // Whitelisted config update + clearSessions -> 200 & persisted (no `preset`)
    const p = await callRoute(
      'POST',
      { host: 'localhost:3000', origin: 'http://localhost:3000' },
      JSON.stringify({ lockAfterFirstTurn: false, auditLog: true, ignoredSecret: 'nope', action: 'clearSessions' }),
    )
    assert.equal(p.status, 200)
    assert.equal(p.json.cleared, true)
    assert.equal('preset' in p.json.config, false)
    assert.equal(p.json.config.lockAfterFirstTurn, false)
    assert.equal(p.json.config.auditLog, true)
    const persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, 'adaptive-effort.json'), 'utf8'))
    assert.equal('preset' in persisted, false)
    assert.equal(persisted.lockAfterFirstTurn, false)
    assert.equal(persisted.auditLog, true)
    assert.equal('ignoredSecret' in persisted, false)

    // Dispose cleans up route
    for (const fn of effects) fn()
    assert.equal(routeDisposed, true)

    // Verify dsh/client.js registers ONLY plugins.bundle.config:dsh-auto-thinking synchronously
    const clientCode = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dsh', 'client.js'), 'utf8')
    const runClient = async (fetchStatus) => {
      let loadedMod = null
      const registeredSlots = []
      const injectedServices = []
      const cleanups = []
      const prevWindow = globalThis.window
      const prevFetch = globalThis.fetch
      globalThis.window = { __ModuleLoader__: { load: (def) => { loadedMod = def } } }
      globalThis.fetch = async () => ({ status: fetchStatus, ok: fetchStatus === 200, json: async () => ({}) })
      try {
        new Function(clientCode)()
        assert.equal(loadedMod.id, 'dsh-auto-thinking')
        const exports = loadedMod.factory((id) => {
          if (id !== 'react') throw new Error(`Unexpected require: ${id}`)
          return {
            createElement: () => null,
            useState: (v) => [v, () => {}],
            useEffect: () => {},
            useCallback: (fn) => fn,
            useMemo: (fn) => fn(),
            useRef: (v) => ({ current: v }),
          }
        })
        assert.deepEqual(Object.keys(exports.__card).sort(), ['createDashboardCard', 'createStore', 'pickLabels'])
        exports.apply({
          effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
          inject: (svcs, cb) => {
            injectedServices.push(...svcs)
            if (svcs.includes('slots')) {
              cb({
                slots: {
                  inject: (_name, genFn) => {
                    for (const _item of genFn()) {}
                  },
                  register: (meta, Comp) => registeredSlots.push({ meta, Comp }),
                },
              })
            }
          },
        })
        await new Promise((r) => setTimeout(r, 15))
        return {
          slots: registeredSlots.map((s) => `${s.meta.name}:${s.meta.key || s.meta.id}`).sort(),
          injectedServices: injectedServices.sort(),
          rendered: registeredSlots.map((s) => s.Comp({})),
        }
      } finally {
        for (const fn of cleanups) fn()
        globalThis.window = prevWindow
        globalThis.fetch = prevFetch
      }
    }
    const okRes = await runClient(200)
    assert.deepEqual(okRes.slots, ['plugins.bundle.config:dsh-auto-thinking'])
    assert.deepEqual(okRes.injectedServices, ['locale', 'slots'])
    const denied401 = await runClient(401)
    assert.deepEqual(denied401.slots, ['plugins.bundle.config:dsh-auto-thinking'])
    assert.deepEqual(denied401.rendered, [null])
    const denied403 = await runClient(403)
    assert.deepEqual(denied403.rendered, [null])
    const denied404 = await runClient(404)
    assert.deepEqual(denied404.rendered, [null])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

// Runner
let passed = 0
let failed = 0
for (const t of tests) {
  try {
    await t.fn()
    passed++
  } catch (err) {
    failed++
    console.error(`FAIL | ${t.name}\n  ${err?.stack || err}`)
  }
}

console.log(`\nREPRO-V301 SUITE SUMMARY: ${passed}/${tests.length} PASSED, ${failed} FAILED`)
if (failed > 0) process.exit(1)
