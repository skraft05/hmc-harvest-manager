/**
 * Dry Corn on the shared sample equipment: the GAC moisture units (through the
 * bridge program), and the sample label printer. The HMC side of Harvest Day keeps its own
 * wiring untouched; Dry Corn reads the same readings inbox and the same label
 * settings from the main app store, and ties a reading to a scale load the same
 * way HMC does: the GAC Sample ID is the scale ticket number.
 *
 * Pure functions only. The screen (dryCornSamples.jsx) does the device calls.
 */

'use strict'

/** Load fields that say where a moisture came from. Kept when a scale file is imported again. */
const DEVICE_FIELDS = ['moistureSource', 'gacReadingId', 'gacSampleId', 'gacUnit', 'testWeightLbsBu', 'temperatureF', 'sampleDate', 'sampleTime', 'sampledAt']

/** Same ticket cleanup as the HMC side of Harvest Day: spaces do not count. */
function ticketKey(value) {
  return String(value ?? '').trim().replace(/\s+/g, '')
}

function positive(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** A GAC reading worth using: a sample id, a moisture, and a test weight, as the HMC inbox requires. */
function usableReading(reading) {
  return Boolean(reading && ticketKey(reading.sampleId) && positive(reading.moisturePct) && positive(reading.testWeightLbsBu))
}

/**
 * Pending readings whose Sample ID is the ticket of a dry corn load, newest per ticket.
 * Readings for other tickets (for example HMC samples) are left alone.
 */
function pendingForLoads(readings, loads) {
  const tickets = new Set((loads || []).map((load) => ticketKey(load.ticketNumber)).filter(Boolean))
  const byTicket = new Map()
  for (const reading of readings || []) {
    if (!reading || reading.status !== 'pending' || !usableReading(reading)) continue
    const key = ticketKey(reading.sampleId)
    if (!tickets.has(key)) continue
    byTicket.set(key, reading)
  }
  return [...byTicket.values()]
}

/** Pending readings that do not belong to any dry corn load on the screen. */
function pendingElsewhere(readings, loads) {
  const mine = new Set(pendingForLoads(readings, loads).map((reading) => reading.id))
  return (readings || []).filter((reading) => reading && reading.status === 'pending' && usableReading(reading) && !mine.has(reading.id))
}

/** The load with the reading's moisture and test weight on it. Moisture is a percent, as typed. */
function applyReading(load, reading) {
  if (!load || !usableReading(reading)) return load
  const next = { ...load }
  next.moisturePct = positive(reading.moisturePct)
  next.testWeightLbsBu = positive(reading.testWeightLbsBu)
  next.moistureSource = 'gac'
  next.gacReadingId = reading.id || ''
  next.gacSampleId = ticketKey(reading.sampleId)
  next.gacUnit = String(reading.gacUnit || 'GAC')
  const temp = positive(reading.temperatureF)
  if (temp != null) next.temperatureF = temp
  else delete next.temperatureF
  next.sampleDate = String(reading.date || '')
  next.sampleTime = String(reading.time || '')
  next.sampledAt = String(reading.receivedAt || '')
  return next
}

/** A hand-typed moisture replaces a device reading and says so. An empty box clears the moisture. */
function typeMoisture(load, text) {
  const next = { ...load }
  for (const key of DEVICE_FIELDS) delete next[key]
  const value = String(text ?? '').trim()
  const parsed = Number(value)
  if (value !== '' && Number.isFinite(parsed) && parsed > 0) {
    next.moisturePct = parsed
    next.moistureSource = 'typed'
  } else {
    delete next.moisturePct
  }
  return next
}

/** Where a load's moisture came from, for the screen and for labels. */
function sourceOf(load) {
  if (!load || !positive(load.moisturePct)) return null
  return load.moistureSource === 'gac' ? 'gac' : 'typed'
}

function sourceText(load) {
  const source = sourceOf(load)
  if (source === 'gac') return `${load.gacUnit || 'GAC'} sample ${load.gacSampleId || load.ticketNumber || ''}`.trim()
  if (source === 'typed') return 'typed'
  return ''
}

/** Carry the device fields onto a rebuilt load (a scale file imported again). */
function keepDeviceFields(fresh, previous) {
  if (!previous) return fresh
  const next = { ...fresh }
  for (const key of ['moisturePct', ...DEVICE_FIELDS]) {
    if (previous[key] != null && previous[key] !== '') next[key] = previous[key]
  }
  return next
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function roundTenth(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0
}

/** A GAC time such as 14:05 or 2:05pm, written as 2:05 PM. Anything else is shown as it came. */
function clockText(value) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  if (/[ap]\s*m/i.test(text)) return text.replace(/\s*([ap])\s*m/i, (_, letter) => ` ${letter.toUpperCase()}M`).replace(/\s+/g, ' ').trim()
  const match = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/)
  if (match) {
    const hour = Number(match[1])
    return `${hour % 12 || 12}:${match[2]} ${hour >= 12 ? 'PM' : 'AM'}`
  }
  return text
}

