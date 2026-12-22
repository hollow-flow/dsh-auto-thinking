// tests/v3-suite.test.mjs — Comprehensive v3 Test Suite (150+ tests, 0 external deps)
// Covers:
//   1. Effort-map 2^n subset fuzzing (127 subsets x 5 logical tiers = 635 invariants)
//   2. Phase-router tool-error normalization, call_id dedup, max-1 escalation, gated downshift
//   3. OpenAI Chat Completions (GPT-5, o3, o4-mini, DeepSeek, Kimi, OpenRouter)
//   4. OpenAI Responses API (/v1/responses — GPT-5 / o3 / Codex)
//   5. Anthropic Messages API (/v1/messages — Claude 3.7 / 4 / 4.5 / 4.6)
//   6. Google Gemini API (2.5 Flash, 2.5 Pro, 3.x + URL `:auto` / `:generateContent` disambiguation)
//   7. Chinese `enable_thinking` (Qwen3 / GLM / DeepSeek-V3.2) + guarded `model-pair` switching
//   8. Native DSH Cordis plugin (discovery, zero-conflict passthrough, replayState, anti-double-wrap, hot unregister)
//   9. KV-Probe core analysis & normalized usage extraction across all 4 protocols
//  10. Real HTTP loopback multi-protocol proxy E2E (byte-identical passthrough + multi-route forwarding)

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createAdaptiveRouter, stripAutoSuffix, matchesModelFilter } from '../src/adaptive-effort.mjs'
import {
  LOGICAL_EFFORTS,
  normalizeEffortAlias,
  extractSupportedEffortIds,
  mapLogicalEffortToSupported,
} from '../src/effort-map.mjs'
import {
  isToolMessage,
  normalizeToolError,
  extractToolCallId,
  updateToolErrorState,
  evaluateToolPhase,
} from '../src/phase-router.mjs'
import {
  parseGeminiRequestUrl,
  detectProtocol,
  detectOpenAIChatDialect,
  adaptHttpRequest,
} from '../src/provider-adapters.mjs'
import {
  extractNormalizedUsage,
  buildProbePrefix,
  analyzeProbeResult,
  runLiveKvProbe,
  applyProbeToConfigFile,
} from '../src/kv-probe-core.mjs'
import { createProxyServer, resolveUpstreamTarget } from '../src/standalone-proxy.mjs'
import {
  KV_WRAPPED_SYMBOL,
  apply as applyDshPlugin,
  isTrustedLoopbackRequest,
  hasRoutableEfforts,
  withAutoEffortModelInfo,
  restoreUpstreamSource,
  registerAutoEffortProviders,
} from '../dsh/index.js'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

let passed = 0
let failed = 0
const tests = []

function test(name, fn) {
  tests.push({ name, fn })
}

// ============================================================================
// 1. EFFORT-MAP & FULL 2^n SUBSET FUZZING
// ============================================================================
test('[effort-map] alias normalization covers off/minimal/medium/xhigh/max/auto', () => {
  assert.equal(normalizeEffortAlias('off'), 'none')
  assert.equal(normalizeEffortAlias('disabled'), 'none')
  assert.equal(normalizeEffortAlias('MINIMAL'), 'minimal')
  assert.equal(normalizeEffortAlias('med'), 'medium')
  assert.equal(normalizeEffortAlias('xhigh'), 'xhigh')
  assert.equal(normalizeEffortAlias('extra-high'), 'xhigh')
  assert.equal(normalizeEffortAlias('ultra'), 'max')
  assert.equal(normalizeEffortAlias('auto'), 'auto')
  assert.equal(normalizeEffortAlias('unknown-tier'), null)
})

test('[effort-map] extractSupportedEffortIds strips auto and deduplicates', () => {
  const ids = extractSupportedEffortIds([
    { id: 'auto', name: 'Auto' },
    { id: 'off', name: 'Off' },
    { id: 'low', name: 'Low' },
    { id: 'low', name: 'Low dup' },
    { id: 'high', name: 'High' },
  ])
  assert.deepEqual(ids, ['off', 'low', 'high'])
})

test('[effort-map] exact alias mapping: logical none -> off', () => {
  const res = mapLogicalEffortToSupported('none', [{ id: 'off' }, { id: 'low' }, { id: 'high' }])
  assert.equal(res.effortId, 'off')
  assert.equal(res.exact, true)
  assert.equal(res.clamped, false)
})

test('[effort-map] logical none clamps to minimum supported when off/none absent (e.g. Kimi/OpenAI o3)', () => {
  const res = mapLogicalEffortToSupported('none', ['low', 'high', 'max'])
  assert.equal(res.effortId, 'low')
  assert.equal(res.clamped, true)
})

test('[effort-map] logical max clamps to maximum supported when max absent (e.g. Step-5)', () => {
  const res = mapLogicalEffortToSupported('max', ['low', 'medium', 'high'])
  assert.equal(res.effortId, 'high')
  assert.equal(res.clamped, true)
})

test('[effort-map] logical medium tie-breaks conservatively downward by default, upward on escalation', () => {
  const down = mapLogicalEffortToSupported('medium', ['low', 'high'])
  assert.equal(down.effortId, 'low')
  const up = mapLogicalEffortToSupported('medium', ['low', 'high'], { preferHigherOnTie: true })
  assert.equal(up.effortId, 'high')
})

test('[effort-map] handles unknown custom effort ids safely without ever returning null', () => {
  const res = mapLogicalEffortToSupported('high', ['turbo', 'balanced', 'pro-think'])
  assert.ok(['turbo', 'balanced', 'pro-think'].includes(res.effortId))
})

test('[effort-map] empty or auto-only effort list returns effortId=null cleanly', () => {
  assert.equal(mapLogicalEffortToSupported('low', []).effortId, null)
  assert.equal(mapLogicalEffortToSupported('low', [{ id: 'auto' }]).effortId, null)
})

test('[effort-map-fuzz] FULL 2^7-1 (127 subsets x 5 logical tiers = 635 combos) ALWAYS returns legal non-auto ID', () => {
  const universe = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  let combos = 0
  for (let mask = 1; mask < 1 << universe.length; mask++) {
    const subset = []
    for (let bit = 0; bit < universe.length; bit++) {
      if (mask & (1 << bit)) subset.push(universe[bit])
    }
    const withAuto = [{ id: 'auto' }, ...subset.map((id) => ({ id }))]
    for (const logical of LOGICAL_EFFORTS) {
      const mapped = mapLogicalEffortToSupported(logical, withAuto)
      assert.ok(subset.includes(mapped.effortId), `Failed for subset=${subset.join(',')} logical=${logical} got=${mapped.effortId}`)
      assert.notEqual(mapped.effortId, 'auto')
      combos++
    }
  }
  assert.equal(combos, 127 * 5)
})

// ============================================================================
// 2. PHASE-ROUTER: UNIFIED TOOL ERROR, CALL_ID DEDUP, ESCALATION, DOWNSHIFT
// ============================================================================
test('[phase] normalizeToolError detects DSH native isError=true and respects isError=false', () => {
  assert.equal(normalizeToolError({ role: 'tool', isError: true, content: 'some output' }), true)
  assert.equal(normalizeToolError({ role: 'tool', isError: false, content: 'error: false alarm' }), false)
})

test('[phase] normalizeToolError detects Anthropic tool_result is_error=true and ignores is_error=false', () => {
  assert.equal(
    normalizeToolError({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: true, content: 'permission denied' }],
    }),
    true,
  )
  assert.equal(
    normalizeToolError({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_2', is_error: false, content: 'exit code: 0' }],
    }),
    false,
  )
})

test('[phase] normalizeToolError detects OpenAI Responses function_call_output status=failed and Traceback', () => {
  assert.equal(
    normalizeToolError({ type: 'function_call_output', call_id: 'fc_1', status: 'failed', output: 'timeout' }),
    true,
  )
  assert.equal(
    normalizeToolError({
      type: 'function_call_output',
      call_id: 'fc_2',
      output: 'Traceback (most recent call last):\nValueError: bad',
    }),
    true,
  )
  assert.equal(
    normalizeToolError({ type: 'function_call_output', call_id: 'fc_3', output: '{"ok": true}' }),
    false,
  )
})

test('[phase] normalizeToolError detects Gemini functionResponse error fields', () => {
  assert.equal(
    normalizeToolError({ role: 'tool', parts: [{ functionResponse: { name: 'run', response: { error: 'ENOENT' } } }] }),
    true,
  )
  assert.equal(
    normalizeToolError({ role: 'tool', parts: [{ functionResponse: { name: 'run', response: { exitCode: 1 } } }] }),
    true,
  )
  assert.equal(
    normalizeToolError({ role: 'tool', parts: [{ functionResponse: { name: 'run', response: { ok: true } } }] }),
    false,
  )
})

test('[phase] normalizeToolError ignores regular user messages and exit code 0 outputs', () => {
  assert.equal(normalizeToolError({ role: 'user', content: 'Traceback happened earlier' }), false)
  assert.equal(normalizeToolError({ role: 'tool', content: 'Command finished with exit code: 0' }), false)
  assert.equal(normalizeToolError({ role: 'tool', content: '{"ok": true, "note": "0 errors"}' }), false)
})

test('[phase] extractToolCallId handles DSH, OpenAI Chat, Responses, Anthropic, Gemini', () => {
  assert.equal(extractToolCallId({ role: 'tool', toolCallId: 'dsh_1' }), 'dsh_1')
  assert.equal(extractToolCallId({ role: 'tool', tool_call_id: 'oai_1' }), 'oai_1')
  assert.equal(extractToolCallId({ type: 'function_call_output', call_id: 'resp_1' }), 'resp_1')
  assert.equal(
    extractToolCallId({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ant_1', content: 'x' }] }),
    'ant_1',
  )
  assert.equal(
    extractToolCallId({ role: 'tool', parts: [{ functionResponse: { id: 'gem_1', name: 'bash', response: {} } }] }),
    'gem_1',
  )
})

test('[phase] call_id deduplication prevents retry of same failed call from double-counting to 2', () => {
  const errMsg = { role: 'tool', toolCallId: 'call_retry_42', isError: true, content: 'ECONNREFUSED' }
  const s1 = updateToolErrorState(null, errMsg)
  assert.equal(s1.consecutiveToolErrors, 1)
  assert.equal(s1.duplicate, false)

  // Retry exact same call_id -> stays 1!
  const s2 = updateToolErrorState({ consecutiveToolErrors: s1.consecutiveToolErrors, seenErrorCallIds: s1.seenErrorCallIds }, errMsg)
  assert.equal(s2.consecutiveToolErrors, 1)
  assert.equal(s2.duplicate, true)

  // Different call_id -> increments to 2!
  const errMsg2 = { role: 'tool', toolCallId: 'call_retry_43', isError: true, content: 'SyntaxError' }
  const s3 = updateToolErrorState({ consecutiveToolErrors: s2.consecutiveToolErrors, seenErrorCallIds: s2.seenErrorCallIds }, errMsg2)
  assert.equal(s3.consecutiveToolErrors, 2)
  assert.equal(s3.duplicate, false)
})

test('[phase] escalation occurs at most once per session and never ping-pongs back down', () => {
  const cfg = { deepEffort: 'high', kvBucketIsolated: true, maxEscalationsPerSession: 1, plannerExecutorMode: 'off' }
  const p1 = evaluateToolPhase({
    entry: { effort: 'low', escalations: 0, downshifts: 0 },
    estTokens: 5000,
    isLargeContext: false,
    errState: { isError: true, consecutiveToolErrors: 2 },
    cfg,
  })
  assert.equal(p1.effort, 'high')
  assert.equal(p1.reason, 'tool_chain_error_escalate')
  assert.equal(p1.escalations, 1)

  // Subsequent success stays locked at high (no ping-pong back down)
  const p2 = evaluateToolPhase({
    entry: { effort: 'high', escalations: 1, downshifts: 0 },
    estTokens: 6000,
    isLargeContext: false,
    errState: { isError: false, consecutiveToolErrors: 0 },
    cfg,
  })
  assert.equal(p2.effort, 'high')
  assert.equal(p2.reason, 'tool_chain_lock')
})

test('[phase] downshift is strictly blocked unless ALL gates hold (mode=conservative, kvSafe, >=8192 tok, downshifts=0)', () => {
  const baseEntry = { effort: 'high', escalations: 0, downshifts: 0 }
  const okErr = { isError: false, consecutiveToolErrors: 0 }

  // Gate 1: default mode='off' -> 0 downshifts
  const g1 = evaluateToolPhase({
    entry: baseEntry,
    estTokens: 12000,
    isLargeContext: false,
    errState: okErr,
    cfg: { plannerExecutorMode: 'off', kvBucketIsolated: false },
  })
  assert.equal(g1.effort, 'high')
  assert.equal(g1.downshifts, 0)

  // Gate 2: kvBucketIsolated=true -> 0 downshifts even in conservative mode
  const g2 = evaluateToolPhase({
    entry: baseEntry,
    estTokens: 12000,
    isLargeContext: false,
    errState: okErr,
    cfg: { plannerExecutorMode: 'conservative', kvBucketIsolated: true },
  })
  assert.equal(g2.effort, 'high')
  assert.equal(g2.downshifts, 0)

  // Gate 3: prefix < 8192 -> 0 downshifts
  const g3 = evaluateToolPhase({
    entry: baseEntry,
    estTokens: 4000,
    isLargeContext: false,
    errState: okErr,
    cfg: { plannerExecutorMode: 'conservative', kvBucketIsolated: false, downshiftMinTokens: 8192 },
  })
  assert.equal(g3.effort, 'high')
  assert.equal(g3.downshifts, 0)

  // All gates satisfied -> downshifts ONCE and emits phaseDecision
  const g4 = evaluateToolPhase({
    entry: baseEntry,
    estTokens: 9000,
    isLargeContext: false,
    errState: okErr,
    cfg: { plannerExecutorMode: 'conservative', kvBucketIsolated: false, executorEffort: 'medium', downshiftMinTokens: 8192 },
  })
  assert.equal(g4.effort, 'medium')
  assert.equal(g4.reason, 'phase_conservative_downshift')
  assert.equal(g4.downshifts, 1)
  assert.equal(g4.phaseDecision.from, 'high')
  assert.equal(g4.phaseDecision.to, 'medium')

  // Never downshifts a second time
  const g5 = evaluateToolPhase({
    entry: { effort: 'medium', escalations: 0, downshifts: 1 },
    estTokens: 15000,
    isLargeContext: false,
    errState: okErr,
    cfg: { plannerExecutorMode: 'conservative', kvBucketIsolated: false, executorEffort: 'low', downshiftMinTokens: 8192 },
  })
  assert.equal(g5.effort, 'medium')
  assert.equal(g5.downshifts, 1)
})

// ============================================================================
// 3. ROUTER CORE: WILDCARD MODELS, :auto SUFFIX, STRICT AUTO MODE
// ============================================================================
test('[core] stripAutoSuffix cleanly strips :auto case-insensitively', () => {
  assert.deepEqual(stripAutoSuffix('gpt-5:auto'), { cleanModel: 'gpt-5', hasAutoSuffix: true })
  assert.deepEqual(stripAutoSuffix('claude-sonnet-4-6:AUTO'), { cleanModel: 'claude-sonnet-4-6', hasAutoSuffix: true })
  assert.deepEqual(stripAutoSuffix('deepseek-v4.1-flash'), { cleanModel: 'deepseek-v4.1-flash', hasAutoSuffix: false })
})

test('[core] matchesModelFilter supports wildcard *, prefix globs, and exact names', () => {
  assert.equal(matchesModelFilter('gpt-5', ['*']), true)
  assert.equal(matchesModelFilter('gpt-5.4', ['gpt-*']), true)
  assert.equal(matchesModelFilter('claude-sonnet-4-6', ['gpt-*']), false)
  assert.equal(matchesModelFilter('deepseek-v4.1-flash', ['deepseek-v4.1-flash']), true)
})

test('[core] strictAutoMode passes plain model requests untouched and routes :auto requests', () => {
  const r = createAdaptiveRouter(null, { strictAutoMode: true })
  const plain = r.route({ model: 'gpt-5', reasoning_effort: 'high', messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(plain.reason, 'passthrough')
  assert.equal(plain.effort, 'high')
  assert.equal(plain.changed, false)

  const auto = r.route({ model: 'gpt-5:auto', reasoning_effort: 'high', messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(auto.model, 'gpt-5')
  assert.equal(auto.effort, 'none')
  assert.equal(auto.changed, true)
})

test('[core] DSH tool call retry with same call_id does NOT escalate prematurely in router', () => {
  const r = createAdaptiveRouter(null)
  const sys = { role: 'system', content: 'coding assistant' }
  const u1 = { role: 'user', content: '帮我写个脚本解析 JSON' }
  const a1 = { role: 'assistant', content: 'running tool' }
  const d1 = r.route({ model: 'gpt-5:auto', messages: [sys, u1] })
  assert.equal(d1.effort, 'low')

  const errSame = { role: 'tool', toolCallId: 'tc_99', isError: true, content: 'SyntaxError' }
  const d2 = r.route({ model: 'gpt-5:auto', messages: [sys, u1, a1, errSame] })
  assert.equal(d2.effort, 'low')
  // Duplicate delivery of tc_99 must NOT escalate
  const d3 = r.route({ model: 'gpt-5:auto', messages: [sys, u1, a1, errSame] })
  assert.equal(d3.effort, 'low')
  // Second DISTINCT call_id DOES escalate to high
  const err2 = { role: 'tool', toolCallId: 'tc_100', isError: true, content: 'TypeError' }
  const d4 = r.route({ model: 'gpt-5:auto', messages: [sys, u1, a1, errSame, a1, err2] })
  assert.equal(d4.effort, 'high')
  assert.equal(d4.reason, 'tool_chain_error_escalate')
})

// ============================================================================
// 4. PROTOCOL 1: OPENAI CHAT COMPLETIONS (GPT-5, o3, o4-mini, DeepSeek, Kimi, OpenRouter) >= 10 tests
// ============================================================================
test('[openai-chat] o3 simple question maps logical none to legal "low" (never deletes field -> default medium)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'o3:auto', reasoning_effort: 'high', messages: [{ role: 'user', content: 'Redis 默认端口是多少？' }] },
    router: r,
  })
  assert.equal(res.mutated, true)
  assert.equal(res.body.model, 'o3')
  assert.equal(res.body.reasoning_effort, 'low')
})

test('[openai-chat] o4-mini coding task sets reasoning_effort=low', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'o4-mini:auto', messages: [{ role: 'user', content: '帮我写一个防抖函数' }] },
    router: r,
  })
  assert.equal(res.body.model, 'o4-mini')
  assert.equal(res.body.reasoning_effort, 'low')
})

test('[openai-chat] gpt-5 complex architecture escalates to high', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: {
      model: 'gpt-5:auto',
      messages: [{ role: 'user', content: '设计一个分布式幂等消息队列架构，支持背压、限流、死锁检测并给出时序图' }],
    },
    router: r,
  })
  assert.equal(res.body.model, 'gpt-5')
  assert.equal(res.body.reasoning_effort, 'high')
})

test('[openai-chat] gpt-5 #max clamps to high by default (no 400 from unsupported max)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'gpt-5:auto', messages: [{ role: 'user', content: '#max 证明停机问题不可判定' }] },
    router: r,
  })
  assert.equal(res.body.reasoning_effort, 'high')
})

test('[openai-chat] gpt-5 with allowXhigh=true maps #max to xhigh', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'gpt-5:auto', messages: [{ role: 'user', content: '#max 严格推导证明' }] },
    router: r,
    options: { allowXhigh: true },
  })
  assert.equal(res.body.reasoning_effort, 'xhigh')
})

