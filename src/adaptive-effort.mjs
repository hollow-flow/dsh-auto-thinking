// adaptive-effort.mjs v3.2.0 — Universal KV-Cache-Aware Adaptive Effort Router
// Supports OpenAI (GPT-5/o3/o4-mini), Anthropic (Claude), Google (Gemini), DeepSeek, Kimi, Qwen, GLM,
// OpenRouter, and native DSH Cordis plugins with strict auto opt-in, lock-after-first-turn KV safety,
// presets, large-context complex turn-1 breakout, user correction escalation, and live usage telemetry.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { mapLogicalEffortToSupported, normalizeEffortAlias } from './effort-map.mjs'
import {
  EFFORT_RANK,
  isToolMessage,
  normalizeToolError,
  extractToolCallId,
  updateToolErrorState,
  evaluateToolPhase,
} from './phase-router.mjs'

const KEY_VERSION = 'v3.1'
const ROUTER_VERSION = 'v3.2.0'
const MAX_TELEMETRY_MODELS = 100
const STATIC_HIGH_EST_REASONING_TOKENS = 2400

export const PRESETS = Object.freeze({
  balanced: Object.freeze({}),
  fast: Object.freeze({
    shortCodingEffort: 'none',
    deepEffort: 'medium',
  }),
  deep: Object.freeze({
    shortSimpleEffort: 'none',
    shortCodingEffort: 'medium',
    deepEffort: 'high',
  }),
})

const ESTIMATED_REASONING_BUDGET = Object.freeze({
  none: 0,
  off: 0,
  minimal: 120,
  low: 320,
  medium: 1000,
  high: STATIC_HIGH_EST_REASONING_TOKENS,
  xhigh: 3600,
  max: 4000,
})

export const DEFAULTS = Object.freeze({
  enabled: true,
  preset: 'balanced',
  models: ['*'],
  strictAutoMode: true,
  lockAfterFirstTurn: true,
  kvBucketIsolated: true,
  plannerExecutorMode: 'off', // 'off' (lock-after-first-turn) | 'conservative' (requires kvBucketIsolated=false)
  executorEffort: 'medium',
  midRestartToolEffort: 'medium',
  downshiftMinTokens: 8192,
  maxEscalationsPerSession: 1,
  maxDownshiftsPerSession: 1,
  capMaxTo: 'low',
  shortSimpleEffort: 'none',
  shortCodingEffort: 'low',
  longSessionDefaultEffort: 'low',
  deepEffort: 'high',
  cacheProtectTokens: 24000,
  hysteresisMinTokens: 1500,
  shortMinHoldTurns: 2,
  translateLowMinChars: 450,
  adaptiveWhenClientSendsHighInShort: false,
  adaptiveWhenClientSendsLowInShort: false,
  allowModelPairSwitch: false,
  maxSessions: 200,
  sessionTtlMs: 30 * 60 * 1000,
  providerProfiles: {},
})

const VALID_EFFORTS = new Set(['none', 'low', 'medium', 'high', 'max'])

