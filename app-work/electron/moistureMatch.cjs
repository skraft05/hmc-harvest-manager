/**
 * Assign lab moisture/DM samples to loads by grower/field + time mode.
 * Pure / testable — no I/O.
 */

'use strict'

/** @typedef {'nearest' | 'previous' | 'interpolate'} MatchMode */

/**
 * @typedef {object} MatchLoad
 * @property {string} id
 * @property {string} [growerName]
 * @property {string} [fieldId]
 * @property {string} [fieldName]
 * @property {string} arrivedAt   ISO timestamp
 */

/**
 * Minimal sample shape from labMoisture (plus optional extras).
 * @typedef {object} MatchSample
 * @property {string} [labNumber]
 * @property {string} [sampleId]
 * @property {number | null} [moisturePct]
 * @property {number | null} [dryMatterPct]
 * @property {string | null} [sampledAt]
 * @property {{ growerHint?: string, fieldHint?: string, time?: string | null, raw?: string }} [parsedId]
 */

/**
 * @typedef {object} MoistureAssignment
 * @property {string} loadId
 * @property {MatchMode} mode
 * @property {number | null} moisturePct
 * @property {number | null} dryMatterPct
 * @property {string | null} sampledAt
 * @property {string | null} sampleId
 * @property {string | null} labNumber
 * @property {'exact' | 'grower_only' | 'field_only' | 'open'} scope
 * @property {string} reason
 * @property {MatchSample | null} sample
 * @property {MatchSample | null} [sampleBefore]
 * @property {MatchSample | null} [sampleAfter]
 * @property {number | null} [weight]  interpolate weight toward after (0..1)
 */

/**
 * @param {string} s
 * @returns {string}
 */
