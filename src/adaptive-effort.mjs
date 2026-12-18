// adaptive-effort.mjs v2 — KV-Cache 感知 + 弱打分自适应思考路由（Antigravity × DeepSeek V4.1 联合打磨）
//
// 核心机制（经多轮真机对抗压测与 DeepSeek 联合评审定稿）：
//   1) 守卫式简单意图快通道：概念一句话解释、事实型对比、路径/命令查询、纯翻译/摘要，
//      在确认无代码改动动词/无多产物要求/无选型分析后，优先直出 none（避免关键词与字数误触）。
//   2) 弱打分复杂意图识别：不再依赖单一死词表，而是结合动词+系统对象、工程约束词计数、
//      多约束枚举、多产物要求、堆栈特征与长文弱信号综合计分（>=3 升 high），彻底杜绝换词漏判。
//   3) 精准滞回门槛：仅在 estTokens >= hysteresisMinTokens（默认 1500）且非极短独立问句时
//      最多保持 1 轮防抖；微会话（<1500 tok）完全禁用滞回，追问秒降 none。
//   4) 大上下文长会话（>= 24k tok）：整会话单桶粘性锁桶 + 工具链中间步锁桶，死保 ≥90% KV Cache。
//   5) 稳定 sessionKey v2：剥离 <system-reminder>/<turn_context> 等动态注入块与易变行后做哈希。

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const KEY_VERSION = 'v2'

const DEFAULTS = {
  enabled: true,
  models: ['deepseek-v4.1-flash'],
  capMaxTo: 'low',
  shortSimpleEffort: 'none',
  shortCodingEffort: 'low',
  longSessionDefaultEffort: 'low',
  deepEffort: 'high',
  cacheProtectTokens: 24000,
  hysteresisMinTokens: 1500,
  shortMinHoldTurns: 2,
  translateLowMinChars: 450,
  adaptiveWhenClientSendsHighInShort: true,
  adaptiveWhenClientSendsLowInShort: true,
}

const VALID_EFFORTS = new Set(['none', 'low', 'medium', 'high', 'max'])