// Explicit user inline `#tag` triggers (allowed anywhere outside code fences/quotes)
const HASH_TAG_MAX = /(?:^|\s)(?:#max|#极致)(?:\s|$)/i
const HASH_TAG_HIGH = /(?:^|\s)(?:#deep|#high|#深度)(?:\s|$)/i
const HASH_TAG_LOW = /(?:^|\s)#low(?:\s|$)/i
const HASH_TAG_NONE = /(?:^|\s)(?:#fast|#none|#极速|#关思考)(?:\s|$)/i

// Natural-language directive triggers (checked ONLY on short unquoted boundary lines — prevents pasted log false positives)
const PHRASE_TAG_MAX = /极限推理|极致思考/i
const PHRASE_TAG_HIGH = /深度思考|仔细思考|认真分析|深度分析|详细推演/i
const PHRASE_TAG_NONE = /关闭思考|不要思考|别想太多直接答/i
const LOG_LINE_PREFIX_RE = /^(?:\[?(?:INFO|WARN|WARNING|ERROR|DEBUG|TRACE|FATAL)\]?|\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2})/i
const QUOTED_LINE_RE = /^[\s>"'“「『`]/
const USER_RETRY_RE =
  /(?:不对|错了|还是报错|还是不行|没解决|没有解决|重新分析|再仔细看|你理解错了|still\s+broken|didn['’]t\s+work|does\s+not\s+work|still\s+fails|wrong\s+answer)/i

// Strip harness-injected system reminder / skill / context blocks before intent scoring
const INJECTED_BLOCKS_RE =
  /<(system-reminder|available_skills|skill_content|compacted-summary|referenced-sessions|turn_context)>[\s\S]*?<\/\1>/gi

// Stack trace / runtime crash strong signal (+3)
const TRACE_RE =
  /Traceback \(most recent call last\)|^\s+at\s+.+\.(?:js|mjs|cjs|ts|tsx|py|cs|go|java):\d+|(?:NullReference|InvalidOperation|Unhandled|Segmentation|StackOverflow|OutOfMemory)(?:Exception|Error)|ECONNREFUSED|ERR_MODULE_NOT_FOUND|error CS\d+/m

// Code modification / engineering action verbs (guard out of simple fast-path)
const CODE_ACTION_RE =
  /写一个|写个|编写|实现一个|帮我写|写一段|修改.{0,12}(?:文件|代码|配置|脚本|函数|方法|逻辑|接口)|改一下.{0,12}(?:代码|脚本|配置|文件|函数|方法|逻辑|接口)|改写代码|重构(?!这个词|英文|怎么读|是什么|的意思)|排查|排错|调试|修复|修掉|修一下|解决.{0,12}(?:报错|bug|问题|死锁|竞态|崩溃|泄漏)|优化.{0,12}(?:性能|速度|内存|代码|sql|延迟|查询)|设计.{0,18}(?:方案|架构|协议|系统|表结构|数据库|接口|机制|流程)|(?:架构|系统|协议|方案)设计|搭建|构建.{0,12}(?:系统|平台|服务|架构|框架)|压测|安全审计|数学证明|推导证明|写脚本|写函数|debug|refactor|implement|fix\s+(?:the|this|my)|write\s+a\s+(?:script|function|class|program)|build\s+a/i

// Incremental / light coding edits (classified to low)
const LIGHT_CODING_RE =
  /写一个|写个|编写|实现|帮我写|写一段|生成.{0,10}(?:脚本|代码|正则|sql|配置|json|yaml)|改一下|修改|修复|排查|报错|为什么会报错|怎么写|代码示例|脚本怎么写|封装|解析|批量处理|写个正则|(?:补一个|补个|加一个|加个|加上|增加|支持).{0,20}(?:支持|功能|参数|选项|字段|方法|回调|校验|超时|重试|日志|异常|错误|[a-zA-Z_]\w*\(\))|(?:这个函数|这段代码|这个方法|这个类|这个脚本).{0,16}(?:补|加|改|换|修|删|优)|把.{1,16}(?:改成|换成).{1,16}(?:代码|函数|异步|并发|接口)/i

// Multi-artifact deliverable requests
const MULTI_ARTIFACT_RE =
  /(?:给出|输出|提供|生成|写出).{0,20}(?:schema|接口定义|时序图|流程图|架构图|完整代码|完整方案|代码和测试)|(?:同时|并且|并给出|外加).{0,16}(?:方案|代码|配置|测试|架构|压测)/i

// Technical selection / architectural trade-off comparison (not simple factual diff)
const SELECTION_COMPARE_RE =
  /对比.{0,24}(?:选型|推荐|怎么选|方案|压测|落地方案|生产)|技术选型|选型建议|优缺点并给出建议/i

// Pure translation / polish / summary (checked on firstLine only to prevent body pollution)
const TRANSLATE_SUMMARIZE_RE =
  /(?:翻译|译成|翻成|中译英|英译中|润色|改写得更|概括|总结一下|总结下面|总结这段|提炼要点|精简一下|缩写)/i

// Guarded simple factual lookup / 1-line explanation / path & port queries
const SIMPLE_FACT_RE =
  /(?:一句话|简短|简单|通俗|两句话).{0,8}(?:解释|说明|介绍|概括|说清)|^什么是.{1,28}[？?]?$|^.{1,22}(?:是什么|是干嘛的|干什么用|啥意思|什么意思|怎么读|英文怎么说)[？?]?$|^.{1,20}(?:和|与|跟|vs\.?)\s*.{1,20}(?:有什么区别|的区别|区别是什么|区别在哪)[？?]?$|(?:在哪个路径|默认路径|默认配置文件在|在哪儿|在哪里|端口是多少|端口默认是多少|默认端口|用什么命令|命令是什么|怎么查|怎么看|怎么清|怎么关|怎么开|费电不|要钱吗|收费吗|支持吗|好不好用)/i

// System / architecture / protocol design strong signal (+2)
const DESIGN_SYSTEM_RE =
  /(?:设计|构建|搭建|规划|制定|改造|重构|评审|审查|给出|输出).{0,32}(?:方案|架构|协议|系统|引擎|模块|框架|机制|策略|模型|算法|数据结构|数据库|表结构|索引|缓存|桥接|网关|流水线|调度器|队列|服务)|(?:架构|系统|协议|方案)设计/i

// Hardcore engineering constraint vocabulary (+1 per distinct hit, capped at +4)
const CONSTRAINT_TERMS = [
  '幂等', '背压', '限流', '断线重连', '重连', '状态机', '一致性', '退避', '熔断', '降级',
  '竞态', '容错', '死锁', '并发', '分布式', '防重入', '单飞', '事务', '高可用', '零拷贝',
  '线程安全', '原子', '内存泄漏', '根因', '排错', '调试', '安全审计', '性能调优', '压测',
  '迁移', '选型', '离线同步', '冲突合并', '增量拉取', '弱网', '分片', '负载均衡', '消息队列',
  'qps', 'tps', 'p99', 'raft', 'paxos', 'redlock', 'fencing', 'watchdog',
  'deadlock', 'race condition', 'backpressure', 'idempotent', 'rate limit',
  'state machine', 'distributed', 'concurrency', 'architecture', 'refactor', 'benchmark', 'root cause',
]

const HEAVY_MATH_RE = /数学证明|推导证明|严格证明|复杂度证明|动态规划状态转移|博弈论均衡|贝叶斯推导/i
const LIGHT_CALC_RE = /公式|至少需要多少|算一下|计算一下|时间复杂度|空间复杂度|概率是多少/i

/**
 * Strip a trailing `:auto` virtual model suffix (case-insensitive) from JSON body model IDs.
 */
export function stripAutoSuffix(model) {
  const raw = String(model || '')
  if (/:auto$/i.test(raw)) {
    return { cleanModel: raw.slice(0, -5), hasAutoSuffix: true }
  }
  return { cleanModel: raw, hasAutoSuffix: false }
}

/**
 * Match a model ID against a configured allowlist (supports exact match, '*', or simple glob '*').
 */
export function matchesModelFilter(model, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return true
  const lower = String(model || '').toLowerCase()
  for (const rawPat of patterns) {
    if (typeof rawPat !== 'string' || !rawPat) continue
    const pat = rawPat.trim().toLowerCase()
    if (pat === '*') return true
    if (!pat.includes('*')) {
      if (pat === lower) return true
      continue
    }
    const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
    if (new RegExp(`^${escaped}$`, 'i').test(lower)) return true
  }
  return false
}

export function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const p of content) {
    if (!p || typeof p !== 'object') continue
    if (typeof p.text === 'string') {
      out += (out ? '\n' : '') + p.text
    } else if (p.type === 'input_text' && typeof p.text === 'string') {
      out += (out ? '\n' : '') + p.text
    }
  }
  return out
}

function estimateStringTokens(s) {
  if (!s) return 0
  let ascii = 0
  let nonAscii = 0
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 128) ascii++
    else nonAscii++
  }
  return Math.ceil(ascii / 3.8 + nonAscii * 0.65)
}

/**
 * Estimate prompt token count across messages, tools, optional system string, and DSH toolHistory.
 */
export function estimateRequestTokens(messages, tools, extra = null) {
  let total = 0
  if (typeof extra === 'string' && extra.length > 0) {
    total += 6 + estimateStringTokens(extra)
  } else if (extra && typeof extra === 'object') {
    if (typeof extra.system === 'string' && extra.system.length > 0) {
      total += 6 + estimateStringTokens(extra.system)
    }
    if (extra.toolHistory) {
      total += estimateStringTokens(JSON.stringify(extra.toolHistory))
    }
  }
  if (Array.isArray(messages)) {
    for (const m of messages) {
      total += 6
      if (typeof m?.content === 'string') total += estimateStringTokens(m.content)
      else if (Array.isArray(m?.content)) {
        for (const p of m.content) {
          if (!p || typeof p !== 'object') continue
          if (typeof p.text === 'string') total += estimateStringTokens(p.text)
          else if (p.type === 'image_url' || p.type === 'image') total += 600
          else if (p.type === 'tool_result') total += estimateStringTokens(extractText(p.content))
          else if (p.type === 'tool-call' || p.type === 'tool_use') {
            total += estimateStringTokens(String(p.name || '')) + estimateStringTokens(typeof p.arguments === 'string' ? p.arguments : JSON.stringify(p.input ?? ''))
          } else if (p.type === 'file') {
            total += 40
          }
        }
      } else if (typeof m?.output === 'string') {
        total += estimateStringTokens(m.output)
      }
      if (Array.isArray(m?.parts)) {
        for (const p of m.parts) {
          if (typeof p?.text === 'string') total += estimateStringTokens(p.text)
          else if (p?.functionResponse) total += estimateStringTokens(JSON.stringify(p.functionResponse))
        }
      }
      if (m?.tool_calls) total += estimateStringTokens(JSON.stringify(m.tool_calls))
    }
  }
  if (Array.isArray(tools) && tools.length) {
    total += estimateStringTokens(JSON.stringify(tools))
  }
  return total
}

function normalizeEffort(raw) {
  if (!raw || typeof raw !== 'string') return null
  const v = raw.trim().toLowerCase()
  if (v === 'auto') return 'auto'
  const alias = normalizeEffortAlias(v)
  if (alias === 'none') return 'none'
  if (alias === 'minimal') return 'low'
  if (alias === 'xhigh') return 'high'
  if (alias && VALID_EFFORTS.has(alias)) return alias
  return v
}

function stripInjectedBlocks(text) {
  if (!text) return ''
  return text.replace(INJECTED_BLOCKS_RE, '').trim()
}

function stripCodeAndQuotesForTagScan(text) {
  if (!text) return ''
  // Remove fenced code blocks, inline code spans, and markdown blockquotes
  const noFences = text.replace(/```[\s\S]*?```/g, ' ')
  const noInline = noFences.replace(/`[^`\n]*`/g, ' ')
  return noInline
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join('\n')
}

function stripQuotedSubstrings(line) {
  return line
    .replace(/"[^"]*"/g, ' ')
    .replace(/'[^']*'/g, ' ')
    .replace(/“[^”]*”/g, ' ')
    .replace(/「[^」]*」/g, ' ')
    .replace(/『[^』]*』/g, ' ')
}

/**
 * Detect explicit user override tags without false-triggering on pasted logs, code blocks, or quoted prose (Y10/Defect #9).
 */
export function detectExplicitUserTag(userText, cfg) {
  if (!userText) return null
  const cleaned = stripCodeAndQuotesForTagScan(userText)
  const nonEmptyLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (nonEmptyLines.length === 0) return null

  // 1. Explicit `#tag` directives — exclude log lines, quoted lines, and quoted substrings (Defect #9)
  const tagSafeText = nonEmptyLines
    .filter((line) => !QUOTED_LINE_RE.test(line) && !LOG_LINE_PREFIX_RE.test(line))
    .map((line) => stripQuotedSubstrings(line))
    .join('\n')

  if (HASH_TAG_MAX.test(tagSafeText)) return { effort: 'max', reason: 'user_tag_max' }
  if (HASH_TAG_HIGH.test(tagSafeText)) return { effort: cfg.deepEffort, reason: 'user_tag_high' }
  if (HASH_TAG_LOW.test(tagSafeText)) return { effort: 'low', reason: 'user_tag_low' }
  if (HASH_TAG_NONE.test(tagSafeText)) return { effort: 'none', reason: 'user_tag_none' }

  // 2. Natural-language Chinese triggers ONLY on short, unquoted, non-log boundary lines (first or last line)
  const candidates =
    nonEmptyLines.length === 1
      ? [nonEmptyLines[0]]
      : [nonEmptyLines[0], nonEmptyLines[nonEmptyLines.length - 1]]

  for (const rawLine of candidates) {
    if (rawLine.length > 120) continue
    if (QUOTED_LINE_RE.test(rawLine) || LOG_LINE_PREFIX_RE.test(rawLine)) continue
    const unquoted = stripQuotedSubstrings(rawLine)
    if (PHRASE_TAG_MAX.test(unquoted)) return { effort: 'max', reason: 'user_tag_max' }
    if (PHRASE_TAG_HIGH.test(unquoted)) return { effort: cfg.deepEffort, reason: 'user_tag_high' }
    if (PHRASE_TAG_NONE.test(unquoted)) return { effort: 'none', reason: 'user_tag_none' }
  }
  return null
}

/**
 * Detect explicit human correction / retry frustration on short unquoted non-log user messages (<= 160 chars).
 * Ignores fenced code blocks, inline code, blockquotes, log lines, and quoted substrings to prevent false triggers.
 */
export function detectUserRetryFeedback(userText) {
  if (!userText || typeof userText !== 'string') return false
  const trimmed = userText.trim()
  if (!trimmed || trimmed.length > 160) return false
  const cleaned = stripCodeAndQuotesForTagScan(trimmed)
  const safeLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((line) => !QUOTED_LINE_RE.test(line) && !LOG_LINE_PREFIX_RE.test(line))
    .map((line) => stripQuotedSubstrings(line))
  if (safeLines.length === 0) return false
  const safeText = safeLines.join('\n').trim()
  if (!safeText || safeText.length > 160) return false
  return USER_RETRY_RE.test(safeText)
}

function stripUndefinedFields(obj) {
  const out = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

function resolvePresetConfig(rawMerged) {
  const clean = stripUndefinedFields(rawMerged)
  const rawPreset = typeof clean.preset === 'string' ? clean.preset.trim().toLowerCase() : 'balanced'
  const presetName = Object.hasOwn(PRESETS, rawPreset) ? rawPreset : 'balanced'
  return {
    ...DEFAULTS,
    ...PRESETS[presetName],
    ...clean,
    preset: presetName,
  }
}

function parseUsageOutcome(usage) {
  if (!usage || typeof usage !== 'object') return null
  const u = usage.usage || usage.usageMetadata || usage.response?.usage || usage
  if (!u || typeof u !== 'object') return null

  let inputTokens = 0
  let cachedTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0

  // 1. Anthropic Messages API: input_tokens excludes cache_read/cache_creation
  if (
    typeof u.input_tokens === 'number' &&
    typeof u.prompt_tokens !== 'number' &&
    (typeof u.cache_read_input_tokens === 'number' || typeof u.cache_creation_input_tokens === 'number')
  ) {
    const baseIn = Number(u.input_tokens || 0)
    const cacheRead = Number(u.cache_read_input_tokens || 0)
    const cacheCreate = Number(u.cache_creation_input_tokens || 0)
    inputTokens = baseIn + cacheRead + cacheCreate
    cachedTokens = cacheRead
    outputTokens = Number(u.output_tokens ?? u.outputTokens ?? u.output ?? 0)
    reasoningTokens = Number(u.output_tokens_details?.reasoning_tokens ?? u.reasoningTokens ?? u.reasoning ?? 0)
  }
  // 2. Google Gemini usageMetadata
  else if (typeof u.promptTokenCount === 'number') {
    inputTokens = Number(u.promptTokenCount || 0)
    cachedTokens = Number(u.cachedContentTokenCount || 0)
    outputTokens = Number(u.candidatesTokenCount ?? 0)
    reasoningTokens = Number(u.thoughtsTokenCount ?? 0)
  }
  // 3. Normalized camelCase (DSH TokenUsage / generic telemetry)
  // Real DSH TokenUsage defines `inputTokens` as uncached input ONLY when `cacheReadTokens`/`cacheWriteTokens` are present.
  else if (
    typeof u.inputTokens === 'number' ||
    typeof u.promptTokens === 'number' ||
    (typeof u.prompt_tokens !== 'number' && (typeof u.cacheReadTokens === 'number' || typeof u.cacheWriteTokens === 'number'))
  ) {
    const hasDshCacheSplit =
      typeof u.prompt_tokens !== 'number' && (typeof u.cacheReadTokens === 'number' || typeof u.cacheWriteTokens === 'number')
    if (hasDshCacheSplit) {
      const cacheRead = Math.max(0, Number(u.cacheReadTokens || 0))
      const cacheWrite = Math.max(0, Number(u.cacheWriteTokens || 0))
      inputTokens = Number(u.inputTokens ?? u.promptTokens ?? 0) + cacheRead + cacheWrite
      cachedTokens = cacheRead
    } else {
      inputTokens = Number(u.inputTokens ?? u.promptTokens ?? 0)
      cachedTokens = Math.max(
        Number(u.cachedTokens ?? 0),
        Number(u.cacheRead ?? 0),
        Number(u.prompt_tokens_details?.cached_tokens ?? 0),
        Number(u.input_tokens_details?.cached_tokens ?? 0),
        Number(u.prompt_cache_hit_tokens ?? 0),
        Number(u.cache_read_input_tokens ?? 0),
      )
    }
    outputTokens = Number(u.outputTokens ?? u.completionTokens ?? u.output_tokens ?? u.completion_tokens ?? 0)
    reasoningTokens = Number(
      u.reasoningTokens ??
        u.completion_tokens_details?.reasoning_tokens ??
        u.output_tokens_details?.reasoning_tokens ??
        u.reasoning ??
        0,
    )
  }
  // 4. DSH pi-ai usage shape ({ input, output, cacheRead, cacheWrite, reasoning })
  else if (typeof u.input === 'number' && typeof u.prompt_tokens !== 'number' && typeof u.input_tokens !== 'number') {
    const cacheRead = Math.max(Number(u.cacheRead ?? 0), Number(u.cachedTokens ?? 0), Number(u.cache_read_input_tokens ?? 0))
    const cacheWrite = Math.max(Number(u.cacheWrite ?? 0), Number(u.cache_creation_input_tokens ?? 0))
    inputTokens = Number(u.input || 0) + cacheRead + cacheWrite
    cachedTokens = cacheRead
    outputTokens = Number(u.output ?? u.outputTokens ?? 0)
    reasoningTokens = Number(u.reasoning ?? u.reasoningTokens ?? 0)
  }
  // 5. OpenAI Chat / DeepSeek / OpenAI Responses / Hybrid relays
  else if (typeof u.prompt_tokens === 'number' || typeof u.input_tokens === 'number') {
    inputTokens = Number(u.prompt_tokens ?? u.input_tokens ?? 0)
    cachedTokens = Math.max(
      Number(u.prompt_tokens_details?.cached_tokens ?? 0),
      Number(u.input_tokens_details?.cached_tokens ?? 0),
      Number(u.prompt_cache_hit_tokens ?? 0),
      Number(u.cache_read_input_tokens ?? 0),
      Number(u.cacheRead ?? 0),
      Number(u.cached_tokens ?? 0),
    )
    outputTokens = Number(u.completion_tokens ?? u.output_tokens ?? u.output ?? 0)
    reasoningTokens = Number(
      u.completion_tokens_details?.reasoning_tokens ??
        u.output_tokens_details?.reasoning_tokens ??
        u.reasoning_tokens ??
        u.reasoningTokens ??
        u.reasoning ??
        0,
    )
  } else {
    return null
  }

  const safeInput = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0)
  const safeCached = Math.max(0, Math.min(safeInput, Number.isFinite(cachedTokens) ? cachedTokens : 0))
  const safeOutput = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0)
  const safeReasoning = Math.max(0, Number.isFinite(reasoningTokens) ? reasoningTokens : 0)

  return {
    inputTokens: safeInput,
    cachedTokens: safeCached,
    outputTokens: safeOutput,
    reasoningTokens: safeReasoning,
    hitRate: safeInput > 0 ? Number((safeCached / safeInput).toFixed(4)) : 0,
  }
}

