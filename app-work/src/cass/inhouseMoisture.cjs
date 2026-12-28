/**
 * In-house moisture readings for CASS commodities, beside the lab import.
 * Pure functions only (no DOM, no storage), so the screen, the audit, and the
 * node tests share one set of rules.
 *
 * A reading is one moisture percent from the company's own meter or oven:
 *   { id, scope, moisturePct, testedAt, fieldKey, fieldLabel, ticketNumber,
 *     note, testedBy, createdAt, updatedAt }
 *
 * Two ways to assign a reading:
 *   truck  One scale ticket. The reading is for that load only.
 *   range  All trucks until the next test. The reading covers every load of
 *          the commodity from the same field whose arrival time is at or
 *          after the test time, up to the next range reading in that field
 *          (a load at exactly the next test time belongs to the next test),
 *          and for no longer than the range limit below.
 *
 * Field boundary: a reading only ever applies to loads from the field it was
 * entered for. A load with no applicable reading, and no lab test, is
 * "moisture needed": it is flagged and not figured, never filled with another
 * field's value or a default.
 *
 * Which source a load uses (first available wins):
 *   0  A choice saved on the load (Lab import or In-house), after a confirm.
 *   1  In-house reading assigned to that truck.
 *   2  Lab import test matched to the load (the existing scale-customer match).
 *   3  In-house range reading.
 * A specific assignment beats a general one, and the third-party lab beats a
 * range estimate, so loads the lab already covers keep their numbers when
 * in-house readings are added. Both values stay visible on the load.
 *
 * A range reading stops covering loads after the range limit (a company
 * setting on Pricing Rules: default 4 hours, from 0.5 up to 5 hours), so a
 * reading is never carried into later loads once it is stale.
 *
 * Field identity: a load's field key is `field:<id>` when it matches a field
 * record, else `customer:<name>` (the scale customer). A reading remembers the
 * key it was entered under and, at entry, every other key for the same field
 * (`fieldAliases`). A reading follows its field when the field is mapped later
 * (customer key to field record) or unmapped (record to customer key).
 */

'use strict'

const { moistureProblem } = require('./moistureLimits.cjs')

const DEFAULT_RANGE_HOURS = 4
const MIN_RANGE_HOURS = 0.5
const MAX_RANGE_HOURS = 5
const DISAGREE_POINTS = 2

const SOURCE = { LAB: 'lab', TRUCK: 'inhouse-truck', RANGE: 'inhouse-range', NONE: 'none' }
const SOURCE_LABEL = {
  lab: 'Lab import',
  'inhouse-truck': 'In-house per truck',
  'inhouse-range': 'In-house range',
  none: 'Moisture needed',
}
const SCOPE_LABEL = { truck: 'One truck', range: 'All trucks until the next test' }

function text(value) {
  return String(value == null ? '' : value).trim()
}

/** The range limit in hours: blank or unreadable is the default, anything else is held between the minimum and maximum. */
function normalizeRangeHours(value) {
  if (value === '' || value == null) return DEFAULT_RANGE_HOURS
  const hours = Number(value)
  if (!Number.isFinite(hours)) return DEFAULT_RANGE_HOURS
  return Math.min(MAX_RANGE_HOURS, Math.max(MIN_RANGE_HOURS, hours))
}

function hoursText(hours) {
  return `${Number(hours.toFixed(2))} hour${hours === 1 ? '' : 's'}`
}

function round(value, places) {
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}

function normalizeName(value) {
  return text(value)
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
}

/**
 * Stable key for the field a load came from: the mapped field record, else the
 * scale customer name. A mapped field also lists the customer key as an alias.
 */
function fieldIdentity(field, customer) {
  const name = normalizeName(customer)
  const customerKey = name ? `customer:${name}` : ''
  if (field && field.id) {
    return { key: `field:${field.id}`, label: text(field.name) || text(customer) || String(field.id), aliases: customerKey ? [customerKey] : [] }
  }
  return { key: customerKey, label: text(customer), aliases: [] }
}

function cleanAliases(list, primary) {
  return [...new Set((Array.isArray(list) ? list : []).map(text).filter((key) => key && key !== primary))]
}

/**
 * Every key a reading answers to. A reading entered under a bare customer name
 * also answers to the field record that customer is mapped to now (aliasToField).
 */
