/**
 * What a lab Sample ID says: the grower, the field, and the time of the sample,
 * and whether a scale customer name is the same place. Shared by the desktop
 * file readers and the main window, so it uses no Node modules.
 */

'use strict'

/** Trailing clock time embedded in Sample ID */
const TIME_RE = /\b(\d{1,2}:\d{2}\s*[AaPp][Mm])\s*$/

const DIRECTION_TOKENS = new Set([
  'NORTH',
  'SOUTH',
  'EAST',
  'WEST',
  'NE',
  'NW',
  'SE',
  'SW',
])

/**
 * Parse M/D/YYYY or MM/DD/YYYY (optional spaces).
 * @param {string} raw
 * @returns {{ y: number, m: number, d: number } | null}
 */
function parseUsDateParts(raw) {
  const s = String(raw || '').trim()
  const m = /^(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{2,4})$/.exec(s)
  if (!m) return null
  let y = Number(m[3])
  if (y < 100) y += 2000
  const mo = Number(m[1])
  const d = Number(m[2])
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  return { y, m: mo, d }
}

/**
 * @param {string} timeRaw  e.g. "5:02 PM"
 * @returns {{ h: number, min: number } | null}
 */
function parseClockTime(timeRaw) {
  const s = String(timeRaw || '').trim()
  const m = /^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/.exec(s)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2])
  const ap = m[3].toUpperCase()
  if (!Number.isFinite(h) || !Number.isFinite(min) || min < 0 || min > 59) {
    return null
  }
  if (h < 1 || h > 12) return null
  if (ap === 'AM') {
    if (h === 12) h = 0
  } else if (h !== 12) {
    h += 12
  }
  return { h, min }
}

/**
 * Combine date-only + optional clock into local ISO string.
 * @param {string} dateSampled
 * @param {string | null | undefined} time
 * @returns {string | null}
 */
function combineSampledAt(dateSampled, time) {
  const parts = parseUsDateParts(dateSampled)
  if (!parts) return null
  const clock = time ? parseClockTime(time) : null
  const h = clock ? clock.h : 12
  const min = clock ? clock.min : 0
  const dt = new Date(parts.y, parts.m - 1, parts.d, h, min, 0, 0)
  if (
    dt.getFullYear() !== parts.y ||
    dt.getMonth() !== parts.m - 1 ||
    dt.getDate() !== parts.d
  ) {
    return null
  }
  return dt.toISOString()
}

/**
 * Field-like last token: T15, 25, 11A, etc. (not FARMS / AM / PM).
 * @param {string} tok
 * @returns {boolean}
 */
function looksLikeFieldToken(tok) {
  const t = String(tok || '').trim()
  if (!t) return false
  if (/^(FARMS?|AM|PM)$/i.test(t)) return false
  // Digits, or short letter+digit codes (T15, 15A, A12)
  return /^[A-Za-z]{0,3}\d{1,4}[A-Za-z]{0,2}$/.test(t)
}

/**
 * Parse Sample ID into grower / field / time hints.
 * Examples:
 *   "MAPLE T15 5:02 PM"      → MAPLE / T15 / 5:02 PM
 *   "OAK FARM - CREEK 7:30 AM"
 *   "RT FARMS 22 3:22 PM"
 *   "RT FARMS 3:34 PM"       → RT FARMS / (none)
 *   "R&R FARMS 12:00 PM"
 *   "MAPLE - 11 1:27 PM"
 *   "MAPLE T15"              → no time
 *
 * @param {string} sampleId
 * @returns {{ growerHint: string, fieldHint: string, time: string | null, raw: string }}
 */
function parseSampleId(sampleId) {
  const raw = String(sampleId || '').trim().replace(/\s+/g, ' ')
  if (!raw) {
    return { growerHint: '', fieldHint: '', time: null, raw: '' }
  }

  let time = null
  let body = raw
  const tm = TIME_RE.exec(raw)
  if (tm) {
    time = tm[1].replace(/\s+/g, ' ').toUpperCase().replace(/([AP])M$/i, (_, ap) => `${ap.toUpperCase()}M`)
    // Normalize "5:02 PM"
    const clock = parseClockTime(tm[1])
    if (clock) {
      const h12 = ((clock.h + 11) % 12) + 1
      const ap = clock.h >= 12 ? 'PM' : 'AM'
      time = `${h12}:${String(clock.min).padStart(2, '0')} ${ap}`
    }
    body = raw.slice(0, tm.index).trim()
  }

  // "GROWER - FIELD"
  const dash = /^(.+?)\s+-\s+(.+)$/.exec(body)
  if (dash) {
    return {
      growerHint: dash[1].trim(),
      fieldHint: dash[2].trim(),
      time,
      raw,
    }
  }

  const tokens = body.split(/\s+/).filter(Boolean)
  if (tokens.length >= 2 && looksLikeFieldToken(tokens[tokens.length - 1])) {
    return {
      growerHint: tokens.slice(0, -1).join(' '),
      fieldHint: tokens[tokens.length - 1],
      time,
      raw,
    }
  }

  return {
    growerHint: body,
    fieldHint: '',
    time,
    raw,
  }
}

/**
 * @param {string} value
 * @returns {string[]}
 */
function nameTokens(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !DIRECTION_TOKENS.has(token))
}

/**
 * One-character substitution for names like SCHLONTZ / SCHLUNTZ.
 * Short tokens such as 3T must match exactly.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function tokenEquals(a, b) {
  if (a === b) return true
  if (a.length < 6 || a.length !== b.length) return false
  let diffs = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diffs++
    if (diffs > 1) return false
  }
  return diffs === 1
}

/**
 * Scale customer strings carry the field ("Oak Farm Creek",
 * "Maple Acres 3T"). Every grower and field token from the lab
 * Sample ID has to show up in that customer name.
 * @param {string} customer
 * @param {{ growerHint?: string, fieldHint?: string }} [parsedId]
 * @returns {boolean}
 */
function customerMatchesSample(customer, parsedId) {
  const cust = nameTokens(customer)
  const need = [
    ...nameTokens(parsedId?.growerHint || ''),
    ...nameTokens(parsedId?.fieldHint || ''),
  ]
  if (!cust.length || !need.length) return false
  return need.every((token) => cust.some((have) => tokenEquals(have, token)))
}

module.exports = {
  parseUsDateParts,
  parseClockTime,
  combineSampledAt,
  looksLikeFieldToken,
  parseSampleId,
  nameTokens,
  tokenEquals,
  customerMatchesSample,
}
