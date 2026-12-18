// phase-router.mjs — Unified tool-error normalization, call_id deduplication,
// and KV-safe phase transition state machine (lock-after-first-turn / conservative downshift / single error escalation).

import crypto from 'node:crypto'

export const EFFORT_RANK = Object.freeze({ none: 0, low: 1, medium: 2, high: 3, max: 4 })

const TOOL_ERR_RE =
  /(?:"(?:is_?error|ok)"\s*:\s*(?:true|false)|exit\s*code\s*[:=]\s*[1-9]|Command exited with code [1-9]|Traceback \(most recent call last\)|SyntaxError|TypeError|ReferenceError|Exception:|FATAL|ENOENT|EACCES|EPERM|ECONNREFUSED|ERR_MODULE_NOT_FOUND|error CS\d+|Build FAILED|\bFAILED\b|报错|失败)/i

function flattenContentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) {
    if (content && typeof content === 'object') {
      if (typeof content.output === 'string') return content.output
      if (typeof content.error === 'string') return content.error
      if (typeof content.text === 'string') return content.text
    }
    return ''
  }
  let out = ''
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (typeof part.text === 'string') {
      out += (out ? '\n' : '') + part.text
    } else if (part.type === 'tool_result') {
      const sub = flattenContentText(part.content)
      if (sub) out += (out ? '\n' : '') + sub
    } else if (part.functionResponse?.response) {
      const sub = JSON.stringify(part.functionResponse.response)
      if (sub) out += (out ? '\n' : '') + sub
    }
  }
  return out
}

function isErrorText(txt) {
  if (!txt) return false
  if (/"ok"\s*:\s*true/i.test(txt) && !/Exception|Traceback|SyntaxError|FAILED|error CS\d+/i.test(txt)) {
    return false
  }
  if (/exit\s*code\s*[:=]\s*0\b/i.test(txt) && !/Traceback|Exception:|error CS\d+/i.test(txt)) {
    return false
  }
  if (/"is_?error"\s*:\s*false/i.test(txt) && !/Traceback|Exception:|error CS\d+|exit\s*code\s*[:=]\s*[1-9]/i.test(txt)) {
    return false
  }
  return TOOL_ERR_RE.test(txt)
}

/**
 * Determine whether a message / input item represents a tool-result continuation step
 * across DSH, OpenAI Chat, OpenAI Responses, Anthropic Messages, and Gemini.
 */
export function isToolMessage(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (msg.role === 'tool' || msg.role === 'function') return true
  if (msg.type === 'function_call_output' || msg.type === 'tool_result') return true
  if (Array.isArray(msg.content)) {
    if (msg.content.some((p) => p && (p.type === 'tool_result' || p.type === 'function_response'))) {
      return true
    }
  }
  if (Array.isArray(msg.parts)) {
    if (msg.parts.some((p) => p && p.functionResponse)) {
      return true
    }
  }
  return false
}

/**
 * Unified tool error detector across ALL protocols:
 * - DSH native: msg.isError === true
 * - Anthropic: tool_result block with is_error === true (or msg.is_error === true)
 * - OpenAI Responses: function_call_output with status === 'failed' or error payload
 * - Gemini: functionResponse.response.error / isError
 * - OpenAI Chat / fallback: normalized text pattern check
 */
export function normalizeToolError(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (!isToolMessage(msg)) return false

  // 1. Explicit boolean flags (DSH isError / Anthropic is_error)
  if (msg.isError === true || msg.is_error === true) return true
  if (msg.isError === false || msg.is_error === false) {
    // Only trust explicit false if structured tool_result blocks don't contradict it
    if (!Array.isArray(msg.content)) return false
  }

  // 2. OpenAI Responses function_call_output status
  if (msg.status === 'failed' || msg.status === 'incomplete') return true

  // 3. Anthropic content array with tool_result blocks
  if (Array.isArray(msg.content)) {
    let sawExplicitToolResult = false
    let anyExplicitError = false
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'tool_result') {
        sawExplicitToolResult = true
        if (block.is_error === true || block.isError === true) {
          anyExplicitError = true
          break
        }
        const blockTxt = flattenContentText(block.content)
        if (block.is_error !== false && isErrorText(blockTxt)) {
          anyExplicitError = true
          break
        }
      }
    }
    if (sawExplicitToolResult) return anyExplicitError
  }

  // 4. Gemini parts with functionResponse
  if (Array.isArray(msg.parts)) {
    for (const part of msg.parts) {
      const resp = part?.functionResponse?.response
      if (!resp || typeof resp !== 'object') continue
      if (resp.isError === true || resp.is_error === true || resp.ok === false || resp.error) return true
      if (typeof resp.exitCode === 'number' && resp.exitCode !== 0) return true
      if (typeof resp.output === 'string' && isErrorText(resp.output)) return true
    }
    return false
  }

  // 5. Responses function_call_output.output or OpenAI Chat tool content text fallback
  const txt = typeof msg.output === 'string' ? msg.output : flattenContentText(msg.content)
  return isErrorText(txt)
}

/**
 * Extract a deterministic call_id for deduplicating retries of the same tool error.
 */