function readingKeys(reading, aliasToField) {
  const keys = new Set([reading.fieldKey, ...(reading.fieldAliases || [])].filter(Boolean))
  if (reading.fieldKey.startsWith('customer:') && aliasToField) {
    for (const fieldKey of aliasToField.get(reading.fieldKey) || []) keys.add(fieldKey)
  }
  return keys
}

function aliasMap(loadFields) {
  const map = new Map()
  for (const field of loadFields) {
    if (!field || !field.key.startsWith('field:')) continue
    for (const alias of field.aliases || []) {
      if (!map.has(alias)) map.set(alias, new Set())
      map.get(alias).add(field.key)
    }
  }
  return map
}

function normalizeReading(raw) {
  const row = raw || {}
  const at = Date.parse(row.testedAt)
  const scope = row.scope === 'truck' ? 'truck' : 'range'
  return {
    id: text(row.id),
    scope,
    moisturePct: row.moisturePct === '' || row.moisturePct == null ? NaN : Number(row.moisturePct),
    testedAt: Number.isFinite(at) ? new Date(at).toISOString() : '',
    fieldKey: text(row.fieldKey),
    fieldAliases: cleanAliases(row.fieldAliases, text(row.fieldKey)),
    fieldLabel: text(row.fieldLabel),
    ticketNumber: scope === 'truck' ? text(row.ticketNumber) : '',
    note: text(row.note),
    testedBy: text(row.testedBy),
    createdAt: text(row.createdAt),
    updatedAt: text(row.updatedAt),
  }
}

function readingProblem(reading) {
  if (!Number.isFinite(reading.moisturePct) || !(reading.moisturePct > 0) || !(reading.moisturePct < 100)) {
    return 'Moisture must be a percent above 0 and below 100.'
  }
  const impossible = moistureProblem(reading.moisturePct)
  if (impossible) return impossible
  if (!reading.testedAt) return 'Enter the date and time of the test.'
  if (!reading.fieldKey) return 'Choose the field this reading is for.'
  if (reading.scope === 'truck' && !reading.ticketNumber) return 'Choose the ticket this reading is for.'
  return ''
}

/** Saved harvests from before in-house readings have none of these keys. */
function normalizeHarvestMoisture(harvest) {
  const row = harvest || {}
  return {
    readings: Array.isArray(row.readings) ? row.readings.map(normalizeReading) : [],
    moistureChoice: row.moistureChoice && typeof row.moistureChoice === 'object' && !Array.isArray(row.moistureChoice) ? { ...row.moistureChoice } : {},
    readingLog: Array.isArray(row.readingLog) ? row.readingLog : [],
  }
}

function latest(list, pick) {
  let best = null
  for (const item of list) {
    if (!best || pick(item) >= pick(best)) best = item
  }
  return best
}

function sampleFromReading(reading, loadMs) {
  const testedMs = Date.parse(reading.testedAt)
  return {
    sampleId: '',
    labNumber: '',
    moisturePct: reading.moisturePct,
    dryMatterPct: round(100 - reading.moisturePct, 4),
    sampledAt: reading.testedAt,
    inhouse: true,
    readingId: reading.id,
    gapMinutes: reading.scope === 'range' && Number.isFinite(loadMs) ? Math.round((loadMs - testedMs) / 60000) : null,
  }
}

function briefReading(reading, source) {
  return reading
    ? {
        source,
        label: SOURCE_LABEL[source],
        moisturePct: reading.moisturePct,
        readingId: reading.id,
        testedAt: reading.testedAt,
        testedBy: reading.testedBy,
      }
    : null
}

/**
 * Chooses the moisture for every load.
 * @param {object} opts
 * @param {{ load: object, sample: object|null, gapMinutes: number|null }[]} opts.pairs   lab match per load (existing behaviour)
 * @param {object[]} [opts.readings]         in-house readings saved on the harvest
 * @param {Record<string,string>} [opts.choices]  ticket -> 'lab' | 'inhouse'
 * @param {(load: object) => {key: string, label: string, aliases?: string[]}} opts.fieldFor
 * @param {number} [opts.rangeMaxHours]  range limit in hours (held between the minimum and maximum)
 */