test('[openai-chat] DeepSeek V4.1:auto preserves explicit reasoning_effort=none on simple prompt', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'deepseek-v4.1-flash:auto', reasoning_effort: 'max', messages: [{ role: 'user', content: '你好' }] },
    router: r,
  })
  assert.equal(res.body.model, 'deepseek-v4.1-flash')
  assert.equal(res.body.reasoning_effort, 'none')
})

test('[openai-chat] Kimi k3.1-pro:auto routes coding to low and preserves extra fields untouched', () => {
  const r = createAdaptiveRouter(null)
  const body = { model: 'k3.1-pro:auto', stream: true, top_p: 0.9, messages: [{ role: 'user', content: '改一下这个函数的超时逻辑' }] }
  const res = adaptHttpRequest({ protocol: 'openai-chat', reqUrl: '/v1/chat/completions', body, router: r })
  assert.equal(res.body.model, 'k3.1-pro')
  assert.equal(res.body.reasoning_effort, 'low')
  assert.equal(res.body.stream, true)
  assert.equal(res.body.top_p, 0.9)
})

test('[openai-chat] OpenRouter model uses reasoning.effort object and disables on none', () => {
  const r = createAdaptiveRouter(null)
  const simple = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'openai/o3:auto', messages: [{ role: 'user', content: '什么是 HTTP/3？' }] },
    router: r,
  })
  assert.equal(simple.body.model, 'openai/o3')
  assert.deepEqual(simple.body.reasoning, { enabled: false })
  assert.equal('reasoning_effort' in simple.body, false)

  const complex = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: {
      model: 'openai/o3:auto',
      messages: [{ role: 'user', content: '设计高并发分布式事务一致性方案，兼顾幂等、熔断与降级' }],
    },
    router: r,
  })
  assert.equal(complex.body.reasoning.effort, 'high')
})

test('[openai-chat] strictAutoMode leaves plain GPT-5 manual high completely untouched (mutated=false)', () => {
  const r = createAdaptiveRouter(null, { strictAutoMode: true })
  const orig = { model: 'gpt-5', reasoning_effort: 'high', messages: [{ role: 'user', content: 'hi' }] }
  const res = adaptHttpRequest({ protocol: 'openai-chat', reqUrl: '/v1/chat/completions', body: orig, router: r })
  assert.equal(res.mutated, false)
  assert.equal(res.body, orig)
})

test('[openai-chat] x-kv-auto: 1 header activates routing even in strictAutoMode without :auto suffix', () => {
  const r = createAdaptiveRouter(null, { strictAutoMode: true })
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    headers: { 'x-kv-auto': '1' },
    body: { model: 'gpt-5', reasoning_effort: 'high', messages: [{ role: 'user', content: '你好' }] },
    router: r,
  })
  assert.equal(res.mutated, true)
  assert.equal(res.body.reasoning_effort, 'minimal')
})

// ============================================================================
// 5. PROTOCOL 2: OPENAI RESPONSES API (/v1/responses) >= 8 tests
// ============================================================================
test('[openai-responses] simple string input maps gpt-5 logical none to minimal (never deletes -> default medium)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: { model: 'gpt-5:auto', input: 'nginx 默认配置路径在哪？', reasoning: { effort: 'high' } },
    router: r,
  })
  assert.equal(res.mutated, true)
  assert.equal(res.body.model, 'gpt-5')
  assert.equal(res.body.reasoning?.effort, 'minimal')
})

test('[openai-responses] coding array input sets reasoning.effort=low and preserves existing reasoning fields', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'gpt-5:auto',
      instructions: 'You are Codex.',
      input: [{ role: 'user', content: '写一个 TypeScript LRU 缓存类' }],
      reasoning: { summary: 'concise', effort: 'high' },
    },
    router: r,
  })
  assert.deepEqual(res.body.reasoning, { summary: 'concise', effort: 'low' })
})

test('[openai-responses] complex architecture escalates to reasoning.effort=high', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'o3:auto',
      input: [{ role: 'user', content: '设计一个跨机房分布式共识协议状态机，满足幂等、高可用、容错并给出完整方案' }],
    },
    router: r,
  })
  assert.equal(res.body.model, 'o3')
  assert.equal(res.body.reasoning.effort, 'high')
})

test('[openai-responses] store=false automatically ensures include contains reasoning.encrypted_content', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'gpt-5:auto',
      store: false,
      input: [{ role: 'user', content: '帮我修复这段并发代码的竞态问题并给出测试' }],
    },
    router: r,
  })
  assert.ok(res.body.reasoning?.effort)
  assert.ok(res.body.include.includes('reasoning.encrypted_content'))
})

test('[openai-responses] store=false does not duplicate reasoning.encrypted_content if already present', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'gpt-5:auto',
      store: false,
      include: ['reasoning.encrypted_content', 'file_search_call.results'],
      input: [{ role: 'user', content: '写一个 python 爬虫脚本' }],
    },
    router: r,
  })
  assert.equal(res.body.include.filter((x) => x === 'reasoning.encrypted_content').length, 1)
  assert.ok(res.body.include.includes('file_search_call.results'))
})

test('[openai-responses] function_call_output preserves call_id untouched and escalates after 2 distinct errors', () => {
  const r = createAdaptiveRouter(null)
  const baseInput = [
    { role: 'user', content: '帮我改一下构建脚本' },
    { type: 'function_call', call_id: 'call_a', name: 'shell', arguments: '{}' },
  ]
  adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: { model: 'gpt-5:auto', instructions: 'codex', input: [baseInput[0]] },
    router: r,
  })
  const step1 = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'gpt-5:auto',
      instructions: 'codex',
      input: [...baseInput, { type: 'function_call_output', call_id: 'call_a', status: 'failed', output: 'Build FAILED' }],
    },
    router: r,
  })
  assert.equal(step1.body.reasoning.effort, 'low')
  assert.equal(step1.body.input[2].call_id, 'call_a')

  const step2 = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: {
      model: 'gpt-5:auto',
      instructions: 'codex',
      input: [
        ...baseInput,
        { type: 'function_call_output', call_id: 'call_a', status: 'failed', output: 'Build FAILED' },
        { type: 'function_call', call_id: 'call_b', name: 'shell', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call_b', status: 'failed', output: 'error CS0103' },
      ],
    },
    router: r,
  })
  assert.equal(step2.body.reasoning.effort, 'high')
  assert.equal(step2.decision.reason, 'tool_chain_error_escalate')
})

test('[openai-responses] strictAutoMode leaves plain /v1/responses untouched', () => {
  const r = createAdaptiveRouter(null, { strictAutoMode: true })
  const orig = { model: 'gpt-5', input: 'hi', reasoning: { effort: 'high' } }
  const res = adaptHttpRequest({ protocol: 'openai-responses', reqUrl: '/v1/responses', body: orig, router: r })
  assert.equal(res.mutated, false)
  assert.equal(res.body, orig)
})

test('[openai-responses] #max tag clamps to high without sending invalid max to Responses API', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-responses',
    reqUrl: '/v1/responses',
    body: { model: 'o3:auto', input: '#max 推导最优控制方程' },
    router: r,
  })
  assert.equal(res.body.reasoning.effort, 'high')
})

// ============================================================================
// 6. PROTOCOL 3: ANTHROPIC MESSAGES API (/v1/messages) >= 10 tests
// ============================================================================
test('[anthropic] simple question deletes thinking completely (never budget_tokens: 0)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6:auto',
      max_tokens: 8192,
      thinking: { type: 'enabled', budget_tokens: 8000 },
      messages: [{ role: 'user', content: 'TCP 和 UDP 的区别' }],
    },
    router: r,
  })
  assert.equal(res.body.model, 'claude-sonnet-4-6')
  assert.equal('thinking' in res.body, false)
})

test('[anthropic] coding task sets thinking.budget_tokens=1024 and strips non-1 temperature', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6:auto',
      max_tokens: 8192,
      temperature: 0.7,
      messages: [{ role: 'user', content: '帮我写一个正则匹配 IPv4' }],
    },
    router: r,
  })
  assert.deepEqual(res.body.thinking, { type: 'enabled', budget_tokens: 1024 })
  assert.equal('temperature' in res.body, false)
})

test('[anthropic] complex task clamps budget_tokens with >=1024 output headroom (prevents 400 & output starvation)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-opus-4-6:auto',
      max_tokens: 4096,
      messages: [{ role: 'user', content: '设计分布式限流熔断状态机架构，兼顾高可用与幂等并输出完整方案' }],
    },
    router: r,
  })
  assert.equal(res.body.thinking.type, 'enabled')
  assert.ok(res.body.thinking.budget_tokens >= 1024)
  assert.ok(res.body.thinking.budget_tokens <= 4096 - 1024)
  assert.equal(res.body.thinking.budget_tokens, 3072)
})

test('[anthropic] max_tokens <= 1024 safely omits thinking instead of 400', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6:auto',
      max_tokens: 1024,
      messages: [{ role: 'user', content: '帮我写一个二分查找函数' }],
    },
    router: r,
  })
  assert.equal('thinking' in res.body, false)
})

test('[anthropic] allowlisted Claude 4.6 supports output_config.effort when requested', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-opus-4-6:auto',
      max_tokens: 16000,
      output_config: { effort: 'max' },
      messages: [{ role: 'user', content: '写一段代码解析 CSV' }],
    },
    router: r,
  })
  assert.equal(res.body.output_config.effort, 'low')
})

test('[anthropic] non-allowlisted Claude 3.7 falls back to thinking.budget_tokens even if preferAnthropicOutputConfig=true', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-3-7-sonnet-20250219:auto',
      max_tokens: 8192,
      messages: [{ role: 'user', content: '帮我写一个快速排序' }],
    },
    router: r,
    options: { preferAnthropicOutputConfig: true },
  })
  assert.equal(res.body.output_config, undefined)
  assert.deepEqual(res.body.thinking, { type: 'enabled', budget_tokens: 1024 })
})

test('[anthropic] NEVER mutates or reorders system blocks or cache_control breakpoints', () => {
  const r = createAdaptiveRouter(null)
  const systemBlocks = [
    { type: 'text', text: 'System part 1', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: 'System part 2', cache_control: { type: 'ephemeral' } },
  ]
  const messages = [{ role: 'user', content: [{ type: 'text', text: '帮我写个函数', cache_control: { type: 'ephemeral' } }] }]
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-6:auto', max_tokens: 4096, system: systemBlocks, messages },
    router: r,
  })
  assert.deepEqual(res.body.system, systemBlocks)
  assert.deepEqual(res.body.messages, messages)
})

test('[anthropic] tool_result with is_error=true across 2 distinct tool_use_ids escalates thinking budget (when prior assistant has thinking block)', () => {
  const r = createAdaptiveRouter(null)
  const sys = [{ type: 'text', text: 'agent' }]
  const u1 = { role: 'user', content: '改一下这个配置文件' }
  const a1 = { role: 'assistant', content: [{ type: 'thinking', thinking: 'plan', signature: 'sig1' }, { type: 'tool_use', id: 'tu_a', name: 'edit', input: {} }] }
  adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-6:auto', max_tokens: 16384, system: sys, messages: [u1] },
    router: r,
  })
  const t1 = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_a', is_error: true, content: 'failed' }] }
  const r1 = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-6:auto', max_tokens: 16384, system: sys, messages: [u1, a1, t1] },
    router: r,
  })
  assert.equal(r1.body.thinking.budget_tokens, 1024)

  const a2 = { role: 'assistant', content: [{ type: 'thinking', thinking: 'retry', signature: 'sig2' }, { type: 'tool_use', id: 'tu_b', name: 'edit', input: {} }] }
  const t2 = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_b', is_error: true, content: 'failed again' }] }
  const r2 = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-6:auto', max_tokens: 16384, system: sys, messages: [u1, a1, t1, a2, t2] },
    router: r,
  })
  assert.equal(r2.body.thinking.budget_tokens, 10240)
  assert.equal(r2.decision.reason, 'tool_chain_error_escalate')
})

test('[anthropic] simple question cleans up output_config.effort when removing effort', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6:auto',
      max_tokens: 4096,
      output_config: { effort: 'high' },
      messages: [{ role: 'user', content: '你好' }],
    },
    router: r,
  })
  assert.equal('output_config' in res.body, false)
})

test('[anthropic] strictAutoMode passes plain Claude manual thinking untouched', () => {
  const r = createAdaptiveRouter(null, { strictAutoMode: true })
  const orig = {
    model: 'claude-sonnet-4-6',
    max_tokens: 8192,
    thinking: { type: 'enabled', budget_tokens: 5000 },
    messages: [{ role: 'user', content: 'hi' }],
  }
  const res = adaptHttpRequest({ protocol: 'anthropic-messages', reqUrl: '/v1/messages', body: orig, router: r })
  assert.equal(res.mutated, false)
  assert.equal(res.body, orig)
})

// ============================================================================
// 7. PROTOCOL 4: GOOGLE GEMINI API + URL AMBIGUITY >= 9 tests
// ============================================================================
test('[gemini] URL parser disambiguates :auto from :generateContent without 404 collision', () => {
  const p = parseGeminiRequestUrl('/v1beta/models/gemini-2.5-flash:auto:generateContent')
  assert.equal(p.cleanModel, 'gemini-2.5-flash')
  assert.equal(p.action, 'generateContent')
  assert.equal(p.forceAuto, true)
  assert.equal(p.cleanUrl, '/v1beta/models/gemini-2.5-flash:generateContent')
})

test('[gemini] URL parser extracts ?kvAuto=1 and preserves other query params like alt=sse', () => {
  const p = parseGeminiRequestUrl('/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse&kvAuto=1&key=abc')
  assert.equal(p.cleanModel, 'gemini-2.5-pro')
  assert.equal(p.forceAuto, true)
  assert.equal(p.cleanUrl, '/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse&key=abc')
})

test('[gemini] URL parser honors x-kv-auto: 1 header cleanly', () => {
  const p = parseGeminiRequestUrl('/v1beta/models/gemini-2.5-flash:generateContent', { 'x-kv-auto': '1' })
  assert.equal(p.forceAuto, true)
  assert.equal(p.cleanUrl, '/v1beta/models/gemini-2.5-flash:generateContent')
})

test('[gemini] 2.5-flash simple prompt sets thinkingBudget=0', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-2.5-flash:generateContent',
    headers: { 'x-kv-auto': '1' },
    body: { contents: [{ role: 'user', parts: [{ text: 'HTTPS 默认端口是多少？' }] }] },
    router: r,
  })
  assert.equal(res.body.generationConfig.thinkingConfig.thinkingBudget, 0)
  assert.equal(res.targetUrl, '/v1beta/models/gemini-2.5-flash:generateContent')
})

test('[gemini] 2.5-pro simple prompt clamps thinkingBudget to >= 128 (never invalid 0)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-2.5-pro:generateContent?kvAuto=1',
    body: { contents: [{ role: 'user', parts: [{ text: '你好' }] }] },
    router: r,
  })
  assert.equal(res.body.generationConfig.thinkingConfig.thinkingBudget, 128)
  assert.equal(res.targetUrl, '/v1beta/models/gemini-2.5-pro:generateContent')
})

test('[gemini] 2.5-pro complex architecture sets thinkingBudget=16384', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-2.5-pro:generateContent',
    headers: { 'x-kv-auto': '1' },
    body: {
      contents: [{ role: 'user', parts: [{ text: '设计一个分布式高可用任务调度架构，兼顾幂等、背压与故障迁移并输出时序图' }] }],
    },
    router: r,
  })
  assert.equal(res.body.generationConfig.thinkingConfig.thinkingBudget, 16384)
})

test('[gemini] 3.x uses thinkingLevel (gemini-3-pro clamps none->low; gemini-3-flash uses minimal)', () => {
  const r = createAdaptiveRouter(null)
  const simplePro = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-3-pro:generateContent',
    headers: { 'x-kv-auto': '1' },
    body: { contents: [{ role: 'user', parts: [{ text: '你好' }] }] },
    router: r,
  })
  assert.equal(simplePro.body.generationConfig.thinkingConfig.thinkingLevel, 'low')
  assert.equal('thinkingBudget' in simplePro.body.generationConfig.thinkingConfig, false)

  const simpleFlash = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-3-flash:generateContent',
    headers: { 'x-kv-auto': '1' },
    body: { contents: [{ role: 'user', parts: [{ text: '你好' }] }] },
    router: r,
  })
  assert.equal(simpleFlash.body.generationConfig.thinkingConfig.thinkingLevel, 'minimal')

  const coding = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-3-pro:generateContent',
    headers: { 'x-kv-auto': '1' },
    body: { contents: [{ role: 'user', parts: [{ text: '帮我写一个正则校验邮箱' }] }] },
    router: r,
  })
  assert.equal(coding.body.generationConfig.thinkingConfig.thinkingLevel, 'low')
})

test('[gemini] strictAutoMode passes Gemini requests without header/query/:auto untouched', () => {
  const r = createAdaptiveRouter(null, { strictAutoMode: true })
  const orig = { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }
  const res = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-2.5-pro:generateContent',
    body: orig,
    router: r,
  })
  assert.equal(res.mutated, false)
  assert.equal(res.body, orig)
})

test('[gemini] preserves cachedContent & contents untouched', () => {
  const r = createAdaptiveRouter(null)
  const origContents = [{ role: 'user', parts: [{ text: '写个脚本' }] }]
  const res = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-2.5-flash:generateContent',
    headers: { 'x-kv-auto': '1' },
    body: { cachedContent: 'cachedContents/12345', contents: origContents },
    router: r,
  })
  assert.equal(res.body.cachedContent, 'cachedContents/12345')
  assert.deepEqual(res.body.contents, origContents)
})

// ============================================================================
// 8. CHINESE ENABLE_THINKING (>= 5 tests) & GUARDED MODEL-PAIR (>= 5 tests)
// ============================================================================
test('[enable-thinking] qwen3 simple prompt sets enable_thinking=false and omits thinking_budget', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'qwen3-235b-a22b:auto', messages: [{ role: 'user', content: '什么是 DNS？' }] },
    router: r,
  })
  assert.equal(res.body.model, 'qwen3-235b-a22b')
  assert.equal(res.body.enable_thinking, false)
  assert.equal('thinking_budget' in res.body, false)
  assert.equal('reasoning_effort' in res.body, false)
})

test('[enable-thinking] qwen3 coding sets enable_thinking=true with low thinking_budget=1024', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'qwen3-coder:auto', messages: [{ role: 'user', content: '帮我写一个防抖工具函数' }] },
    router: r,
  })
  assert.equal(res.body.enable_thinking, true)
  assert.equal(res.body.thinking_budget, 1024)
})

test('[glm-thinking] glm-5 complex architecture sets thinking={type:enabled} (never invalid enable_thinking)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: {
      model: 'glm-5:auto',
      messages: [{ role: 'user', content: '设计高并发限流与熔断架构，解决竞态与死锁问题并输出完整方案' }],
    },
    router: r,
  })
  assert.deepEqual(res.body.thinking, { type: 'enabled' })
  assert.equal(res.body.enable_thinking, undefined)
})

test('[glm-thinking] deepseek-v3.2 defaults to thinking:{type} dialect (or enable-thinking if body has boolean enable_thinking)', () => {
  assert.equal(detectOpenAIChatDialect('deepseek-v3.2', {}), 'glm-thinking')
  assert.equal(detectOpenAIChatDialect('deepseek-v3.2', { enable_thinking: true }), 'enable-thinking')
})

test('[enable-thinking] includeThinkingBudget=false emits boolean enable_thinking only', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'qwen3-32b:auto', messages: [{ role: 'user', content: '帮我写一段 SQL' }] },
    router: r,
    options: { includeThinkingBudget: false },
  })
  assert.equal(res.body.enable_thinking, true)
  assert.equal('thinking_budget' in res.body, false)
})

test('[model-pair] OFF by default: deepseek-reasoner does NOT switch model name unless opt-in', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'deepseek-reasoner:auto', messages: [{ role: 'user', content: '你好' }] },
    router: r,
  })
  assert.equal(res.body.model, 'deepseek-reasoner')
})