function normalizeForKey(text, maxLen) {
  return stripInjectedBlocks(text)
    .replace(/第\s*\d+\s*\/\s*\d+\s*轮/g, '第X/Y轮')
    .replace(/总进度\s*\d+%/g, '总进度X%')
    .replace(/\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}[^\s]*/g, 'TS')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

function computeSessionKey(model, messages, provider = '', explicitSystem = '') {
  let firstSys = explicitSystem ? normalizeForKey(explicitSystem, 500) : ''
  let firstUser = ''
  for (const m of messages) {
    if (!firstSys && (m?.role === 'system' || m?.role === 'developer')) {
      firstSys = normalizeForKey(extractText(m.content), 500)
    }
    if (!firstUser && m?.role === 'user' && !isToolMessage(m)) {
      const cleaned = normalizeForKey(extractText(m.content), 400)
      if (cleaned) firstUser = cleaned
    }
    if (firstSys && firstUser) break
  }
  const h = crypto
    .createHash('sha1')
    .update(`${KEY_VERSION}\0${provider}\0${model}\0${firstSys}\0${firstUser}`)
    .digest('hex')
  return h.slice(0, 12)
}

function computeExplicitSessionKey(model, provider, explicitId, prefix = 'sid') {
  const h = crypto
    .createHash('sha1')
    .update(`${KEY_VERSION}\0${prefix}\0${provider}\0${model}\0${explicitId}`)
    .digest('hex')
  return `${prefix}:${h.slice(0, 12)}`
}

function latestUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role !== 'user' || isToolMessage(m)) continue
    const cleaned = stripInjectedBlocks(extractText(m.content))
    if (cleaned) return cleaned
  }
  return ''
}

function firstUserText(messages) {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m?.role !== 'user' || isToolMessage(m)) continue
    const cleaned = stripInjectedBlocks(extractText(m.content))
    if (cleaned) return cleaned
  }
  return ''
}

export function hasPriorAssistant(messages) {
  return messages.some(
    (m) => m?.role === 'assistant' || m?.role === 'model' || m?.type === 'function_call',
  )
}

/**
 * Compute deterministic 12-char fingerprints for assistant messages in `messages`
 * so hash-fallback sessions can verify conversation lineage across normal user & tool turns (R4 Blocker #4).
 */
function assistantMessageSig(m) {
  if (!m || typeof m !== 'object') return ''
  const parts = []
  if (typeof m.id === 'string' && m.id) parts.push(`id:${m.id}`)
  const txt = extractText(m.content)
  if (txt) parts.push(`txt:${txt.slice(0, 200)}`)
  if (Array.isArray(m.content)) {
    const tu = m.content.filter((b) => b && (b.type === 'tool_use' || b.type === 'tool-call')).map((b) => `${b.name || ''}:${b.id || ''}`)
    if (tu.length) parts.push(`tu:${tu.join(',')}`)
  }
  if (Array.isArray(m.tool_calls)) {
    parts.push(`tc:${m.tool_calls.map((t) => `${t?.function?.name || ''}:${t?.id || ''}`).join(',')}`)
  }
  if (m.type === 'function_call') parts.push(`fc:${m.name || ''}:${m.call_id || ''}`)
  if (parts.length === 0) return ''
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12)
}

function collectAssistantSigs(messages) {
  const sigs = []
  for (const m of messages) {
    if (m?.role === 'assistant' || m?.role === 'model' || m?.type === 'function_call') {
      const s = assistantMessageSig(m)
      if (s) sigs.push(s)
    }
  }
  return sigs
}

function countConstraintHits(lowerText) {
  let hits = 0
  for (const term of CONSTRAINT_TERMS) {
    if (lowerText.includes(term)) {
      hits++
      if (hits >= 4) break
    }
  }
  return hits
}

function hasMultiConstraints(text) {
  if (/(?:^|\n)\s*1[\.\)、].+\n[\s\S]*?(?:^|\n)\s*2[\.\)、]/m.test(text)) return true
  if (/(?:^|[\s：:])1[\.\)、]\s*\S+.{2,80}2[\.\)、]\s*\S+/.test(text)) return true
  if (text.includes('①') && text.includes('②')) return true
  const dunhao = (text.match(/、/g) || []).length
  if (dunhao >= 2 && /(?:支持|包含|兼顾|处理|实现|满足|具备|需要|要求)/.test(text)) return true
  if (dunhao >= 1 && /[和与及]/.test(text) && /(?:支持|包含|兼顾|处理|实现|满足|具备|需要|要求)/.test(text)) {
    return true
  }
  return false
}