// 显式用户标签（最高优先级）
const TAG_MAX = /(?:^|\s)(?:#max|#极致)(?:\s|$)|极限推理|极致思考/i
const TAG_HIGH = /(?:^|\s)(?:#deep|#high|#深度)(?:\s|$)|深度思考|仔细思考|认真分析|深度分析|详细推演/i
const TAG_LOW = /(?:^|\s)#low(?:\s|$)/i
const TAG_NONE = /(?:^|\s)(?:#fast|#none|#极速|#关思考)(?:\s|$)|关闭思考|不要思考|别想太多直接答/i

// 剥离框架自动注入的动态块（DSH system-reminder / Synapse turn_context 等）
const INJECTED_BLOCKS_RE = /<(system-reminder|available_skills|skill_content|compacted-summary|referenced-sessions|turn_context)>[\s\S]*?<\/\1>/gi

// 堆栈 / 报错特征（强信号 +3）
const TRACE_RE = /Traceback \(most recent call last\)|^\s+at\s+.+\.(?:js|mjs|cjs|ts|tsx|py|cs|go|java):\d+|(?:NullReference|InvalidOperation|Unhandled|Segmentation|StackOverflow|OutOfMemory)(?:Exception|Error)|ECONNREFUSED|ERR_MODULE_NOT_FOUND|error CS\d+/m

// 代码修改 / 工程实施动词（存在则不能落入简单意图快通道）
const CODE_ACTION_RE = /写一个|写个|编写|实现一个|帮我写|写一段|修改.{0,12}(?:文件|代码|配置|脚本|函数)|改一下.{0,12}(?:代码|脚本|配置|文件)|改写代码|重构(?!这个词|英文|怎么读|是什么|的意思)|排查|排错|调试|修复|修掉|解决.{0,12}(?:报错|bug|问题|死锁|竞态|崩溃|泄漏)|优化.{0,12}(?:性能|速度|内存|代码|sql|延迟|查询)|设计.{0,18}(?:方案|架构|协议|系统|表结构|数据库|接口|机制|流程)|(?:架构|系统|协议|方案)设计|搭建|构建.{0,12}(?:系统|平台|服务|架构|框架)|压测|安全审计|数学证明|推导证明|写脚本|写函数|debug|refactor|implement|fix\s+(?:the|this|my)|write\s+a\s+(?:script|function|class|program)|build\s+a/i

// 较轻的编码/脚本/增量修改动作（归入 low）
const LIGHT_CODING_RE = /写一个|写个|编写|实现|帮我写|写一段|生成.{0,10}(?:脚本|代码|正则|sql|配置|json|yaml)|改一下|修改|修复|排查|报错|为什么会报错|怎么写|代码示例|脚本怎么写|封装|解析|批量处理|写个正则|(?:补一个|补个|加一个|加个|加上|增加|支持).{0,20}(?:支持|功能|参数|选项|字段|方法|回调|校验|超时|重试|日志|异常|错误|[a-zA-Z_]\w*\(\))|(?:这个函数|这段代码|这个方法|这个类|这个脚本).{0,16}(?:补|加|改|换|修|删|优)|把.{1,16}(?:改成|换成).{1,16}(?:代码|函数|异步|并发|接口)/i

// 多产物要求（给出 schema/接口/时序/完整代码等）
const MULTI_ARTIFACT_RE = /(?:给出|输出|提供|生成|写出).{0,20}(?:schema|接口定义|时序图|流程图|架构图|完整代码|完整方案|代码和测试)|(?:同时|并且|并给出|外加).{0,16}(?:方案|代码|配置|测试|架构|压测)/i

// 架构/技术选型对比（非简单事实对比，不能走 none）
const SELECTION_COMPARE_RE = /对比.{0,24}(?:选型|推荐|怎么选|方案|压测|落地方案|生产)|技术选型|选型建议|优缺点并给出建议/i

// 简单翻译 / 润色 / 摘要（仅检查指令头，避免正文里的“死锁/架构”词干扰）
const TRANSLATE_SUMMARIZE_RE = /(?:翻译|译成|翻成|中译英|英译中|润色|改写得更|概括|总结一下|总结下面|总结这段|提炼要点|精简一下|缩写)/i

// 简单事实 / 一句话解释 / 事实对比 / 路径命令查询
const SIMPLE_FACT_RE = /(?:一句话|简短|简单|通俗|两句话).{0,8}(?:解释|说明|介绍|概括|说清)|^什么是.{1,28}[？?]?$|^.{1,22}(?:是什么|是干嘛的|干什么用|啥意思|什么意思|怎么读|英文怎么说)[？?]?$|^.{1,20}(?:和|与|跟|vs\.?)\s*.{1,20}(?:有什么区别|的区别|区别是什么|区别在哪)[？?]?$|(?:在哪个路径|默认路径|默认配置文件在|在哪儿|在哪里|端口是多少|端口默认是多少|默认端口|用什么命令|命令是什么|怎么查|怎么看|怎么清|怎么关|怎么开|费电不|要钱吗|收费吗|支持吗|好不好用)/i

// 系统/架构/协议规划强信号（+2）
const DESIGN_SYSTEM_RE = /(?:设计|构建|搭建|规划|制定|改造|重构|评审|审查|给出|输出).{0,32}(?:方案|架构|协议|系统|引擎|模块|框架|机制|策略|模型|算法|数据结构|数据库|表结构|索引|缓存|桥接|网关|流水线|调度器|队列|服务)|(?:架构|系统|协议|方案)设计/i

// 工程硬核约束词（每个不同词命中 +1，最多计 +4）
const CONSTRAINT_TERMS = [
  '幂等', '背压', '限流', '断线重连', '重连', '状态机', '一致性', '退避', '熔断', '降级',
  '竞态', '容错', '死锁', '并发', '分布式', '防重入', '单飞', '事务', '高可用', '零拷贝',
  '线程安全', '原子', '内存泄漏', '根因', '排错', '调试', '安全审计', '性能调优', '压测',
  '迁移', '选型', '离线同步', '冲突合并', '增量拉取', '弱网', '分片', '负载均衡', '消息队列',
  'qps', 'tps', 'p99', 'raft', 'paxos', 'redlock', 'fencing', 'watchdog',
  'deadlock', 'race condition', 'backpressure', 'idempotent', 'rate limit',
  'state machine', 'distributed', 'concurrency', 'architecture', 'refactor', 'benchmark', 'root cause',
]

// 数学推导 / 计算特征
const HEAVY_MATH_RE = /数学证明|推导证明|严格证明|复杂度证明|动态规划状态转移|博弈论均衡|贝叶斯推导/i
const LIGHT_CALC_RE = /公式|至少需要多少|算一下|计算一下|时间复杂度|空间复杂度|概率是多少/i

// 工具输出错误特征
const TOOL_ERR_RE = /(?:"(?:is_?error|ok)"\s*:\s*(?:true|false)|exit\s*code\s*[:=]\s*[1-9]|Command exited with code [1-9]|Traceback|SyntaxError|TypeError|ReferenceError|Exception:|FATAL|ENOENT|EACCES|EPERM|ECONNREFUSED|error CS\d+|Build FAILED|FAILED|报错|失败)/i

function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const p of content) {
    if (p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string') {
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

export function estimateRequestTokens(messages, tools) {
  let total = 0
  if (Array.isArray(messages)) {
    for (const m of messages) {
      total += 6
      if (typeof m?.content === 'string') total += estimateStringTokens(m.content)
      else if (Array.isArray(m?.content)) {
        for (const p of m.content) {
          if (p?.type === 'text' && typeof p.text === 'string') total += estimateStringTokens(p.text)
          else if (p?.type === 'image_url') total += 600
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
  if (v === 'off' || v === 'disabled' || v === 'false') return 'none'
  if (v === 'auto') return 'auto'
  if (VALID_EFFORTS.has(v)) return v
  return v
}

function stripInjectedBlocks(text) {
  if (!text) return ''
  return text.replace(INJECTED_BLOCKS_RE, '').trim()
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

function computeSessionKey(model, messages) {
  let firstSys = ''
  let firstUser = ''
  for (const m of messages) {
    if (!firstSys && (m.role === 'system' || m.role === 'developer')) {
      firstSys = normalizeForKey(extractText(m.content), 500)
    }
    if (!firstUser && m.role === 'user') {
      const cleaned = normalizeForKey(extractText(m.content), 400)
      if (cleaned) firstUser = cleaned
    }
    if (firstSys && firstUser) break
  }
  const h = crypto.createHash('sha1').update(`${KEY_VERSION}\0${model}\0${firstSys}\0${firstUser}`).digest('hex')
  return h.slice(0, 12)
}

function latestUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role !== 'user') continue
    const cleaned = stripInjectedBlocks(extractText(messages[i].content))
    if (cleaned) return cleaned
  }
  return ''
}

function hasPriorAssistant(messages) {
  return messages.some((m) => m?.role === 'assistant')
}

function isToolErrorMessage(msg) {
  if (!msg || msg.role !== 'tool') return false
  if (msg.is_error === true) return true
  const txt = extractText(msg.content)
  if (!txt) return false
  if (/"ok"\s*:\s*true/.test(txt) && !/Exception|Traceback|SyntaxError|FAILED|error CS\d+/i.test(txt)) return false
  if (/exit\s*code\s*[:=]\s*0\b/i.test(txt) && !/Traceback|Exception:|error CS\d+/i.test(txt)) return false
  return TOOL_ERR_RE.test(txt)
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
  // 多行或单行编号列表 (1. ... 2. ... 或 ①...②)
  if (/(?:^|\n)\s*1[\.\)、].+\n[\s\S]*?(?:^|\n)\s*2[\.\)、]/m.test(text)) return true
  if (/(?:^|[\s：:])1[\.\)、]\s*\S+.{2,80}2[\.\)、]\s*\S+/.test(text)) return true
  if (text.includes('①') && text.includes('②')) return true
  // 含并列多需求（“支持A、B、C” 或 “支持A、B和C”）
  const dunhao = (text.match(/、/g) || []).length
  if (dunhao >= 2 && /(?:支持|包含|兼顾|处理|实现|满足|具备|需要|要求)/.test(text)) return true
  if (dunhao >= 1 && /[和与及]/.test(text) && /(?:支持|包含|兼顾|处理|实现|满足|具备|需要|要求)/.test(text)) return true
  return false
}

function classifyShortPrompt(text, cfg) {
  if (!text) return { effort: cfg.shortSimpleEffort, reason: 'short_empty_fast', simpleIntent: true, score: 0 }

  const trimmed = text.trim()
  const lines = trimmed.split(/\r?\n/)
  const firstLine = lines[0].trim()
  const hasCodeFence = trimmed.includes('```')
  const hasTrace = TRACE_RE.test(trimmed)

  // A. 纯翻译 / 润色 / 摘要快通道（仅检查首行指令头，避免待译正文或代码注释里的专业词误触）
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

  // B. 守卫式简单意图快通道（极简问候/追问、一句话概念解释、事实型对比、路径/命令查询）
  const lower = trimmed.toLowerCase()
  const hasCodeAction = CODE_ACTION_RE.test(trimmed)
  const hasMultiArt = MULTI_ARTIFACT_RE.test(trimmed)
  const hasSelectionCompare = SELECTION_COMPARE_RE.test(trimmed)
  const hasDesignSig = DESIGN_SYSTEM_RE.test(trimmed)
  const constraintHits = countConstraintHits(lower)
  const isUltraShortChat =
    trimmed.length <= 18 &&
    !hasCodeAction &&
    !hasDesignSig &&
    constraintHits === 0 &&
    !hasTrace &&
    !LIGHT_CALC_RE.test(trimmed)
  const isGuardedSimple =
    !hasCodeAction &&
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

  // C. 弱打分复杂意图评估（多维计分，杜绝换词漏判与单一字数误触）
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

const EFFORT_RANK = { none: 0, low: 1, medium: 2, high: 3, max: 4 }

export function createAdaptiveRouter(baseDir) {
  const cfgPath = path.join(baseDir, 'adaptive-effort.json')
  let cfg = { ...DEFAULTS }
  let cfgMtime = 0

  const sessions = new Map()
  const stats = {
    version: 'v2',
    startedAt: new Date().toISOString(),
    total: 0,
    changed: 0,
    cacheProtected: 0,
    toolChainLocked: 0,
    byEffort: { none: 0, low: 0, medium: 0, high: 0, max: 0 },
    recent: [],
  }

  function loadConfig() {
    try {
      const st = fs.statSync(cfgPath)
      if (st.mtimeMs === cfgMtime) return cfg
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      cfg = { ...DEFAULTS, ...parsed }
      cfgMtime = st.mtimeMs
    } catch {
      cfg = { ...DEFAULTS }
    }
    return cfg
  }

  function touchSession(key, next) {
    if (sessions.has(key)) sessions.delete(key)
    sessions.set(key, { ...next, updatedAt: Date.now() })
    if (sessions.size > 128) {
      const oldest = sessions.keys().next().value
      sessions.delete(oldest)
    }
  }

  function getSession(key) {
    const entry = sessions.get(key)
    if (!entry) return null
    if (Date.now() - entry.updatedAt > 2 * 3600 * 1000) {
      sessions.delete(key)
      return null
    }
    return entry
  }

  function record(decision) {
    stats.total++
    if (decision.changed) stats.changed++
    if (decision.reason.includes('kv_')) stats.cacheProtected++
    if (decision.reason.includes('tool_chain')) stats.toolChainLocked++
    const bucket = decision.effort || 'none'
    stats.byEffort[bucket] = (stats.byEffort[bucket] || 0) + 1
    stats.recent.push({
      ts: new Date().toISOString(),
      model: decision.model,
      from: decision.requested ?? null,
      to: decision.effort,
      reason: decision.reason,
      estTok: decision.estTokens,
      msgs: decision.msgs,
      sessionKey: decision.sessionKey,
      cacheWarn: decision.cacheWarn || false,
    })
    if (stats.recent.length > 50) stats.recent.shift()
  }

  function route(body) {
    const c = loadConfig()
    const model = String(body.model || '')
    const rawRequested = body.reasoning_effort ?? body.reasoning?.effort ?? null
    const requested = normalizeEffort(rawRequested)
    const messages = Array.isArray(body.messages) ? body.messages : []
    const tools = Array.isArray(body.tools) ? body.tools : []
    const estTokens = estimateRequestTokens(messages, tools)

    if (!c.enabled || (Array.isArray(c.models) && c.models.length > 0 && !c.models.includes(model))) {
      const passthrough = requested === 'auto' ? c.shortCodingEffort : requested
      return {
        effort: passthrough,
        requested: rawRequested,
        changed: passthrough !== rawRequested,
        reason: 'passthrough',
        estTokens,
        msgs: messages.length,
        model,
        sessionKey: null,
        cacheWarn: false,
      }
    }

    const sessionKey = computeSessionKey(model, messages)
    const isFreshTurn = !hasPriorAssistant(messages)
    let entry = isFreshTurn ? null : getSession(sessionKey)
    const isLargeContext = estTokens >= c.cacheProtectTokens
    const lastMsg = messages[messages.length - 1]
    const userText = latestUserText(messages)

    let effort = requested
    let reason = 'keep'
    let cacheWarn = false

    // 0. 辅助极小请求（如标题生成：max_tokens <= 80 且无显式 effort）
    const maxTok = body.max_tokens ?? body.max_completion_tokens
    if (!requested && maxTok && maxTok <= 80 && messages.length <= 2) {
      effort = 'none'
      reason = 'aux_tiny_fast'
    }
    // 1. 显式用户标签覆写（最高优先级）
    else if (TAG_MAX.test(userText)) {
      effort = 'max'
      reason = 'user_tag_max'
      if (isLargeContext && entry && entry.effort !== 'max') cacheWarn = true
    } else if (TAG_HIGH.test(userText)) {
      effort = c.deepEffort
      reason = 'user_tag_high'
      if (isLargeContext && entry && entry.effort !== effort) cacheWarn = true
    } else if (TAG_LOW.test(userText)) {
      effort = 'low'
      reason = 'user_tag_low'
      if (isLargeContext && entry && entry.effort !== 'low') cacheWarn = true
    } else if (TAG_NONE.test(userText)) {
      effort = 'none'
      reason = 'user_tag_none'
      if (isLargeContext && entry && entry.effort !== 'none') cacheWarn = true
    }
    // 2. 客户端明确选择关闭思考
    else if (requested === 'none') {
      effort = 'none'
      reason = 'client_off'
    }
    // 3. 工具调用链中间步：锁桶防抖、防毁缓存
    else if (lastMsg?.role === 'tool') {
      const errNow = isToolErrorMessage(lastMsg)
      const prevErrs = entry?.consecutiveToolErrors ?? 0
      const nextErrs = errNow ? prevErrs + 1 : 0
      if (entry) {
        if (isLargeContext) {
          effort = entry.effort
          reason = 'tool_chain_lock_kv'
        } else if (nextErrs >= 2 && (EFFORT_RANK[entry.effort] ?? 1) < EFFORT_RANK[c.deepEffort]) {
          effort = c.deepEffort
          reason = 'tool_chain_error_escalate'
        } else {
          effort = entry.effort
          reason = 'tool_chain_lock'
        }
      } else {
        effort = requested === 'max' || requested === 'auto' || !requested ? c.longSessionDefaultEffort : requested
        reason = 'tool_chain_init_lock'
      }
      touchSession(sessionKey, {
        effort,
        turnsAtEffort: (entry?.effort === effort ? (entry.turnsAtEffort || 0) : 0) + 1,
        inToolChain: true,
        consecutiveToolErrors: nextErrs,
        lastEstTokens: estTokens,
      })
      const decision = {
        effort,
        requested: rawRequested,
        changed: effort !== rawRequested,
        reason,
        estTokens,
        msgs: messages.length,
        model,
        sessionKey,
        cacheWarn,
      }
      record(decision)
      return decision
    }
    // 4. 大上下文长会话（>= cacheProtectTokens）：整会话单桶粘性，死保 KV Cache
    else if (isLargeContext) {
      if (entry) {
        effort = entry.effort
        reason = 'kv_cache_sticky'
      } else {
        if (requested === 'max' || requested === 'auto' || !requested) {
          effort = c.capMaxTo || c.longSessionDefaultEffort
          reason = requested === 'max' ? 'kv_long_cap_max' : 'kv_long_init_low'
        } else {
          effort = requested
          reason = 'kv_long_init_keep'
        }
      }
    }
    // 5. 短会话 / 新会话（< cacheProtectTokens）：守卫式快通道 + 弱打分 + 精准门槛滞回
    else {
      const shouldAdapt =
        requested === 'auto' ||
        requested === null ||
        requested === 'max' ||
        (requested === 'high' && c.adaptiveWhenClientSendsHighInShort) ||
        (requested === 'low' && c.adaptiveWhenClientSendsLowInShort)

      if (!shouldAdapt) {
        effort = requested
        reason = 'short_keep_client'
      } else {
        const cls = classifyShortPrompt(userText, c)
        effort = cls.effort
        reason = cls.reason

        // 滞回防抖仅在 estTokens >= hysteresisMinTokens（默认 1500）且非明确简单独立问句时生效，最多续 1 轮
        const minHoldTok = c.hysteresisMinTokens ?? 1500
        if (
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
      }
    }

    touchSession(sessionKey, {
      effort,
      turnsAtEffort: entry && entry.effort === effort ? (entry.turnsAtEffort || 0) + 1 : 1,
      inToolChain: false,
      consecutiveToolErrors: 0,
      lastEstTokens: estTokens,
    })

    const decision = {
      effort,
      requested: rawRequested,
      changed: effort !== rawRequested,
      reason,
      estTokens,
      msgs: messages.length,
      model,
      sessionKey,
      cacheWarn,
    }
    record(decision)
    return decision
  }

  function snapshot() {
    const c = loadConfig()
    return {
      ok: true,
      version: 'v2',
      configPath: cfgPath,
      config: c,
      activeSessions: sessions.size,
      stats,
    }
  }

  return { route, snapshot }
}
