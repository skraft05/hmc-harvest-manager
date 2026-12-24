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

const Track = require('./simpleTrack.cjs')

/** Load fields that say where a moisture came from. Kept when a scale file is imported again. */
const DEVICE_FIELDS = ['moistureSource', 'gacReadingId', 'gacSampleId', 'gacUnit', 'testWeightLbsBu', 'temperatureF', 'sampleDate', 'sampleTime', 'sampledAt', 'labKey', 'labNumber']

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
  delete next.labKey
  delete next.labNumber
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

/** The load with a lab result's moisture on it. A test weight the lab did not measure stays as it was. */
function applyLabResult(load, patch, result) {
  const next = { ...load }
  for (const key of DEVICE_FIELDS) if (key !== 'testWeightLbsBu') delete next[key]
  return { ...next, ...patch, moistureSource: 'lab', sampledAt: result.sampledAt || result.reportedAt || '' }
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
  return ['gac', 'lab'].includes(load.moistureSource) ? load.moistureSource : 'typed'
}

function sourceText(load) {
  const source = sourceOf(load)
  if (source === 'gac') return `${load.gacUnit || 'GAC'} sample ${load.gacSampleId || load.ticketNumber || ''}`.trim()
  if (source === 'lab') return `Lab result ${load.labNumber || ''}`.trim()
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

module.exports = {
  DEVICE_FIELDS,
  ticketKey,
  usableReading,
  pendingForLoads,
  pendingElsewhere,
  applyReading,
  applyLabResult,
  typeMoisture,
  sourceOf,
  sourceText,
  keepDeviceFields,
  clockText,
  labelModel,
  labelHtml: Track.labelHtml,
  labelSize: Track.labelSize,
  labelPage: Track.labelPage,
}