test('[model-pair] when opt-in allowModelPairSwitch=true, Turn 1 simple switches to deepseek-chat', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'deepseek-reasoner:auto', messages: [{ role: 'user', content: 'Redis 默认端口多少？' }] },
    router: r,
    options: { allowModelPairSwitch: true },
  })
  assert.equal(res.body.model, 'deepseek-chat')
  assert.equal('reasoning_effort' in res.body, false)
})

test('[model-pair] Turn 1 complex switches deepseek-chat -> deepseek-reasoner when opt-in', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: {
      model: 'deepseek-chat:auto',
      messages: [{ role: 'user', content: '设计分布式事务与幂等一致性架构，支持容错和压测并给完整方案' }],
    },
    router: r,
    options: { allowModelPairSwitch: true },
  })
  assert.equal(res.body.model, 'deepseek-reasoner')
})

test('[model-pair] mid-session (hasPriorAssistant) STRICTLY FORBIDS switching model (protects KV cache)', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: {
      model: 'deepseek-reasoner:auto',
      messages: [
        { role: 'user', content: '设计分布式系统' },
        { role: 'assistant', content: '好的，方案如下...' },
        { role: 'user', content: 'Redis 默认端口多少？' },
      ],
    },
    router: r,
    options: { allowModelPairSwitch: true },
  })
  assert.equal(res.body.model, 'deepseek-reasoner')
})

test('[model-pair] detectOpenAIChatDialect respects KV_ALLOW_MODEL_PAIR env guard', () => {
  const prev = process.env.KV_ALLOW_MODEL_PAIR
  try {
    delete process.env.KV_ALLOW_MODEL_PAIR
    assert.notEqual(detectOpenAIChatDialect('deepseek-chat', {}), 'model-pair')
    process.env.KV_ALLOW_MODEL_PAIR = '1'
    assert.equal(detectOpenAIChatDialect('deepseek-chat', {}), 'model-pair')
  } finally {
    if (prev === undefined) delete process.env.KV_ALLOW_MODEL_PAIR
    else process.env.KV_ALLOW_MODEL_PAIR = prev
  }
})

// ============================================================================
// 9. NATIVE DSH CORDIS PLUGIN TESTS (LIFECYCLE, ZERO-CONFLICT, ANTI-DOUBLE-WRAP)
// ============================================================================
function createMockDshRuntime() {
  const adapters = new Map()
  const listeners = new Map()
  const streamCalls = []

  const llm = {
    adapters,
    listProviders() {
      const out = []
      for (const [id, entry] of adapters) {
        const info = typeof entry.adapter.providerInfo === 'function' ? entry.adapter.providerInfo(id) : { id, name: id }
        out.push(info)
      }
      return out
    },
    providerRetryPolicy(provider) {
      return adapters.get(provider)?.adapter?.providerRetryPolicy?.() ?? { maxRetries: 2 }
    },
    async listModels(provider, signal) {
      const entry = adapters.get(provider)
      if (!entry) throw new Error(`NO_ADAPTER: ${provider}`)
      return entry.adapter.listModels(provider, signal)
    },
    async resolveModelInfo(provider, model, signal) {
      const entry = adapters.get(provider)
      if (!entry) throw new Error(`NO_ADAPTER: ${provider}`)
      return entry.adapter.resolveModel(provider, model, signal)
    },
    registerAdapter(providers, adapter) {
      for (const p of providers) {
        if (adapters.has(p)) {
          const e = new Error(`duplicate adapter ${p}`)
          e.code = 'DUPLICATE_ADAPTER'
          throw e
        }
        adapters.set(p, { adapter })
      }
      emit('llm/adapters-updated')
      const dispose = () => {
        for (const p of providers) adapters.delete(p)
        emit('llm/adapters-updated')
      }
      dispose.replace = () => {
        emit('llm/adapters-updated')
      }
      return dispose
    },
    stream(options) {
      const entry = adapters.get(options.provider)
      if (!entry) throw new Error(`NO_ADAPTER: ${options.provider}`)
      return entry.adapter.stream(options)
    },
  }

  function emit(ev) {
    for (const fn of listeners.get(ev) || []) fn()
  }

  const ctx = {
    llm,
    effect(fn) {
      return () => {
        try { fn() } catch {}
      }
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set())
      listeners.get(ev).add(fn)
    },
    emit,
  }

  function addUpstream(id, displayName, modelsSpec) {
    let models = modelsSpec
    const dispose = llm.registerAdapter([id], {
      providerInfo: () => ({ id, name: displayName }),
      providerRetryPolicy: () => ({ maxRetries: 3 }),
      async listModels() {
        return models.map((m) => ({ id: m.id, name: m.name }))
      },
      async resolveModel(_p, modelId) {
        const found = models.find((m) => m.id === modelId)
        if (!found) throw new Error(`Unknown model ${modelId}`)
        return found
      },
      async *stream(options) {
        // Validate reasoningEffort strictly against upstream model's declared efforts (just like real DSH!)
        const info = models.find((m) => m.id === options.model)
        if (info?.reasoning?.efforts && options.reasoningEffort !== undefined) {
          const valid = info.reasoning.efforts.some((e) => e.id === options.reasoningEffort)
          if (!valid) {
            throw new Error(`UNSUPPORTED_REASONING_EFFORT: ${options.reasoningEffort}`)
          }
        }
        streamCalls.push(options)
        yield { type: 'text-delta', text: 'ok' }
      },
    })
    return {
      dispose,
      setModels(next) {
        models = next
        emit('llm/models-updated')
      },
    }
  }

  return { ctx, llm, addUpstream, streamCalls }
}

test('[dsh] withAutoEffortModelInfo prepends Auto, deduplicates, and leaves upstream efforts unmutated', () => {
  const origEfforts = [
    { id: 'off', name: 'Off' },
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
  ]
  const origSnapshot = structuredClone(origEfforts)
  const upstreamInfo = { id: 'deepseek-v4.1-flash', name: 'DeepSeek', reasoning: { efforts: origEfforts, defaultEffort: 'high' } }
  const wrappedDefault = withAutoEffortModelInfo(upstreamInfo, 'workbuddy')
  assert.equal(wrappedDefault.reasoning.efforts[0].id, 'auto')
  assert.equal(wrappedDefault.reasoning.efforts[0].name, 'Auto')
  assert.equal(wrappedDefault.reasoning.defaultEffort, 'high')

  const wrapped = withAutoEffortModelInfo(upstreamInfo, 'workbuddy-auto', { defaultToAuto: true })
  assert.equal(wrapped.reasoning.efforts[0].id, 'auto')
  assert.equal(wrapped.reasoning.efforts[0].name, 'Auto')
  assert.equal(wrapped.reasoning.defaultEffort, 'auto')
  assert.deepEqual(origEfforts, origSnapshot)

  // Calling again does not duplicate 'auto'
  const wrapped2 = withAutoEffortModelInfo(wrapped, 'workbuddy-auto')
  assert.equal(wrapped2.reasoning.efforts.filter((e) => e.id === 'auto').length, 1)
})

test('[dsh] restoreUpstreamSource preserves replayState, symbols, and non-enumerable properties without deep clone', () => {
  const secretSym = Symbol('replay-sym')
  const replayObj = { encrypted: 'opaque-token-123' }
  const assistantMsg = {
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
    source: { kind: 'model', provider: 'openai-auto', model: 'gpt-5', replayState: replayObj },
  }
  Object.defineProperty(assistantMsg, 'hiddenMeta', { value: 'keep-me', enumerable: false })
  assistantMsg[secretSym] = 'sym-alive'

  const restored = restoreUpstreamSource([assistantMsg], 'openai-auto', 'openai')
  assert.equal(restored[0].source.provider, 'openai')
  assert.equal(restored[0].source.replayState, replayObj) // exact reference preserved!
  assert.equal(restored[0].hiddenMeta, 'keep-me') // non-enumerable property preserved!
  assert.equal(restored[0][secretSym], 'sym-alive') // own symbol preserved!
})

test('[dsh] native plugin auto-wraps OpenAI/GPT, Claude, DeepSeek, Kimi and skips 1-effort & modlens wrappers', async () => {
  const { ctx, llm, addUpstream } = createMockDshRuntime()

  addUpstream('openai', 'OpenAI', [
    {
      id: 'gpt-5',
      name: 'GPT-5',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }], defaultEffort: 'medium' },
    },
  ])
  addUpstream('workbuddy', 'WorkBuddy', [
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1',
      reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }], defaultEffort: 'high' },
    },
    {
      id: 'hy4-preview',
      name: 'HY4',
      reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' }, // only 1 effort -> excluded!
    },
  ])
  addUpstream('modlens-openai', 'OpenAI (modlens vision)', [
    {
      id: 'gpt-5',
      name: 'GPT-5 (modlens)',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    },
  ])

  const handle = registerAutoEffortProviders(ctx, { configDir: null, mode: 'sibling' })
  await handle.sweep()

  const ids = llm.listProviders().map((p) => p.id)
  assert.ok(ids.includes('openai-auto'))
  assert.ok(ids.includes('workbuddy-auto'))
  assert.equal(ids.includes('modlens-openai-auto'), false) // anti-double-wrap!
  assert.equal(ids.includes('openai-auto-auto'), false)

  // Verify non-enumerable Symbol marker & pure documented LlmProviderInfo { id, name } on wrapper
  const wrapperAdapter = llm.adapters.get('openai-auto').adapter
  assert.equal(wrapperAdapter[KV_WRAPPED_SYMBOL], 'openai')
  assert.deepEqual(wrapperAdapter.providerInfo('openai-auto'), { id: 'openai-auto', name: 'OpenAI (Auto Effort)' })

  // Verify hy4-preview (1 effort) is omitted from workbuddy-auto models
  const wbModels = await llm.listModels('workbuddy-auto')
  assert.deepEqual(wbModels.map((m) => m.id), ['deepseek-v4.1-flash'])
  assert.equal(wbModels[0].reasoning.efforts[0].id, 'auto')
  assert.equal(wbModels[0].reasoning.defaultEffort, 'auto')

  handle()
})

test('[dsh] ZERO-CONFLICT: manual effort in wrapper passes verbatim; Auto routes and clamps legally with zero UNSUPPORTED errors', async () => {
  const { ctx, llm, addUpstream, streamCalls } = createMockDshRuntime()

  addUpstream('openai', 'OpenAI', [
    {
      id: 'gpt-5',
      name: 'GPT-5',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }], defaultEffort: 'medium' },
    },
  ])
  addUpstream('workbuddy', 'WorkBuddy', [
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek',
      reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }], defaultEffort: 'high' },
    },
  ])

  const handle = registerAutoEffortProviders(ctx, { configDir: null, mode: 'sibling' })
  await handle.sweep()

  // 1) Manual high on openai-auto -> 100% strict passthrough even on simple "hi"
  const manualMsgs = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]
  for await (const _ of llm.stream({ provider: 'openai-auto', model: 'gpt-5', reasoningEffort: 'high', messages: manualMsgs })) {}
  assert.equal(streamCalls[0].provider, 'openai')
  assert.equal(streamCalls[0].reasoningEffort, 'high')
  assert.deepEqual(streamCalls[0].messages, manualMsgs)

  // 2) Auto on openai-auto with simple "hi" -> logical 'none' clamps to legal 'low' (zero UNSUPPORTED_REASONING_EFFORT!)
  for await (const _ of llm.stream({ provider: 'openai-auto', model: 'gpt-5', reasoningEffort: 'auto', messages: manualMsgs })) {}
  assert.equal(streamCalls[1].provider, 'openai')
  assert.equal(streamCalls[1].reasoningEffort, 'low')

  // 3) Auto on workbuddy-auto with simple "hi" -> logical 'none' maps cleanly to 'off'!
  for await (const _ of llm.stream({ provider: 'workbuddy-auto', model: 'deepseek-v4.1-flash', reasoningEffort: 'auto', messages: manualMsgs })) {}
  assert.equal(streamCalls[2].provider, 'workbuddy')
  assert.equal(streamCalls[2].reasoningEffort, 'off')

  // 4) Auto on workbuddy-auto with complex architecture -> maps to 'high'!
  const complexMsgs = [{ role: 'user', content: [{ type: 'text', text: '设计分布式限流熔断状态机架构，兼顾幂等高可用并输出时序图' }] }]
  for await (const _ of llm.stream({ provider: 'workbuddy-auto', model: 'deepseek-v4.1-flash', reasoningEffort: 'auto', messages: complexMsgs })) {}
  assert.equal(streamCalls[3].reasoningEffort, 'high')

  handle()
})

test('[dsh] hot-update idempotency + active unregister when upstream vanishes or drops < 2 efforts', async () => {
  const { ctx, llm, addUpstream } = createMockDshRuntime()

  const up = addUpstream('anthropic', 'Anthropic', [
    {
      id: 'claude-sonnet-4-6',
      name: 'Claude Sonnet 4.6',
      reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    },
  ])

  const handle = registerAutoEffortProviders(ctx, { configDir: null, mode: 'sibling' })
  await handle.sweep()
  assert.equal(llm.listProviders().filter((p) => p.id === 'anthropic-auto').length, 1)

  // Trigger multiple sweeps -> still exactly 1 wrapper
  ctx.emit('llm/adapters-updated')
  ctx.emit('llm/adapters-updated')
  await handle.sweep()
  assert.equal(llm.listProviders().filter((p) => p.id === 'anthropic-auto').length, 1)

  // Model drops to 1 effort -> wrapper actively unregistered!
  up.setModels([{ id: 'claude-sonnet-4-6', name: 'Claude', reasoning: { efforts: [{ id: 'high', name: 'High' }] } }])
  await handle.sweep()
  assert.equal(llm.listProviders().some((p) => p.id === 'anthropic-auto'), false)

  // Model regains 2 efforts -> wrapper re-registered cleanly!
  up.setModels([
    {
      id: 'claude-sonnet-4-6',
      name: 'Claude',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    },
  ])
  await handle.sweep()
  assert.equal(llm.listProviders().some((p) => p.id === 'anthropic-auto'), true)

  // Upstream removed -> wrapper actively unregistered!
  up.dispose()
  await handle.sweep()
  assert.equal(llm.listProviders().some((p) => p.id === 'anthropic-auto'), false)

  handle()
})

// ============================================================================
// 10. KV-PROBE CORE: USAGE NORMALIZATION & BUCKET ISOLATION VERDICTS
// ============================================================================
test('[kv-probe] extractNormalizedUsage parses OpenAI Chat, DeepSeek, Responses, Anthropic, Gemini', () => {
  const oai = extractNormalizedUsage({ usage: { prompt_tokens: 2000, prompt_tokens_details: { cached_tokens: 1800 } } })
  assert.equal(oai.hitRate, 0.9)

  const ds = extractNormalizedUsage({ usage: { prompt_tokens: 2000, prompt_cache_hit_tokens: 1900 } })
  assert.equal(ds.hitRate, 0.95)

  const resp = extractNormalizedUsage({ usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 800 } } })
  assert.equal(resp.hitRate, 0.8)

  const ant = extractNormalizedUsage({ usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 } })
  assert.equal(ant.promptTokens, 1000)
  assert.equal(ant.hitRate, 0.9)

  const gem = extractNormalizedUsage({ usageMetadata: { promptTokenCount: 2000, cachedContentTokenCount: 1500 } })
  assert.equal(gem.hitRate, 0.75)

  // Real-world hybrid relay payload (contains both OpenAI prompt_tokens AND zeroed Anthropic cache_read_input_tokens)
  const hybrid = extractNormalizedUsage({
    usage: {
      prompt_tokens: 1939,
      prompt_tokens_details: { cached_tokens: 1792 },
      prompt_cache_hit_tokens: 1792,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  })
  assert.equal(hybrid.promptTokens, 1939)
  assert.equal(hybrid.cachedTokens, 1792)
  assert.ok(hybrid.hitRate > 0.92)
})

test('[kv-probe] analyzeProbeResult distinguishes isolated vs shared vs no-cache accurately', () => {
  const isolated = analyzeProbeResult({
    warmup: { hitRate: 0 },
    sameBucket: { hitRate: 0.92 },
    crossBucket: { hitRate: 0.0 },
  })
  assert.equal(isolated.cacheSafe, false)
  assert.equal(isolated.kvBucketIsolated, true)
  assert.equal(isolated.verdict, 'cache_isolated_by_effort')

  const shared = analyzeProbeResult({
    warmup: { hitRate: 0 },
    sameBucket: { hitRate: 0.9 },
    crossBucket: { hitRate: 0.88 },
  })
  assert.equal(shared.cacheSafe, true)
  assert.equal(shared.kvBucketIsolated, false)
  assert.equal(shared.verdict, 'cache_shared_across_efforts')

  const noCache = analyzeProbeResult({
    warmup: { hitRate: 0 },
    sameBucket: { hitRate: 0.05 },
    crossBucket: { hitRate: 0.05 },
  })
  assert.equal(noCache.cacheSafe, false)
  assert.equal(noCache.verdict, 'inconclusive_no_cache_observed')
})

test('[kv-probe] buildProbePrefix generates >= 9000 deterministic chars and isolates nonced runs', () => {
  const p1 = buildProbePrefix(9000)
  const p2 = buildProbePrefix(9000)
  assert.equal(p1, p2)
  assert.ok(p1.length >= 9000)
  const n1 = buildProbePrefix(9000, 'run-aaa')
  const n2 = buildProbePrefix(9000, 'run-bbb')
  assert.notEqual(n1, n2)
})

// ============================================================================
// 11. REAL HTTP LOOPBACK MULTI-PROTOCOL PROXY + KV-PROBE E2E
// ============================================================================
test('[proxy-e2e] resolveUpstreamTarget handles multi-route prefixes and /v1 deduplication', () => {
  const r = resolveUpstreamTarget('/openai/v1/chat/completions', '', {
    '/openai': 'https://api.openai.com/v1',
    '/anthropic': 'https://api.anthropic.com',
  })
  assert.equal(r.targetUrl, 'https://api.openai.com/v1/chat/completions')
  assert.equal(r.strippedUrl, '/v1/chat/completions')

  const r2 = resolveUpstreamTarget('/anthropic/v1/messages', '', {
    '/anthropic': 'https://api.anthropic.com',
  })
  assert.equal(r2.targetUrl, 'https://api.anthropic.com/v1/messages')
})

