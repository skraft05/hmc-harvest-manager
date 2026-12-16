/**
 * Simple Track: the sample catalog and the sample label.
 *
 * Pure functions only. The screen (simpleTrack.jsx) does the device calls and
 * the saving. A sample is one row of the catalog:
 *   { id, sampleId, source, type, typeOther, growerId, growerName, fieldId,
 *     fieldName, at, moisturePct, testWeightLbsBu, temperatureF, createdAt,
 *     printedAt, printCount }
 * source is 'track' (made on the Simple Track tab) or 'gac-hmc' / 'gac-dry-corn'
 * (a label printed from the existing GAC flows, recorded when it is printed).
 *
 * The label carries a QR code that holds only the sample ID. The QR is drawn as
 * an inline SVG from a small pure JS encoder, so it works offline and prints on
 * the same path as the text.
 */

'use strict'

const qrcode = require('qrcode-generator')
const Layout = require('./labelLayout.cjs')

const TYPES = ['High Moisture Corn', 'Dry Corn', 'Corn Silage', 'Alfalfa Haylage', 'Sorghum Silage', 'Small Grains Silage', 'Grinder', 'Other']
const OTHER = 'Other'
const OTHER_MAX = 40
const SOURCES = { track: 'Simple Track', 'gac-hmc': 'GAC label (HMC)', 'gac-dry-corn': 'GAC label (Dry Corn)' }
const ID_PREFIX = 'ST'
const MAX_SAMPLES = 10000

function text(value) {
  return String(value ?? '').trim()
}

