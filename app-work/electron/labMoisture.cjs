/**
 * Parse dairy/lab feed moisture CSV exports (e.g. FD64124.CSV).
 * Pure + file helpers; no Electron dependency.
 */

'use strict'

const fs = require('fs')

const EXPECTED_HEADERS = [
  'Account',
  'Lab Number',
  'Date Received',
  'Date Reported',
  'Feedstuff',
  'Date Sampled',
  'Sample ID',
  'Client Name',
  'Sample Location',
  'Basis',
  'Moisture (%)',
  'Dry Matter (%)',
]

/** FD64124 uses "Moisture (%)"; FD64769 uses "Moisture AsFed". */
const MOISTURE_COLUMNS = ['Moisture (%)', 'Moisture AsFed', 'Moisture']
const DRY_MATTER_COLUMNS = ['Dry Matter (%)', 'Dry Matter AsFed', 'Dry Matter']
const CORE_COLUMNS = [
  'Lab Number',
  'Feedstuff',
  'Date Sampled',
  'Sample ID',
  'Client Name',
]

/** Trailing clock time embedded in Sample ID */
const TIME_RE = /\b(\d{1,2}:\d{2}\s*[AaPp][Mm])\s*$/

/**
 * @param {string} value
 * @returns {string}
 */
function stripBom(value) {
  return String(value || '').replace(/^\uFEFF/, '')
}

/**
 * Minimal CSV row parser — handles quoted fields and doubled quotes.
 * @param {string} line
 * @returns {string[]}
 */