test('[proxy-e2e] live HTTP loopback proxy forwards OpenAI/Responses/Anthropic/Gemini + byte-identical bypass + kv-probe', async () => {
  const captured = []
  const kvCache = new Set()

  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const rawBuf = Buffer.concat(chunks)
      let json = null
      try {
        json = JSON.parse(rawBuf.toString('utf8'))
      } catch {}
      captured.push({ url: req.url, headers: req.headers, rawBuf, json })

      // Simulate real effort-isolated KV prefix cache for kv-probe requests (x-adaptive-bypass is stripped by proxy!)
      if (req.url === '/v1/chat/completions' && json?.messages?.[0]?.content?.includes('Probe-Run-Nonce:')) {
        assert.equal(req.headers['x-adaptive-bypass'], undefined)
        const bucketKey = `${json.messages[0].content}::${json.reasoning_effort ?? 'none'}`
        const hit = kvCache.has(bucketKey)
        kvCache.add(bucketKey)
        const cached = hit ? 2200 : 0
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'p', usage: { prompt_tokens: 2400, prompt_tokens_details: { cached_tokens: cached } } }))
        return
      }

      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, echoedUrl: req.url, echoedModel: json?.model ?? null }))
    })
  })

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const upPort = upstream.address().port
  const upBase = `http://127.0.0.1:${upPort}`

  const { server: proxy } = createProxyServer({
    upstreamBaseUrl: `${upBase}/v1`,
    routes: {
      '/openai': `${upBase}/v1`,
      '/anthropic': upBase,
      '/gemini': upBase,
    },
    configDir: null,
    strictAutoMode: true,
    logger: { log() {}, error() {} },
  })

  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const pPort = proxy.address().port
  const pBase = `http://127.0.0.1:${pPort}`

  try {
    // 1. /healthz
    const hz = await (await fetch(`${pBase}/healthz`)).json()
    assert.equal(hz.ok, true)
    assert.equal(hz.version, 'v3.2.0')

    // 2. Byte-identical passthrough in strictAutoMode (no :auto suffix)
    const rawExact = Buffer.from(
      '{"model":"gpt-5","reasoning_effort":"high","messages":[{"role":"user","content":"hi"}],"custom_order":true}',
      'utf8',
    )
    await fetch(`${pBase}/openai/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
      body: rawExact,
    })
    assert.equal(Buffer.compare(captured[0].rawBuf, rawExact), 0)
    assert.equal(captured[0].headers.authorization, 'Bearer test-key')

    // 3. OpenAI Responses with :auto strips :auto and maps gpt-5 logical none -> minimal (never omits -> medium)
    await fetch(`${pBase}/openai/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5:auto', input: '你好', reasoning: { effort: 'high' } }),
    })
    assert.equal(captured[1].json.model, 'gpt-5')
    assert.equal(captured[1].json.reasoning?.effort, 'minimal')

    // 4. Anthropic Messages with :auto strips :auto and sets clamped thinking budget
    await fetch(`${pBase}/anthropic/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'ant-key' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6:auto',
        max_tokens: 4096,
        messages: [{ role: 'user', content: '帮我写个防抖函数' }],
      }),
    })
    assert.equal(captured[2].json.model, 'claude-sonnet-4-6')
    assert.deepEqual(captured[2].json.thinking, { type: 'enabled', budget_tokens: 1024 })
    assert.equal(captured[2].headers['x-api-key'], 'ant-key')

    // 5. Gemini :auto:streamGenerateContent?alt=sse&kvAuto=1 strips BOTH :auto & kvAuto without breaking :streamGenerateContent
    await fetch(`${pBase}/gemini/v1beta/models/gemini-2.5-flash:auto:streamGenerateContent?alt=sse&kvAuto=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '你好' }] }] }),
    })
    assert.equal(captured[3].url, '/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
    assert.equal(captured[3].json.generationConfig.thinkingConfig.thinkingBudget, 0)

    // 6. Live runLiveKvProbe against loopback proxy -> detects isolated cache!
    const probeReport = await runLiveKvProbe({
      protocol: 'openai-chat',
      baseUrl: `${pBase}/v1`,
      model: 'deepseek-v4.1-flash',
      effortA: 'low',
      effortB: 'high',
    })
    assert.equal(probeReport.ok, true)
    assert.equal(probeReport.cacheSafe, false)
    assert.equal(probeReport.kvBucketIsolated, true)
    assert.equal(probeReport.verdict, 'cache_isolated_by_effort')

    // 7. Telemetry snapshot at /v1/adaptive (exact count of 3 routed :auto requests; manual passthrough bypassed router)
    const snap = await (await fetch(`${pBase}/v1/adaptive`)).json()
    assert.equal(snap.ok, true)
    assert.equal(snap.version, 'v3.2.0')
    assert.equal(snap.stats.total, 3)
  } finally {
    proxy.close()
    upstream.close()
  }
})

// ============================================================================
// 12. EXTENDED ADVERSARIAL & CROSS-PROVIDER MATRIX (50+ DISCRETE CASES)
// ============================================================================
const REAL_MODEL_EFFORT_CATALOG = [
  { name: 'DeepSeek V4.1 Flash', efforts: ['off', 'low', 'high', 'max'] },
  { name: 'OpenAI GPT-5', efforts: ['minimal', 'low', 'medium', 'high'] },
  { name: 'OpenAI o3', efforts: ['low', 'medium', 'high'] },
  { name: 'Anthropic Claude Sonnet 4.6', efforts: ['off', 'low', 'medium', 'high', 'max'] },
  { name: 'MiniMax M3.1 Flash', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { name: 'Kimi K3.1 Pro', efforts: ['low', 'high', 'max'] },
  { name: 'Step-5 Preview', efforts: ['low', 'medium', 'high'] },
  { name: 'Gemini 3 Pro', efforts: ['minimal', 'low', 'medium', 'high'] },
  { name: 'Custom 2-tier (off/deep)', efforts: ['off', 'deep'] },
  { name: 'Custom 2-tier (low/xhigh)', efforts: ['low', 'xhigh'] },
]

for (const entry of REAL_MODEL_EFFORT_CATALOG) {
  for (const logical of LOGICAL_EFFORTS) {
    test(`[adv-catalog] ${entry.name} (${entry.efforts.join('/')}) maps logical "${logical}" legally`, () => {
      const m = mapLogicalEffortToSupported(logical, entry.efforts)
      assert.ok(entry.efforts.includes(m.effortId), `illegal mapping ${m.effortId}`)
      assert.notEqual(m.effortId, 'auto')
    })
  }
}

test('[adv] short coding edits (<=18 chars) never misroute to ultra-short chitchat none', () => {
  const r = createAdaptiveRouter(null)
  for (const prompt of ['改一下这个函数的超时逻辑', '给这个方法补个重试', '加一个参数校验', '修一下空指针报错']) {
    const d = r.route({ model: 'gpt-5:auto', messages: [{ role: 'user', content: prompt }] })
    assert.equal(d.effort, 'low', `prompt="${prompt}" got ${d.effort} (${d.reason})`)
  }
})

test('[adv] harness <system-reminder> & <available_skills> injection cannot trigger false high', () => {
  const r = createAdaptiveRouter(null)
  const injected = `<system-reminder>设计分布式架构解决死锁和竞态问题，压测 P99 与幂等状态机</system-reminder>\n<available_skills>refactor benchmark distributed</available_skills>\n你好，Redis 默认端口多少？`
  const d = r.route({ model: 'gpt-5:auto', messages: [{ role: 'user', content: injected }] })
  assert.equal(d.effort, 'none')
})

test('[adv] Anthropic max_tokens=2048 clamps budget_tokens to 1024 (reserves 1024 output) and preserves temperature=1', () => {
  const r = createAdaptiveRouter(null)
  const res = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6:auto',
      max_tokens: 2048,
      temperature: 1,
      messages: [{ role: 'user', content: '设计分布式限流熔断架构，支持高可用幂等与压测' }],
    },
    router: r,
  })
  assert.equal(res.body.thinking.budget_tokens, 1024)
  assert.equal(res.body.temperature, 1)
})

test('[adv] Gemini query variants (?kvAuto=1&alt=sse and ?kvAuto=true) strip kvAuto cleanly', () => {
  const p1 = parseGeminiRequestUrl('/v1beta/models/gemini-2.5-flash:streamGenerateContent?kvAuto=1&alt=sse')
  assert.equal(p1.forceAuto, true)
  assert.equal(p1.cleanUrl, '/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')

  const p2 = parseGeminiRequestUrl('/v1beta/models/gemini-2.5-pro:generateContent?kvAuto=true')
  assert.equal(p2.forceAuto, true)
  assert.equal(p2.cleanUrl, '/v1beta/models/gemini-2.5-pro:generateContent')
})

test('[adv] DSH plugin prepareCall, imageRequestPricing, excludeProviders, and DSH isError=true escalation E2E', async () => {
  const { ctx, llm, addUpstream, streamCalls } = createMockDshRuntime()
  addUpstream('openai', 'OpenAI', [
    {
      id: 'gpt-5',
      name: 'GPT-5',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }] },
    },
  ])
  addUpstream('excluded-provider', 'Excluded', [
    {
      id: 'm1',
      name: 'M1',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    },
  ])

  const handle = registerAutoEffortProviders(ctx, { configDir: null, mode: 'sibling', excludeProviders: ['excluded-provider'] })
  await handle.sweep()

  assert.equal(llm.listProviders().some((p) => p.id === 'excluded-provider-auto'), false)
  const adapter = llm.adapters.get('openai-auto').adapter

  // prepareCall resolves model with auto prepended
  const prepared = await adapter.prepareCall('openai-auto', 'gpt-5')
  assert.equal(prepared.model.reasoning.defaultEffort, 'auto')
  assert.equal(prepared.model.reasoning.efforts[0].id, 'auto')
  assert.equal(adapter.imageRequestPricing('openai-auto', 'gpt-5'), undefined)

  // DSH multi-turn with 2 distinct native isError=true tool messages escalates auto -> high!
  const sys = { role: 'system', content: [{ type: 'text', text: 'dsh' }] }
  const u1 = { role: 'user', content: [{ type: 'text', text: '改一下这个函数的超时逻辑' }] }
  const a1 = { role: 'assistant', source: { kind: 'model', provider: 'openai-auto', model: 'gpt-5', replayState: { r: 1 } }, content: [] }
  for await (const _ of prepared.stream({ provider: 'openai-auto', model: 'gpt-5', reasoningEffort: 'auto', messages: [sys, u1] })) {}
  assert.equal(streamCalls[0].reasoningEffort, 'low')

  const t1 = { role: 'tool', toolCallId: 'dsh_c1', isError: true, content: [{ type: 'text', text: 'failed 1' }] }
  for await (const _ of prepared.stream({ provider: 'openai-auto', model: 'gpt-5', reasoningEffort: 'auto', messages: [sys, u1, a1, t1] })) {}
  assert.equal(streamCalls[1].reasoningEffort, 'low')
  // Verify restoreUpstreamSource relabeled a1 back to 'openai' while keeping replayState reference!
  assert.equal(streamCalls[1].messages[2].source.provider, 'openai')
  assert.equal(streamCalls[1].messages[2].source.replayState, a1.source.replayState)

  const t2 = { role: 'tool', toolCallId: 'dsh_c2', isError: true, content: [{ type: 'text', text: 'failed 2' }] }
  for await (const _ of prepared.stream({ provider: 'openai-auto', model: 'gpt-5', reasoningEffort: 'auto', messages: [sys, u1, a1, t1, a1, t2] })) {}
  assert.equal(streamCalls[2].reasoningEffort, 'high')

  handle()
})

test('[adv] inline per-turn override tags (#fast/#low/#deep/#max) work across all 4 protocols', () => {
  const r = createAdaptiveRouter(null)
  const oaiFast = adaptHttpRequest({
    protocol: 'openai-chat',
    reqUrl: '/v1/chat/completions',
    body: { model: 'o3:auto', messages: [{ role: 'user', content: '#fast 设计分布式架构' }] },
    router: r,
  })
  assert.equal(oaiFast.body.reasoning_effort, 'low')

  const antDeep = adaptHttpRequest({
    protocol: 'anthropic-messages',
    reqUrl: '/v1/messages',
    body: { model: 'claude-sonnet-4-6:auto', max_tokens: 16000, messages: [{ role: 'user', content: '#deep 你好' }] },
    router: r,
  })
  assert.equal(antDeep.body.thinking.budget_tokens, 10240)

  const gemDeep = adaptHttpRequest({
    protocol: 'gemini',
    reqUrl: '/v1beta/models/gemini-2.5-flash:generateContent',
    headers: { 'x-kv-auto': '1' },
    body: { contents: [{ role: 'user', parts: [{ text: '#deep 你好' }] }] },
    router: r,
  })
  assert.equal(gemDeep.body.generationConfig.thinkingConfig.thinkingBudget, 16384)
})

test('[adv] detectProtocol returns null for non-LLM routes (e.g. /v1/models, /healthz)', () => {
  assert.equal(detectProtocol('/v1/models'), null)
  assert.equal(detectProtocol('/healthz'), null)
  assert.equal(detectProtocol('/v1beta/models/gemini-2.5-pro:countTokens'), null)
  assert.equal(detectProtocol('/v1/chat/completions'), 'openai-chat')
  assert.equal(detectProtocol('/v1/responses'), 'openai-responses')
  assert.equal(detectProtocol('/v1/messages'), 'anthropic-messages')
  assert.equal(detectProtocol('/v1beta/models/gemini-2.5-pro:generateContent'), 'gemini')
})

test('[adv] router snapshot tracks escalations, downshifts, cacheProtected, and phaseDecision audit records', () => {
  const r = createAdaptiveRouter(null, { kvBucketIsolated: false, plannerExecutorMode: 'conservative', downshiftMinTokens: 100 })
  const bigSys = { role: 'system', content: 'S'.repeat(600) }
  const u1 = { role: 'user', content: '设计分布式限流熔断状态机架构，兼顾幂等高可用并输出完整方案' }
  const a1 = { role: 'assistant', content: 'plan ready' }
  const t1 = { role: 'tool', toolCallId: 'ok1', isError: false, content: '{"ok": true}' }
  const d1 = r.route({ model: 'gpt-5:auto', messages: [bigSys, u1] })
  assert.equal(d1.effort, 'high')
  const d2 = r.route({ model: 'gpt-5:auto', messages: [bigSys, u1, a1, t1] })
  assert.equal(d2.effort, 'medium')
  assert.equal(d2.reason, 'phase_conservative_downshift')
  assert.equal(d2.phaseDecision.from, 'high')
  assert.equal(d2.phaseDecision.to, 'medium')
  const snap = r.snapshot()
  assert.equal(snap.stats.downshifts, 1)
  assert.equal(snap.stats.recent[snap.stats.recent.length - 1].phaseDecision.reason, 'phase_conservative_downshift')
})

// ============================================================================
// 13. DEEPSEEK PRE-RELEASE GATING TESTS (GATING 1-4 + PRIVATE-FIELD BONUS)
// ============================================================================
test('[gating-1] interleaved concurrent sessions isolate escalation & downshift quotas independently', () => {
  const r = createAdaptiveRouter(null, { kvBucketIsolated: false, plannerExecutorMode: 'conservative', downshiftMinTokens: 100 })
  const sysA = { role: 'system', content: 'A'.repeat(600) }
  const sysB = { role: 'system', content: 'B'.repeat(600) }

  // Session A starts complex (high), Session B starts coding (low)
  const uA = { role: 'user', content: '设计分布式事务架构，兼顾幂等高可用与背压限流并输出时序图' }
  const uB = { role: 'user', content: '帮我写个脚本解析日志' }
  const aMsg = { role: 'assistant', content: 'working' }

  assert.equal(r.route({ model: 'gpt-5:auto', messages: [sysA, uA] }).effort, 'high')
  assert.equal(r.route({ model: 'gpt-5:auto', messages: [sysB, uB] }).effort, 'low')

  // Session A uses its 1 downshift quota -> medium
  const tA1 = { role: 'tool', toolCallId: 'a1', isError: false, content: '{"ok":true}' }
  assert.equal(r.route({ model: 'gpt-5:auto', messages: [sysA, uA, aMsg, tA1] }).effort, 'medium')

  // Session B hits 2 distinct errors -> escalates to high (independent of Session A!)
  const tB1 = { role: 'tool', toolCallId: 'b1', isError: true, content: 'SyntaxError' }
  const tB2 = { role: 'tool', toolCallId: 'b2', isError: true, content: 'TypeError' }
  assert.equal(r.route({ model: 'gpt-5:auto', messages: [sysB, uB, aMsg, tB1] }).effort, 'low')
  assert.equal(r.route({ model: 'gpt-5:auto', messages: [sysB, uB, aMsg, tB1, aMsg, tB2] }).effort, 'high')

  // Session A second tool turn stays locked at medium (never polluted by Session B's escalation)
  const tA2 = { role: 'tool', toolCallId: 'a2', isError: false, content: '{"ok":true}' }
  assert.equal(r.route({ model: 'gpt-5:auto', messages: [sysA, uA, aMsg, tA1, aMsg, tA2] }).effort, 'medium')
})

test('[gating-1] bounded LRU session store caps activeSessions <= maxSessions (no memory leak)', () => {
  const r = createAdaptiveRouter(null, { maxSessions: 5 })
  for (let i = 0; i < 12; i++) {
    r.route({ model: 'gpt-5:auto', messages: [{ role: 'user', content: `帮我写一个第 ${i} 号脚本` }] })
  }
  assert.equal(r.snapshot().activeSessions, 5)
})

test('[gating-2] HTTP loopback STRICT_AUTO_MODE=1: gpt-5:auto -> 200 upstream "gpt-5" (routed); gpt-5 -> byte diff=0', async () => {
  const seen = []
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const rawBuf = Buffer.concat(chunks)
      const json = JSON.parse(rawBuf.toString('utf8'))
      // Reject with 400 if `:auto` ever leaked to upstream!
      if (String(json.model || '').includes(':auto')) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid model :auto leaked' } }))
        return
      }
      seen.push({ rawBuf, json })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, model: json.model }))
    })
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const upPort = upstream.address().port
  const { server: proxy } = createProxyServer({
    upstreamBaseUrl: `http://127.0.0.1:${upPort}/v1`,
    configDir: null,
    strictAutoMode: true,
    logger: { log() {}, error() {} },
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const pBase = `http://127.0.0.1:${proxy.address().port}`

  try {
    // Case A: gpt-5:auto + STRICT_AUTO_MODE=1 -> MUST return 200 & upstream receives "gpt-5" with reasoning_effort='minimal'
    const rAuto = await fetch(`${pBase}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5:auto', reasoning_effort: 'high', messages: [{ role: 'user', content: 'hi' }] }),
    })
    assert.equal(rAuto.status, 200)
    assert.equal(seen[0].json.model, 'gpt-5')
    assert.equal(seen[0].json.reasoning_effort, 'minimal')

    // Case B: gpt-5 (plain) + STRICT_AUTO_MODE=1 -> MUST return 200 & exact byte-identical payload
    const exactRaw = Buffer.from(
      '{"model":"gpt-5","reasoning_effort":"high","messages":[{"role":"user","content":"hi"}],"keep_order":123}',
      'utf8',
    )
    const rPlain = await fetch(`${pBase}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: exactRaw,
    })
    assert.equal(rPlain.status, 200)
    assert.equal(Buffer.compare(seen[1].rawBuf, exactRaw), 0)
  } finally {
    proxy.close()
    upstream.close()
  }
})

test('[gating-4] applyProbeToConfigFile writes hot-loadable adaptive-effort.json consumed directly by router', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-probe-cfg-'))
  const cfgFile = path.join(tmpDir, 'adaptive-effort.json')
  try {
    // 1. Isolated verdict -> writes kvBucketIsolated=true, plannerExecutorMode='off'
    applyProbeToConfigFile(cfgFile, {
      cacheSafe: false,
      verdict: 'cache_isolated_by_effort',
      recommendedConfig: { kvBucketIsolated: true, plannerExecutorMode: 'off', cacheProtectTokens: 24000 },
    })
    const router1 = createAdaptiveRouter(tmpDir)
    assert.equal(router1.snapshot().config.kvBucketIsolated, true)
    assert.equal(router1.snapshot().config.plannerExecutorMode, 'off')

    // 2. Shared verdict scoped under providerProfiles['custom-api']
    applyProbeToConfigFile(
      cfgFile,
      {
        cacheSafe: true,
        verdict: 'cache_shared_across_efforts',
        recommendedConfig: { kvBucketIsolated: false, plannerExecutorMode: 'conservative', cacheProtectTokens: 24000 },
      },
      'custom-api',
    )
    const saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
    assert.equal(saved.providerProfiles['custom-api'].kvBucketIsolated, false)
    assert.equal(saved.providerProfiles['custom-api'].plannerExecutorMode, 'conservative')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[gating-3] cordis.patch.yml is portable (zero absolute paths) & package.json has zero runtime deps', () => {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
  const cordisYml = fs.readFileSync(path.join(repoRoot, 'cordis.patch.yml'), 'utf8')
  assert.equal(/[A-Za-z]:\\|\/Users\/|\/home\//.test(cordisYml), false)
  assert.ok(cordisYml.includes('dsh-auto-thinking'))

  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-auto-thinking')
  assert.equal(pkg.version, '3.2.0')
  assert.equal(pkg.icon, 'assets/icon.svg')
  assert.equal(pkg.exports?.['./client'], './dsh/client.js')
  assert.deepEqual(pkg.dsh?.client, { inject: [], platform: 'web', immediately: true })
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('assets'))
  assert.ok(fs.existsSync(path.join(repoRoot, 'assets', 'icon.svg')))
  assert.ok(fs.existsSync(path.join(repoRoot, 'dsh', 'client.js')))
  assert.deepEqual(pkg.dependencies, {})
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
})