export function classifyShortPrompt(text, cfg) {
  if (!text) return { effort: cfg.shortSimpleEffort, reason: 'short_empty_fast', simpleIntent: true, score: 0 }

  const trimmed = text.trim()
  const lines = trimmed.split(/\r?\n/)
  const firstLine = lines[0].trim()
  const hasCodeFence = trimmed.includes('```')
  const hasTrace = TRACE_RE.test(trimmed)

  // A. Pure translation / polish / summary fast-path (firstLine-only guard)
  if (
    TRANSLATE_SUMMARIZE_RE.test(firstLine) &&
    !CODE_ACTION_RE.test(firstLine) &&
    !MULTI_ARTIFACT_RE.test(firstLine) &&
    !SELECTION_COMPARE_RE.test(firstLine)
  ) {
    const lowThreshold = cfg.translateLowMinChars ?? 450
    if (trimmed.length >= lowThreshold) {
      return { effort: cfg.shortCodingEffort, reason: 'short_translate_low', simpleIntent: true, score: 1 }
    }
    return { effort: cfg.shortSimpleEffort, reason: 'short_translate_fast', simpleIntent: true, score: 0 }
  }

  // B. Guarded simple-intent fast-path
  const lower = trimmed.toLowerCase()
  const hasCodeAction = CODE_ACTION_RE.test(trimmed)
  const hasMultiArt = MULTI_ARTIFACT_RE.test(trimmed)
  const hasSelectionCompare = SELECTION_COMPARE_RE.test(trimmed)
  const hasDesignSig = DESIGN_SYSTEM_RE.test(trimmed)
  const constraintHits = countConstraintHits(lower)
  const isLightCoding = LIGHT_CODING_RE.test(trimmed)
  const isUltraShortChat =
    trimmed.length <= 18 &&
    !hasCodeAction &&
    !isLightCoding &&
    !hasDesignSig &&
    constraintHits === 0 &&
    !hasTrace &&
    !LIGHT_CALC_RE.test(trimmed)
  const isGuardedSimple =
    !hasCodeAction &&
    !isLightCoding &&
    !hasMultiArt &&
    !hasSelectionCompare &&
    !hasTrace &&
    !LIGHT_CALC_RE.test(trimmed) &&
    !HEAVY_MATH_RE.test(trimmed) &&
    trimmed.length <= 140 &&
    SIMPLE_FACT_RE.test(trimmed)

  if (isUltraShortChat || isGuardedSimple) {
    return { effort: cfg.shortSimpleEffort, reason: 'short_simple_guarded_fast', simpleIntent: true, score: 0 }
  }

  // C. Weak-scoring complex intent classifier (score >= 3 -> high, never auto-max)
  let score = 0
  if (hasTrace) score += 3
  if (hasDesignSig) score += 2
  score += constraintHits
  if (hasMultiConstraints(trimmed)) score += 2
  if (hasMultiArt) score += 2
  if (hasSelectionCompare) score += 2
  if (HEAVY_MATH_RE.test(trimmed)) score += 2
  else if (LIGHT_CALC_RE.test(trimmed)) score += 1
  if (trimmed.length >= 800) score += 1
  if (lines.length >= 8 && hasCodeFence) score += 1

  if (score >= 3) {
    return { effort: cfg.deepEffort, reason: `short_complex_scored_${score}`, simpleIntent: false, score }
  }

  if (score >= 2 || hasCodeAction || LIGHT_CODING_RE.test(trimmed) || hasCodeFence) {
    return { effort: cfg.shortCodingEffort, reason: `short_coding_low_${score}`, simpleIntent: false, score }
  }

  return { effort: cfg.shortSimpleEffort, reason: `short_simple_fast_${score}`, simpleIntent: true, score }
}

/**
 * Create a KV-Aware Adaptive Effort Router instance.
 *
 * @param {string|null} [baseDir] Directory containing optional hot-reloaded `adaptive-effort.json`
 * @param {Partial<typeof DEFAULTS>} [inlineOverrides] Optional static config overrides (used by tests & DSH plugin)
 */