function parseCsvLine(line) {
  const out = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

/**
 * @param {string} text
 * @returns {string[][]}
 */
function splitCsvRows(text) {
  const raw = stripBom(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = raw.split('\n')
  /** @type {string[][]} */
  const rows = []
  for (const line of lines) {
    if (!line.trim()) continue
    rows.push(parseCsvLine(line).map((c) => String(c).trim()))
  }
  return rows
}

/**
 * @param {string} s
 * @returns {string}
 */
function normKey(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

/**
 * @param {string[]} headerCells
 * @returns {Record<string, number>}
 */
function mapHeaderIndexes(headerCells) {
  /** @type {Record<string, number>} */
  const idx = {}
  for (let i = 0; i < headerCells.length; i++) {
    idx[normKey(headerCells[i])] = i
  }
  return idx
}

/**
 * @param {string[]} row
 * @param {Record<string, number>} idx
 * @param {string} name
 * @returns {string}
 */
function cell(row, idx, name) {
  const i = idx[normKey(name)]
  if (i == null || i < 0 || i >= row.length) return ''
  return String(row[i] ?? '').trim()
}

/**
 * First column in `names` that exists on the header, even if the cell is blank.
 * @param {string[]} row
 * @param {Record<string, number>} idx
 * @param {string[]} names
 * @returns {string}
 */
function cellFirst(row, idx, names) {
  for (const name of names) {
    if (idx[normKey(name)] != null) return cell(row, idx, name)
  }
  return ''
}

/**
 * @param {string} raw
 * @returns {number | null}
 */
function parsePct(raw) {
  const n = Number(String(raw || '').replace(/[^0-9.+-]/g, ''))
  return Number.isFinite(n) ? n : null
}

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
 *   "BLACH T15 5:02 PM"      → BLACH / T15 / 5:02 PM
 *   "RON BLACH - KORF 7:30 AM"
 *   "JT FARMS 22 3:22 PM"
 *   "JT FARMS 3:34 PM"       → JT FARMS / (none)
 *   "T&T FARMS 12:00 PM"
 *   "TRUJILLO - 11 1:27 PM"
 *   "BLACH T15"              → no time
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
 * Method / NFTA junk row (row 2 in FD64124): empty ids, Moisture = "Calc".
 * @param {string[]} row
 * @param {Record<string, number>} idx
 * @returns {boolean}
 */
function isMethodJunkRow(row, idx) {
  const lab = cell(row, idx, 'Lab Number')
  const sampleId = cell(row, idx, 'Sample ID')
  const moisture = cellFirst(row, idx, MOISTURE_COLUMNS)
  const dm = cellFirst(row, idx, DRY_MATTER_COLUMNS)
  if (!lab && !sampleId && /^calc$/i.test(moisture)) return true
  if (!lab && !sampleId && /nfta/i.test(dm)) return true
  if (!lab && !sampleId && !moisture && !dm) return true
  return false
}

/**
 * @typedef {object} LabSample
 * @property {string} labNumber
 * @property {string} feedstuff
 * @property {string} dateSampled
 * @property {string} sampleId
 * @property {string} clientName
 * @property {string} sampleLocation
 * @property {string} basis
 * @property {number | null} moisturePct
 * @property {number | null} dryMatterPct
 * @property {{ growerHint: string, fieldHint: string, time: string | null, raw: string }} parsedId
 * @property {string | null} sampledAt  ISO if date (+ optional time) parseable
 * @property {number} rowNumber         1-based source row (including header)
 */

/**
 * Parse lab CSV text into structured samples.
 * @param {string} text
 * @returns {{ samples: LabSample[], warnings: string[], header: string[] }}
 */
function parseLabMoistureCsv(text) {
  /** @type {string[]} */
  const warnings = []
  const rows = splitCsvRows(text)
  if (!rows.length) {
    return { samples: [], warnings: ['CSV is empty'], header: [] }
  }

  const header = rows[0]
  const idx = mapHeaderIndexes(header)
  for (const expected of CORE_COLUMNS) {
    if (idx[normKey(expected)] == null) {
      warnings.push(`Missing expected column: ${expected}`)
    }
  }
  const hasMoisture = MOISTURE_COLUMNS.some((name) => idx[normKey(name)] != null)
  const hasDm = DRY_MATTER_COLUMNS.some((name) => idx[normKey(name)] != null)
  if (!hasMoisture && !hasDm) {
    warnings.push('Missing expected column: Moisture (%) or Moisture AsFed')
  }

  /** @type {LabSample[]} */
  const samples = []
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]
    const rowNumber = r + 1
    if (isMethodJunkRow(row, idx)) {
      warnings.push(`Skipped method/header junk row ${rowNumber}`)
      continue
    }

    const sampleId = cell(row, idx, 'Sample ID')
    const moisturePct = parsePct(cellFirst(row, idx, MOISTURE_COLUMNS))
    const dryMatterPct = parsePct(cellFirst(row, idx, DRY_MATTER_COLUMNS))
    const labNumber = cell(row, idx, 'Lab Number').replace(/\s+/g, '')
    const dateSampled = cell(row, idx, 'Date Sampled')

    if (!sampleId && moisturePct == null && dryMatterPct == null) {
      warnings.push(`Skipped empty data row ${rowNumber}`)
      continue
    }

    if (!sampleId) {
      warnings.push(`Row ${rowNumber}: missing Sample ID`)
    }
    if (moisturePct == null && dryMatterPct == null) {
      warnings.push(`Row ${rowNumber}: no numeric moisture/DM`)
    }

    const parsedId = parseSampleId(sampleId)
    const sampledAt = combineSampledAt(dateSampled, parsedId.time)
    if (dateSampled && !parseUsDateParts(dateSampled)) {
      warnings.push(`Row ${rowNumber}: could not parse Date Sampled "${dateSampled}"`)
    } else if (dateSampled && parsedId.time && !sampledAt) {
      warnings.push(
        `Row ${rowNumber}: could not combine Date Sampled + time for "${sampleId}"`,
      )
    } else if (dateSampled && !parsedId.time) {
      // date-only noon local — still useful for matching
      if (!sampledAt) {
        warnings.push(`Row ${rowNumber}: date-only Sample ID without usable date`)
      }
    }

    samples.push({
      labNumber,
      feedstuff: cell(row, idx, 'Feedstuff'),
      dateSampled,
      sampleId,
      clientName: cell(row, idx, 'Client Name'),
      sampleLocation: cell(row, idx, 'Sample Location'),
      basis: cell(row, idx, 'Basis'),
      moisturePct,
      dryMatterPct,
      parsedId,
      sampledAt,
      rowNumber,
    })
  }

  return { samples, warnings, header }
}

/**
 * @param {string} filePath
 * @param {BufferEncoding} [encoding]
 * @returns {{ samples: LabSample[], warnings: string[], header: string[], path: string }}
 */
function parseLabMoistureFile(filePath, encoding = 'utf8') {
  const text = fs.readFileSync(filePath, encoding)
  const parsed = parseLabMoistureCsv(text)
  return { ...parsed, path: filePath }
}

module.exports = {
  EXPECTED_HEADERS,
  MOISTURE_COLUMNS,
  DRY_MATTER_COLUMNS,
  parseCsvLine,
  parseSampleId,
  parseUsDateParts,
  parseClockTime,
  combineSampledAt,
  parseLabMoistureCsv,
  parseLabMoistureFile,
  looksLikeFieldToken,
}