export function extractToolCallId(msg) {
  if (!msg || typeof msg !== 'object') return 'unknown'
  if (typeof msg.toolCallId === 'string' && msg.toolCallId) return msg.toolCallId
  if (typeof msg.tool_call_id === 'string' && msg.tool_call_id) return msg.tool_call_id
  if (typeof msg.call_id === 'string' && msg.call_id) return msg.call_id
  if (typeof msg.source?.callId === 'string' && msg.source.callId) return msg.source.callId
  if (Array.isArray(msg.content)) {
    const ids = msg.content
      .filter((b) => b && (b.type === 'tool_result' || b.tool_use_id))
      .map((b) => b.tool_use_id || b.call_id || b.id)
      .filter(Boolean)
    if (ids.length) return ids.join(',')
  }
  if (Array.isArray(msg.parts)) {
    const ids = msg.parts
      .filter((p) => p?.functionResponse)
      .map((p) => p.functionResponse.id || p.functionResponse.name)
      .filter(Boolean)
    if (ids.length) return ids.join(',')
  }
  const raw = typeof msg.output === 'string' ? msg.output : flattenContentText(msg.content)
  return 'h:' + crypto.createHash('sha1').update(`${msg.role || msg.type || ''}\0${raw.slice(0, 240)}`).digest('hex').slice(0, 10)
}

/**
 * Compute updated consecutive tool error state with call_id deduplication.
 * Prevents stream reconnects or retries of the same tool call from double-counting to 2.
 */
export function updateToolErrorState(prevEntry, msg) {
  const isError = normalizeToolError(msg)
  const callId = extractToolCallId(msg)
  const prevSeen = Array.isArray(prevEntry?.seenErrorCallIds) ? prevEntry.seenErrorCallIds : []

  if (!isError) {
    return {
      isError: false,
      callId,
      duplicate: false,
      consecutiveToolErrors: 0,
      seenErrorCallIds: prevSeen.slice(-16),
    }
  }

  if (prevSeen.includes(callId)) {
    return {
      isError: true,
      callId,
      duplicate: true,
      consecutiveToolErrors: prevEntry?.consecutiveToolErrors ?? 1,
      seenErrorCallIds: prevSeen.slice(-16),
    }
  }

  const nextSeen = [...prevSeen.slice(-15), callId]
  return {
    isError: true,
    callId,
    duplicate: false,
    consecutiveToolErrors: (prevEntry?.consecutiveToolErrors ?? 0) + 1,
    seenErrorCallIds: nextSeen,
  }
}

/**
 * Evaluate KV-safe tool-chain phase transition:
 * - Default primary strategy: lock-after-first-turn (zero cache thrash).
 * - Error escalation: at most 1 escalation to deepEffort when >= 2 distinct call_id errors occur
 *   (only when below cacheProtectTokens OR kvBucketIsolated === false). Never ping-pongs back down.
 * - Optional conservative one-way downshift (plannerExecutorMode === 'conservative'):
 *   ONLY when ALL conditions hold:
 *     1) cfg.plannerExecutorMode === 'conservative'
 *     2) cfg.kvBucketIsolated === false (confirmed cache-safe by kv-probe)
 *     3) estTokens >= (cfg.downshiftMinTokens ?? 8192)
 *     4) estimatedRemainingTurns >= 2 (default 2 in tool chain)
 *     5) downshifts === 0 AND escalations === 0
 *     6) current effort > executorEffort
 */
export function evaluateToolPhase({ entry, estTokens, isLargeContext, errState, cfg }) {
  const currentEffort = entry.effort
  const deepEffort = cfg.deepEffort || 'high'
  const executorEffort = cfg.executorEffort || 'medium'
  const kvIsolated = cfg.kvBucketIsolated !== false
  const escalations = entry.escalations || 0
  const downshifts = entry.downshifts || 0
  const maxEscalations = cfg.maxEscalationsPerSession ?? 1
  const maxDownshifts = cfg.maxDownshiftsPerSession ?? 1

  // 1. Consecutive distinct tool errors >= 2 → escalate at most once (if KV budget allows)
  const canEscalateKv = !isLargeContext || !kvIsolated
  if (
    errState.isError &&
    errState.consecutiveToolErrors >= 2 &&
    escalations < maxEscalations &&
    canEscalateKv &&
    (EFFORT_RANK[currentEffort] ?? 1) < (EFFORT_RANK[deepEffort] ?? 3)
  ) {
    return {
      effort: deepEffort,
      reason: 'tool_chain_error_escalate',
      escalations: escalations + 1,
      downshifts,
      phaseDecision: {
        from: currentEffort,
        to: deepEffort,
        reason: 'tool_chain_error_escalate',
        cacheRisk: kvIsolated ? 'medium_short_rebuild' : 'low_cache_safe',
      },
    }
  }

  // 2. Optional conservative one-way downshift (strictly gated)
  const mode = cfg.plannerExecutorMode || 'off'
  const minDownshiftTokens = cfg.downshiftMinTokens ?? 8192
  const estRemaining = cfg.estimatedRemainingTurns ?? 2
  const currentRank = EFFORT_RANK[currentEffort] ?? 1
  const execRank = EFFORT_RANK[executorEffort] ?? 2

  if (
    mode === 'conservative' &&
    !kvIsolated &&
    !errState.isError &&
    estTokens >= minDownshiftTokens &&
    estRemaining >= 2 &&
    downshifts < maxDownshifts &&
    escalations === 0 &&
    currentRank > execRank
  ) {
    return {
      effort: executorEffort,
      reason: 'phase_conservative_downshift',
      escalations,
      downshifts: downshifts + 1,
      phaseDecision: {
        from: currentEffort,
        to: executorEffort,
        reason: 'phase_conservative_downshift',
        cacheRisk: 'low_cache_safe',
      },
    }
  }

  // 3. Default: lock current bucket (protect KV cache)
  const lockReason = isLargeContext && kvIsolated ? 'tool_chain_lock_kv' : 'tool_chain_lock'
  return {
    effort: currentEffort,
    reason: lockReason,
    escalations,
    downshifts,
    phaseDecision: {
      from: currentEffort,
      to: currentEffort,
      reason: lockReason,
      cacheRisk: 'none',
    },
  }
}