function resolveMoisture(opts) {
  const pairs = opts.pairs || []
  const choices = opts.choices || {}
  const rangeHours = normalizeRangeHours(opts.rangeMaxHours)
  const maxMs = rangeHours * 3600000
  const all = (opts.readings || []).map(normalizeReading)
  const valid = all.filter((reading) => !readingProblem(reading))
  const fieldOfLoad = pairs.map((pair) => opts.fieldFor(pair.load))
  const aliasToField = aliasMap(fieldOfLoad)
  const keysByReading = new Map(valid.map((reading) => [reading.id, readingKeys(reading, aliasToField)]))
  const forField = (reading, key) => Boolean(key) && keysByReading.get(reading.id).has(key)
  const stats = new Map(all.map((reading) => [reading.id, { covers: [], used: [], blocked: '' }]))
  const needed = []
  const knownTickets = new Set()
  const out = []

  for (const [index, pair] of pairs.entries()) {
    const load = pair.load
    const ticket = text(load.ticketNumber)
    knownTickets.add(ticket)
    const field = fieldOfLoad[index]
    const loadMs = Date.parse(load.arrivedAt)
    const sample = pair.sample
    const lab =
      sample && sample.dryMatterPct != null
        ? { source: SOURCE.LAB, label: SOURCE_LABEL.lab, moisturePct: Number(sample.moisturePct), sample, gapMinutes: pair.gapMinutes ?? null }
        : null

    const truckHere = valid.filter((reading) => reading.scope === 'truck' && reading.ticketNumber === ticket && forField(reading, field.key))
    const truck = latest(truckHere, (reading) => Date.parse(reading.testedAt))
    let rangeStale = null
    let range = null
    if (Number.isFinite(loadMs)) {
      const before = valid.filter((reading) => reading.scope === 'range' && forField(reading, field.key) && Date.parse(reading.testedAt) <= loadMs)
      const found = latest(before, (reading) => Date.parse(reading.testedAt))
      if (found && loadMs - Date.parse(found.testedAt) <= maxMs) range = found
      else if (found) rangeStale = found
    }
    for (const reading of truckHere) stats.get(reading.id).covers.push(ticket)
    if (range) stats.get(range.id).covers.push(ticket)

    const choice = choices[ticket] === 'lab' || choices[ticket] === 'inhouse' ? choices[ticket] : ''
    const inhouse = truck || range
    let chosen = null
    let chosenReading = null
    if (choice === 'lab') chosen = lab
    else if (choice === 'inhouse') {
      chosenReading = inhouse
    } else if (truck) chosenReading = truck
    else if (lab) chosen = lab
    else chosenReading = range

    let info
    if (chosenReading) {
      const source = chosenReading.scope === 'truck' ? SOURCE.TRUCK : SOURCE.RANGE
      stats.get(chosenReading.id).used.push(ticket)
      info = {
        source,
        label: SOURCE_LABEL[source],
        moisturePct: chosenReading.moisturePct,
        needed: false,
        readingId: chosenReading.id,
        gapMinutes: null,
        sample: sampleFromReading(chosenReading, loadMs),
        reason: '',
      }
      info.gapMinutes = info.sample.gapMinutes
    } else if (chosen) {
      info = { source: SOURCE.LAB, label: SOURCE_LABEL.lab, moisturePct: chosen.moisturePct, needed: false, readingId: '', gapMinutes: chosen.gapMinutes, sample, reason: '' }
    } else {
      let reason
      if (choice === 'lab') reason = 'Lab import was chosen for this load, but no lab test matches it.'
      else if (choice === 'inhouse') reason = `In-house was chosen for this load, but no in-house reading applies to ${field.label || 'its field'}.`
      else if (rangeStale) reason = `The last in-house reading for ${field.label || 'this field'} is more than ${hoursText(rangeHours)} older than this load, so it is not carried forward (range limit ${hoursText(rangeHours)}, set in Pricing Rules).`
      else if (valid.some((reading) => !forField(reading, field.key))) {
        reason = `No lab test or in-house reading for ${field.label || 'this field'} yet. Readings entered for other fields are not carried over.`
      } else reason = `No lab test or in-house reading for ${field.label || 'this field'} yet.`
      info = { source: SOURCE.NONE, label: SOURCE_LABEL.none, moisturePct: null, needed: true, readingId: '', gapMinutes: null, sample: null, reason }
      needed.push({ ticketNumber: ticket, fieldKey: field.key, fieldLabel: field.label, reason })
    }

    const alternatives = { lab: lab ? { source: SOURCE.LAB, label: SOURCE_LABEL.lab, moisturePct: lab.moisturePct } : null, truck: briefReading(truck, SOURCE.TRUCK), range: briefReading(range, SOURCE.RANGE) }
    const values = [alternatives.lab, alternatives.truck, alternatives.range].filter(Boolean).map((item) => item.moisturePct)
    const conflict = values.length > 1 && Math.max(...values) - Math.min(...values) > DISAGREE_POINTS
    out.push({
      load,
      sample: info.sample,
      gapMinutes: info.gapMinutes,
      moisture: {
        source: info.source,
        label: info.label,
        moisturePct: info.moisturePct,
        needed: info.needed,
        reason: info.reason,
        readingId: info.readingId,
        overridden: Boolean(choice),
        choice,
        fieldKey: field.key,
        fieldLabel: field.label,
        fieldAliases: field.aliases || [],
        alternatives,
        conflict,
      },
    })
  }

  for (const reading of all) {
    const stat = stats.get(reading.id)
    const problem = readingProblem(reading)
    if (problem) stat.blocked = problem
    else if (reading.scope === 'truck') {
      if (!knownTickets.has(reading.ticketNumber)) stat.blocked = `Ticket ${reading.ticketNumber} is not on this commodity's loads.`
      else if (!stat.covers.length) {
        const there = out.find((row) => text(row.load.ticketNumber) === reading.ticketNumber)
        stat.blocked = `Ticket ${reading.ticketNumber} is from ${there ? there.moisture.fieldLabel || 'another field' : 'another field'}, not ${reading.fieldLabel || 'this reading’s field'}, so the reading is not applied.`
      }
    }
  }

  const readings = all.map((reading) => {
    const stat = stats.get(reading.id)
    let status = 'applied'
    let statusNote = ''
    if (stat.blocked) {
      status = 'blocked'
      statusNote = stat.blocked
    } else if (!stat.covers.length) {
      status = 'unused'
      statusNote = `No loads from ${reading.fieldLabel || 'that field'} arrive at or after this time within the ${hoursText(rangeHours)} range limit, before the next test.`
    } else if (!stat.used.length) {
      status = 'covered'
      statusNote = 'Every load it covers uses another source (a truck reading, a lab test, or a choice on the load).'
    }
    return { ...reading, status, statusNote, covers: stat.covers.slice(), used: stat.used.slice() }
  })

  return { pairs: out, report: { readings, needed, rangeMaxHours: rangeHours } }
}