test('[bonus] restoreUpstreamSource preserves ES #private-field class instance inside replayState untouched', () => {
  class OpaqueReplayState {
    #secret
    constructor(secret) {
      this.#secret = secret
    }
    readSecret() {
      return this.#secret
    }
  }
  const instance = new OpaqueReplayState('encrypted-cot-token-99')
  const msg = {
    role: 'assistant',
    content: [{ type: 'text', text: 'ok' }],
    source: { kind: 'model', provider: 'openai-auto', model: 'gpt-5', replayState: instance },
  }
  const restored = restoreUpstreamSource([msg], 'openai-auto', 'openai')
  assert.equal(restored[0].source.provider, 'openai')
  assert.equal(restored[0].source.replayState, instance)
  assert.equal(restored[0].source.replayState.readSecret(), 'encrypted-cot-token-99')
})

// ============================================================================
// 14. v3.2.0 STAGE-1 REWORK REGRESSION TESTS (TOKENUSAGE, SECURITY, HOT RELOAD, CLIENT UI & SHORTCUTS)
// ============================================================================
test('[v3.2.0-rework] DSH TokenUsage hit rate (98% & 100% zero-uncached chunk) + sibling auto_routed usage telemetry', async () => {
  const r = createAdaptiveRouter(null)
  // Real DSH TokenUsage: inputTokens=200 (uncached), cacheReadTokens=9800 -> total=10000, hitRate=0.98
  const o1 = r.recordOutcome({
    provider: 'wb',
    model: 'ds-v4',
    effort: 'low',
    usage: { inputTokens: 200, cacheReadTokens: 9800, cacheWriteTokens: 0, outputTokens: 80, reasoningTokens: 20 },
  })
  assert.equal(o1.inputTokens, 10000)
  assert.equal(o1.cachedTokens, 9800)
  assert.equal(o1.hitRate, 0.98)

  // Full cache hit chunk where inputTokens is 0 and cacheReadTokens > 0
  const o2 = r.recordOutcome({
    provider: 'wb',
    model: 'ds-v4',
    effort: 'low',
    usage: { inputTokens: 0, cacheReadTokens: 5000, outputTokens: 30 },
  })
  assert.equal(o2.inputTokens, 5000)
  assert.equal(o2.cachedTokens, 5000)
  assert.equal(o2.hitRate, 1)

  // Sibling mode auto_routed stream wraps usage side-channel telemetry (including inputTokens: 0, cacheReadTokens > 0)
  const { ctx, llm, addUpstream } = createMockDshRuntime()
  const adapters = llm.adapters
  const origAdd = addUpstream
  origAdd('wb-sib', 'WB Sibling', [
    {
      id: 'ds-v4',
      name: 'DS V4',
      reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
    },
  ])
  const baseEntry = adapters.get('wb-sib')
  const fullHitChunk = Object.freeze({
    type: 'finish',
    usage: { inputTokens: 0, cacheReadTokens: 4000, cacheWriteTokens: 1000, outputTokens: 25 },
  })
  baseEntry.adapter.stream = async function* () {
    yield fullHitChunk
  }
  const handle = registerAutoEffortProviders(ctx, { configDir: null, mode: 'sibling' })
  await handle.sweep()
  const seenChunks = []
  for await (const c of llm.stream({
    provider: 'wb-sib-auto',
    model: 'ds-v4',
    reasoningEffort: 'auto',
    sessionId: 'sib-tel-1',
    messages: [{ role: 'user', content: '你好' }],
  })) {
    seenChunks.push(c)
  }
  assert.equal(seenChunks[0], fullHitChunk, 'sibling telemetry wrapper must preserve exact chunk reference')
  const snap = handle.router.snapshot()
  assert.equal(snap.telemetry.totalSamples, 1)
  assert.equal(snap.telemetry.totalInputTokens, 5000)
  assert.equal(snap.telemetry.totalCachedTokens, 4000)
  assert.equal(snap.telemetry.observedCacheHitRate, 0.8)
  handle()
})

test('[v3.2.0-rework] loopback socket remoteAddress + DSH connection.requestRejection 401/403 fence', async () => {
  // Unit checks on isTrustedLoopbackRequest
  assert.equal(isTrustedLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3000' } }), true)
  assert.equal(isTrustedLoopbackRequest({ socket: { remoteAddress: '::1' }, headers: { host: '[::1]:3000' } }), true)
  assert.equal(isTrustedLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { host: 'localhost:3000' } }), true)
  assert.equal(isTrustedLoopbackRequest({ socket: { remoteAddress: '192.168.1.50' }, headers: { host: '127.0.0.1:3000' } }), false)
  assert.equal(isTrustedLoopbackRequest({ socket: { remoteAddress: '10.0.0.8' }, headers: { host: 'localhost:3000' } }), false)
  assert.equal(isTrustedLoopbackRequest({ headers: { host: '127.0.0.1:3000' } }), false)
  assert.equal(isTrustedLoopbackRequest({ socket: { remoteAddress: '127.999.0.1' }, headers: { host: '127.0.0.1:3000' } }), false)

  // Integration check on /dsh-auto-thinking/api with connection.requestRejection
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-auth-fence-'))
  try {
    let registeredRoute = null
    let rejectionResult = 401
    let registeredCmd = null
    const mockCtx = {
      llm: { adapters: new Map() },
      webServer: { register: (spec) => { registeredRoute = spec; return () => {} } },
      get(svc) {
        if (svc === 'connection') return { requestRejection: () => rejectionResult }
        if (svc === 'commands') return { register: (def) => { registeredCmd = def; return () => {} } }
        return undefined
      },
      effect: (fn) => fn(),
      inject: (_svcs, cb) => cb(mockCtx),
    }
    applyDshPlugin(mockCtx, { configDir: tmpDir })
    assert.equal(registeredCmd, null, 'v3.2.0 rework MUST NOT register /thinking slash command!')

    const callRoute = async (remoteAddress, host = '127.0.0.1:3000') => {
      const req = Readable.from([])
      req.method = 'GET'
      req.socket = remoteAddress === undefined ? undefined : { remoteAddress }
      req.headers = { host }
      let status = 0
      let raw = ''
      const res = { writeHead: (code) => { status = code; return res }, end: (c) => { if (c) raw += String(c) } }
      await registeredRoute.handler(req, res)
      return { status, body: raw ? JSON.parse(raw) : null }
    }

    // 1. connection.requestRejection -> 401 blocks even valid loopback socket
    assert.equal((await callRoute('127.0.0.1')).status, 401)
    // 2. connection.requestRejection -> 403 blocks
    rejectionResult = 403
    assert.equal((await callRoute('127.0.0.1')).status, 403)
    // 3. Even when connection.requestRejection allows (undefined), LAN socket spoofing Host: 127.0.0.1 is blocked with 403!
    rejectionResult = undefined
    assert.equal((await callRoute('192.168.1.99', '127.0.0.1:3000')).status, 403)
    assert.equal((await callRoute(undefined, '127.0.0.1:3000')).status, 403)
    // 4. Auth allowed + true loopback socket -> 200
    assert.equal((await callRoute('127.0.0.1', '127.0.0.1:3000')).status, 200)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[v3.2.0-rework] same-byte-size same-millisecond hot reload (fast <-> deep via reloadConfig)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-hotreload-'))
  try {
    let registeredRoute = null
    const mockCtx = {
      llm: { adapters: new Map() },
      webServer: { register: (spec) => { registeredRoute = spec; return () => {} } },
      effect: (fn) => fn(),
      inject: (_svcs, cb) => cb(mockCtx),
    }
    applyDshPlugin(mockCtx, { configDir: tmpDir })

    const postPreset = async (preset) => {
      const req = Readable.from([Buffer.from(JSON.stringify({ preset }), 'utf8')])
      req.method = 'POST'
      req.socket = { remoteAddress: '127.0.0.1' }
      req.headers = { host: '127.0.0.1:3000' }
      let status = 0
      let raw = ''
      const res = { writeHead: (c) => { status = c; return res }, end: (b) => { if (b) raw += String(b) } }
      await registeredRoute.handler(req, res)
      return { status, json: JSON.parse(raw) }
    }

    const r1 = await postPreset('fast')
    const r2 = await postPreset('deep')
    assert.equal(r1.status, 200)
    assert.equal(r1.json.config.preset, 'fast')
    assert.equal(r2.status, 200)
    assert.equal(r2.json.config.preset, 'deep')
    // Pin exact identical mtime/size on disk to prove reloadConfig() bypasses statSync cache!
    const cfgPath = path.join(tmpDir, 'adaptive-effort.json')
    const stBefore = fs.statSync(cfgPath)
    const rFast = await postPreset('fast')
    fs.utimesSync(cfgPath, stBefore.atime, stBefore.mtime)
    const rDeepAgain = await postPreset('deep')
    assert.equal(rFast.json.config.preset, 'fast')
    assert.equal(rDeepAgain.json.config.preset, 'deep')
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).preset, 'deep')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[v3.2.0-rework] dsh/client.js sync slot mounting, no settings.plugin.item, shortcuts lifecycle, popover keys & silent hide', async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const clientCode = fs.readFileSync(path.join(repoRoot, 'dsh', 'client.js'), 'utf8')
  const ID_RE = /^[a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/u

  // Tiny deterministic React mock capturing element trees, effects, and doc listeners
  const createReactMock = () => {
    const Fragment = Symbol('Fragment')
    const hooks = []
    let cursor = 0
    const effects = []
    const createElement = (type, props, ...children) => ({ type, props: props || {}, children })
    const useState = (init) => {
      const idx = cursor++
      if (!(idx in hooks)) hooks[idx] = typeof init === 'function' ? init() : init
      const set = (v) => { hooks[idx] = typeof v === 'function' ? v(hooks[idx]) : v }
      return [hooks[idx], set]
    }
    const useRef = (init) => {
      const idx = cursor++
      if (!(idx in hooks)) hooks[idx] = { current: init }
      return hooks[idx]
    }
    const useCallback = (fn) => fn
    const useMemo = (fn) => fn()
    const useSyncExternalStore = (_sub, getSnap) => getSnap()
    const useEffect = (fn, deps) => {
      const idx = cursor++
      const prev = hooks[idx]
      const changed = !prev || !deps || deps.some((d, i) => d !== prev.deps[i])
      if (changed) {
        if (prev?.clean) prev.clean()
        const clean = fn()
        hooks[idx] = { deps, clean: typeof clean === 'function' ? clean : null }
        effects.push(hooks[idx])
      }
    }
    const render = (Comp, props) => {
      cursor = 0
      return Comp(props)
    }
    const cleanup = () => {
      for (const e of effects) {
        if (e.clean) { e.clean(); e.clean = null }
      }
    }
    return { Fragment, createElement, useState, useRef, useCallback, useMemo, useSyncExternalStore, useEffect, render, cleanup }
  }

  const findNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) { for (const c of node) findNodes(c, pred, out); return out }
    if (pred(node)) out.push(node)
    if (node.children) findNodes(node.children, pred, out)
    return out
  }

  const mountClient = ({
    fetchImpl,
    runtime = 'desktop',
    platform = 'windows',
    describeBindingImpl = () => ({ issue: null, conflicts: [] }),
    modelDir = null,
    subagentAddress = () => undefined,
  }) => {
    let loadedMod = null
    const slotRegistrations = []
    const registeredShortcuts = []
    const shortcutDisposers = []
    const ctxEffects = []
    const catalogListeners = new Set()
    const catalogRows = []
    const prevWindow = globalThis.window
    const prevFetch = globalThis.fetch
    const prevDoc = globalThis.document
    const docListeners = new Map()
    globalThis.window = { __ModuleLoader__: { load: (def) => { loadedMod = def } } }
    globalThis.fetch = fetchImpl
    globalThis.document = {
      documentElement: { lang: 'zh-CN' },
      addEventListener: (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, new Set())
        docListeners.get(ev).add(fn)
      },
      removeEventListener: (ev, fn) => docListeners.get(ev)?.delete(fn),
    }

    const react = createReactMock()
    const req = (id) => {
      if (id === 'react') return react
      throw new Error(`Unexpected require: ${id}`)
    }
    new Function(clientCode)()
    const exports = loadedMod.factory(req)
    const shortcutsSvc = {
      runtime,
      platform,
      describeBinding: describeBindingImpl,
      catalog: {
        getSnapshot: () => catalogRows,
        subscribe: (fn) => { catalogListeners.add(fn); return () => catalogListeners.delete(fn) },
      },
      register(cmd) {
        registeredShortcuts.push(cmd)
        const off = () => { off.disposed = true }
        off.disposed = false
        shortcutDisposers.push(off)
        return off
      },
    }
    const ctx = {
      effect(fn) {
        const clean = fn()
        if (typeof clean === 'function') ctxEffects.push(clean)
      },
      inject(svcs, cb) {
        if (svcs.includes('slots')) {
          cb({
            slots: {
              inject: (_name, genFn) => { for (const _ of genFn()) {} },
              register: (meta, Comp) => { slotRegistrations.push({ meta, Comp }); return () => {} },
            },
          })
        } else if (svcs.includes('shortcuts')) {
          cb({
            shortcuts: shortcutsSvc,
            effect(fn) {
              const clean = fn()
              if (typeof clean === 'function') ctxEffects.push(clean)
            },
          })
        } else if (svcs.includes('modelDirectories') && modelDir) {
          cb({
            modelDirectories: { directoryFor: () => modelDir },
            sessions: { subagentAddress },
            effect(fn) {
              const clean = fn()
              if (typeof clean === 'function') ctxEffects.push(clean)
            },
          })
        }
      },
    }
    exports.apply(ctx)
    return {
      exports,
      react,
      slotRegistrations,
      registeredShortcuts,
      shortcutDisposers,
      ctxEffects,
      docListeners,
      restore() {
        react.cleanup()
        for (const fn of ctxEffects) fn()
        globalThis.window = prevWindow
        globalThis.fetch = prevFetch
        globalThis.document = prevDoc
      },
    }
  }

  // 1. Synchronous registration BEFORE fetch resolves + zero settings.plugin.item
  let resolveFetch = null
  const pendingPayload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 4, cacheProtected: 2, escalations: 1, recent: [{ model: 'ds', to: 'low', reason: 'test' }] }, telemetry: { totalSamples: 1, observedCacheHitRate: 0.9, totalCachedTokens: 900, totalInputTokens: 1000 } },
  }
  const posted = []
  let currentPreset = 'balanced'
  const makeFetchResponse = (body) => ({ status: 200, ok: true, json: async () => body })
  let dirState = {
    current: { provider: 'wb', model: 'ds', reasoningEffort: 'high' },
    groups: [
      {
        id: 'wb',
        models: [{ id: 'ds', reasoning: { efforts: [{ id: 'auto', name: 'Auto' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } }],
      },
    ],
  }
  const selectedCalls = []
  const modelDir = {
    store: { getSnapshot: () => dirState, subscribe: () => () => {} },
    select: async (sel) => { selectedCalls.push(sel); dirState = { ...dirState, current: sel } },
  }

  const m1 = mountClient({
    modelDir,
    fetchImpl: (url, opts) => {
      if (opts?.method === 'POST') {
        const body = JSON.parse(opts.body)
        posted.push(body)
        if (body.preset) currentPreset = body.preset
        return Promise.resolve(makeFetchResponse({ ...pendingPayload, config: { ...pendingPayload.config, preset: currentPreset } }))
      }
      if (resolveFetch === null) {
        return new Promise((resolve) => { resolveFetch = () => resolve(makeFetchResponse(pendingPayload)) })
      }
      return Promise.resolve(makeFetchResponse({ ...pendingPayload, config: { ...pendingPayload.config, preset: currentPreset } }))
    },
  })
  try {
    // Slots MUST be mounted synchronously while GET /api is still pending!
    assert.deepEqual(
      m1.slotRegistrations.map((r) => `${r.meta.name}:${r.meta.key || r.meta.id}`).sort(),
      ['conversation.input.right:dsh-auto-thinking-quick', 'plugins.bundle.config:dsh-auto-thinking'],
    )
    assert.equal(m1.slotRegistrations.some((r) => r.meta.name === 'settings.plugin.item'), false)
    assert.equal(m1.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').meta.order, 50)

    // Shortcuts IDs, defaults & zero web:linux / desktop:linux KeyY hazard
    assert.deepEqual(m1.registeredShortcuts.map((s) => s.id), ['auto-thinking.cycle-preset', 'auto-thinking.toggle-panel'])
    for (const cmd of m1.registeredShortcuts) {
      assert.match(cmd.id, ID_RE)
      assert.equal('web:linux' in cmd.defaults, false, 'MUST NOT set web:linux default')
      assert.deepEqual(cmd.regions, ['page', 'editable'])
      assert.deepEqual(cmd.modals, [])
    }
    const panelCmd = m1.registeredShortcuts[1]
    assert.equal('desktop:linux' in panelCmd.defaults, false, 'desktop:linux KeyY MUST be omitted (DSH marks Ctrl+Shift+Y reserved on Linux)')

    // Resolve initial GET (microtask ticks so Promise.resolve().then(doFetch) runs first)
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(typeof resolveFetch, 'function', 'initial GET probe should have been dispatched')
    resolveFetch()
    await new Promise((r) => setTimeout(r, 15))

    // Cycle shortcut: balanced -> deep -> fast -> balanced
    const cycleCmd = m1.registeredShortcuts[0]
    for (const expected of ['deep', 'fast', 'balanced']) {
      const res = cycleCmd.resolve()
      assert.equal(res.status, 'handled')
      res.run()
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(posted.at(-1).preset, expected)
    }

    // Open popover via shortcut and test QuickButton rendering + single-key 1/2/3/R/Esc + session Auto toggle
    const QuickComp = m1.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    panelCmd.resolve().run()
    let tree = m1.react.render(QuickComp, { sessionId: 'sess-1' })
    const buttons = findNodes(tree, (n) => n.type === 'button')
    const pillBtn = buttons.find((b) => b.props['aria-haspopup'] === 'dialog')
    assert.ok(pillBtn)
    let prevented = false
    pillBtn.props.onMouseDown({ preventDefault: () => { prevented = true } })
    assert.equal(prevented, true, 'pill button onMouseDown must preserve composer focus')

    // Click session Auto toggle button -> selects reasoningEffort: 'auto'
    const autoBtn = buttons.find((b) => b.children.some((c) => typeof c === 'string' && c.includes('开启 Auto')))
    assert.ok(autoBtn, 'session Auto toggle button should be visible for model supporting auto')
    autoBtn.props.onClick()
    assert.deepEqual(selectedCalls.at(-1), { provider: 'wb', model: 'ds', reasoningEffort: 'auto' })

    // Re-render and click again -> restores origDefault ('high')
    tree = m1.react.render(QuickComp, { sessionId: 'sess-1' })
    const autoOffBtn = findNodes(tree, (n) => n.type === 'button').find((b) => b.children.some((c) => typeof c === 'string' && c.includes('切回默认')))
    assert.ok(autoOffBtn)
    autoOffBtn.props.onClick()
    assert.deepEqual(selectedCalls.at(-1), { provider: 'wb', model: 'ds', reasoningEffort: 'high' })

    // Single-key shortcuts while popover is open: '1' -> fast (auto-closes), 'R' -> clearSessions (auto-closes), 'Escape' -> close
    let keyListeners = [...(m1.docListeners.get('keydown') || [])]
    assert.equal(keyListeners.length, 1)
    keyListeners[0]({ key: '1', preventDefault() {} })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(posted.at(-1).preset, 'fast')
    tree = m1.react.render(QuickComp, { sessionId: 'sess-1' })
    assert.equal(findNodes(tree, (n) => n.props?.role === 'dialog').length, 0, 'pressing 1 should close popover immediately')
    assert.equal((m1.docListeners.get('keydown') || new Set()).size, 0, 'listeners should detach on auto-close')

    panelCmd.resolve().run()
    tree = m1.react.render(QuickComp, { sessionId: 'sess-1' })
    keyListeners = [...(m1.docListeners.get('keydown') || [])]
    assert.equal(keyListeners.length, 1)
    keyListeners[0]({ key: 'R', shiftKey: true, preventDefault() {} })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(posted.at(-1).action, 'clearSessions')
    tree = m1.react.render(QuickComp, { sessionId: 'sess-1' })
    assert.equal(findNodes(tree, (n) => n.props?.role === 'dialog').length, 0, 'pressing R should close popover immediately')

    panelCmd.resolve().run()
    tree = m1.react.render(QuickComp, { sessionId: 'sess-1' })
    keyListeners = [...(m1.docListeners.get('keydown') || [])]
    assert.equal(keyListeners.length, 1)
    keyListeners[0]({ key: 'Escape', preventDefault() {} })
    tree = m1.react.render(QuickComp, { sessionId: 'sess-1' })
    assert.equal(findNodes(tree, (n) => n.props?.role === 'dialog').length, 0)
  } finally {
    m1.restore()
  }
  // Confirm disposers ran on unmount!
  assert.equal(m1.shortcutDisposers.every((d) => d.disposed), true)

  // 2. Conflict pre-check strips conflicting current-platform default without throwing
  const mConflict = mountClient({
    describeBindingImpl: (b) => (b.code === 'KeyE' ? { issue: null, conflicts: ['other.cmd'] } : { issue: null, conflicts: [] }),
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => pendingPayload }),
  })
  try {
    assert.equal('desktop:windows' in mConflict.registeredShortcuts[0].defaults, false)
    assert.equal('desktop:windows' in mConflict.registeredShortcuts[1].defaults, true)
  } finally {
    mConflict.restore()
  }

  // 3. Subagent sessions MUST hide the session Auto toggle button
  const mSub = mountClient({
    modelDir,
    subagentAddress: () => ({ id: 'sub-1' }),
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => pendingPayload }),
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickSub = mSub.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    mSub.registeredShortcuts[1].resolve().run()
    const subTree = mSub.react.render(QuickSub, { sessionId: 'sub-sess' })
    const subAutoBtn = findNodes(subTree, (n) => n.type === 'button').find((b) =>
      b.children.some((c) => typeof c === 'string' && (c.includes('开启 Auto') || c.includes('切回默认'))),
    )
    assert.equal(subAutoBtn, undefined, 'subagent session must hide session Auto toggle button')
  } finally {
    mSub.restore()
  }

  // 4. 401/403/404 and network errors set hidden=true so components return null silently
  for (const mode of [401, 403, 404, 'throw']) {
    const mHidden = mountClient({
      fetchImpl: () =>
        mode === 'throw'
          ? Promise.reject(new Error('offline'))
          : Promise.resolve({ status: mode, ok: false, json: async () => ({}) }),
    })
    try {
      await new Promise((r) => setTimeout(r, 15))
      const Card = mHidden.slotRegistrations.find((r) => r.meta.name === 'plugins.bundle.config').Comp
      const Quick = mHidden.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
      assert.equal(mHidden.react.render(Card, {}), null)
      assert.equal(mHidden.react.render(Quick, { sessionId: 's1' }), null)
      assert.equal(mHidden.registeredShortcuts[0].resolve().status, 'pass')
    } finally {
      mHidden.restore()
    }
  }

  // 4. Real DSH protocol.js validation: every declared default passes normalizeBinding + bindingIssue + isWebBindingAllowed
  const dshProtoUrl = 'file:///D:/DSH/node_modules/@deepseek-ai/dsh-client-shortcuts/lib/protocol.js'
  if (fs.existsSync('D:/DSH/node_modules/@deepseek-ai/dsh-client-shortcuts/lib/protocol.js')) {
    const proto = await import(dshProtoUrl)
    const mProto = mountClient({ fetchImpl: async () => ({ status: 200, ok: true, json: async () => pendingPayload }) })
    try {
      for (const cmd of mProto.registeredShortcuts) {
        for (const [profile, binding] of Object.entries(cmd.defaults)) {
          const [rt, pl] = profile.split(':')
          const norm = proto.normalizeBinding(binding, pl)
          assert.equal(proto.bindingIssue(norm, rt, pl), null, `${cmd.id} failed bindingIssue on ${profile}`)
          if (rt === 'web') assert.equal(proto.isWebBindingAllowed(norm, pl), true, `${cmd.id} failed isWebBindingAllowed on ${profile}`)
        }
      }
    } finally {
      mProto.restore()
    }
  }
})