export function createAdaptiveRouter(baseDir = null, inlineOverrides = null) {
  const cfgPath = baseDir ? path.join(baseDir, 'adaptive-effort.json') : null
  const cleanInline = stripUndefinedFields(inlineOverrides || {})
  let rawCfg = { ...cleanInline }
  let cfg = resolvePresetConfig(rawCfg)
  let cfgMtime = -1
  let cfgSize = -1
  let cfgIno = -1

  const sessions = new Map()
  const telemetryByModel = new Map()
  const telemetryTotals = {
    totalSamples: 0,
    totalInputTokens: 0,
    totalCachedTokens: 0,
    totalOutputTokens: 0,
    totalReasoningTokens: 0,
    estimatedSavedReasoningTokens: 0,
    estimatedSavedReasoningNote: `Heuristic estimate vs static high (${STATIC_HIGH_EST_REASONING_TOKENS} reasoning tokens/turn)`,
  }
  const stats = {
    version: ROUTER_VERSION,
    startedAt: new Date().toISOString(),
    total: 0,
    changed: 0,
    cacheProtected: 0,
    toolChainLocked: 0,
    escalations: 0,
    downshifts: 0,
    byEffort: { none: 0, low: 0, medium: 0, high: 0, max: 0 },
    recent: [],
  }

  function loadConfig() {
    if (!cfgPath) return cfg
    try {
      const st = fs.statSync(cfgPath)
      if (st.mtimeMs === cfgMtime && st.size === cfgSize && st.ino === cfgIno) return cfg
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      rawCfg = { ...stripUndefinedFields(parsed), ...cleanInline }
      cfg = resolvePresetConfig(rawCfg)
      cfgMtime = st.mtimeMs
      cfgSize = st.size
      cfgIno = st.ino
    } catch {
      rawCfg = { ...cleanInline }
      cfg = resolvePresetConfig(rawCfg)
      cfgMtime = -1
      cfgSize = -1
      cfgIno = -1
    }
    return cfg
  }

  function resolveEffectiveConfig(_baseCfg, provider, cleanModel, ctxOpts) {
    const profiles = _baseCfg.providerProfiles && typeof _baseCfg.providerProfiles === 'object' ? _baseCfg.providerProfiles : {}
    const prof = (provider && profiles[provider]) || profiles[cleanModel] || null
    if (!prof && !ctxOpts?.configOverrides) return _baseCfg
    return resolvePresetConfig({
      ...rawCfg,
      ...stripUndefinedFields(prof || {}),
      ...stripUndefinedFields(ctxOpts?.configOverrides || {}),
    })
  }

  function touchSession(key, next) {
    const c = loadConfig()
    const limit = Math.max(1, Number(c.maxSessions || 200))
    if (sessions.has(key)) sessions.delete(key)
    sessions.set(key, { ...next, updatedAt: Date.now() })
    while (sessions.size > limit) {
      const oldest = sessions.keys().next().value
      sessions.delete(oldest)
    }
  }

  function getSession(key) {
    const entry = sessions.get(key)
    if (!entry) return null
    const c = loadConfig()
    const ttl = Math.max(1000, Number(c.sessionTtlMs || 30 * 60 * 1000))
    if (Date.now() - entry.updatedAt > ttl) {
      sessions.delete(key)
      return null
    }
    return entry
  }

  function record(decision) {
    stats.total++
    if (decision.changed) stats.changed++
    if (decision.reason.includes('kv_') || decision.reason === 'session_first_turn_lock') stats.cacheProtected++
    if (decision.reason.includes('tool_chain')) stats.toolChainLocked++
    if (
      decision.reason === 'tool_chain_error_escalate' ||
      decision.reason === 'deferred_tool_error_escalate' ||
      decision.reason === 'user_retry_escalate'
    ) {
      stats.escalations++
    }
    if (decision.reason === 'phase_conservative_downshift') stats.downshifts++
    const bucket = decision.logicalEffort || decision.effort || 'none'
    stats.byEffort[bucket] = (stats.byEffort[bucket] || 0) + 1
    stats.recent.push({
      ts: new Date().toISOString(),
      model: decision.model,
      from: decision.requested ?? null,
      to: decision.effort,
      logical: decision.logicalEffort,
      reason: decision.reason,
      estTok: decision.estTokens,
      msgs: decision.msgs,
      sessionKey: decision.sessionKey,
      cacheWarn: decision.cacheWarn || false,
      phaseDecision: decision.phaseDecision || null,
    })
    if (stats.recent.length > 80) stats.recent.shift()
  }

  function recordOutcome({ provider = '', model = '', sessionKey = null, effort = null, prevEffort = null, estTokens = 0, usage = null } = {}) {
    const parsed = parseUsageOutcome(usage)
    if (!parsed) return null

    telemetryTotals.totalSamples++
    telemetryTotals.totalInputTokens += parsed.inputTokens
    telemetryTotals.totalCachedTokens += parsed.cachedTokens
    telemetryTotals.totalOutputTokens += parsed.outputTokens
    telemetryTotals.totalReasoningTokens += parsed.reasoningTokens

    const normEffort = normalizeEffort(effort)
    const budget = normEffort && Object.hasOwn(ESTIMATED_REASONING_BUDGET, normEffort) ? ESTIMATED_REASONING_BUDGET[normEffort] : null
    if (budget !== null && budget < STATIC_HIGH_EST_REASONING_TOKENS) {
      telemetryTotals.estimatedSavedReasoningTokens += STATIC_HIGH_EST_REASONING_TOKENS - budget
    }

    const pmKey = `${provider || 'unknown'}/${model || 'unknown'}`
    let pm = telemetryByModel.get(pmKey)
    if (!pm) {
      pm = {
        provider: provider || 'unknown',
        model: model || 'unknown',
        samples: 0,
        totalInputTokens: 0,
        totalCachedTokens: 0,
        totalOutputTokens: 0,
        totalReasoningTokens: 0,
        sameEffort: { samples: 0, inputTokens: 0, cachedTokens: 0, avgHitRate: 0 },
        crossEffort: { samples: 0, inputTokens: 0, cachedTokens: 0, avgHitRate: 0 },
        crossQualified: { samples: 0, inputTokens: 0, cachedTokens: 0, avgHitRate: 0 },
        empiricallyShared: false,
      }
      telemetryByModel.set(pmKey, pm)
      while (telemetryByModel.size > MAX_TELEMETRY_MODELS) {
        telemetryByModel.delete(telemetryByModel.keys().next().value)
      }
    } else {
      // Refresh LRU insertion order
      telemetryByModel.delete(pmKey)
      telemetryByModel.set(pmKey, pm)
    }

    pm.samples++
    pm.totalInputTokens += parsed.inputTokens
    pm.totalCachedTokens += parsed.cachedTokens
    pm.totalOutputTokens += parsed.outputTokens
    pm.totalReasoningTokens += parsed.reasoningTokens

    const normPrev = prevEffort !== undefined && prevEffort !== null && prevEffort !== '' ? normalizeEffort(prevEffort) : null
    if (normPrev && normEffort) {
      const bucket = normPrev === normEffort ? pm.sameEffort : pm.crossEffort
      bucket.samples++
      bucket.inputTokens += parsed.inputTokens
      bucket.cachedTokens += parsed.cachedTokens
      bucket.avgHitRate = bucket.inputTokens > 0 ? Number((bucket.cachedTokens / bucket.inputTokens).toFixed(4)) : 0

      if (normPrev !== normEffort && parsed.inputTokens >= 2048) {
        pm.crossQualified.samples++
        pm.crossQualified.inputTokens += parsed.inputTokens
        pm.crossQualified.cachedTokens += parsed.cachedTokens
        pm.crossQualified.avgHitRate =
          pm.crossQualified.inputTokens > 0
            ? Number((pm.crossQualified.cachedTokens / pm.crossQualified.inputTokens).toFixed(4))
            : 0
        pm.empiricallyShared = pm.crossQualified.samples >= 2 && pm.crossQualified.avgHitRate >= 0.6
      }
    }

    return {
      key: pmKey,
      sessionKey,
      estTokens,
      ...parsed,
      empiricallyShared: pm.empiricallyShared,
    }
  }

  function buildTelemetrySnapshot() {
    const byModel = {}
    for (const [k, v] of telemetryByModel.entries()) {
      byModel[k] = {
        ...v,
        avgHitRate: v.totalInputTokens > 0 ? Number((v.totalCachedTokens / v.totalInputTokens).toFixed(4)) : 0,
        sameEffort: { ...v.sameEffort },
        crossEffort: { ...v.crossEffort },
        crossQualified: { ...v.crossQualified },
      }
    }
    return {
      ...telemetryTotals,
      observedCacheHitRate:
        telemetryTotals.totalInputTokens > 0
          ? Number((telemetryTotals.totalCachedTokens / telemetryTotals.totalInputTokens).toFixed(4))
          : 0,
      byModel,
    }
  }

  /**
   * Route a single normalized request body.
   *
   * @param {object} body Request body (`model`, `messages`, optional `system`, `tools`, `toolHistory`, `reasoning_effort`, `max_tokens`, `prompt_cache_key`, `previous_response_id`)
   * @param {{ provider?: string, forceAuto?: boolean, supportedEfforts?: Array<string|{id:string}>, strictAutoMode?: boolean, sessionId?: string, responseChainId?: string, forbidEnableThinkingMidToolChain?: boolean, configOverrides?: object }} [ctxOpts]
   */
  function route(body, ctxOpts = {}) {
    const baseCfg = loadConfig()
    const rawModel = String(body.model || '')
    const { cleanModel, hasAutoSuffix } = stripAutoSuffix(rawModel)
    const provider = String(ctxOpts.provider || body._provider || '')
    const c = resolveEffectiveConfig(baseCfg, provider, cleanModel, ctxOpts)

    const rawRequested = body.reasoning_effort ?? body.reasoning?.effort ?? body.reasoningEffort ?? null
    const requested = normalizeEffort(rawRequested)
    const messages = Array.isArray(body.messages) ? body.messages : []
    const tools = Array.isArray(body.tools) ? body.tools : []
    const explicitSystem = typeof body.system === 'string' ? body.system : ''
    const toolHistory = ctxOpts.toolHistory ?? body.toolHistory ?? null
    const estTokens = estimateRequestTokens(messages, tools, { system: explicitSystem, toolHistory })

    const strictAuto = ctxOpts.strictAutoMode ?? c.strictAutoMode ?? true
    const isExplicitAuto = hasAutoSuffix || ctxOpts.forceAuto === true || requested === 'auto'
    const modelMatched = isExplicitAuto || matchesModelFilter(cleanModel, c.models)

    const finalize = (logicalEffort, reason, meta = {}) => {
      let finalEffort = logicalEffort
      let mappedMeta = null
      if (Array.isArray(ctxOpts.supportedEfforts) && ctxOpts.supportedEfforts.length > 0 && logicalEffort) {
        mappedMeta = mapLogicalEffortToSupported(logicalEffort, ctxOpts.supportedEfforts, {
          preferHigherOnTie:
            reason === 'tool_chain_error_escalate' ||
            reason === 'deferred_tool_error_escalate' ||
            reason === 'user_retry_escalate',
        })
        if (mappedMeta.effortId) finalEffort = mappedMeta.effortId
      }

      const decision = {
        effort: finalEffort,
        logicalEffort,
        prevEffort: meta.prevEffort ?? null,
        requested: rawRequested,
        changed: finalEffort !== rawRequested || hasAutoSuffix,
        reason,
        estTokens,
        msgs: messages.length,
        model: cleanModel,
        rawModel,
        hasAutoSuffix,
        sessionKey: meta.sessionKey ?? null,
        cacheWarn: meta.cacheWarn || false,
        phaseDecision: meta.phaseDecision || {
          from: meta.prevEffort ?? rawRequested ?? null,
          to: finalEffort,
          reason,
          cacheRisk: meta.cacheWarn ? 'high_manual_cross_bucket' : 'none',
        },
        mapped: mappedMeta,
      }
      if (!meta.skipRecord) record(decision)
      return decision
    }

    if (!c.enabled || !modelMatched || (strictAuto && !isExplicitAuto)) {
      const passthrough = requested === 'auto' ? c.shortCodingEffort : rawRequested
      return finalize(passthrough, 'passthrough', { skipRecord: false })
    }

    // R4 & Y7/Defect #2: Distinguish external sessionId (hash) vs internal pre-normalized responseChainId (use verbatim, NEVER double-hash!)
    const preNormalizedChainKey =
      typeof ctxOpts.responseChainId === 'string' && ctxOpts.responseChainId.trim() ? ctxOpts.responseChainId.trim() : ''
    const explicitId =
      (typeof ctxOpts.sessionId === 'string' && ctxOpts.sessionId.trim()) ||
      (typeof body.sessionId === 'string' && body.sessionId.trim()) ||
      (typeof body.session_id === 'string' && body.session_id.trim()) ||
      (typeof body.prompt_cache_key === 'string' && body.prompt_cache_key.trim()) ||
      ''
    const prevResponseId = typeof body.previous_response_id === 'string' ? body.previous_response_id.trim() : ''

    let sessionKey
    let hasExplicitSessionId = false
    if (explicitId) {
      sessionKey = computeExplicitSessionKey(cleanModel, provider, explicitId, 'sid')
      hasExplicitSessionId = true
    } else if (preNormalizedChainKey) {
      sessionKey = preNormalizedChainKey
      hasExplicitSessionId = true
    } else if (prevResponseId) {
      sessionKey = computeExplicitSessionKey(cleanModel, provider, prevResponseId, 'prev')
      hasExplicitSessionId = true
    } else {
      sessionKey = computeSessionKey(cleanModel, messages, provider, explicitSystem)
    }

    const isContinuationTurn = hasPriorAssistant(messages) || Boolean(prevResponseId)
    let entry = isContinuationTurn ? getSession(sessionKey) : null

    // R4/Blocker #4: Universal hash-fallback lineage check BEFORE all branches!
    // If no explicit sessionId was provided and the cached entry has a recorded `lastAssistantSig`,
    // verify that signature actually appears in the current conversation's assistant history.
    // If not, this is an unrelated conversation sharing the same first prompt -> isolate cleanly!
    const assistantSigs = collectAssistantSigs(messages)
    const latestAssistantSig = assistantSigs.length > 0 ? assistantSigs[assistantSigs.length - 1] : null
    if (entry && !hasExplicitSessionId && entry.lastAssistantSig && !assistantSigs.includes(entry.lastAssistantSig)) {
      entry = null
    }

    const kvIsolated = c.kvBucketIsolated !== false
    const isLargeContext = estTokens >= c.cacheProtectTokens
    const lastMsg = messages[messages.length - 1]
    const userText = latestUserText(messages)

    let effort = requested
    let reason = 'keep'
    let cacheWarn = false
    let nextEscalations = entry?.escalations || 0
    let nextDownshifts = entry?.downshifts || 0
    let nextPendingEscalation = entry?.pendingEscalationEffort || null
    let phaseDecision = null

    const explicitTag = detectExplicitUserTag(userText, c)

    // 0. Auxiliary micro-requests (e.g., title generation: max_tokens <= 80 and <= 2 messages on Turn 1)
    const maxTok = body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens
    if (
      !isContinuationTurn &&
      (!requested || requested === 'auto') &&
      maxTok &&
      maxTok <= 80 &&
      messages.length <= 2 &&
      !isToolMessage(lastMsg)
    ) {
      effort = 'none'
      reason = 'aux_tiny_fast'
    }
    // 1. Explicit user inline tags (highest priority per-turn manual escape hatch)
    else if (explicitTag) {
      effort = explicitTag.effort
      reason = explicitTag.reason
      nextPendingEscalation = null
      if (isLargeContext && kvIsolated && entry && entry.effort !== effort) cacheWarn = true
    }
    // 2. Client explicitly supplied a concrete manual effort (when NOT opting into auto)
    else if (requested && requested !== 'auto' && !isExplicitAuto) {
      const allowLegacyOverride =
        (requested === 'high' && c.adaptiveWhenClientSendsHighInShort) ||
        (requested === 'low' && c.adaptiveWhenClientSendsLowInShort)
      if (!allowLegacyOverride) {
        effort = requested
        reason = requested === 'none' ? 'client_off' : 'client_manual_keep'
        nextPendingEscalation = null // Defect #4: explicit manual override clears stale pending escalation
      }
    }

    if (reason === 'keep') {
      // 3. Tool-call chain continuation: call_id-deduped error escalation + KV-safe lock/phase
      if (isToolMessage(lastMsg)) {
        // R4/Defect #3: Fallback hash collision guard — treat colliding branch as brand-new session
        // (resetting ALL inherited quotas: escalations, downshifts, pendingEscalation, error counts!)
        let effectiveEntry = entry
        if (entry && !hasExplicitSessionId && messages.length <= (entry.lastMsgs || 0)) {
          const cid = extractToolCallId(lastMsg)
          const seen = Array.isArray(entry.seenErrorCallIds) ? entry.seenErrorCallIds : []
          if (!seen.includes(cid)) {
            effectiveEntry = null
            nextEscalations = 0
            nextDownshifts = 0
            nextPendingEscalation = null
          }
        }

        const errState = updateToolErrorState(effectiveEntry, lastMsg)
        if (effectiveEntry) {
          const phase = evaluateToolPhase({
            entry: effectiveEntry,
            estTokens,
            isLargeContext,
            errState,
            cfg: c,
          })
          // R6/Defect #4: On Anthropic, NEVER enable thinking mid-tool-chain whenever prior assistant lacks a thinking block
          // (regardless of whether logical effort was 'none' or low-with-tiny-max_tokens); defer to next fresh user turn!
          if (
            phase.reason === 'tool_chain_error_escalate' &&
            ctxOpts.forbidEnableThinkingMidToolChain === true
          ) {
            effort = effectiveEntry.effort
            reason = 'tool_chain_escalate_deferred_no_thinking_block'
            nextPendingEscalation = phase.effort
            phaseDecision = {
              from: effectiveEntry.effort,
              to: effectiveEntry.effort,
              deferredTo: phase.effort,
              reason,
              cacheRisk: 'none',
            }
          } else {
            effort = phase.effort
            reason = phase.reason
            nextEscalations = phase.escalations
            nextDownshifts = phase.downshifts
            // Defect #4: Once tool loop recovers (no error) or takes any non-deferred branch, clear stale pending escalation!
            if (errState.consecutiveToolErrors === 0 || phase.reason !== 'tool_chain_error_escalate') {
              nextPendingEscalation = null
            }
            phaseDecision = phase.phaseDecision
          }
        } else {
          // Y9: Cold-start / TTL-expired / collision-isolated mid-tool-chain recovery
          if (requested && requested !== 'auto' && requested !== 'max') {
            effort = requested
            reason = 'tool_chain_init_keep'
          } else {
            const firstPrompt = firstUserText(messages)
            const cls = classifyShortPrompt(firstPrompt, c)
            // Keep F5/collision short simple prompt at cls.effort when entry existed before collision,
            // while protecting complex/long cold-recovered tool chains from silently dropping to 'low'.
            if (entry && !hasExplicitSessionId) {
              effort = cls.effort
              reason = 'tool_chain_lock'
            } else {
              const floor = c.midRestartToolEffort || 'medium'
              effort = (EFFORT_RANK[cls.effort] ?? 0) >= (EFFORT_RANK[floor] ?? 2) ? cls.effort : floor
              reason = 'tool_chain_cold_recover'
            }
          }
          phaseDecision = { from: rawRequested, to: effort, reason, cacheRisk: 'none' }
        }
        touchSession(sessionKey, {
          effort,
          turnsAtEffort: (effectiveEntry?.effort === effort ? effectiveEntry.turnsAtEffort || 0 : 0) + 1,
          inToolChain: true,
          consecutiveToolErrors: errState.consecutiveToolErrors,
          seenErrorCallIds: errState.seenErrorCallIds,
          escalations: nextEscalations,
          downshifts: nextDownshifts,
          pendingEscalationEffort: nextPendingEscalation,
          lastEstTokens: estTokens,
          lastMsgs: messages.length,
          lastAssistantSig: latestAssistantSig,
        })
        return finalize(effort, reason, {
          sessionKey,
          cacheWarn,
          prevEffort: effectiveEntry?.effort,
          phaseDecision,
        })
      }

      // 3.5 Deferred escalation queued from a thinking-off Claude tool loop (R6) -> apply safely on next user turn
      if (isContinuationTurn && entry && entry.pendingEscalationEffort && !ctxOpts.forbidEnableThinkingMidToolChain) {
        effort = entry.pendingEscalationEffort
        reason = 'deferred_tool_error_escalate'
        nextEscalations = (entry.escalations || 0) + 1
        nextPendingEscalation = null
        phaseDecision = {
          from: entry.effort,
          to: effort,
          reason,
          cacheRisk: kvIsolated ? 'medium_short_rebuild' : 'low_cache_safe',
        }
      }
      // 3.6 Human correction / frustration self-healing escalation (bounded, non-large-isolated-KV)
      else if (
        isContinuationTurn &&
        entry &&
        !isToolMessage(lastMsg) &&
        (entry.effort === 'none' || entry.effort === 'low') &&
        (entry.escalations || 0) < (c.maxEscalationsPerSession ?? 1) &&
        (!isLargeContext || !kvIsolated) &&
        detectUserRetryFeedback(userText)
      ) {
        effort = c.deepEffort
        reason = 'user_retry_escalate'
        nextEscalations = (entry.escalations || 0) + 1
        nextPendingEscalation = null
        phaseDecision = {
          from: entry.effort,
          to: effort,
          reason,
          cacheRisk: kvIsolated ? 'medium_short_rebuild' : 'low_cache_safe',
        }
      }
      // 4. Large-context long session (>= cacheProtectTokens) when KV bucket is isolated
      else if (isLargeContext && kvIsolated) {
        if (entry) {
          effort = entry.effort
          reason = 'kv_cache_sticky'
        } else {
          if (requested === 'max' || requested === 'auto' || !requested || isExplicitAuto) {
            if (!isContinuationTurn && requested !== 'max') {
              const cls = classifyShortPrompt(userText, c)
              if (cls.score >= 3) {
                effort = c.deepEffort
                reason = 'kv_long_init_deep'
              } else {
                effort = c.capMaxTo || c.longSessionDefaultEffort
                reason = 'kv_long_init_low'
              }
            } else {
              effort = c.capMaxTo || c.longSessionDefaultEffort
              reason = requested === 'max' ? 'kv_long_cap_max' : 'kv_long_init_low'
            }
          } else {
            effort = requested
            reason = 'kv_long_init_keep'
          }
        }
        phaseDecision = { from: entry?.effort ?? rawRequested, to: effort, reason, cacheRisk: 'none' }
      }
      // 5. R3: True Lock-After-First-Turn — once Turn 1 sets a session bucket, lock it across subsequent turns!
      else if (isContinuationTurn && entry && c.lockAfterFirstTurn !== false) {
        effort = entry.effort
        reason = 'session_first_turn_lock'
        phaseDecision = { from: entry.effort, to: effort, reason, cacheRisk: 'none' }
      }
      // 6. Cold continuation via previous_response_id without cached local entry (Y7)
      else if (prevResponseId && !entry) {
        const cls = classifyShortPrompt(userText, c)
        effort = cls.effort
        reason = `prev_resp_cold_${cls.reason}`
        phaseDecision = { from: rawRequested, to: effort, reason, cacheRisk: 'none' }
      }
      // 7. Turn 1 (or explicit opt-out `lockAfterFirstTurn: false`): guarded fast-path + weak scoring
      else {
        const cls = classifyShortPrompt(userText, c)
        effort = cls.effort
        reason = cls.reason

        const minHoldTok = c.hysteresisMinTokens ?? 1500
        if (
          c.lockAfterFirstTurn === false &&
          kvIsolated &&
          entry &&
          estTokens >= minHoldTok &&
          !cls.simpleIntent &&
          entry.effort !== effort &&
          (entry.turnsAtEffort || 0) < (c.shortMinHoldTurns || 2) &&
          (EFFORT_RANK[effort] ?? 0) < (EFFORT_RANK[entry.effort] ?? 0)
        ) {
          effort = entry.effort
          reason = 'short_hysteresis_hold'
        }

        phaseDecision = {
          from: entry?.effort ?? rawRequested,
          to: effort,
          reason,
          cacheRisk: entry && entry.effort !== effort && kvIsolated && estTokens >= 4000 ? 'low_short_rebuild' : 'none',
        }
      }
    }

    touchSession(sessionKey, {
      effort,
      turnsAtEffort: entry && entry.effort === effort ? (entry.turnsAtEffort || 0) + 1 : 1,
      inToolChain: false,
      consecutiveToolErrors: 0,
      seenErrorCallIds: entry?.seenErrorCallIds || [],
      escalations: nextEscalations,
      downshifts: nextDownshifts,
      pendingEscalationEffort: nextPendingEscalation,
      lastEstTokens: estTokens,
      lastMsgs: messages.length,
      lastAssistantSig: latestAssistantSig,
    })

    return finalize(effort, reason, {
      sessionKey,
      cacheWarn,
      prevEffort: entry?.effort,
      phaseDecision,
    })
  }

  function snapshot() {
    const c = loadConfig()
    return {
      ok: true,
      version: ROUTER_VERSION,
      configPath: cfgPath,
      config: c,
      activeSessions: sessions.size,
      stats,
      telemetry: buildTelemetrySnapshot(),
    }
  }

  function reloadConfig() {
    cfgMtime = -1
    cfgSize = -1
    cfgIno = -1
    return loadConfig()
  }

  return { route, recordOutcome, snapshot, clearSessions: () => sessions.clear(), getConfig: loadConfig, reloadConfig }
}

export { normalizeToolError, extractToolCallId, isToolMessage, mapLogicalEffortToSupported }