/**
 * What goes on the label for one dry corn load: the same eight lines the HMC
 * sample label has. The moisture, test weight, date and time come from the load
 * (a GAC reading puts them there); a typed load prints its typed moisture.
 */
function labelModel(line, labelSettings, now = new Date()) {
  const settings = labelSettings || {}
  const moisture = positive(line && line.moisturePct)
  const weight = positive(line && line.testWeightLbsBu)
  const received = line && line.sampledAt ? new Date(line.sampledAt) : null
  const validReceived = received && !Number.isNaN(received.getTime())
  const when = validReceived ? received : now
  const date = String((line && line.sampleDate) || '').trim() || when.toLocaleDateString()
  const time = clockText(line && line.sampleTime) || when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })
  const temp = positive(line && line.temperatureF)
  return {
    facilityName: settings.facilityName || 'Facility',
    sampleId: ticketKey((line && (line.gacSampleId || line.ticketNumber)) || ''),
    sampleDate: date || '—',
    sampleTime: time || '—',
    growerName: (line && (line.growerName || line.customer)) || '',
    commodity: 'Dry Corn',
    moisture: moisture == null ? '—' : roundTenth(moisture),
    testWeight: weight == null ? '—' : weight,
    temperature: temp == null ? '—' : temp,
  }
}

/** The same label markup the HMC side of Harvest Day prints. */
function labelHtml(model) {
  const cell = (value) => (typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '—') : String(value ?? '').trim() || '—')
  return `
  <div class="sheet sample-label">
    <div class="label-facility">${escapeHtml(model.facilityName)}</div>
    <table class="label-grid">
      <tr>
        <th>Sample ID</th>
        <td class="label-id">${escapeHtml(cell(model.sampleId))}</td>
      </tr>
      <tr>
        <th>Date</th>
        <td>${escapeHtml(cell(model.sampleDate))}</td>
      </tr>
      <tr>
        <th>Time</th>
        <td>${escapeHtml(cell(model.sampleTime))}</td>
      </tr>
      <tr>
        <th>Grower</th>
        <td>${escapeHtml(cell(model.growerName))}</td>
      </tr>
      <tr>
        <th>Commodity</th>
        <td>${escapeHtml(cell(model.commodity))}</td>
      </tr>
      <tr>
        <th>Moisture</th>
        <td>${escapeHtml(cell(model.moisture))}${typeof model.moisture === 'number' ? '%' : ''}</td>
      </tr>
      <tr>
        <th>BU test wt</th>
        <td>${escapeHtml(cell(model.testWeight))}${typeof model.testWeight === 'number' ? ' lb/bu' : ''}</td>
      </tr>
      <tr>
        <th>Temp</th>
        <td>${escapeHtml(cell(model.temperature))}${typeof model.temperature === 'number' && model.temperature ? ' °F' : ''}</td>
      </tr>
    </table>
  </div>`
}

/** Label size from the shared label settings, with the HMC defaults. */
function labelSize(labelSettings) {
  const settings = labelSettings || {}
  return {
    widthIn: Math.max(1, Number(settings.labelWidthIn) || 3.15),
    heightIn: Math.max(1, Number(settings.labelHeightIn) || 2),
  }
}

/** The page the label printer gets (the HMC label page, same size rules). */
function labelPage(model, labelSettings) {
  const { widthIn: w, heightIn: h } = labelSize(labelSettings)
  const title = `Sample label — ${model.sampleId}`
  return {
    title,
    widthIn: w,
    heightIn: h,
    html: `<!doctype html><html><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><style>
@page { size: ${w}in ${h}in; margin: 0; }
html, body { width: ${w}in; height: ${h}in; margin: 0; padding: 0; overflow: hidden; }
body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sample-label { width: 100%; height: 100%; box-sizing: border-box; padding: 0.06in 0.10in 0.02in 0.18in; margin-top: 0; font-size: 10pt; line-height: 1.0; overflow: hidden; page-break-after: avoid; page-break-inside: avoid; }
.label-facility { font-size: 12pt; font-weight: 700; text-align: center; margin: 0 0 1px; border-bottom: 1.5px solid #000; padding-bottom: 1px; }
table.label-grid { width: 100%; border-collapse: collapse; }
table.label-grid th { text-align: left; width: 36%; font-size: 8.5pt; font-weight: 700; padding: 0 4px 0 0; vertical-align: middle; }
table.label-grid td { font-size: 10pt; padding: 0; vertical-align: middle; }
table.label-grid td.label-id { font-size: 14pt; font-weight: 800; letter-spacing: 0.02em; }
.label-note { margin: 1px 0 0; font-size: 8pt; }
</style></head><body>${labelHtml(model)}</body></html>`,
  }
}

module.exports = {
  DEVICE_FIELDS,
  ticketKey,
  usableReading,
  pendingForLoads,
  pendingElsewhere,
  applyReading,
  typeMoisture,
  sourceOf,
  sourceText,
  keepDeviceFields,
  clockText,
  labelModel,
  labelHtml,
  labelSize,
  labelPage,
}