// ============================================================================
// 15. v3.2.0 FINAL UI POLISH REGRESSION TESTS (FOCUS, SHORTCUTS, THEME, MULTI-INSTANCE, RELATIVE API)
// ============================================================================
function createMultiInstanceClientHarness({
  fetchImpl,
  registerImpl,
  injectHandlers = {},
  windowOverrides = {},
  documentOverrides = {},
  reactDom = null,
  onStoreChange = null,
} = {}) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const clientCode = fs.readFileSync(path.join(repoRoot, 'dsh', 'client.js'), 'utf8')
  const Fragment = Symbol('Fragment')
  const fibers = new Map()
  let activeFiber = null
  const createElement = (type, props, ...children) => ({ type, props: props || {}, children })
  const ensureFiber = (key) => {
    if (!fibers.has(key)) fibers.set(key, { key, hooks: [], cursor: 0, effects: [] })
    return fibers.get(key)
  }
  const useState = (init) => {
    const f = activeFiber
    const idx = f.cursor++
    if (!(idx in f.hooks)) f.hooks[idx] = typeof init === 'function' ? init() : init
    const set = (v) => { f.hooks[idx] = typeof v === 'function' ? v(f.hooks[idx]) : v }
    return [f.hooks[idx], set]
  }
  const useRef = (init) => {
    const f = activeFiber
    const idx = f.cursor++
    if (!(idx in f.hooks)) f.hooks[idx] = { current: init }
    return f.hooks[idx]
  }
  const useCallback = (fn, deps) => {
    const f = activeFiber
    const idx = f.cursor++
    const prev = f.hooks[idx]
    const changed = !prev || !deps || deps.some((d, i) => d !== prev.deps[i])
    if (changed) f.hooks[idx] = { deps, value: fn }
    return f.hooks[idx].value
  }
  const useMemo = (fn, deps) => {
    const f = activeFiber
    const idx = f.cursor++
    const prev = f.hooks[idx]
    const changed = !prev || !deps || deps.some((d, i) => d !== prev.deps[i])
    if (changed) f.hooks[idx] = { deps, value: fn() }
    return f.hooks[idx].value
  }
  const useSyncExternalStore = (sub, getSnap) => {
    if (typeof onStoreChange === 'function') {
      const f = activeFiber
      const idx = f.cursor++
      const prev = f.hooks[idx]
      if (!prev || prev.sub !== sub) {
        if (prev?.unsub) prev.unsub()
        const unsub = typeof sub === 'function' ? sub(() => onStoreChange(f.key, idx)) : null
        f.hooks[idx] = { sub, unsub: typeof unsub === 'function' ? unsub : null }
        f.effects[idx] = {
          clean: () => {
            if (f.hooks[idx]?.unsub) {
              f.hooks[idx].unsub()
              f.hooks[idx].unsub = null
            }
          },
        }
      }
    }
    return getSnap()
  }
  const useEffect = (fn, deps) => {
    const f = activeFiber
    const idx = f.cursor++
    const prev = f.hooks[idx]
    const changed = !prev || !deps || deps.some((d, i) => d !== prev.deps[i])
    if (changed) f.pendingEffects.push({ idx, fn, deps, prevClean: prev?.clean || null })
  }
  const react = { Fragment, createElement, useState, useRef, useCallback, useMemo, useSyncExternalStore, useEffect }
  const render = (key, Comp, props, attachRefs) => {
    const f = ensureFiber(key)
    f.cursor = 0
    f.pendingEffects = []
    activeFiber = f
    const tree = Comp(props)
    activeFiber = null
    if (typeof attachRefs === 'function') attachRefs(tree)
    for (const pe of f.pendingEffects) {
      if (pe.prevClean) pe.prevClean()
      const clean = pe.fn()
      f.hooks[pe.idx] = { deps: pe.deps, clean: typeof clean === 'function' ? clean : null }
      f.effects[pe.idx] = f.hooks[pe.idx]
    }
    return tree
  }
  const unmount = (key) => {
    const f = fibers.get(key)
    if (!f) return
    for (const e of f.effects) {
      if (e?.clean) { e.clean(); e.clean = null }
    }
    fibers.delete(key)
  }
  const findAll = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out }
    if (pred(node)) out.push(node)
    if (node.children) findAll(node.children, pred, out)
    return out
  }

  let loadedMod = null
  const prevWindow = globalThis.window
  const prevFetch = globalThis.fetch
  const prevDoc = globalThis.document
  const docListeners = new Map()
  const winListeners = new Map()
  const slotRegistrations = []
  const registeredShortcuts = []
  const ctxEffects = []

  globalThis.window = {
    __ModuleLoader__: { load: (def) => { loadedMod = def } },
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set())
      winListeners.get(ev).add(fn)
    },
    removeEventListener: (ev, fn) => winListeners.get(ev)?.delete(fn),
    ...windowOverrides,
  }
  globalThis.fetch = fetchImpl
  globalThis.document = {
    documentElement: { lang: 'zh-CN' },
    activeElement: null,
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set())
      docListeners.get(ev).add(fn)
    },
    removeEventListener: (ev, fn) => docListeners.get(ev)?.delete(fn),
    ...documentOverrides,
  }

  new Function(clientCode)()
  const exports = loadedMod.factory((id) => {
    if (id === 'react') return react
    if (id === 'react-dom' && reactDom) return reactDom
    throw new Error(`Unexpected require: ${id}`)
  })

  const shortcutsSvc = {
    runtime: 'desktop',
    platform: 'windows',
    describeBinding: () => ({ issue: null, conflicts: [] }),
    catalog: { getSnapshot: () => [], subscribe: () => () => {} },
    register(cmd) {
      if (typeof registerImpl === 'function') return registerImpl(cmd, registeredShortcuts)
      registeredShortcuts.push(cmd)
      return () => {}
    },
  }

  const ctx = {
    effect(fn) {
      const clean = fn()
      if (typeof clean === 'function') ctxEffects.push(clean)
    },
    inject(svcs, cb) {
      const key = svcs.join(',')
      if (injectHandlers[key]) {
        injectHandlers[key](cb, ctxEffects)
        return
      }
      if (svcs.includes('slots')) {
        cb({
          slots: {
            inject: (_name, genFn) => { for (const _ of genFn()) {} },
            register: (meta, Comp) => { slotRegistrations.push({ meta, Comp }); return () => {} },
          },
        })
      } else if (svcs.includes('shortcuts')) {
        cb({
          shortcuts: shortcutsSvc,
          effect(fn) {
            const clean = fn()
            if (typeof clean === 'function') ctxEffects.push(clean)
          },
        })
      }
    },
  }

  exports.apply(ctx)
  return {
    exports,
    clientCode,
    slotRegistrations,
    registeredShortcuts,
    docListeners,
    winListeners,
    render,
    unmount,
    findAll,
    getDoc: () => globalThis.document,
    getWin: () => globalThis.window,
    restore() {
      for (const k of [...fibers.keys()]) unmount(k)
      for (const fn of ctxEffects) fn()
      globalThis.window = prevWindow
      globalThis.fetch = prevFetch
      globalThis.document = prevDoc
    },
  }
}

test('[v3.2.0-polish] focus save/restore & external editable typing guard (zero swallow, busy/shiftKey/repeat/IME filters)', async () => {
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 2, cacheProtected: 1, escalations: 0, recent: [] }, telemetry: { totalSamples: 0 } },
  }
  const posted = []
  let pendingPostResolve = null
  const h = createMultiInstanceClientHarness({
    fetchImpl: (_url, opts) => {
      if (opts?.method === 'POST') {
        posted.push(JSON.parse(opts.body))
        if (pendingPostResolve === 'hold') {
          return new Promise((resolve) => {
            pendingPostResolve = () => resolve({ status: 200, ok: true, json: async () => payload })
          })
        }
        return Promise.resolve({ status: 200, ok: true, json: async () => payload })
      }
      return Promise.resolve({ status: 200, ok: true, json: async () => payload })
    },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = h.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    const panelCmd = h.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel')
    const focusLog = []
    const origInput = {
      tagName: 'TEXTAREA',
      isConnected: true,
      focus: (opts) => focusLog.push({ target: 'composer', opts }),
    }
    const dialogEl = {
      contains: (node) => node === dialogEl,
      focus: (opts) => focusLog.push({ target: 'dialog', opts }),
    }
    const attach = (tree) => {
      const dlg = h.findAll(tree, (n) => n.props?.role === 'dialog')[0]
      if (dlg?.props?.ref) dlg.props.ref.current = dialogEl
    }
    h.getDoc().activeElement = origInput

    // Initial closed render + open popover via shortcut -> dialog receives focus({ preventScroll: true })
    h.render('i1', QuickComp, { sessionId: 's1' }, attach)
    panelCmd.resolve().run()
    let tree = h.render('i1', QuickComp, { sessionId: 's1' }, attach)
    const dlgNode = h.findAll(tree, (n) => n.props?.role === 'dialog')[0]
    assert.ok(dlgNode)
    assert.equal(dlgNode.props.tabIndex, -1)
    assert.deepEqual(focusLog.at(-1), { target: 'dialog', opts: { preventScroll: true } })

    // 1. Typing 'r', '1', 'a' in external editable element: NO POST, NO preventDefault, auto-closes popover without stealing focus
    for (const typedKey of ['r', '1', 'a']) {
      let prevented = false
      const kd = [...(h.docListeners.get('keydown') || [])][0]
      assert.ok(kd)
      kd({ key: typedKey, target: origInput, preventDefault: () => { prevented = true } })
      assert.equal(prevented, false, `external editable key "${typedKey}" MUST NOT preventDefault`)
      assert.equal(posted.length, 0, `external editable key "${typedKey}" MUST NOT send POST`)
      tree = h.render('i1', QuickComp, { sessionId: 's1' }, attach)
      assert.equal(h.findAll(tree, (n) => n.props?.role === 'dialog').length, 0, `typing "${typedKey}" should auto-close popover`)
      assert.equal(focusLog.filter((x) => x.target === 'composer').length, 0, 'auto-close on external typing must not call focus()')
      // Re-open for next key
      panelCmd.resolve().run()
      tree = h.render('i1', QuickComp, { sessionId: 's1' }, attach)
    }

    // 2. repeat / shiftKey on '1' / isComposing / modifiers MUST be ignored inside dialog
    const kdIgnore = [...(h.docListeners.get('keydown') || [])][0]
    kdIgnore({ key: '1', repeat: true, target: dialogEl, preventDefault() {} })
    kdIgnore({ key: '1', shiftKey: true, target: dialogEl, preventDefault() {} })
    kdIgnore({ key: '1', isComposing: true, target: dialogEl, preventDefault() {} })
    kdIgnore({ key: 'r', ctrlKey: true, target: dialogEl, preventDefault() {} })
    assert.equal(posted.length, 0)
    assert.equal(h.findAll(h.render('i1', QuickComp, { sessionId: 's1' }, attach), (n) => n.props?.role === 'dialog').length, 1)

    // 3. Inside dialog: '1' triggers ONE patch, auto-closes, and restores composer focus({ preventScroll: true })
    let p1Prevented = false
    kdIgnore({ key: '1', shiftKey: false, target: dialogEl, preventDefault: () => { p1Prevented = true } })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(p1Prevented, true)
    assert.deepEqual(posted.at(-1), { preset: 'fast' })
    tree = h.render('i1', QuickComp, { sessionId: 's1' }, attach)
    assert.equal(h.findAll(tree, (n) => n.props?.role === 'dialog').length, 0)
    assert.deepEqual(focusLog.at(-1), { target: 'composer', opts: { preventScroll: true } })

    // 4. Inside dialog: 'R' while busy=true is blocked; when idle triggers clearSessions, closes, and skips restore if disconnected
    panelCmd.resolve().run()
    h.render('i1', QuickComp, { sessionId: 's1' }, attach)
    pendingPostResolve = 'hold'
    const kdBusy = [...(h.docListeners.get('keydown') || [])][0]
    kdBusy({ key: '2', target: dialogEl, preventDefault() {} }) // starts in-flight POST (busy=true)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(typeof pendingPostResolve, 'function', 'held POST should be in-flight')
    const countDuringBusy = posted.length
    // Re-open while busy and try pressing 'R' -> MUST NOT fire second POST
    panelCmd.resolve().run()
    h.render('i1', QuickComp, { sessionId: 's1' }, attach)
    const kdWhileBusy = [...(h.docListeners.get('keydown') || [])][0]
    kdWhileBusy({ key: 'R', shiftKey: true, target: dialogEl, preventDefault() {} })
    assert.equal(posted.length, countDuringBusy, 'busy=true must block R action')
    pendingPostResolve()
    await new Promise((r) => setTimeout(r, 15))
    origInput.isConnected = false
    const composerFocusCountBefore = focusLog.filter((x) => x.target === 'composer').length
    const kdR = [...(h.docListeners.get('keydown') || [])][0]
    kdR({ key: 'R', shiftKey: true, target: dialogEl, preventDefault() {} })
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(posted.at(-1), { action: 'clearSessions' })
    h.render('i1', QuickComp, { sessionId: 's1' }, attach)
    assert.equal(focusLog.filter((x) => x.target === 'composer').length, composerFocusCountBefore, 'disconnected prevFocus must NOT be focused')
  } finally {
    h.restore()
  }
})

test('[v3.2.0-polish] shortcuts fallback registers with defaults: {} on host rejection & formatShortcutKeys Win/Linux/macOS', () => {
  const attempts = []
  const h = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({ ok: true, config: { preset: 'balanced' }, snapshot: { stats: {}, telemetry: {} } }) }),
    registerImpl: (cmd, recorded) => {
      attempts.push({ id: cmd.id, defaults: cmd.defaults })
      if (Object.keys(cmd.defaults || {}).length > 0) {
        throw new Error('conflict on non-current platform')
      }
      recorded.push(cmd)
      return () => {}
    },
  })
  try {
    assert.equal(attempts.length, 4, 'each command should retry once with defaults: {} after initial throw')
    assert.deepEqual(h.registeredShortcuts.map((c) => c.id), ['auto-thinking.cycle-preset', 'auto-thinking.toggle-panel'])
    for (const cmd of h.registeredShortcuts) {
      assert.deepEqual(cmd.defaults, {})
    }
    const fmt = h.exports.__card.formatShortcutKeys
    assert.equal(fmt(['Ctrl', '+', 'Shift', '+', 'E']), 'Ctrl+Shift+E')
    assert.equal(fmt(['Ctrl', 'Shift', 'E']), 'Ctrl+Shift+E')
    assert.equal(fmt(['⇧', '⌘', 'E']), '⇧⌘E')
    assert.equal(fmt(['⌃', '⌥', 'Y']), '⌃⌥Y')
    assert.equal(fmt(['Ctrl', 'Alt', 'Space']), 'Ctrl+Alt+Space')
    assert.equal(fmt([]), '')
  } finally {
    h.restore()
  }
})