function positive(value) {
  if (value === '' || value == null) return null
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function pad(n, width = 2) {
  return String(n).padStart(width, '0')
}

/** A date and a clock time as typed (2026-12-04, 09:30) to an ISO moment, or '' when they do not make one. */
function momentFrom(date, time) {
  const day = text(date)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return ''
  const clock = text(time) || '00:00'
  if (!/^\d{1,2}:\d{2}$/.test(clock)) return ''
  const stamp = new Date(`${day}T${clock.padStart(5, '0')}`)
  return Number.isNaN(stamp.getTime()) ? '' : stamp.toISOString()
}

/** The local date and time inputs (2026-12-04, 09:30) for an ISO moment. */
function inputsFor(iso) {
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return { date: '', time: '' }
  return { date: `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`, time: `${pad(when.getHours())}:${pad(when.getMinutes())}` }
}

/** A datetime-local value (2026-12-04T09:30) as a time, or null. */
function boundary(value) {
  const raw = text(value)
  if (!raw) return null
  const stamp = new Date(raw.length === 10 ? `${raw}T00:00` : raw)
  return Number.isNaN(stamp.getTime()) ? null : stamp.getTime()
}

/** The label's type line: the write-in for Other. */
function typeLine(sample) {
  if (!sample) return ''
  if (sample.type === OTHER) return text(sample.typeOther) || OTHER
  return text(sample.type)
}

/**
 * A type written as free text (the HMC list has Alfalfa Hay and Wheat) to a catalog type.
 * A name that is one of the types keeps it; anything else is Other with the text as the write-in.
 */
function typeFromText(value) {
  const name = text(value)
  const known = TYPES.find((type) => type !== OTHER && type.toLowerCase() === name.toLowerCase())
  if (known) return { type: known, typeOther: '' }
  return { type: OTHER, typeOther: name.slice(0, OTHER_MAX) }
}

function dayKey(now) {
  return `${pad(now.getFullYear() % 100)}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
}

/**
 * The next sample ID: ST-YYMMDD-NNN, a running number for the day. The numbers
 * only go up (they are kept in track.seq), so the ID of a removed sample is not
 * handed out again.
 */
function nextSampleId(track, now = new Date(), stationCode = '') {
  const used = new Set(((track && track.samples) || []).map((row) => row.sampleId))
  const key = dayKey(now)
  const seq = (track && track.seq) || {}
  const rawCode = String(stationCode || (track && track.stationCode) || '').trim().toUpperCase()
  const code = /^[A-Z]$/.test(rawCode) ? rawCode : ''
  let n = Math.max(0, Math.floor(Number(seq[key]) || 0))
  let id
  do {
    n += 1
    id = `${ID_PREFIX}-${key}-${code}${pad(n, 3)}`
  } while (used.has(id))
  return { sampleId: id, key, n }
}

function validateReadings(input) {
  const out = {}
  const moisture = text(input.moisturePct)
  if (moisture !== '') {
    const value = Number(moisture)
    if (!(Number.isFinite(value) && value > 0 && value <= 100)) return { error: 'Moisture must be a percent above 0 and up to 100, or left blank.' }
    out.moisturePct = value
  }
  const weight = text(input.testWeightLbsBu)
  if (weight !== '') {
    const value = Number(weight)
    if (!(Number.isFinite(value) && value > 0 && value <= 100)) return { error: 'BU test weight must be pounds per bushel above 0 and up to 100, or left blank.' }
    out.testWeightLbsBu = value
  }
  const temp = text(input.temperatureF)
  if (temp !== '') {
    const value = Number(temp)
    if (!(Number.isFinite(value) && value >= -40 && value <= 250)) return { error: 'Temperature must be degrees F from -40 to 250, or left blank.' }
    out.temperatureF = value
  }
  return { readings: out }
}

/**
 * Checks the form and builds the sample, or says what is wrong.
 * input: { type, typeOther, growerId, fieldId, date, time, moisturePct, testWeightLbsBu, temperatureF }
 * lookups: { growerName(id), fieldName(growerId, fieldId) }
 * Returns { ok: true, sample, seqKey, seqN } or { ok: false, message }.
 */
function buildSample(input, track, lookups, now = new Date()) {
  const type = text(input.type)
  if (!TYPES.includes(type)) return { ok: false, message: 'Choose a sample type.' }
  const typeOther = text(input.typeOther)
  if (type === OTHER && !typeOther) return { ok: false, message: 'Write in the sample type for Other.' }
  if (typeOther.length > OTHER_MAX) return { ok: false, message: `The written-in type can be up to ${OTHER_MAX} characters.` }
  const at = momentFrom(input.date, input.time)
  if (!at) return { ok: false, message: 'Enter a date and a time.' }
  const checked = validateReadings(input)
  if (checked.error) return { ok: false, message: checked.error }
  const find = lookups || {}
  const growerId = text(input.growerId)
  const fieldId = text(input.fieldId)
  const next = nextSampleId(track, now)
  const sample = {
    id: `sample_${now.getTime().toString(36)}_${next.n}`,
    sampleId: next.sampleId,
    source: 'track',
    type,
    typeOther: type === OTHER ? typeOther : '',
    growerId,
    growerName: growerId && find.growerName ? text(find.growerName(growerId)) : '',
    fieldId,
    fieldName: fieldId && find.fieldName ? text(find.fieldName(growerId, fieldId)) : '',
    at,
    createdAt: now.toISOString(),
    printedAt: '',
    printCount: 0,
    ...checked.readings,
  }
  return { ok: true, sample, seqKey: next.key, seqN: next.n }
}

function normalizeSample(row) {
  if (!row || typeof row !== 'object') return null
  const sampleId = text(row.sampleId)
  if (!sampleId) return null
  const type = TYPES.includes(text(row.type)) ? text(row.type) : OTHER
  const out = {
    id: text(row.id) || `sample_${sampleId}`,
    sampleId,
    source: SOURCES[row.source] ? row.source : 'track',
    type,
    typeOther: type === OTHER ? text(row.typeOther) : '',
    growerId: text(row.growerId),
    growerName: text(row.growerName),
    fieldId: text(row.fieldId),
    fieldName: text(row.fieldName),
    at: Number.isNaN(new Date(row.at).getTime()) ? '' : new Date(row.at).toISOString(),
    createdAt: text(row.createdAt),
    printedAt: text(row.printedAt),
    printCount: Math.max(0, Math.floor(Number(row.printCount) || 0)),
  }
  const moisture = positive(row.moisturePct)
  const weight = positive(row.testWeightLbsBu)
  if (moisture != null) out.moisturePct = moisture
  if (weight != null) out.testWeightLbsBu = weight
  if (row.temperatureF !== '' && row.temperatureF != null && Number.isFinite(Number(row.temperatureF))) out.temperatureF = Number(row.temperatureF)
  return out
}

/** The saved catalog, made safe to use. Anything that is not a sample is dropped. */
function normalizeTrack(src) {
  const raw = src && typeof src === 'object' ? src : {}
  const seen = new Set()
  const samples = []
  for (const row of Array.isArray(raw.samples) ? raw.samples : []) {
    const clean = normalizeSample(row)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)
    samples.push(clean)
  }
  const seq = {}
  for (const [key, value] of Object.entries(raw.seq && typeof raw.seq === 'object' ? raw.seq : {})) {
    if (/^\d{6}$/.test(key) && Number.isFinite(Number(value)) && Number(value) > 0) seq[key] = Math.floor(Number(value))
  }
  const kept = { samples: samples.slice(-MAX_SAMPLES), seq }
  return require('./simpleTrackShipments.cjs').normalizeShipments(raw, kept)
}

function blankTrack() {
  return { samples: [], seq: {}, shipments: [], shipSeq: {}, manifestContact: { contactName: '', contactPhone: '', emails: [] } }
}

/** Adds a new sample and moves the day's running number past it. Returns the track. */
function addSample(track, built) {
  const base = normalizeTrack(track)
  base.samples.push(built.sample)
  base.seq[built.seqKey] = Math.max(base.seq[built.seqKey] || 0, built.seqN)
  return base
}

/**
 * Notes a label printed from the existing GAC flows. One row per flow and Sample ID:
 * printing the same Sample ID again updates that row and counts the print.
 * entry: { source, sampleId, growerId, growerName, fieldName, commodity, date, time, receivedAt, moisture, testWeight, temperature }
 */
function recordGacLabel(track, entry, now = new Date()) {
  const source = entry && SOURCES[entry.source] && entry.source !== 'track' ? entry.source : ''
  const sampleId = text(entry && entry.sampleId)
  if (!source || !sampleId) return normalizeTrack(track)
  const base = normalizeTrack(track)
  const kind = typeFromText(entry.commodity || (source === 'gac-dry-corn' ? 'Dry Corn' : ''))
  const received = entry.receivedAt ? new Date(entry.receivedAt) : null
  let at = ''
  const typed = momentFromLabel(entry.date, entry.time)
  if (typed) at = typed
  else if (received && !Number.isNaN(received.getTime())) at = received.toISOString()
  else at = now.toISOString()
  const moisture = positive(entry.moisture)
  const weight = positive(entry.testWeight)
  const temp = positive(entry.temperature)
  const existing = base.samples.find((row) => row.source === source && row.sampleId === sampleId)
  const row = existing || {
    id: `sample_${source}_${sampleId}`.replace(/\s+/g, '_'),
    sampleId,
    source,
    createdAt: now.toISOString(),
    printCount: 0,
  }
  row.type = kind.type
  row.typeOther = kind.typeOther
  row.growerId = text(entry.growerId)
  row.growerName = text(entry.growerName)
  row.fieldId = text(entry.fieldId)
  row.fieldName = text(entry.fieldName)
  row.at = at
  row.printedAt = now.toISOString()
  row.printCount = (row.printCount || 0) + 1
  delete row.moisturePct
  delete row.testWeightLbsBu
  delete row.temperatureF
  if (moisture != null) row.moisturePct = moisture
  if (weight != null) row.testWeightLbsBu = weight
  if (temp != null) row.temperatureF = temp
  if (!existing) base.samples.push(row)
  base.samples = base.samples.slice(-MAX_SAMPLES)
  return base
}

/** A label's date (10/5/2026 or 2026-10-05) and time (2:05 PM or 14:05) as an ISO moment, or ''. */
function momentFromLabel(date, time) {
  const day = text(date)
  if (!day || day === '—') return ''
  const clock = text(time)
  const stamp = new Date(`${day} ${clock && clock !== '—' ? clock : '12:00 AM'}`)
  return Number.isNaN(stamp.getTime()) ? '' : stamp.toISOString()
}

function removeSample(track, id) {
  const base = normalizeTrack(track)
  base.samples = base.samples.filter((row) => row.id !== id)
  return base
}

/** Counts a reprint of a catalog label. */
function notePrinted(track, id, now = new Date()) {
  const base = normalizeTrack(track)
  const row = base.samples.find((item) => item.id === id)
  if (row) {
    row.printedAt = now.toISOString()
    row.printCount = (row.printCount || 0) + 1
  }
  return base
}

/* ----------------------------------- the catalog ----------------------------------- */

function whenText(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
}

function numberText(value, digits = 1) {
  const n = Number(value)
  if (value === '' || value == null || !Number.isFinite(n)) return ''
  return String(Math.round(n * 10 ** digits) / 10 ** digits)
}

/** Everything a search looks at, lower case, in one string. */
function searchText(sample) {
  return [
    sample.sampleId,
    typeLine(sample),
    sample.type,
    sample.growerName,
    sample.fieldName,
    SOURCES[sample.source] || '',
    whenText(sample.at),
    inputsFor(sample.at).date,
    numberText(sample.moisturePct),
    numberText(sample.testWeightLbsBu),
    numberText(sample.temperatureF, 0),
  ]
    .join(' ')
    .toLowerCase()
}

/**
 * The rows that match the search text and the filters, newest first.
 * filters: { text, from, to, type, grower, field }. Blank means no filter.
 * from and to are date-time values (2026-12-04T09:30); a date alone starts the day for from and ends it for to.
 */
function filterSamples(samples, filters = {}) {
  const words = text(filters.text).toLowerCase().split(/\s+/).filter(Boolean)
  const from = boundary(filters.from)
  let to = boundary(filters.to)
  if (to != null && text(filters.to).length === 10) to += 24 * 60 * 60 * 1000 - 1
  const type = text(filters.type)
  const grower = text(filters.grower).toLowerCase()
  const field = text(filters.field).toLowerCase()
  const out = []
  for (const sample of samples || []) {
    const at = new Date(sample.at).getTime()
    if (from != null && !(at >= from)) continue
    if (to != null && !(at <= to)) continue
    if (type && sample.type !== type) continue
    if (grower && text(sample.growerName).toLowerCase() !== grower) continue
    if (field && text(sample.fieldName).toLowerCase() !== field) continue
    if (words.length) {
      const hay = searchText(sample)
      if (!words.every((word) => hay.includes(word))) continue
    }
    out.push(sample)
  }
  return out.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime() || String(b.sampleId).localeCompare(String(a.sampleId)))
}

/** The distinct, sorted names to offer in a filter dropdown. */
function distinct(samples, key) {
  const names = new Map()
  for (const sample of samples || []) {
    const name = text(sample[key])
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b))
}

/** A short line that says which filters are on, for the printout. */
function filterSummary(filters = {}) {
  const parts = []
  if (text(filters.text)) parts.push(`search "${text(filters.text)}"`)
  if (text(filters.from)) parts.push(`from ${whenText(new Date(boundary(filters.from)))}`)
  if (text(filters.to)) parts.push(`to ${whenText(new Date(boundary(filters.to)))}`)
  if (text(filters.type)) parts.push(`type ${text(filters.type)}`)
  if (text(filters.grower)) parts.push(`grower ${text(filters.grower)}`)
  if (text(filters.field)) parts.push(`field ${text(filters.field)}`)
  return parts.length ? parts.join(', ') : 'all samples'
}

const CSV_HEADERS = ['Sample ID', 'Date', 'Time', 'Type', 'Grower', 'Field', 'Moisture %', 'BU test wt lb/bu', 'Temp F', 'Source', 'Labels printed']

function csvCell(value) {
  let cell = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell
}

/** The catalog as a CSV. The first character of a cell that a spreadsheet could read as a formula is guarded. */
function toCsv(samples) {
  const rows = [CSV_HEADERS]
  for (const sample of samples || []) {
    const inputs = inputsFor(sample.at)
    const clock = new Date(sample.at)
    rows.push([
      sample.sampleId,
      inputs.date,
      Number.isNaN(clock.getTime()) ? '' : `${pad(clock.getHours())}:${pad(clock.getMinutes())}`,
      typeLine(sample),
      sample.growerName || '',
      sample.fieldName || '',
      numberText(sample.moisturePct),
      numberText(sample.testWeightLbsBu),
      numberText(sample.temperatureF, 0),
      SOURCES[sample.source] || '',
      sample.printCount || 0,
    ])
  }
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** The catalog as a printable page. */
function catalogHtml(samples, { title = 'Simple Track samples', company = '', summary = 'all samples', generatedAt = new Date() } = {}) {
  const rows = (samples || [])
    .map((sample) => {
      const cells = [
        sample.sampleId,
        whenText(sample.at),
        typeLine(sample),
        sample.growerName || '',
        sample.fieldName || '',
        numberText(sample.moisturePct),
        numberText(sample.testWeightLbsBu),
        numberText(sample.temperatureF, 0),
        SOURCES[sample.source] || '',
      ]
      return `<tr>${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`
    })
    .join('')
  const columns = ['Sample ID', 'Date and time', 'Type', 'Grower', 'Field', 'Moisture %', 'BU test wt', 'Temp F', 'Source']
  return `<div class="track-catalog">
<style>
.track-catalog{font-family:Arial,Helvetica,sans-serif;color:#000}
.track-catalog h1{font-size:16pt;margin:0 0 2px}
.track-catalog p{margin:0 0 8px;font-size:9.5pt;color:#333}
.track-catalog table{width:100%;border-collapse:collapse;font-size:9pt}
.track-catalog th{text-align:left;border-bottom:1.5px solid #000;padding:3px 6px 3px 0;font-size:8.5pt}
.track-catalog td{border-bottom:1px solid #ccc;padding:3px 6px 3px 0;vertical-align:top}
.track-catalog tr{page-break-inside:avoid}
</style>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(company ? `${company} · ` : '')}${(samples || []).length} sample${(samples || []).length === 1 ? '' : 's'} (${escapeHtml(summary)}) · printed ${escapeHtml(whenText(generatedAt))}</p>
<table><thead><tr>${columns.map((name) => `<th>${escapeHtml(name)}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${columns.length}">No samples.</td></tr>`}</tbody></table>
</div>`
}

/* ------------------------------------- the label ------------------------------------- */

/** The QR module grid for a text. Only the sample ID is ever passed in. */
function qrMatrix(value) {
  const code = qrcode(0, 'M')
  code.addData(String(value))
  code.make()
  const size = code.getModuleCount()
  const rows = []
  for (let r = 0; r < size; r += 1) {
    const row = []
    for (let c = 0; c < size; c += 1) row.push(code.isDark(r, c))
    rows.push(row)
  }
  return rows
}

const QUIET = 2

/** The QR as an inline SVG sized in inches, black on white, with a two-module quiet zone. */
function qrSvg(value, sizeIn = 0.62) {
  const grid = qrMatrix(value)
  const n = grid.length
  const span = n + QUIET * 2
  let path = ''
  for (let r = 0; r < n; r += 1) {
    let c = 0
    while (c < n) {
      if (!grid[r][c]) {
        c += 1
        continue
      }
      let run = 1
      while (c + run < n && grid[r][c + run]) run += 1
      path += `M${c + QUIET} ${r + QUIET}h${run}v1h-${run}z`
      c += run
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" class="st-qr-svg" viewBox="0 0 ${span} ${span}" width="${sizeIn}in" height="${sizeIn}in" shape-rendering="crispEdges" role="img" aria-label="QR code for the sample ID"><rect width="${span}" height="${span}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
}

function roundTenth(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0
}

function clockText(value) {
  const raw = text(value)
  if (!raw) return ''
  if (/[ap]\s*m/i.test(raw)) return raw.replace(/\s*([ap])\s*m/i, (_, letter) => ` ${letter.toUpperCase()}M`).replace(/\s+/g, ' ').trim()
  const match = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/)
  if (match) {
    const hour = Number(match[1])
    return `${hour % 12 || 12}:${match[2]} ${hour >= 12 ? 'PM' : 'AM'}`
  }
  return raw
}

/** What goes on the label for one catalog sample. */
function labelModel(sample, labelSettings) {
  const settings = labelSettings || {}
  const when = new Date(sample.at)
  const valid = !Number.isNaN(when.getTime())
  const moisture = positive(sample.moisturePct)
  const weight = positive(sample.testWeightLbsBu)
  const temp = sample.temperatureF === '' || sample.temperatureF == null || !Number.isFinite(Number(sample.temperatureF)) ? null : Number(sample.temperatureF)
  return {
    facilityName: settings.facilityName || 'Facility',
    sampleId: text(sample.sampleId),
    sampleDate: valid ? when.toLocaleDateString('en-US') : '—',
    sampleTime: valid ? when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '—',
    growerName: sample.growerName || '',
    commodity: typeLine(sample),
    moisture: moisture == null ? '—' : roundTenth(moisture),
    testWeight: weight == null ? '—' : weight,
    temperature: temp == null ? '—' : temp,
  }
}

const SAFE_MARGIN_IN = 0.2
const SAFE_MARGIN_MIN_IN = 0.1
const SAFE_MARGIN_MAX_IN = 0.5

/** The edge margin the label keeps clear on its right, from the label settings (the bottom has its own: bottomMarginIn). */
function safeMarginIn(labelSettings) {
  const value = Number((labelSettings || {}).labelSafeMarginIn)
  if (!Number.isFinite(value) || value <= 0) return SAFE_MARGIN_IN
  return Math.min(SAFE_MARGIN_MAX_IN, Math.max(SAFE_MARGIN_MIN_IN, Math.round(value * 100) / 100))
}

const BOTTOM_MARGIN_IN = 0.3
const BOTTOM_MARGIN_MIN_IN = 0.1
const BOTTOM_MARGIN_MAX_IN = 0.8
const OFFSET_MAX_IN = 0.5

/** The edge margin the label keeps clear at the bottom (the QR code sits just above it). */
function bottomMarginIn(labelSettings) {
  const value = Number((labelSettings || {}).labelBottomMarginIn)
  if (!Number.isFinite(value) || value <= 0) return BOTTOM_MARGIN_IN
  return Math.min(BOTTOM_MARGIN_MAX_IN, Math.max(BOTTOM_MARGIN_MIN_IN, Math.round(value * 100) / 100))
}

/** A shift of the whole label content in inches: positive is right (x) or down (y), negative is left or up. */
function offsetIn(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.min(OFFSET_MAX_IN, Math.max(-OFFSET_MAX_IN, Math.round(n * 100) / 100))
}

/** Right margin, bottom margin and shift, from the label settings, as the page builder uses them. */
function placementIn(labelSettings) {
  const settings = labelSettings || {}
  return { rightIn: safeMarginIn(settings), bottomIn: bottomMarginIn(settings), offsetXIn: offsetIn(settings.labelOffsetXIn), offsetYIn: offsetIn(settings.labelOffsetYIn) }
}

const LABEL_CSS = `
.sample-label.st-label{width:100%;height:100%;box-sizing:border-box;padding:0.06in var(--st-safe-r,0.2in) var(--st-safe-b,0.3in) 0.18in;margin:0;font-family:Arial,Helvetica,sans-serif;font-size:10pt;line-height:1;color:#000;overflow:hidden;position:relative;page-break-after:avoid;page-break-inside:avoid;break-inside:avoid}
.st-label .st-inner{width:100%;height:100%;display:flex;flex-direction:column;transform-origin:0 0;position:relative;left:var(--st-off-x,0in);top:var(--st-off-y,0in)}
.st-label .st-head{font-size:12pt;font-weight:700;text-align:center;margin:0 0 1px;border-bottom:1.5px solid #000;padding-bottom:1px;line-height:1.1}
.st-label .st-row{display:flex;align-items:baseline;min-height:0.16in}
.st-label .st-k{flex:0 0 0.78in;font-size:8.5pt;font-weight:700}
.st-label .st-v{flex:1 1 auto;min-width:0;font-size:10pt;line-height:1.12;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.st-label .st-id{flex:1 1 auto;min-width:0;font-size:14pt;font-weight:800;letter-spacing:0.02em;white-space:nowrap}
.st-label .st-top{flex:0 0 auto}
.st-label .st-low{flex:1 0 auto;display:flex;align-items:stretch;justify-content:space-between}
.st-label .st-fields{flex:1 1 auto;min-width:0;padding-right:0.06in}
.st-label .st-qr{flex:0 0 auto;align-self:flex-end;line-height:0}
.st-label .st-qr svg{display:block}
.st-label .label-note{margin:1px 0 0;font-size:8pt}
`

/** A long company name gets a smaller header so it stays on one or two short lines. */
function headSize(name) {
  const length = String(name ?? '').trim().length
  if (length <= 24) return ''
  return length <= 34 ? ' style="font-size:10pt"' : ' style="font-size:9pt"'
}

/** The one box every label sits in: the style, then an inner box the print step can scale if a label is too tall. */
function labelShell(inner) {
  return `<div class="sheet sample-label st-label"><style>${LABEL_CSS}</style><div class="st-inner">
${inner}
</div></div>`
}

/**
 * The sample label: company name across the top, the lines, and the QR (the sample
 * ID only) in the lower right. It carries its own style so it looks the same in the
 * label printer's page, the print preview and the HMC window.
 */
function labelHtml(model, layout) {
  const shown = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
    const raw = String(value ?? '').trim()
    return raw === '—' || raw === '-' ? '' : raw
  }
  // Date and time are off unless turned on in the arranger, so once on they always print (— when unknown).
  const row = (label, value, suffix = '', field = '', keep = false) => {
    const cell = shown(value) || (keep ? '—' : '')
    if (keep && !shown(value)) suffix = ''
    return cell ? `<div class="st-row" data-field="${field}"><span class="st-k">${label}</span><span class="st-v">${escapeHtml(cell)}${suffix}</span></div>` : ''
  }
  const moisture = typeof model.moisture === 'number' ? '%' : ''
  const weight = typeof model.testWeight === 'number' ? ' lb/bu' : ''
  const temp = typeof model.temperature === 'number' ? ' °F' : ''
  const id = shown(model.sampleId) || '—'
  const qr = text(model.sampleId) ? `<div class="st-qr" data-field="qr">${qrSvg(text(model.sampleId))}</div>` : ''
  const parts = {
    company: () => `<div class="st-head" data-field="company"${headSize(model.facilityName)}>${escapeHtml(model.facilityName)}</div>`,
    sampleId: () => `<div class="st-row" data-field="sampleId"><span class="st-k">Sample ID</span><span class="st-id">${escapeHtml(id)}</span></div>`,
    grower: () => row('Grower', model.growerName, '', 'grower'),
    commodity: () => row('Commodity', model.commodity, '', 'commodity'),
    moisture: () => row('Moisture', model.moisture, moisture, 'moisture'),
    testWeight: () => row('BU test wt', model.testWeight, weight, 'testWeight'),
    temp: () => row('Temp', model.temperature, temp, 'temp'),
    date: () => row('Date', model.sampleDate, '', 'date', true),
    time: () => row('Time', model.sampleTime, '', 'time', true),
  }
  // The last three lines sit beside the QR code; the others, and the company name, run the full width.
  const keys = Layout.visibleKeys('track', layout)
  const lines = keys.filter((key) => key !== 'company')
  const beside = new Set(lines.slice(-3))
  const top = keys.filter((key) => !beside.has(key)).map((key) => parts[key]()).filter(Boolean).join('\n')
  const low = keys.filter((key) => beside.has(key)).map((key) => parts[key]()).filter(Boolean).join('\n')
  return labelShell(`<div class="st-top">
${top}
</div>
<div class="st-low"><div class="st-fields">
${low}
</div>${qr}</div>
${model.note ? `<p class="label-note">${escapeHtml(model.note)}</p>` : ''}`)
}

function labelSize(labelSettings) {
  const settings = labelSettings || {}
  return {
    widthIn: Math.max(1, Number(settings.labelWidthIn) || 3.15),
    heightIn: Math.max(1, Number(settings.labelHeightIn) || 2),
  }
}

/** The page the label printer gets. The size rules are the HMC label's. */
function labelPageFor(inner, title, labelSettings) {
  const { widthIn: w, heightIn: h } = labelSize(labelSettings)
  const place = placementIn(labelSettings)
  return {
    title,
    widthIn: w,
    heightIn: h,
    cutAfterLabel: (labelSettings || {}).cutAfterLabel !== false,
    placement: place,
    html: `<!doctype html><html><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><style>
@page { size: ${w}in ${h}in; margin: 0; }
html, body { width: ${w}in; height: ${h}in; margin: 0; padding: 0; overflow: hidden; }
body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sample-label.st-label { --st-safe-r: ${place.rightIn}in; --st-safe-b: ${place.bottomIn}in; --st-off-x: ${place.offsetXIn}in; --st-off-y: ${place.offsetYIn}in; }
</style></head><body>${inner}</body></html>`,
  }
}

function labelPage(model, labelSettings, layout) {
  return labelPageFor(labelHtml(model, layout), `Sample label — ${model.sampleId}`, labelSettings)
}

/** What the print step is sent for a label page. */
function printPayload(page, deviceName) {
  return { html: page.html, deviceName, pageWidthIn: page.widthIn, pageHeightIn: page.heightIn, cutAfterLabel: page.cutAfterLabel !== false }
}

/** Sample content for the "Print test label" buttons: a normal label, or the longest realistic one. */
function testLabelModel(labelSettings, longest = false, now = new Date()) {
  const settings = labelSettings || {}
  const facility = settings.facilityName || 'Facility'
  const when = {
    sampleDate: now.toLocaleDateString('en-US'),
    sampleTime: now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }),
  }
  if (longest) {
    return {
      facilityName: 'Hartman Brothers Family Farms and Custom Harvesting LLC',
      sampleId: 'TEST-20261204-0099',
      growerName: 'Hartman Brothers Family Farms and Custom Harvesting of Weld County',
      commodity: 'Small Grains Silage',
      moisture: 18.4,
      testWeight: 56.2,
      temperature: 68,
      ...when,
    }
  }
  return {
    facilityName: facility,
    sampleId: 'TEST-0001',
    growerName: 'Sample Grower',
    commodity: text(settings.defaultCommodity) || 'High Moisture Corn',
    moisture: 18.4,
    testWeight: 56.2,
    temperature: 68,
    ...when,
  }
}

module.exports = {
  TYPES,
  OTHER,
  OTHER_MAX,
  SOURCES,
  ID_PREFIX,
  CSV_HEADERS,
  momentFrom,
  inputsFor,
  typeLine,
  typeFromText,
  nextSampleId,
  buildSample,
  normalizeTrack,
  blankTrack,
  addSample,
  recordGacLabel,
  removeSample,
  notePrinted,
  whenText,
  searchText,
  filterSamples,
  distinct,
  filterSummary,
  toCsv,
  catalogHtml,
  qrMatrix,
  qrSvg,
  clockText,
  labelModel,
  labelHtml,
  labelSize,
  labelShell,
  labelPage,
  labelPageFor,
  printPayload,
  testLabelModel,
  safeMarginIn,
  bottomMarginIn,
  offsetIn,
  placementIn,
  BOTTOM_MARGIN_IN,
  SAFE_MARGIN_IN,
  LABEL_CSS,
  headSize,
  escapeHtml,
  csvCell,
  numberText,
  pad,
  dayKey,
  text,
}