/* ------------------------- edits, with an audit trail ------------------------- */

let counter = 0
function makeId(ctx, prefix) {
  if (ctx && typeof ctx.newId === 'function') return ctx.newId(prefix)
  counter += 1
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`
}

function stamp(ctx) {
  const now = ctx && ctx.now ? new Date(ctx.now) : new Date()
  return now.toISOString()
}

function snapshot(reading) {
  if (!reading) return null
  const { id, scope, moisturePct, testedAt, fieldKey, fieldAliases, fieldLabel, ticketNumber, note, testedBy } = reading
  return { id, scope, moisturePct, testedAt, fieldKey, fieldAliases: fieldAliases.slice(), fieldLabel, ticketNumber, note, testedBy }
}

function describe(reading) {
  const where = reading.scope === 'truck' ? `ticket ${reading.ticketNumber}` : 'all trucks until the next test'
  return `${reading.moisturePct}% for ${reading.fieldLabel || 'a field'} (${where})`
}

function log(harvest, ctx, entry) {
  if (!Array.isArray(harvest.readingLog)) harvest.readingLog = []
  harvest.readingLog.push({ id: makeId(ctx, 'mlog'), at: stamp(ctx), ...entry })
}

/**
 * The field boundary check for a per-truck reading: the ticket has to be a load
 * from the field the reading was entered for.
 */
function truckFieldProblem(reading, loads) {
  if (reading.scope !== 'truck') return ''
  const load = (loads || []).find((item) => text(item.ticketNumber) === reading.ticketNumber)
  if (!load) return `Ticket ${reading.ticketNumber} is not on this commodity's loads.`
  const aliasToField = aliasMap((loads || []).map((item) => ({ key: text(item.fieldKey), aliases: item.fieldAliases || [] })))
  if (!readingKeys(reading, aliasToField).has(load.fieldKey)) {
    return `Ticket ${reading.ticketNumber} was hauled from ${load.fieldLabel || 'another field'}, not ${reading.fieldLabel || 'the field chosen'}. A reading only applies to the field it was entered for.`
  }
  return ''
}

/**
 * @param {object} harvest  draft harvest (mutated)
 * @param {object} input    reading fields
 * @param {{ loads: {ticketNumber: string, fieldKey: string, fieldLabel: string, fieldAliases?: string[]}[], now?: Date|string, newId?: Function }} ctx
 */