test('[v3.2.0-polish] theme tokens, portal fixed positioning (zIndex 1100), absolute fallback & dual-node outside click', async () => {
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 1, cacheProtected: 1, escalations: 0, recent: [] }, telemetry: { totalSamples: 0 } },
  }
  const triggerRect = () => ({ left: 100, right: 180, top: 40, bottom: 72, width: 80, height: 32 })
  const attachTop = (h) => (tree) => {
    const btn = h.findAll(tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'dialog')[0]
    if (btn?.props?.ref) {
      btn.props.ref.current = { getBoundingClientRect: triggerRect }
    }
  }

  // Case A: Without react-dom -> strictly falls back to position: absolute even when triggerRect is non-zero
  const hNoPortal = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    windowOverrides: { innerWidth: 320, innerHeight: 500 },
  })
  try {
    assert.equal(hNoPortal.clientCode.includes('--dsw-alias-label-accent'), false, 'must replace non-existent --dsw-alias-label-accent')
    assert.ok(hNoPortal.clientCode.includes('--dsw-alias-state-success-primary'))
    assert.ok(hNoPortal.clientCode.includes('--dsw-alias-button-primary-fill'))
    assert.ok(hNoPortal.clientCode.includes('--dsw-alias-label-primary-foreground'))
    assert.equal(hNoPortal.clientCode.includes('--dsw-alias-bg-overlay'), false, 'must replace --dsw-alias-bg-overlay with --dsw-alias-bg-layer-2')
    assert.ok(hNoPortal.clientCode.includes('--dsw-alias-bg-layer-2'))
    assert.ok(hNoPortal.clientCode.includes('--dsw-alias-bg-layer-1'))
    assert.ok(hNoPortal.clientCode.includes('--dsw-elevation-prominent'))

    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = hNoPortal.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    const panelCmd = hNoPortal.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel')
    panelCmd.resolve().run()

    const treeAbs = hNoPortal.render('p1', QuickComp, { sessionId: 's1' })
    const dlgAbs = hNoPortal.findAll(treeAbs, (n) => n.props?.role === 'dialog')[0]
    assert.equal(dlgAbs.props.style.background, 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #2c2c2e))')
    assert.equal(dlgAbs.props.style.position, 'absolute')
    assert.equal(dlgAbs.props.style.zIndex, 1100)
    assert.equal(dlgAbs.props.style.width, 'min(286px, calc(100vw - 24px))')

    hNoPortal.render('p1', QuickComp, { sessionId: 's1' }, attachTop(hNoPortal))
    const treeStillAbs = hNoPortal.render('p1', QuickComp, { sessionId: 's1' }, attachTop(hNoPortal))
    const dlgStillAbs = hNoPortal.findAll(treeStillAbs, (n) => n.props?.role === 'dialog')[0]
    assert.equal(dlgStillAbs.props.style.position, 'absolute', 'without react-dom, non-zero triggerRect MUST NOT emit position: fixed')
    assert.equal(dlgStillAbs.props.style.bottom, 'calc(100% + 8px)')
    assert.equal(dlgStillAbs.props.style.right, 0)
  } finally {
    hNoPortal.restore()
  }

  // Case B: With react-dom.createPortal but NO document.body -> still strictly falls back to position: absolute
  const bodylessPortalCalls = []
  const hNoBody = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    windowOverrides: { innerWidth: 320, innerHeight: 500 },
    reactDom: { createPortal: (node, target) => { bodylessPortalCalls.push({ node, target }); return { type: 'PORTAL', children: [node] } } },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = hNoBody.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    hNoBody.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel').resolve().run()
    hNoBody.render('p1', QuickComp, { sessionId: 's1' }, attachTop(hNoBody))
    const tree = hNoBody.render('p1', QuickComp, { sessionId: 's1' }, attachTop(hNoBody))
    const dlg = hNoBody.findAll(tree, (n) => n.props?.role === 'dialog')[0]
    assert.equal(dlg.props.style.position, 'absolute')
    assert.equal(bodylessPortalCalls.length, 0)
  } finally {
    hNoBody.restore()
  }

  // Case C: With react-dom.createPortal + document.body -> Portal + position: fixed + zIndex 1100 + dual-node mousedown guard
  const portalCalls = []
  const bodyEl = { nodeName: 'BODY' }
  const hPortal = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    windowOverrides: { innerWidth: 320, innerHeight: 500 },
    documentOverrides: { body: bodyEl },
    reactDom: {
      createPortal: (node, target) => {
        portalCalls.push({ node, target })
        return { type: 'PORTAL', props: { target }, children: [node] }
      },
    },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = hPortal.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    hPortal.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel').resolve().run()

    // Zero rect still falls back to absolute inline (no portal)
    const treeZero = hPortal.render('p1', QuickComp, { sessionId: 's1' })
    assert.equal(portalCalls.length, 0)
    assert.equal(hPortal.findAll(treeZero, (n) => n.props?.role === 'dialog')[0].props.style.position, 'absolute')

    const triggerChild = { id: 'trigger-child' }
    const containerEl = { id: 'container', contains: (n) => n === containerEl || n === triggerChild }
    const dialogBtnChild = { id: 'dialog-btn-child' }
    const dialogEl = { id: 'dialog', contains: (n) => n === dialogEl || n === dialogBtnChild }
    const outsideEl = { id: 'outside' }
    const attachAll = (tree) => {
      const containerNode = hPortal.findAll(tree, (n) => n.type === 'div' && n.props?.ref && n.props?.style?.position === 'relative')[0]
      if (containerNode?.props?.ref) containerNode.props.ref.current = containerEl
      const btn = hPortal.findAll(tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'dialog')[0]
      if (btn?.props?.ref) btn.props.ref.current = { getBoundingClientRect: triggerRect }
      const dlg = hPortal.findAll(tree, (n) => n.props?.role === 'dialog')[0]
      if (dlg?.props?.ref) dlg.props.ref.current = dialogEl
    }

    hPortal.render('p1', QuickComp, { sessionId: 's1' }, attachAll)
    portalCalls.length = 0
    let treeFixed = hPortal.render('p1', QuickComp, { sessionId: 's1' }, attachAll)
    assert.equal(portalCalls.length, 1)
    assert.equal(portalCalls[0].target, bodyEl)
    const containerDiv = hPortal.findAll(treeFixed, (n) => n.type === 'div' && n.props?.style?.position === 'relative')[0]
    assert.equal(hPortal.findAll(containerDiv, (n) => n.props?.role === 'dialog').length, 0, 'containerRef MUST NOT duplicate inline popover when portaled')
    const dlgFixed = portalCalls[0].node
    assert.equal(dlgFixed.props.style.position, 'fixed')
    assert.equal(dlgFixed.props.style.zIndex, 1100)
    assert.equal(dlgFixed.props.style.left, '12px')
    assert.equal(dlgFixed.props.style.top, '80px')

    // mousedown inside portaled dialogEl child MUST NOT close popover
    const md = [...(hPortal.docListeners.get('mousedown') || [])][0]
    assert.ok(md)
    md({ target: dialogBtnChild })
    treeFixed = hPortal.render('p1', QuickComp, { sessionId: 's1' }, attachAll)
    assert.equal(hPortal.findAll(treeFixed, (n) => n.props?.role === 'dialog').length, 1, 'click inside portaled dialog must keep popover open')

    // mousedown inside containerRef child MUST NOT close popover
    md({ target: triggerChild })
    treeFixed = hPortal.render('p1', QuickComp, { sessionId: 's1' }, attachAll)
    assert.equal(hPortal.findAll(treeFixed, (n) => n.props?.role === 'dialog').length, 1, 'click inside containerRef must keep popover open')

    // mousedown on external node DOES close popover
    md({ target: outsideEl })
    treeFixed = hPortal.render('p1', QuickComp, { sessionId: 's1' }, attachAll)
    assert.equal(hPortal.findAll(treeFixed, (n) => n.props?.role === 'dialog').length, 0, 'outside click must close popover')
  } finally {
    hPortal.restore()
  }
})

test('[v3.2.0-polish] dual QuickComp singleton popover + independent sessions inject + directoryFor retry/available/idle load', async () => {
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 0, cacheProtected: 0, escalations: 0, recent: [] }, telemetry: { totalSamples: 0 } },
  }
  let dirReady = false
  let dirAvailable = true
  let dirLoadCalls = 0
  let dirState = {
    status: 'idle',
    current: { provider: 'wb', model: 'ds', reasoningEffort: 'high' },
    groups: [
      {
        id: 'wb',
        models: [{ id: 'ds', reasoning: { efforts: [{ id: 'auto', name: 'Auto' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } }],
      },
    ],
  }
  const fakeDir = {
    store: { getSnapshot: () => dirState, subscribe: () => () => {} },
    available: () => dirAvailable,
    load: async () => { dirLoadCalls++; dirState = { ...dirState, status: 'ready' } },
    select: async () => {},
  }
  const h = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    injectHandlers: {
      sessions(cb, effects) {
        cb({
          sessions: { subagentAddress: () => undefined },
          effect(fn) { const c = fn(); if (typeof c === 'function') effects.push(c) },
        })
      },
      modelDirectories(cb, effects) {
        cb({
          modelDirectories: {
            directoryFor: () => {
              if (!dirReady) throw new Error('session not bound yet')
              return fakeDir
            },
          },
          effect(fn) { const c = fn(); if (typeof c === 'function') effects.push(c) },
        })
      },
    },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = h.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp

    // Mount two split-pane instances; directoryFor throws on frame 1
    let t1 = h.render('pane-1', QuickComp, { sessionId: 'sess-1' })
    let t2 = h.render('pane-2', QuickComp, { sessionId: 'sess-2' })
    assert.equal(h.findAll(t1, (n) => n.props?.role === 'dialog').length, 0)
    assert.equal(h.findAll(t2, (n) => n.props?.role === 'dialog').length, 0)
    assert.equal((h.docListeners.get('keydown') || new Set()).size, 0)

    // Directory becomes ready on frame 2; clicking pane-1 pill retries directoryFor, triggers idle load(), and renders ONLY 1 dialog + 1 listener
    dirReady = true
    const pill1 = h.findAll(t1, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'dialog')[0]
    pill1.props.onClick()
    t1 = h.render('pane-1', QuickComp, { sessionId: 'sess-1' })
    t2 = h.render('pane-2', QuickComp, { sessionId: 'sess-2' })
    assert.equal(h.findAll(t1, (n) => n.props?.role === 'dialog').length, 1)
    assert.equal(h.findAll(t2, (n) => n.props?.role === 'dialog').length, 0)
    assert.equal((h.docListeners.get('keydown') || new Set()).size, 1)
    assert.equal(dirLoadCalls, 1, 'opening popover with status=idle should call dir.load() once')
    assert.ok(
      h.findAll(t1, (n) => n.type === 'button').some((b) => b.children.some((c) => typeof c === 'string' && c.includes('开启 Auto'))),
      'directoryFor late-ready retry must recover supported=true',
    )

    // Switching directly to pane-2 keeps strictly 1 dialog and 1 keydown listener
    const pill2 = h.findAll(t2, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'dialog')[0]
    pill2.props.onClick()
    t1 = h.render('pane-1', QuickComp, { sessionId: 'sess-1' })
    t2 = h.render('pane-2', QuickComp, { sessionId: 'sess-2' })
    assert.equal(h.findAll(t1, (n) => n.props?.role === 'dialog').length, 0)
    assert.equal(h.findAll(t2, (n) => n.props?.role === 'dialog').length, 1)
    assert.equal((h.docListeners.get('keydown') || new Set()).size, 1)

    // dir.available() === false hides session Auto toggle button even when subagentAddress returns undefined
    dirAvailable = false
    dirState = { ...dirState }
    t2 = h.render('pane-2', QuickComp, { sessionId: 'sess-2' })
    assert.equal(
      h.findAll(t2, (n) => n.type === 'button').some((b) => b.children.some((c) => typeof c === 'string' && (c.includes('开启 Auto') || c.includes('切回默认')))),
      false,
      'dir.available() === false must hide session Auto toggle',
    )
  } finally {
    h.restore()
  }
})

test('[v3.2.0-polish] relative API path "dsh-auto-thinking/api" & custom config.autoLabel in card and popover', async () => {
  const seenUrls = []
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false, autoLabel: 'SmartThink' },
    snapshot: {
      stats: {
        total: 3,
        cacheProtected: 2,
        escalations: 0,
        recent: [{ ts: 123, model: 'ds-v4', to: 'low', reason: 'coding' }],
      },
      telemetry: { totalSamples: 1, observedCacheHitRate: 0.9, totalCachedTokens: 900, totalInputTokens: 1000 },
    },
  }
  const h = createMultiInstanceClientHarness({
    fetchImpl: async (url) => {
      seenUrls.push(url)
      return { status: 200, ok: true, json: async () => payload }
    },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const CardComp = h.slotRegistrations.find((r) => r.meta.name === 'plugins.bundle.config').Comp
    const QuickComp = h.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    const cardTree = h.render('card', CardComp, {})
    const panelCmd = h.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel')
    panelCmd.resolve().run()
    const quickTree = h.render('quick', QuickComp, { sessionId: 's1' })
    await new Promise((r) => setTimeout(r, 10))

    assert.ok(seenUrls.length >= 1)
    for (const u of seenUrls) {
      assert.equal(u, 'dsh-auto-thinking/api', `expected relative API path, got ${u}`)
    }
    const cardText = JSON.stringify(cardTree)
    const quickText = JSON.stringify(quickTree)
    assert.ok(cardText.includes('SmartThink -> low'), 'dashboard card recent traces must display custom autoLabel')
    assert.ok(quickText.includes('SmartThink → low'), 'popover mini telemetry must display custom autoLabel')
  } finally {
    h.restore()
  }
})

// ============================================================================
// 16. v3.2.0 FINAL FRONTEND PATCH REGRESSION TESTS (RAF, DEFAULT-TO-AUTO FALLBACK, LATE LOCALE)
// ============================================================================
test('[v3.2.0-final] initial rAF height calibration (estH=260), internal scroll ignored, external scroll rAF-coalesced & cancelAnimationFrame', async () => {
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 1, cacheProtected: 1, escalations: 0, recent: [] }, telemetry: { totalSamples: 0 } },
  }
  let nextRafId = 1
  const rafQueue = new Map()
  const cancelledIds = []
  const bodyEl = { nodeName: 'BODY' }
  const h = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    windowOverrides: {
      innerWidth: 1000,
      innerHeight: 700,
      requestAnimationFrame: (cb) => {
        const id = nextRafId++
        rafQueue.set(id, cb)
        return id
      },
      cancelAnimationFrame: (id) => {
        cancelledIds.push(id)
        rafQueue.delete(id)
      },
    },
    documentOverrides: { body: bodyEl },
    reactDom: {
      createPortal: (node, target) => ({ type: 'PORTAL', props: { target }, children: [node] }),
    },
  })
  const flushRaf = () => {
    const entries = [...rafQueue.entries()]
    rafQueue.clear()
    for (const [, cb] of entries) cb()
  }
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = h.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    const panelCmd = h.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel')
    const dialogInnerChild = { id: 'inner-scroll-child' }
    let measuredDialogH = 0
    const dialogEl = {
      contains: (n) => n === dialogEl || n === dialogInnerChild,
      getBoundingClientRect: () => ({ height: measuredDialogH }),
    }
    const triggerRect = () => ({ left: 400, right: 480, top: 290, bottom: 322, width: 80, height: 32 })
    const attach = (tree) => {
      const btn = h.findAll(tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'dialog')[0]
      if (btn?.props?.ref) btn.props.ref.current = { getBoundingClientRect: triggerRect }
      const dlg = h.findAll(tree, (n) => n.props?.role === 'dialog')[0]
      if (dlg?.props?.ref) dlg.props.ref.current = dialogEl
    }

    // Open -> verify initial rAF is queued and cancelled if closed before next frame
    panelCmd.resolve().run()
    h.render('r1', QuickComp, { sessionId: 's1' }, attach)
    assert.equal(rafQueue.size, 1, 'opening popover must queue one initial rAF calibration')
    const firstInitId = [...rafQueue.keys()][0]
    panelCmd.resolve().run()
    h.render('r1', QuickComp, { sessionId: 's1' }, attach)
    assert.ok(cancelledIds.includes(firstInitId), 'closing popover must cancel pending initial rAF')
    assert.equal(rafQueue.size, 0)

    // Re-open: frame 1 (pre-layout, height=0) uses estH=260 (spaceAbove=270 >= 260 -> placed ABOVE with bottom set)
    measuredDialogH = 0
    panelCmd.resolve().run()
    h.render('r1', QuickComp, { sessionId: 's1' }, attach)
    const treeAbove = h.render('r1', QuickComp, { sessionId: 's1' }, attach)
    const dlgAbove = h.findAll(treeAbove, (n) => n.props?.role === 'dialog')[0]
    assert.equal(dlgAbove.props.style.position, 'fixed')
    assert.ok(dlgAbove.props.style.bottom, 'with estH=260 and spaceAbove=270, frame 1 places popover above')
    assert.equal(dlgAbove.props.style.top, undefined)

    // Layout settles at height=320; flush initial rAF -> re-renders with real height (spaceAbove=270 < 320 && spaceBelow=358 -> flips BELOW!)
    measuredDialogH = 320
    flushRaf()
    const treeBelow = h.render('r1', QuickComp, { sessionId: 's1' }, attach)
    const dlgBelow = h.findAll(treeBelow, (n) => n.props?.role === 'dialog')[0]
    assert.equal(dlgBelow.props.style.position, 'fixed')
    assert.equal(dlgBelow.props.style.top, '330px')
    assert.equal(dlgBelow.props.style.bottom, undefined)

    // Internal scroll inside dialogEl MUST NOT queue any rAF
    const scrollListener = [...(h.winListeners.get('scroll') || [])][0]
    assert.ok(scrollListener)
    scrollListener({ type: 'scroll', target: dialogEl })
    scrollListener({ type: 'scroll', target: dialogInnerChild })
    assert.equal(rafQueue.size, 0, 'scrolling inside dialog must not trigger position recompute')

    // 3 external scroll/resize events in the same frame coalesce into strictly 1 rAF
    const resizeListener = [...(h.winListeners.get('resize') || [])][0]
    scrollListener({ type: 'scroll', target: bodyEl })
    scrollListener({ type: 'scroll', target: bodyEl })
    resizeListener({ type: 'resize', target: h.getWin() })
    assert.equal(rafQueue.size, 1, 'multiple external scroll/resize events in same frame must coalesce into 1 rAF')
    const pendingScrollId = [...rafQueue.keys()][0]

    // Unmount cancels pending coalesced rAF
    h.unmount('r1')
    assert.ok(cancelledIds.includes(pendingScrollId), 'effect cleanup must cancel pending scroll rAF')
    assert.equal(rafQueue.size, 0)
  } finally {
    h.restore()
  }

  // Fallback without requestAnimationFrame: external scroll still works synchronously, internal scroll ignored
  let syncTriggerTop = 40
  const hNoRaf = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    windowOverrides: { innerWidth: 800, innerHeight: 600 },
    documentOverrides: { body: bodyEl },
    reactDom: { createPortal: (node, target) => ({ type: 'PORTAL', props: { target }, children: [node] }) },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = hNoRaf.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    hNoRaf.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel').resolve().run()
    const dlgEl = { contains: (n) => n === dlgEl, getBoundingClientRect: () => ({ height: 200 }) }
    const attachNoRaf = (tree) => {
      const btn = hNoRaf.findAll(tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'dialog')[0]
      if (btn?.props?.ref) {
        btn.props.ref.current = { getBoundingClientRect: () => ({ left: 200, right: 280, top: syncTriggerTop, bottom: syncTriggerTop + 32, width: 80, height: 32 }) }
      }
      const dlg = hNoRaf.findAll(tree, (n) => n.props?.role === 'dialog')[0]
      if (dlg?.props?.ref) dlg.props.ref.current = dlgEl
    }
    hNoRaf.render('nr', QuickComp, { sessionId: 's1' }, attachNoRaf)
    let tree = hNoRaf.render('nr', QuickComp, { sessionId: 's1' }, attachNoRaf)
    assert.equal(hNoRaf.findAll(tree, (n) => n.props?.role === 'dialog')[0].props.style.top, '80px')
    syncTriggerTop = 60
    const sc = [...(hNoRaf.winListeners.get('scroll') || [])][0]
    sc({ type: 'scroll', target: dlgEl }) // ignored
    sc({ type: 'scroll', target: bodyEl }) // sync tick
    tree = hNoRaf.render('nr', QuickComp, { sessionId: 's1' }, attachNoRaf)
    assert.equal(hNoRaf.findAll(tree, (n) => n.props?.role === 'dialog')[0].props.style.top, '100px')
  } finally {
    hNoRaf.restore()
  }
})

