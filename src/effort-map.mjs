// effort-map.mjs — Logical effort → upstream-declared legal effort ID mapper
// Guarantees output ALWAYS belongs to the upstream model's declared effort set
// (preventing UNSUPPORTED_REASONING_EFFORT / HTTP 400 across GPT, Claude, Gemini, DeepSeek, Kimi, etc.).

export const LOGICAL_EFFORTS = Object.freeze(['none', 'low', 'medium', 'high', 'max'])

const CANONICAL_RANK = Object.freeze({
  none: 0,
  minimal: 0.5,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 3.5,
  max: 4,
})

const ALIAS_TO_CANONICAL = Object.freeze({
  none: 'none',
  off: 'none',
  disabled: 'none',
  false: 'none',
  zero: 'none',
  no: 'none',
  minimal: 'minimal',
  min: 'minimal',
  low: 'low',
  light: 'low',
  fast: 'low',
  medium: 'medium',
  med: 'medium',
  mid: 'medium',
  normal: 'medium',
  balanced: 'medium',
  standard: 'medium',
  high: 'high',
  deep: 'high',
  xhigh: 'xhigh',
  extra_high: 'xhigh',
  'extra-high': 'xhigh',
  very_high: 'xhigh',
  'very-high': 'xhigh',
  max: 'max',
  maximum: 'max',
  ultra: 'max',
})

/**
 * Normalize an arbitrary provider effort identifier to a canonical tier name.
 * Returns null if unknown (still handled gracefully via positional rank fallback).
 */
export function normalizeEffortAlias(raw) {
  if (typeof raw !== 'string') return null
  const key = raw.trim().toLowerCase()
  if (!key) return null
  if (key === 'auto') return 'auto'
  return ALIAS_TO_CANONICAL[key] ?? null
}

/**
 * Normalize a logical effort (from router decision) into one of the 5 logical tiers.
 */
export function normalizeLogicalEffort(raw) {
  const alias = normalizeEffortAlias(raw)
  if (!alias || alias === 'auto') return 'low'
  if (alias === 'minimal') return 'low'
  if (alias === 'xhigh') return 'high'
  return alias
}

/**
 * Extract clean list of non-empty, deduplicated upstream effort IDs (excluding synthetic "auto").
 * Accepts either string[] or Array<{ id: string }>.
 */
export function extractSupportedEffortIds(supportedEfforts) {
  if (!Array.isArray(supportedEfforts)) return []
  const seen = new Set()
  const out = []
  for (const item of supportedEfforts) {
    const id = typeof item === 'string' ? item.trim() : typeof item?.id === 'string' ? item.id.trim() : ''
    if (!id) continue
    if (id.toLowerCase() === 'auto') continue
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function rankForCandidate(id, index, total) {
  const canonical = normalizeEffortAlias(id)
  if (canonical && canonical in CANONICAL_RANK) {
    return { canonical, rank: CANONICAL_RANK[canonical], known: true }
  }
  // Unknown custom effort id: assign monotonic positional rank across [1, 3]
  const ratio = total <= 1 ? 0.5 : index / (total - 1)
  return { canonical: null, rank: 1 + ratio * 2, known: false }
}

/**
 * Map a logical effort ('none'|'low'|'medium'|'high'|'max') onto an upstream model's
 * declared supported efforts list.
 *
 * Invariant: whenever supportedEfforts contains >= 1 non-'auto' entry,
 * returned `effortId` is GUARANTEED to be a verbatim element of `supportedEfforts`.
 *
 * @param {string} logicalEffort
 * @param {Array<string|{id: string}>} supportedEfforts
 * @param {{ preferHigherOnTie?: boolean }} [options]
 * @returns {{ effortId: string|null, exact: boolean, clamped: boolean, logical: string, canonical: string|null }}
 */
export function mapLogicalEffortToSupported(logicalEffort, supportedEfforts, options = {}) {
  const logical = normalizeLogicalEffort(logicalEffort)
  const targetRank = CANONICAL_RANK[logical] ?? 1
  const ids = extractSupportedEffortIds(supportedEfforts)

  if (ids.length === 0) {
    return { effortId: null, exact: false, clamped: false, logical, canonical: null }
  }

  const candidates = ids.map((id, idx) => ({
    id,
    idx,
    ...rankForCandidate(id, idx, ids.length),
  }))

  // 1. Exact ID match (case-insensitive)
  const lowerLogical = logical.toLowerCase()
  const exactId = candidates.find((c) => c.id.toLowerCase() === lowerLogical)
  if (exactId) {
    return { effortId: exactId.id, exact: true, clamped: false, logical, canonical: exactId.canonical }
  }

  // 2. Exact canonical alias match (e.g. logical 'none' -> upstream 'off')
  const exactCanonical = candidates.find((c) => c.canonical === logical)
  if (exactCanonical) {
    return { effortId: exactCanonical.id, exact: true, clamped: false, logical, canonical: exactCanonical.canonical }
  }

  // 3. Extremum clamp for none (minimum supported) and max (maximum supported)
  if (logical === 'none') {
    let minCand = candidates[0]
    for (const c of candidates) {
      if (c.rank < minCand.rank) minCand = c
    }
    return { effortId: minCand.id, exact: false, clamped: true, logical, canonical: minCand.canonical }
  }

  if (logical === 'max') {
    let maxCand = candidates[0]
    for (const c of candidates) {
      if (c.rank > maxCand.rank) maxCand = c
    }
    return { effortId: maxCand.id, exact: false, clamped: true, logical, canonical: maxCand.canonical }
  }

  // 4. Nearest legal rank clamp
  const preferHigher = options.preferHigherOnTie === true
  let best = candidates[0]
  let bestDist = Math.abs(best.rank - targetRank)

  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i]
    const dist = Math.abs(c.rank - targetRank)
    if (dist < bestDist) {
      best = c
      bestDist = dist
    } else if (dist === bestDist) {
      if (preferHigher ? c.rank > best.rank : c.rank < best.rank) {
        best = c
      }
    }
  }

  return { effortId: best.id, exact: false, clamped: true, logical, canonical: best.canonical }
}