function addReading(harvest, input, ctx) {
  const reading = normalizeReading({ ...input, id: makeId(ctx, 'moist'), createdAt: stamp(ctx), updatedAt: stamp(ctx) })
  const problem = readingProblem(reading) || truckFieldProblem(reading, ctx && ctx.loads)
  if (problem) return { ok: false, message: problem }
  if (!Array.isArray(harvest.readings)) harvest.readings = []
  harvest.readings.push(reading)
  log(harvest, ctx, { action: 'add', readingId: reading.id, ticketNumber: reading.ticketNumber, summary: `Added in-house reading ${describe(reading)}.`, before: null, after: snapshot(reading) })
  return { ok: true, reading, message: `Saved ${describe(reading)}.` }
}

function updateReading(harvest, id, patch, ctx) {
  const index = (harvest.readings || []).findIndex((item) => item.id === id)
  if (index < 0) return { ok: false, message: 'That reading is no longer on file.' }
  const before = normalizeReading(harvest.readings[index])
  const next = normalizeReading({ ...before, ...patch, id: before.id, createdAt: before.createdAt, updatedAt: stamp(ctx) })
  const beforeKeys = readingKeys(before)
  if ([next.fieldKey, ...next.fieldAliases].some((key) => beforeKeys.has(key))) {
    next.fieldAliases = cleanAliases([before.fieldKey, ...before.fieldAliases, ...next.fieldAliases], next.fieldKey)
  }
  const problem = readingProblem(next) || truckFieldProblem(next, ctx && ctx.loads)
  if (problem) return { ok: false, message: problem }
  harvest.readings[index] = next
  log(harvest, ctx, { action: 'edit', readingId: id, ticketNumber: next.ticketNumber, summary: `Changed in-house reading from ${describe(before)} to ${describe(next)}.`, before: snapshot(before), after: snapshot(next) })
  return { ok: true, reading: next, message: `Updated ${describe(next)}. Loads were recalculated.` }
}

function deleteReading(harvest, id, ctx) {
  const index = (harvest.readings || []).findIndex((item) => item.id === id)
  if (index < 0) return { ok: false, message: 'That reading is no longer on file.' }
  const before = normalizeReading(harvest.readings[index])
  harvest.readings.splice(index, 1)
  log(harvest, ctx, { action: 'delete', readingId: id, ticketNumber: before.ticketNumber, summary: `Deleted in-house reading ${describe(before)}.`, before: snapshot(before), after: null })
  return { ok: true, message: `Deleted ${describe(before)}. Loads were recalculated.` }
}

/** Picks the source for one load: 'auto', 'lab', or 'inhouse'. */
function setMoistureChoice(harvest, ticket, choice, ctx) {
  const key = text(ticket)
  if (!key) return { ok: false, message: 'Choose a load.' }
  if (!harvest.moistureChoice) harvest.moistureChoice = {}
  const before = harvest.moistureChoice[key] || 'auto'
  const next = choice === 'lab' || choice === 'inhouse' ? choice : 'auto'
  if (before === next) return { ok: true, message: 'No change.' }
  if (next === 'auto') delete harvest.moistureChoice[key]
  else harvest.moistureChoice[key] = next
  const label = { auto: 'the standard rule', lab: 'Lab import', inhouse: 'In-house' }
  log(harvest, ctx, { action: 'choice', readingId: '', ticketNumber: key, summary: `Ticket ${key}: moisture source changed from ${label[before]} to ${label[next]}.`, before: { choice: before }, after: { choice: next } })
  return { ok: true, message: `Ticket ${key} now uses ${label[next]}.` }
}

/** The current field row (key, aliases) a saved reading belongs to, so it can be edited after its field was mapped or unmapped. */
function matchFieldRow(reading, rows) {
  const keys = readingKeys(normalizeReading(reading), aliasMap(rows))
  return (rows || []).find((row) => keys.has(row.key)) || null
}

module.exports = {
  matchFieldRow,
  DEFAULT_RANGE_HOURS,
  MIN_RANGE_HOURS,
  MAX_RANGE_HOURS,
  normalizeRangeHours,
  hoursText,
  DISAGREE_POINTS,
  SOURCE,
  SOURCE_LABEL,
  SCOPE_LABEL,
  fieldIdentity,
  normalizeReading,
  readingProblem,
  normalizeHarvestMoisture,
  resolveMoisture,
  addReading,
  updateReading,
  deleteReading,
  setMoistureChoice,
  truckFieldProblem,
}