test('[v3.2.0-final] defaultToAuto: true 切回兜底 selects concrete effort (medium -> high -> low -> first) & hides auto-only models', async () => {
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 0, cacheProtected: 0, escalations: 0, recent: [] }, telemetry: { totalSamples: 0 } },
  }
  const cases = [
    { name: 'prefers Medium over high/low', efforts: [{ id: 'low' }, { id: 'high' }, { id: 'Medium' }, { id: 'auto' }], expected: 'Medium' },
    { name: 'prefers High when medium absent', efforts: [{ id: 'low' }, { id: 'High' }, { id: 'auto' }], expected: 'High' },
    { name: 'prefers LOW when medium/high absent', efforts: [{ id: 'off' }, { id: 'LOW' }, { id: 'auto' }], expected: 'LOW' },
    { name: 'falls back to concreteIds[0]', efforts: [{ id: 'minimal' }, { id: 'auto' }], expected: 'minimal' },
    { name: 'hides toggle when only auto exists', efforts: [{ id: 'auto' }], expected: null },
  ]
  for (const tc of cases) {
    let dirState = {
      status: 'ready',
      current: { provider: 'wb', model: 'm1', reasoningEffort: 'auto' },
      groups: [
        {
          id: 'wb',
          models: [{ id: 'm1', reasoning: { efforts: tc.efforts, defaultEffort: 'auto' } }],
        },
      ],
    }
    const selected = []
    const dir = {
      store: { getSnapshot: () => dirState, subscribe: () => () => {} },
      select: async (sel) => { selected.push(sel); dirState = { ...dirState, current: sel } },
    }
    const h = createMultiInstanceClientHarness({
      fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
      injectHandlers: {
        modelDirectories(cb, effects) {
          cb({
            modelDirectories: { directoryFor: () => dir },
            effect(fn) { const c = fn(); if (typeof c === 'function') effects.push(c) },
          })
        },
      },
    })
    try {
      await new Promise((r) => setTimeout(r, 15))
      const QuickComp = h.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
      h.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel').resolve().run()
      let tree = h.render('d', QuickComp, { sessionId: 's1' })
      const offBtn = h.findAll(tree, (n) => n.type === 'button').find((b) =>
        b.children.some((c) => typeof c === 'string' && c.includes('切回默认')),
      )
      if (tc.expected === null) {
        assert.equal(offBtn, undefined, tc.name)
      } else {
        assert.ok(offBtn, `${tc.name}: toggle button should be rendered`)
        offBtn.props.onClick()
        assert.deepEqual(selected.at(-1), { provider: 'wb', model: 'm1', reasoningEffort: tc.expected }, tc.name)
        tree = h.render('d', QuickComp, { sessionId: 's1' })
        const onBtn = h.findAll(tree, (n) => n.type === 'button').find((b) =>
          b.children.some((c) => typeof c === 'string' && c.includes('开启 Auto')),
        )
        assert.ok(onBtn, `${tc.name}: isAuto must clear after switching to concrete effort`)
      }
    } finally {
      h.restore()
    }
  }
})

test('[v3.2.0-final] late-injected locale triggers bumpServices, updates Card & QuickButton live on zh/en switch, and cleans up', async () => {
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 1, cacheProtected: 1, escalations: 0, recent: [] }, telemetry: { totalSamples: 0 } },
  }
  let injectLocaleCb = null
  const storeChangeEvents = []
  const h = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    documentOverrides: { documentElement: { lang: 'en' } },
    onStoreChange: (fiberKey) => storeChangeEvents.push(fiberKey),
    injectHandlers: {
      locale(cb) {
        injectLocaleCb = cb
      },
    },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const CardComp = h.slotRegistrations.find((r) => r.meta.name === 'plugins.bundle.config').Comp
    const QuickComp = h.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    h.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel').resolve().run()

    // Initial render before locale is injected -> falls back to documentElement.lang ('en')
    let cardTree = h.render('card', CardComp, {})
    let quickTree = h.render('quick', QuickComp, { sessionId: 's1' })
    assert.ok(JSON.stringify(cardTree).includes('Routed Turns'))
    assert.ok(JSON.stringify(quickTree).includes('Auto Thinking Preset'))
    assert.equal(typeof injectLocaleCb, 'function')

    // Late-inject locale service (starts at 'zh-CN')
    let activeLocale = 'zh-CN'
    const localeListeners = new Set()
    const localeEffects = []
    const localeSvc = {
      getSnapshot: () => ({ active: activeLocale }),
      subscribe: (fn) => {
        localeListeners.add(fn)
        return () => localeListeners.delete(fn)
      },
    }
    storeChangeEvents.length = 0
    injectLocaleCb({
      locale: localeSvc,
      effect(fn) {
        const clean = fn()
        if (typeof clean === 'function') localeEffects.push(clean)
      },
    })
    assert.ok(storeChangeEvents.includes('card'), 'late locale injection must notify Card via bumpServices()')
    assert.ok(storeChangeEvents.includes('quick'), 'late locale injection must notify QuickButton via bumpServices()')

    // Re-render binds locale subscription and flips both components to Chinese
    cardTree = h.render('card', CardComp, {})
    quickTree = h.render('quick', QuickComp, { sessionId: 's1' })
    assert.equal(localeListeners.size, 2, 'Card and QuickButton must both subscribe to late-injected locale store')
    assert.ok(JSON.stringify(cardTree).includes('路由轮次'))
    assert.ok(JSON.stringify(quickTree).includes('Auto 思考预设'))

    // Switch locale zh -> en -> zh
    activeLocale = 'en'
    storeChangeEvents.length = 0
    for (const fn of [...localeListeners]) fn()
    assert.ok(storeChangeEvents.includes('card'))
    assert.ok(storeChangeEvents.includes('quick'))
    cardTree = h.render('card', CardComp, {})
    quickTree = h.render('quick', QuickComp, { sessionId: 's1' })
    assert.ok(JSON.stringify(cardTree).includes('Routed Turns'))
    assert.ok(JSON.stringify(quickTree).includes('Auto Thinking Preset'))

    activeLocale = 'zh-CN'
    for (const fn of [...localeListeners]) fn()
    cardTree = h.render('card', CardComp, {})
    quickTree = h.render('quick', QuickComp, { sessionId: 's1' })
    assert.ok(JSON.stringify(cardTree).includes('路由轮次'))
    assert.ok(JSON.stringify(quickTree).includes('Auto 思考预设'))

    // Cleanup locale effect -> bumpServices() fires, subscribers detach, falls back to document.documentElement.lang ('en')
    storeChangeEvents.length = 0
    for (const clean of localeEffects) clean()
    assert.ok(storeChangeEvents.includes('card'), 'locale cleanup must notify Card via bumpServices()')
    assert.ok(storeChangeEvents.includes('quick'), 'locale cleanup must notify QuickButton via bumpServices()')
    cardTree = h.render('card', CardComp, {})
    quickTree = h.render('quick', QuickComp, { sessionId: 's1' })
    assert.equal(localeListeners.size, 0, 'locale cleanup must detach Card and QuickButton subscriptions')
    assert.ok(JSON.stringify(cardTree).includes('Routed Turns'))
    assert.ok(JSON.stringify(quickTree).includes('Auto Thinking Preset'))
  } finally {
    h.restore()
  }
})

// ============================================================================
// 17. v3.2.0 STAGE-2A PRE-DEPLOY RENDER TWEAKS (TOKENS, STABLE ROOT, ASYNC RAF, TITLEBAR INSET)
// ============================================================================
test('[v3.2.0-stage2a] constant root Fiber type, async height rAF recalibration without focus reset & --dsh-frame-overlay-top inset', async () => {
  const payload = {
    ok: true,
    version: '3.2.0',
    mode: 'inplace',
    providers: ['wb'],
    config: { preset: 'balanced', lockAfterFirstTurn: true, auditLog: false },
    snapshot: { stats: { total: 1, cacheProtected: 1, escalations: 0, recent: [] }, telemetry: { totalSamples: 0 } },
  }
  let resolveFetch = null
  let dirReady = false
  let overlayTopCss = '36px'
  let nextRafId = 1
  const rafQueue = new Map()
  const cancelledIds = []
  const bodyEl = { nodeName: 'BODY' }
  const docEl = { lang: 'zh-CN' }
  const fakeDir = {
    store: {
      getSnapshot: () => ({
        status: 'ready',
        current: { provider: 'wb', model: 'ds', reasoningEffort: 'high' },
        groups: [
          {
            id: 'wb',
            models: [{ id: 'ds', reasoning: { efforts: [{ id: 'auto', name: 'Auto' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } }],
          },
        ],
      }),
      subscribe: () => () => {},
    },
    available: () => true,
    select: async () => {},
  }
  let rect = { left: 400, right: 480, top: 180, bottom: 212, width: 80, height: 32 }
  let winH = 300
  const h = createMultiInstanceClientHarness({
    fetchImpl: () =>
      new Promise((resolve) => {
        resolveFetch = () => resolve({ status: 200, ok: true, json: async () => payload })
      }),
    windowOverrides: {
      innerWidth: 1000,
      innerHeight: winH,
      getComputedStyle: (el) => ({
        getPropertyValue: (prop) => (el === docEl && prop === '--dsh-frame-overlay-top' ? overlayTopCss : ''),
      }),
      requestAnimationFrame: (cb) => {
        const id = nextRafId++
        rafQueue.set(id, cb)
        return id
      },
      cancelAnimationFrame: (id) => {
        cancelledIds.push(id)
        rafQueue.delete(id)
      },
    },
    documentOverrides: { body: bodyEl, documentElement: docEl },
    reactDom: {
      createPortal: (node, target) => ({ type: 'PORTAL', props: { target }, children: [node] }),
    },
    injectHandlers: {
      modelDirectories(cb, effects) {
        cb({
          modelDirectories: {
            directoryFor: () => (dirReady ? fakeDir : null),
          },
          effect(fn) { const c = fn(); if (typeof c === 'function') effects.push(c) },
        })
      },
    },
  })
  const flushRaf = () => {
    const entries = [...rafQueue.entries()]
    rafQueue.clear()
    for (const [, cb] of entries) cb()
  }
  try {
    const QuickComp = h.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    const panelCmd = h.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel')
    const focusLog = []
    const dialogEl = {
      contains: (n) => n === dialogEl,
      focus: (opts) => focusLog.push({ target: 'dialog', opts }),
      getBoundingClientRect: () => ({ height: 220 }),
    }
    const attach = (tree) => {
      const btn = h.findAll(tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'dialog')[0]
      if (btn?.props?.ref) btn.props.ref.current = { getBoundingClientRect: () => rect }
      const dlg = h.findAll(tree, (n) => n.props?.role === 'dialog')[0]
      if (dlg?.props?.ref) dlg.props.ref.current = dialogEl
    }

    // 1. Open before snap.data loads -> root is Fragment, initial rAF queued, dialog focused once
    panelCmd.resolve().run()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(typeof resolveFetch, 'function', 'fetch should be in flight while loading')
    h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    const treeLoading = h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    assert.equal(typeof treeLoading.type, 'symbol', 'open portal root must be React.Fragment')
    assert.equal(rafQueue.size, 1, 'opening popover queues initial rAF')
    const focusCountAfterOpen = focusLog.length
    assert.equal(focusCountAfterOpen, 1)
    assert.equal(h.findAll(treeLoading, (n) => n.props?.role === 'dialog')[0].props.style.background, 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #2c2c2e))')
    flushRaf()

    // 2. snap.data finishes loading asynchronously -> queues an extra rAF WITHOUT re-calling focus()
    resolveFetch()
    await new Promise((r) => setTimeout(r, 20))
    const treeDataLoaded = h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    assert.equal(treeDataLoaded.type, treeLoading.type, 'root Fiber type must stay constant after data loads')
    assert.equal(rafQueue.size, 1, 'snap.data transition null -> loaded must schedule extra rAF recalibration')
    assert.equal(focusLog.length, focusCountAfterOpen, 'async data load must NOT steal or reset focus')
    flushRaf()

    // 3. Open closed tree & verify zero-rect inline open share exact same root Fiber type
    const closedTree = (() => {
      panelCmd.resolve().run()
      return h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    })()
    assert.equal(closedTree.type, treeLoading.type, 'closed root Fiber type must match open portal root Fiber type')
    assert.equal(closedTree.children[0].type, 'div', 'containerNode stays at Fragment child[0] when closed')
    assert.equal(closedTree.children[1], null, 'portal slot is null when closed')

    // Verify zero-rect inline open also shares the exact same root Fiber type
    const savedRect = rect
    rect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }
    panelCmd.resolve().run()
    const inlineOpenTree = h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    assert.equal(inlineOpenTree.type, closedTree.type, 'non-portal inline open root Fiber type must match closed & portal root')
    assert.equal(inlineOpenTree.children[1], null)
    rect = savedRect
    flushRaf()

    // Check --dsh-frame-overlay-top: 36px upward maxHeight (spaceAbove = 180 - 8 - 36 = 136)
    h.getWin().innerHeight = 300
    const upTree = h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    const upDlg = h.findAll(upTree, (n) => n.props?.role === 'dialog')[0]
    assert.equal(upDlg.props.style.position, 'fixed')
    assert.equal(upDlg.props.style.maxHeight, '136px', 'spaceAbove must subtract --dsh-frame-overlay-top (36px)')

    // Verify containerNode has zero duplicated dialog when portaled
    assert.equal(h.findAll(upTree.children[0], (n) => n.props?.role === 'dialog').length, 0)
    assert.equal(upTree.children[1].type, 'PORTAL')

    // Downward clamp uses topMargin=36px (rect.bottom=20 -> 28 < 36 -> top: 36px)
    rect = { left: 400, right: 480, top: 0, bottom: 20, width: 80, height: 20 }
    const downTree = h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    const downDlg = h.findAll(downTree, (n) => n.props?.role === 'dialog')[0]
    assert.equal(downDlg.props.style.top, '36px', 'downward top must clamp to --dsh-frame-overlay-top (36px)')

    // Bottom margin stays 12px when upward trigger is below viewport
    rect = { left: 400, right: 480, top: 310, bottom: 342, width: 80, height: 32 }
    const bottomTree = h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    const bottomDlg = h.findAll(bottomTree, (n) => n.props?.role === 'dialog')[0]
    assert.equal(bottomDlg.props.style.bottom, '12px', 'bottom margin must stay 12px')

    // Invalid/empty --dsh-frame-overlay-top falls back safely to 12px
    overlayTopCss = 'invalid'
    rect = { left: 400, right: 480, top: 180, bottom: 212, width: 80, height: 32 }
    const fallbackTree = h.render('s2a', QuickComp, { sessionId: 's1' }, attach)
    assert.equal(h.findAll(fallbackTree, (n) => n.props?.role === 'dialog')[0].props.style.maxHeight, '160px')
  } finally {
    h.restore()
  }

  // Verify live sessionAuto.supported flip (false -> true) while already open triggers an extra rAF without resetting focus
  let liveDirReady = false
  let liveListeners = new Set()
  let liveDirState = {
    status: 'ready',
    current: null,
    groups: [
      {
        id: 'wb',
        models: [{ id: 'ds', reasoning: { efforts: [{ id: 'auto', name: 'Auto' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } }],
      },
    ],
  }
  const liveDir = {
    store: {
      getSnapshot: () => liveDirState,
      subscribe: (fn) => { liveListeners.add(fn); return () => liveListeners.delete(fn) },
    },
    available: () => liveDirReady,
    select: async () => {},
  }
  const rafQueue2 = new Map()
  const cancelled2 = []
  let seq2 = 1
  const h2 = createMultiInstanceClientHarness({
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    windowOverrides: {
      innerWidth: 1000,
      innerHeight: 600,
      requestAnimationFrame: (cb) => { const id = seq2++; rafQueue2.set(id, cb); return id },
      cancelAnimationFrame: (id) => { cancelled2.push(id); rafQueue2.delete(id) },
    },
    documentOverrides: { body: bodyEl, documentElement: docEl },
    reactDom: { createPortal: (node, target) => ({ type: 'PORTAL', props: { target }, children: [node] }) },
    injectHandlers: {
      modelDirectories(cb, effects) {
        cb({
          modelDirectories: { directoryFor: () => liveDir },
          effect(fn) { const c = fn(); if (typeof c === 'function') effects.push(c) },
        })
      },
    },
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    const QuickComp = h2.slotRegistrations.find((r) => r.meta.name === 'conversation.input.right').Comp
    const panelCmd = h2.registeredShortcuts.find((s) => s.id === 'auto-thinking.toggle-panel')
    const focusLog2 = []
    const dlgEl2 = { contains: (n) => n === dlgEl2, focus: () => focusLog2.push('dialog') }
    const attach2 = (tree) => {
      const dlg = h2.findAll(tree, (n) => n.props?.role === 'dialog')[0]
      if (dlg?.props?.ref) dlg.props.ref.current = dlgEl2
    }
    panelCmd.resolve().run()
    h2.render('l2', QuickComp, { sessionId: 's1' }, attach2)
    h2.render('l2', QuickComp, { sessionId: 's1' }, attach2)
    assert.equal(rafQueue2.size, 1)
    assert.equal(focusLog2.length, 1)
    for (const [, cb] of [...rafQueue2.entries()]) cb()
    rafQueue2.clear()

    // Flip sessionAuto.supported false -> true while popover remains open
    liveDirReady = true
    liveDirState = { ...liveDirState, current: { provider: 'wb', model: 'ds', reasoningEffort: 'high' } }
    for (const fn of [...liveListeners]) fn()
    h2.render('l2', QuickComp, { sessionId: 's1' }, attach2)
    assert.equal(rafQueue2.size, 1, 'sessionAuto.supported false -> true while open must trigger extra rAF calibration')
    assert.equal(focusLog2.length, 1, 'sessionAuto.supported flip must NOT disturb focus')
    const pendingId = [...rafQueue2.keys()][0]
    panelCmd.resolve().run()
    h2.render('l2', QuickComp, { sessionId: 's1' }, attach2)
    assert.ok(cancelled2.includes(pendingId), 'closing popover cancels pending recalibration rAF')
  } finally {
    h2.restore()
  }
})

// ============================================================================
// RUNNER
// ============================================================================
for (const t of tests) {
  try {
    await t.fn()
    passed++
    console.log(`  PASS  ${t.name}`)
  } catch (err) {
    failed++
    console.error(`  FAIL  ${t.name}`)
    console.error(`        ${err?.stack || err}`)
  }
}

console.log(`\n========================================`)
console.log(`v3 Suite Summary: ${passed}/${tests.length} passed, ${failed} failed (incl. 635 fuzz invariants)`)
console.log(`========================================`)
if (failed > 0) process.exit(1)