function normalizeKey(s) {
  return String(s || '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Soft grower match: equality, containment, or shared significant tokens.
 * @param {string} growerName
 * @param {string} growerHint
 * @returns {boolean}
 */
function growerMatches(growerName, growerHint) {
  const a = normalizeKey(growerName)
  const b = normalizeKey(growerHint)
  if (!a || !b) return false
  if (a === b) return true
  if (a.includes(b) || b.includes(a)) return true
  const tokensA = a.split(' ').filter((t) => t.length >= 2)
  const tokensB = b.split(' ').filter((t) => t.length >= 2)
  if (!tokensA.length || !tokensB.length) return false
  // Require all hint tokens to appear in grower name, or vice versa for short hints
  const hintInGrower = tokensB.every((t) => tokensA.includes(t))
  if (hintInGrower) return true
  const growerInHint = tokensA.every((t) => tokensB.includes(t))
  return growerInHint
}

/**
 * @param {string} fieldId
 * @param {string} fieldName
 * @param {string} fieldHint
 * @returns {boolean}
 */
function fieldMatches(fieldId, fieldName, fieldHint) {
  const hint = normalizeKey(fieldHint)
  if (!hint) return false
  const id = normalizeKey(fieldId)
  const name = normalizeKey(fieldName)
  if (id && (id === hint || id.includes(hint) || hint.includes(id))) return true
  if (name && (name === hint || name.includes(hint) || hint.includes(name))) {
    return true
  }
  // "Field 15" vs "T15" / "15"
  const hintDigits = hint.replace(/\D/g, '')
  const idDigits = id.replace(/\D/g, '')
  const nameDigits = name.replace(/\D/g, '')
  if (hintDigits && (hintDigits === idDigits || hintDigits === nameDigits)) {
    return true
  }
  return false
}

/**
 * @param {MatchLoad} load
 * @param {MatchSample} sample
 * @returns {'exact' | 'grower_only' | 'field_only' | 'open' | null}
 */
function candidateScope(load, sample) {
  const hint = sample?.parsedId || {}
  const gHint = hint.growerHint || ''
  const fHint = hint.fieldHint || ''
  const hasGrower = Boolean(normalizeKey(load.growerName || ''))
  const hasField = Boolean(
    normalizeKey(load.fieldId || '') || normalizeKey(load.fieldName || ''),
  )
  const gOk = !gHint || !hasGrower || growerMatches(load.growerName || '', gHint)
  const fOk =
    !fHint ||
    !hasField ||
    fieldMatches(load.fieldId || '', load.fieldName || '', fHint)

  // If both sides declare grower/field, both must match
  if (gHint && hasGrower && !gOk) return null
  if (fHint && hasField && !fOk) return null

  if (gHint && hasGrower && fHint && hasField && gOk && fOk) return 'exact'
  if (gHint && hasGrower && gOk) return 'grower_only'
  if (fHint && hasField && fOk) return 'field_only'
  // Open pool when load or sample lacks identifiers
  if (!hasGrower && !hasField) return 'open'
  if (!gHint && !fHint) return 'open'
  if (gOk && fOk) return 'open'
  return null
}

/**
 * Prefer exact > grower_only > field_only > open.
 * @param {string} scope
 * @returns {number}
 */
function scopeRank(scope) {
  switch (scope) {
    case 'exact':
      return 4
    case 'grower_only':
      return 3
    case 'field_only':
      return 2
    case 'open':
      return 1
    default:
      return 0
  }
}

/**
 * @param {MatchSample} sample
 * @returns {number | null}
 */
function sampleMs(sample) {
  const iso = sample?.sampledAt
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

/**
 * @param {MatchLoad} load
 * @returns {number | null}
 */
function loadMs(load) {
  const t = Date.parse(String(load?.arrivedAt || ''))
  return Number.isFinite(t) ? t : null
}

/**
 * @param {MatchSample[]} candidates
 * @param {number} targetMs
 * @returns {MatchSample | null}
 */
function pickNearest(candidates, targetMs) {
  let best = null
  let bestDist = Infinity
  for (const s of candidates) {
    const ms = sampleMs(s)
    if (ms == null) continue
    const dist = Math.abs(ms - targetMs)
    if (dist < bestDist) {
      bestDist = dist
      best = s
    }
  }
  return best
}

/**
 * Latest sample at or before target.
 * @param {MatchSample[]} candidates
 * @param {number} targetMs
 * @returns {MatchSample | null}
 */
function pickPrevious(candidates, targetMs) {
  let best = null
  let bestMs = -Infinity
  for (const s of candidates) {
    const ms = sampleMs(s)
    if (ms == null || ms > targetMs) continue
    if (ms >= bestMs) {
      bestMs = ms
      best = s
    }
  }
  return best
}

/**
 * Surrounding samples for linear interpolate.
 * @param {MatchSample[]} candidates
 * @param {number} targetMs
 * @returns {{ before: MatchSample | null, after: MatchSample | null }}
 */
function pickBracket(candidates, targetMs) {
  let before = null
  let beforeMs = -Infinity
  let after = null
  let afterMs = Infinity
  for (const s of candidates) {
    const ms = sampleMs(s)
    if (ms == null) continue
    if (ms <= targetMs && ms >= beforeMs) {
      beforeMs = ms
      before = s
    }
    if (ms >= targetMs && ms <= afterMs) {
      afterMs = ms
      after = s
    }
  }
  return { before, after }
}

/**
 * @param {number | null | undefined} a
 * @param {number | null | undefined} b
 * @param {number} w  weight toward b
 * @returns {number | null}
 */
function lerpNullable(a, b, w) {
  if (a == null && b == null) return null
  if (a == null) return b
  if (b == null) return a
  return a + (b - a) * w
}

/**
 * @param {MatchLoad} load
 * @param {MatchSample[]} samples
 * @returns {{ sample: MatchSample, scope: string }[]}
 */
function collectCandidates(load, samples) {
  /** @type {{ sample: MatchSample, scope: string }[]} */
  const out = []
  for (const sample of samples) {
    if (sampleMs(sample) == null) continue
    if (sample.moisturePct == null && sample.dryMatterPct == null) continue
    const scope = candidateScope(load, sample)
    if (!scope) continue
    out.push({ sample, scope })
  }
  if (!out.length) return out
  const bestRank = Math.max(...out.map((c) => scopeRank(c.scope)))
  return out.filter((c) => scopeRank(c.scope) === bestRank)
}

/**
 * @param {MatchLoad} load
 * @param {MatchSample[]} samples
 * @param {MatchMode} mode
 * @returns {MoistureAssignment | null}
 */
function matchOneLoad(load, samples, mode) {
  const target = loadMs(load)
  if (target == null) return null

  const candidates = collectCandidates(load, samples)
  if (!candidates.length) return null

  const pool = candidates.map((c) => c.sample)
  const scope = candidates[0].scope

  if (mode === 'previous') {
    const sample = pickPrevious(pool, target)
    if (!sample) return null
    return {
      loadId: load.id,
      mode,
      moisturePct: sample.moisturePct ?? null,
      dryMatterPct: sample.dryMatterPct ?? null,
      sampledAt: sample.sampledAt ?? null,
      sampleId: sample.sampleId ?? null,
      labNumber: sample.labNumber ?? null,
      scope,
      reason: 'previous sample at or before arrivedAt',
      sample,
    }
  }

  if (mode === 'interpolate') {
    const { before, after } = pickBracket(pool, target)
    if (before && after && before !== after) {
      const bMs = sampleMs(before)
      const aMs = sampleMs(after)
      if (bMs != null && aMs != null && aMs > bMs) {
        const w = (target - bMs) / (aMs - bMs)
        return {
          loadId: load.id,
          mode,
          moisturePct: lerpNullable(before.moisturePct, after.moisturePct, w),
          dryMatterPct: lerpNullable(
            before.dryMatterPct,
            after.dryMatterPct,
            w,
          ),
          sampledAt: new Date(target).toISOString(),
          sampleId: before.sampleId || after.sampleId || null,
          labNumber: before.labNumber || after.labNumber || null,
          scope,
          reason: 'interpolated between surrounding samples',
          sample: before,
          sampleBefore: before,
          sampleAfter: after,
          weight: w,
        }
      }
    }
    // Fall back to nearest if we can't bracket
    const sample = before || after || pickNearest(pool, target)
    if (!sample) return null
    return {
      loadId: load.id,
      mode,
      moisturePct: sample.moisturePct ?? null,
      dryMatterPct: sample.dryMatterPct ?? null,
      sampledAt: sample.sampledAt ?? null,
      sampleId: sample.sampleId ?? null,
      labNumber: sample.labNumber ?? null,
      scope,
      reason: before || after
        ? 'interpolate fallback to single-sided sample'
        : 'interpolate fallback to nearest',
      sample,
      sampleBefore: before,
      sampleAfter: after,
      weight: null,
    }
  }

  // nearest (default)
  const sample = pickNearest(pool, target)
  if (!sample) return null
  return {
    loadId: load.id,
    mode: 'nearest',
    moisturePct: sample.moisturePct ?? null,
    dryMatterPct: sample.dryMatterPct ?? null,
    sampledAt: sample.sampledAt ?? null,
    sampleId: sample.sampleId ?? null,
    labNumber: sample.labNumber ?? null,
    scope,
    reason: 'nearest sample by sampledAt',
    sample,
  }
}

/**
 * @param {object} opts
 * @param {MatchLoad[]} opts.loads
 * @param {MatchSample[]} opts.samples
 * @param {MatchMode} [opts.mode]
 * @returns {{ assignments: MoistureAssignment[], unmatched: MatchLoad[], mode: MatchMode }}
 */
function matchLoadsToSamples(opts) {
  const loads = Array.isArray(opts?.loads) ? opts.loads : []
  const samples = Array.isArray(opts?.samples) ? opts.samples : []
  const mode = /** @type {MatchMode} */ (
    ['nearest', 'previous', 'interpolate'].includes(opts?.mode)
      ? opts.mode
      : 'nearest'
  )

  /** @type {MoistureAssignment[]} */
  const assignments = []
  /** @type {MatchLoad[]} */
  const unmatched = []

  for (const load of loads) {
    const assignment = matchOneLoad(load, samples, mode)
    if (assignment) assignments.push(assignment)
    else unmatched.push(load)
  }

  return { assignments, unmatched, mode }
}

module.exports = {
  normalizeKey,
  growerMatches,
  fieldMatches,
  matchLoadsToSamples,
  matchOneLoad,
}
