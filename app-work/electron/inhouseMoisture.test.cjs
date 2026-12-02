/**
 * node --test app-work/electron/inhouseMoisture.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const { auditAll } = require('../src/cass/auditChecks.cjs')
const T = require('../src/cass/auditTrace.cjs')
const Moist = require('../src/cass/inhouseMoisture.cjs')

const F = M.F
const NORTH = 'Test Field North'
const SOUTH = 'Test Field South'

const FIELDS = [
  { id: 'fn', name: NORTH, acres: 40, year: '2026', milesManual: 10, active: true },
  { id: 'fs', name: SOUTH, acres: 60, year: '2026', milesManual: 12, active: true },
]

function at(hhmm, day = '25') {
  return `2026-09-${day}T${hhmm}:00.000Z`
}

function scaleLoad(ticket, customer, hhmm, extra = {}) {
  return { ticketNumber: ticket, customer, arrivedAt: at(hhmm), arrivedWall: hhmm, wetTons: 20, netLb: 40000, truckNumber: String(Number(ticket) % 3), ...extra }
}

function harvest(loads, extra = {}) {
  return { loads, samples: [], holds: {}, excluded: {}, assign: {}, ...extra }
}

function run(hv, extra = {}) {
  return M.presentHarvest({
    commodity: 'corn_silage',
    harvest: hv,
    program: F.defaultSilageProgram(),
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 40 },
    fields: FIELDS,
    ...extra,
  })
}

function byTicket(out) {
  return Object.fromEntries(out.lines.map((line) => [line.ticketNumber, line]))
}

function loadsInfo(out) {
  return out.lines.map((line) => ({ ticketNumber: line.ticketNumber, fieldKey: line.moistureFieldKey, fieldLabel: line.moistureFieldLabel, fieldAliases: line.moistureFieldAliases }))
}

let seq = 0
const ctxFor = (out, now = '2026-09-25T20:00:00.000Z') => ({ loads: loadsInfo(out), now, newId: (prefix) => `${prefix}-${(seq += 1)}` })

function add(hv, out, input) {
  const result = Moist.addReading(hv, input, ctxFor(out))
  assert.equal(result.ok, true, result.message)
  return result.reading
}

const range = (fieldKey, fieldLabel, hhmm, pct, extra = {}) => ({ scope: 'range', moisturePct: pct, testedAt: at(hhmm), fieldKey, fieldLabel, ...extra })

function base() {
  return harvest([
    scaleLoad('1', NORTH, '08:00'),
    scaleLoad('2', NORTH, '09:00'),
    scaleLoad('3', NORTH, '10:00'),
    scaleLoad('4', SOUTH, '10:30'),
    scaleLoad('5', SOUTH, '11:00'),
  ])
}

test('loads with no moisture are flagged as needed and are not paid from a default', () => {
  const out = run(base())
  for (const line of out.lines) {
    assert.equal(line.moistureNeeded, true)
    assert.equal(line.moistureSource, 'none')
    assert.equal(line.matched, false)
    assert.equal(line.moisturePct, null)
    assert.equal(line.payTons, null)
    assert.equal(line.growerAmount, null)
    assert.equal(line.contractStatus, 'unmatched')
  }
  assert.equal(M.summarize(out.lines).moistureNeeded, 5)
  assert.equal(byTicket(out)['1'].moistureFieldKey, 'field:fn')
})

test('a per-truck reading applies to that ticket only', () => {
  const hv = base()
  const out = run(hv)
  add(hv, out, { scope: 'truck', moisturePct: 62.5, testedAt: at('09:05'), fieldKey: 'field:fn', fieldLabel: NORTH, ticketNumber: '2', testedBy: 'Test meter A' })
  const next = byTicket(run(hv))
  assert.equal(next['2'].moistureSource, 'inhouse-truck')
  assert.equal(next['2'].moistureSourceLabel, 'In-house per truck')
  assert.equal(next['2'].moisturePct, 62.5)
  assert.equal(next['2'].dryMatterPct, 37.5)
  assert.ok(Math.abs(next['2'].payTons - 20 * (37.5 / 30)) < 1e-9)
  assert.ok(next['2'].growerAmount > 0)
  for (const ticket of ['1', '3', '4', '5']) assert.equal(next[ticket].moistureNeeded, true, `ticket ${ticket}`)
})

test('a range reading covers its field from the test time until the next test in that field', () => {
  const hv = base()
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '08:30', 64))
  add(hv, out, range('field:fn', NORTH, '09:30', 60))
  const lines = byTicket(run(hv))
  assert.equal(lines['1'].moistureNeeded, true, 'before the first test of the field')
  assert.equal(lines['2'].moisturePct, 64)
  assert.equal(lines['2'].moistureSource, 'inhouse-range')
  assert.equal(lines['3'].moisturePct, 60, 'the next test takes over')
  assert.equal(lines['3'].gapMinutes, 30)
  assert.equal(lines['4'].moistureNeeded, true, 'other field is untouched')
})

test('a load at exactly a test time belongs to that test', () => {
  const hv = base()
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '09:00', 64))
  add(hv, out, range('field:fn', NORTH, '10:00', 61))
  const lines = byTicket(run(hv))
  assert.equal(lines['2'].moisturePct, 64)
  assert.equal(lines['3'].moisturePct, 61)
})

test('a field change resets moisture: the new field is needed until it has its own reading', () => {
  const hv = base()
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '08:00', 64))
  let lines = byTicket(run(hv))
  assert.deepEqual(['1', '2', '3'].map((t) => lines[t].moisturePct), [64, 64, 64])
  for (const ticket of ['4', '5']) {
    assert.equal(lines[ticket].moistureNeeded, true)
    assert.equal(lines[ticket].moisturePct, null)
    assert.equal(lines[ticket].payTons, null)
    assert.equal(lines[ticket].growerAmount, null)
    assert.match(lines[ticket].moistureNote, /other fields are not carried over/)
  }
  const afterNorth = run(hv)
  const totals = M.summarize(afterNorth.lines)
  assert.equal(totals.moistureNeeded, 2)
  assert.equal(totals.matched, 3)
  assert.ok(totals.growerOnCheck > 0)
  assert.equal(M.settlementFor('grower', '', afterNorth.lines).totals.moistureNeeded, 5 - 3)

  add(hv, afterNorth, range('field:fs', SOUTH, '10:45', 58))
  lines = byTicket(run(hv))
  assert.equal(lines['4'].moistureNeeded, true, 'a South truck before the South test stays needed')
  assert.equal(lines['5'].moisturePct, 58)
  assert.equal(lines['5'].moistureFieldLabel, SOUTH)
  assert.deepEqual(['1', '2', '3'].map((t) => lines[t].moisturePct), [64, 64, 64], 'North is not changed by the South reading')
})

test('trucks from two fields can alternate without mixing readings', () => {
  const hv = harvest([scaleLoad('1', NORTH, '08:00'), scaleLoad('2', SOUTH, '08:10'), scaleLoad('3', NORTH, '08:20'), scaleLoad('4', SOUTH, '08:30')])
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '07:50', 65))
  add(hv, out, range('field:fs', SOUTH, '08:05', 57))
  const lines = byTicket(run(hv))
  assert.deepEqual(['1', '2', '3', '4'].map((t) => lines[t].moisturePct), [65, 57, 65, 57])
})

test('a range reading stops at the range limit: 4 hours by default, and the reason names the limit', () => {
  const hv = harvest([scaleLoad('1', NORTH, '08:00'), scaleLoad('2', NORTH, '11:00'), scaleLoad('3', NORTH, '11:01'), scaleLoad('4', NORTH, '14:00')])
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '07:00', 64))
  assert.equal(out.pricing.inhouseRangeHours, 4)
  const present = run(hv)
  assert.equal(present.moisture.rangeMaxHours, 4)
  const lines = byTicket(present)
  assert.equal(lines['1'].moisturePct, 64)
  assert.equal(lines['2'].moisturePct, 64, 'exactly at the limit still counts')
  assert.equal(lines['3'].moistureNeeded, true)
  assert.match(lines['3'].moistureNote, /more than 4 hours older than this load/)
  assert.match(lines['3'].moistureNote, /range limit 4 hours/)
  assert.equal(lines['4'].moistureNeeded, true)
  add(hv, out, range('field:fn', NORTH, '10:59', 62))
  assert.equal(byTicket(run(hv))['3'].moisturePct, 62, 'a new test restarts the window')
})

test('the range limit is a pricing setting: shorter, longer, never above 5 hours, never below half an hour', () => {
  assert.equal(M.defaultPricing('corn_silage').inhouseRangeHours, 4)
  for (const id of M.CASS_IDS) assert.equal(M.normalizePricing(id, {}).inhouseRangeHours, 4, 'legacy pricing has no setting')
  assert.equal(M.normalizePricing('corn_silage', null).inhouseRangeHours, 4)
  const hours = (value) => M.normalizePricing('corn_silage', { inhouseRangeHours: value }).inhouseRangeHours
  assert.equal(hours(2), 2)
  assert.equal(hours('1.5'), 1.5)
  assert.equal(hours(5), 5)
  assert.equal(hours(8), 5)
  assert.equal(hours(0.1), 0.5)
  assert.equal(hours(0), 0.5)
  assert.equal(hours(-3), 0.5)
  assert.equal(hours(''), 4)
  assert.equal(hours('abc'), 4)
  assert.equal(Moist.normalizeRangeHours(undefined), 4)

  const hv = harvest([scaleLoad('1', NORTH, '08:00'), scaleLoad('2', NORTH, '09:00'), scaleLoad('3', NORTH, '10:30')])
  add(hv, run(hv), range('field:fn', NORTH, '07:00', 64))
  const withCap = (value) => byTicket(run(hv, { pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 40, inhouseRangeHours: value } }))
  let lines = withCap(1)
  assert.equal(lines['1'].moisturePct, 64)
  assert.equal(lines['2'].moistureNeeded, true)
  assert.match(lines['2'].moistureNote, /more than 1 hour older/)
  lines = withCap(0.5)
  assert.equal(lines['1'].moistureNeeded, true)
  assert.match(lines['1'].moistureNote, /more than 0.5 hours older/)
  lines = withCap(3)
  assert.equal(lines['3'].moistureNeeded, true, '3.5 hours is past a 3 hour limit')
  lines = withCap(4)
  assert.equal(lines['3'].moisturePct, 64)
  lines = withCap(24)
  assert.equal(lines['3'].moisturePct, 64)
  assert.equal(run(hv, { pricing: { ...M.defaultPricing('corn_silage'), inhouseRangeHours: 24 } }).moisture.rangeMaxHours, 5, 'a stored value above 5 is held to 5')
  const far = harvest([scaleLoad('1', NORTH, '07:50'), scaleLoad('2', NORTH, '13:00')])
  add(far, run(far), range('field:fn', NORTH, '07:50', 64))
  assert.equal(byTicket(run(far, { pricing: { ...M.defaultPricing('corn_silage'), inhouseRangeHours: 99 } }))['2'].moistureNeeded, true, 'five hours and ten minutes is past the highest limit')
})

test('a reading is refused for a ticket from another field, and a moved load stops using it', () => {
  const hv = base()
  const out = run(hv)
  const refused = Moist.addReading(hv, { scope: 'truck', moisturePct: 60, testedAt: at('11:05'), fieldKey: 'field:fn', fieldLabel: NORTH, ticketNumber: '5' }, ctxFor(out))
  assert.equal(refused.ok, false)
  assert.match(refused.message, /hauled from Test Field South, not Test Field North/)
  assert.equal(hv.readings, undefined)
  assert.equal(Moist.addReading(hv, { scope: 'truck', moisturePct: 60, testedAt: at('11:05'), fieldKey: 'field:fn', fieldLabel: NORTH, ticketNumber: '99' }, ctxFor(out)).ok, false)

  add(hv, out, { scope: 'truck', moisturePct: 61, testedAt: at('09:05'), fieldKey: 'field:fn', fieldLabel: NORTH, ticketNumber: '2' })
  assert.equal(byTicket(run(hv))['2'].moisturePct, 61)
  hv.assign['2'] = { fieldId: 'fs' }
  const moved = run(hv)
  assert.equal(byTicket(moved)['2'].moistureFieldKey, 'field:fs')
  assert.equal(byTicket(moved)['2'].moistureNeeded, true)
  assert.equal(moved.moisture.readings[0].status, 'blocked')
})

test('readings validate moisture, time, field, and ticket', () => {
  const hv = base()
  const out = run(hv)
  const ctx = ctxFor(out)
  assert.equal(Moist.addReading(hv, range('field:fn', NORTH, '08:00', 0), ctx).ok, false)
  assert.equal(Moist.addReading(hv, range('field:fn', NORTH, '08:00', 100), ctx).ok, false)
  assert.equal(Moist.addReading(hv, range('field:fn', NORTH, '08:00', ''), ctx).ok, false)
  assert.equal(Moist.addReading(hv, { ...range('field:fn', NORTH, '08:00', 60), testedAt: 'not a date' }, ctx).ok, false)
  assert.equal(Moist.addReading(hv, range('', '', '08:00', 60), ctx).ok, false)
  assert.equal(Moist.addReading(hv, { scope: 'truck', moisturePct: 60, testedAt: at('08:00'), fieldKey: 'field:fn', fieldLabel: NORTH }, ctx).ok, false)
  assert.equal(hv.readings, undefined)
})

test('a lab test on the same load keeps its place under a range reading, and a truck reading beats the lab', () => {
  const hv = base()
  hv.samples = [{ sampleId: 'LAB-1', labNumber: 'L1', customer: NORTH, sampledAt: at('09:00'), moisturePct: 66, dryMatterPct: 34 }]
  const out = run(hv)
  let lines = byTicket(out)
  assert.equal(lines['2'].moistureSource, 'lab')
  assert.equal(lines['2'].moistureSourceLabel, 'Lab import')
  assert.equal(lines['2'].sampleId, 'LAB-1')
  assert.equal(lines['4'].moistureNeeded, true, 'the lab test is for North, not South')

  add(hv, out, range('field:fn', NORTH, '08:00', 62))
  lines = byTicket(run(hv))
  assert.equal(lines['2'].moisturePct, 66, 'lab beats a range reading')
  assert.equal(lines['2'].moistureAlternatives.range.moisturePct, 62)
  assert.equal(lines['2'].moistureConflict, true)

  add(hv, out, { scope: 'truck', moisturePct: 60.5, testedAt: at('09:10'), fieldKey: 'field:fn', fieldLabel: NORTH, ticketNumber: '2' })
  lines = byTicket(run(hv))
  assert.equal(lines['2'].moistureSource, 'inhouse-truck')
  assert.equal(lines['2'].moisturePct, 60.5, 'a reading for that truck beats the lab')
  assert.equal(lines['2'].moistureAlternatives.lab.moisturePct, 66)
})

test('a choice saved on a load overrides the standard rule and is logged', () => {
  const hv = base()
  hv.samples = [{ sampleId: 'LAB-1', customer: NORTH, sampledAt: at('09:00'), moisturePct: 66, dryMatterPct: 34 }]
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '08:00', 62))
  const ctx = ctxFor(run(hv))
  assert.equal(Moist.setMoistureChoice(hv, '2', 'inhouse', ctx).ok, true)
  let line = byTicket(run(hv))['2']
  assert.equal(line.moistureSource, 'inhouse-range')
  assert.equal(line.moistureOverridden, true)
  assert.equal(line.moisturePct, 62)

  assert.equal(Moist.setMoistureChoice(hv, '2', 'lab', ctx).ok, true)
  line = byTicket(run(hv))['2']
  assert.equal(line.moistureSource, 'lab')
  assert.equal(line.moisturePct, 66)

  add(hv, out, range('field:fs', SOUTH, '10:00', 58))
  Moist.setMoistureChoice(hv, '4', 'lab', ctx)
  line = byTicket(run(hv))['4']
  assert.equal(line.moistureNeeded, true, 'a chosen source with no value is flagged, not replaced')
  assert.match(line.moistureNote, /Lab import was chosen/)

  Moist.setMoistureChoice(hv, '2', 'auto', ctx)
  assert.equal(hv.moistureChoice['2'], undefined)
  assert.equal(hv.readingLog.filter((entry) => entry.action === 'choice').length, 4)
})

test('editing and deleting a reading recalculates the loads and keeps an audit trail', () => {
  const hv = base()
  const out = run(hv)
  const reading = add(hv, out, range('field:fn', NORTH, '08:00', 64, { testedBy: 'Test meter A', note: 'first sample' }))
  let lines = byTicket(run(hv))
  assert.deepEqual(['1', '2', '3'].map((t) => lines[t].moisturePct), [64, 64, 64])
  const before = lines['1'].payTons

  const edited = Moist.updateReading(hv, reading.id, { moisturePct: 70 }, ctxFor(out))
  assert.equal(edited.ok, true)
  lines = byTicket(run(hv))
  assert.deepEqual(['1', '2', '3'].map((t) => lines[t].moisturePct), [70, 70, 70])
  assert.ok(lines['1'].payTons < before, 'wetter load pays fewer tons')
  assert.equal(hv.readings[0].createdAt, reading.createdAt)

  assert.equal(Moist.updateReading(hv, reading.id, { moisturePct: 120 }, ctxFor(out)).ok, false)
  assert.equal(hv.readings[0].moisturePct, 70, 'a refused edit changes nothing')

  const moved = Moist.updateReading(hv, reading.id, { testedAt: at('09:30') }, ctxFor(out))
  assert.equal(moved.ok, true)
  lines = byTicket(run(hv))
  assert.equal(lines['1'].moistureNeeded, true)
  assert.equal(lines['2'].moistureNeeded, true)
  assert.equal(lines['3'].moisturePct, 70)

  assert.equal(Moist.deleteReading(hv, reading.id, ctxFor(out)).ok, true)
  assert.equal(hv.readings.length, 0)
  lines = byTicket(run(hv))
  assert.ok(Object.values(lines).every((line) => line.moistureNeeded))
  assert.equal(Moist.deleteReading(hv, reading.id, ctxFor(out)).ok, false)

  assert.deepEqual(hv.readingLog.map((entry) => entry.action), ['add', 'edit', 'edit', 'delete'])
  const edit = hv.readingLog[1]
  assert.equal(edit.before.moisturePct, 64)
  assert.equal(edit.after.moisturePct, 70)
  assert.equal(hv.readingLog[3].before.moisturePct, 70)
  assert.equal(hv.readingLog[3].after, null)
  assert.ok(hv.readingLog.every((entry) => entry.id && entry.at && entry.summary))
})

test('saved data from before in-house readings loads and figures the same', () => {
  const legacy = {
    loads: [scaleLoad('1', NORTH, '08:00'), scaleLoad('2', SOUTH, '09:00')],
    samples: [
      { sampleId: 'LAB-8', customer: NORTH, sampledAt: at('08:02'), moisturePct: 66, dryMatterPct: 34 },
      { sampleId: 'LAB-9', customer: SOUTH, sampledAt: at('09:05'), moisturePct: 65, dryMatterPct: 35 },
    ],
    holds: {},
    excluded: {},
    assign: {},
    fileNote: 'old',
    paths: null,
  }
  assert.deepEqual(Moist.normalizeHarvestMoisture(legacy), { readings: [], moistureChoice: {}, readingLog: [] })
  assert.deepEqual(Moist.normalizeHarvestMoisture(undefined), { readings: [], moistureChoice: {}, readingLog: [] })
  assert.deepEqual(Moist.normalizeHarvestMoisture({ readings: 'bad', moistureChoice: [], readingLog: null }), { readings: [], moistureChoice: {}, readingLog: [] })

  const old = run(legacy)
  const withKeys = run({ ...legacy, ...Moist.normalizeHarvestMoisture(legacy) })
  assert.deepEqual(old.lines, withKeys.lines)
  const lines = byTicket(old)
  assert.equal(lines['1'].moisturePct, 66)
  assert.equal(lines['1'].moistureSource, 'lab')
  assert.equal(lines['2'].moisturePct, 65)
  assert.equal(lines['2'].sampleId, 'LAB-9')
  assert.equal(lines['2'].gapMinutes, 5)
  assert.ok(Math.abs(lines['1'].payTons - 20 * (34 / 30)) < 1e-9)
  assert.equal(M.summarize(old.lines).moistureNeeded, 0)
  assert.deepEqual(old.moisture.readings, [])
})

test('a saved reading missing optional parts still reads', () => {
  const hv = base()
  hv.readings = [{ id: 'r1', moisturePct: '63.2', testedAt: at('08:00'), fieldKey: 'field:fn' }]
  const lines = byTicket(run(hv))
  assert.equal(lines['1'].moisturePct, 63.2)
  assert.equal(lines['1'].moistureSource, 'inhouse-range')
})

function auditCtx(hv) {
  return {
    commodity: 'corn_silage',
    harvest: hv,
    program: F.defaultSilageProgram(),
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 40 },
    contracts: [],
    growers: [],
    fields: FIELDS,
    choppers: [],
    truckUnits: [],
    truckingCompanies: [],
    pileScales: [],
    homeLocation: { name: 'Yard', lat: 43.1, lng: -89.4 },
  }
}

function findings(ctx) {
  return auditAll({ cassContexts: { corn_silage: ctx }, hmc: { loads: [], contracts: [], growers: [] }, settings: {} }).findings.filter((row) => row.section === 'cass:corn_silage')
}

test('audit flags loads that need moisture, readings that are not applied, and sources that disagree', () => {
  const hv = base()
  hv.samples = [{ sampleId: 'LAB-1', customer: NORTH, sampledAt: at('09:00'), moisturePct: 66, dryMatterPct: 34 }]
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '08:00', 61))
  add(hv, out, { scope: 'truck', moisturePct: 15, testedAt: at('10:05'), fieldKey: 'field:fn', fieldLabel: NORTH, ticketNumber: '3' })
  hv.assign['3'] = { fieldId: 'fs' }
  const rows = findings(auditCtx(hv))
  const titles = rows.map((row) => row.title)

  const needed = rows.filter((row) => row.title === 'Moisture needed')
  assert.deepEqual(needed.map((row) => row.link.ticket).sort(), ['4', '5'])
  assert.match(needed.find((row) => row.link.ticket === '4').message, /Test Field South/)
  assert.match(needed.find((row) => row.link.ticket === '4').message, /not carried over/)
  assert.ok(titles.includes('In-house reading not applied'))
  assert.ok(titles.includes('Moisture sources disagree'))
  assert.ok(titles.includes('Moisture looks wrong'), 'a 15% reading is outside 20% to 90%')
})

test('the walkthrough names the moisture source and the note travels with the dry matter step', () => {
  const hv = base()
  const out = run(hv)
  add(hv, out, range('field:fn', NORTH, '08:00', 62, { testedBy: 'Test meter A', note: 'oven check' }))
  const ctx = auditCtx(hv)
  const trace = T.traceCassLoad(ctx, '2')
  assert.equal(trace.ok, true)
  const moisture = trace.inputs.find((section) => section.title === 'Moisture')
  const row = (label) => moisture.rows.find(([name]) => name === label)[1]
  assert.equal(row('Moisture source'), 'In-house range')
  assert.equal(row('Moisture field'), NORTH)
  assert.match(row('In-house test'), /62\.00% at .* by Test meter A · oven check/)
  assert.match(trace.steps.find((step) => step.id === 'dryMatter').note, /Moisture source: In-house range · Test Field North/)

  const south = T.traceCassLoad(ctx, '4')
  assert.ok(south.steps.some((step) => step.id === 'moistureNeeded' && step.shown === 'Not figured'))
  assert.equal(south.ok, true)
})

test('moisture saved on the load itself still counts as the lab value, and a truck reading can replace it', () => {
  const hv = harvest([scaleLoad('1', NORTH, '08:00', { moisturePct: 67, dryMatterPct: 33 }), scaleLoad('2', NORTH, '09:00', { moisturePct: 66, dryMatterPct: 34 })])
  const out = run(hv)
  assert.deepEqual(out.lines.map((line) => [line.moistureSource, line.moisturePct]), [['lab', 67], ['lab', 66]])
  add(hv, out, range('field:fn', NORTH, '07:00', 60))
  assert.deepEqual(run(hv).lines.map((line) => line.moisturePct), [67, 66], 'a range reading does not replace loads that already have a value')
  add(hv, out, { scope: 'truck', moisturePct: 62, testedAt: at('09:05'), fieldKey: 'field:fn', fieldLabel: NORTH, ticketNumber: '2' })
  assert.deepEqual(run(hv).lines.map((line) => line.moisturePct), [67, 62])
})

test('a reading entered under a customer name keeps applying after that field is mapped to a field record', () => {
  const loads = [scaleLoad('1', 'Test Field Mapped', '08:00'), scaleLoad('2', 'Test Field Mapped', '09:00'), scaleLoad('3', NORTH, '09:00')]
  const hv = harvest(loads)
  const unmapped = run(hv, { fields: [] })
  assert.equal(byTicket(unmapped)['1'].moistureFieldKey, 'customer:TEST FIELD MAPPED')
  const reading = add(hv, unmapped, range('customer:TEST FIELD MAPPED', 'Test Field Mapped', '07:30', 63, { fieldAliases: byTicket(unmapped)['1'].moistureFieldAliases }))
  assert.equal(byTicket(run(hv, { fields: [] }))['2'].moisturePct, 63)

  const fields = [...FIELDS, { id: 'fm', name: 'Test Field Mapped', acres: 30, year: '2026', milesManual: 5, active: true }]
  const mapped = run(hv, { fields })
  const lines = byTicket(mapped)
  assert.equal(lines['1'].moistureFieldKey, 'field:fm', 'now matched to the field record')
  assert.equal(lines['1'].moisturePct, 63)
  assert.equal(lines['2'].moisturePct, 63)
  assert.equal(lines['1'].moistureSource, 'inhouse-range')
  assert.equal(lines['3'].moistureNeeded, true, 'another field is still not covered')
  assert.equal(mapped.moisture.readings.find((row) => row.id === reading.id).status, 'applied')
  assert.deepEqual(hv.readings[0].fieldAliases, [], 'the saved reading is not rewritten')
})

test('a second customer name that maps to the same field record also follows a reading entered under the first', () => {
  const hv = harvest([scaleLoad('1', 'Test Field Mapped', '08:00'), scaleLoad('2', 'Test Field Mapped Back Forty', '09:00')])
  const first = run(hv, { fields: [] })
  add(hv, first, range('customer:TEST FIELD MAPPED', 'Test Field Mapped', '07:30', 63))
  assert.equal(byTicket(first)['2'].moistureNeeded, true, 'different customer names are different fields until mapped')
  const fields = [{ id: 'fm', name: 'Test Field Mapped', acres: 30, year: '2026', milesManual: 5, active: true }]
  const lines = byTicket(run(hv, { fields }))
  assert.equal(lines['1'].moistureFieldKey, 'field:fm')
  assert.equal(lines['2'].moistureFieldKey, 'field:fm')
  assert.equal(lines['2'].moisturePct, 63)
})

test('a reading entered against a field record still applies if the field is unmapped later, and records its alias at entry', () => {
  const hv = base()
  const out = run(hv)
  const reading = add(hv, out, range('field:fn', NORTH, '08:00', 64, { fieldAliases: byTicket(out)['1'].moistureFieldAliases }))
  assert.deepEqual(reading.fieldAliases, ['customer:TEST FIELD NORTH'])
  assert.deepEqual(hv.readingLog[0].after.fieldAliases, ['customer:TEST FIELD NORTH'])
  const lines = byTicket(run(hv, { fields: [FIELDS[1]] }))
  assert.equal(lines['1'].moistureFieldKey, 'customer:TEST FIELD NORTH')
  assert.deepEqual(['1', '2', '3'].map((t) => lines[t].moisturePct), [64, 64, 64])
  assert.equal(lines['4'].moistureNeeded, true)
})

test('following a field never reaches a different field', () => {
  const hv = harvest([scaleLoad('1', NORTH, '08:00'), scaleLoad('2', SOUTH, '08:30'), scaleLoad('3', 'Test Field West', '08:40')])
  const bare = run(hv, { fields: [] })
  add(hv, bare, range('customer:TEST FIELD NORTH', NORTH, '07:30', 63, { fieldAliases: [] }))
  const lines = byTicket(run(hv, { fields: FIELDS }))
  assert.equal(lines['1'].moisturePct, 63)
  assert.equal(lines['2'].moistureNeeded, true, 'South is a different field record')
  assert.equal(lines['3'].moistureNeeded, true, 'West is still an unmapped different customer')
})

test('a per-truck reading follows its field through mapping, and a wrong-field ticket is still refused', () => {
  const hv = harvest([scaleLoad('1', 'Test Field Mapped', '08:00'), scaleLoad('2', SOUTH, '09:00')])
  const bare = run(hv, { fields: [] })
  const fields = [...FIELDS, { id: 'fm', name: 'Test Field Mapped', acres: 30, year: '2026', milesManual: 5, active: true }]
  const mapped = run(hv, { fields })
  add(hv, bare, { scope: 'truck', moisturePct: 61, testedAt: at('08:05'), fieldKey: 'customer:TEST FIELD MAPPED', fieldLabel: 'Test Field Mapped', ticketNumber: '1' })
  assert.equal(byTicket(run(hv, { fields }))['1'].moisturePct, 61)
  const refused = Moist.addReading(hv, { scope: 'truck', moisturePct: 61, testedAt: at('09:05'), fieldKey: 'customer:TEST FIELD MAPPED', fieldLabel: 'Test Field Mapped', ticketNumber: '2' }, ctxFor(mapped))
  assert.equal(refused.ok, false)
  const viaAlias = Moist.addReading(hv, { scope: 'truck', moisturePct: 60, testedAt: at('08:06'), fieldKey: 'customer:TEST FIELD MAPPED', fieldLabel: 'Test Field Mapped', ticketNumber: '1' }, ctxFor(mapped))
  assert.equal(viaAlias.ok, true, 'the old customer key is accepted for a ticket now on the mapped field')
})

test('editing a reading after its field was mapped keeps the old name as an alias', () => {
  const hv = harvest([scaleLoad('1', 'Test Field Mapped', '08:00')])
  const bare = run(hv, { fields: [] })
  const reading = add(hv, bare, range('customer:TEST FIELD MAPPED', 'Test Field Mapped', '07:30', 63))
  const fields = [{ id: 'fm', name: 'Test Field Mapped', acres: 30, year: '2026', milesManual: 5, active: true }]
  const mapped = run(hv, { fields })
  const rows = [{ key: 'field:fm', aliases: ['customer:TEST FIELD MAPPED'] }]
  assert.equal(Moist.matchFieldRow(hv.readings[0], rows).key, 'field:fm')
  const result = Moist.updateReading(hv, reading.id, { moisturePct: 65, fieldKey: 'field:fm', fieldAliases: ['customer:TEST FIELD MAPPED'], fieldLabel: 'Test Field Mapped' }, ctxFor(mapped))
  assert.equal(result.ok, true)
  assert.equal(hv.readings[0].fieldKey, 'field:fm')
  assert.deepEqual(hv.readings[0].fieldAliases, ['customer:TEST FIELD MAPPED'])
  assert.equal(byTicket(run(hv, { fields }))['1'].moisturePct, 65)
  assert.equal(byTicket(run(hv, { fields: [] }))['1'].moisturePct, 65, 'and it still works if the field is unmapped again')
  const moved = Moist.updateReading(hv, reading.id, { fieldKey: 'field:fs', fieldAliases: ['customer:TEST FIELD SOUTH'], fieldLabel: SOUTH }, ctxFor(mapped))
  assert.equal(moved.ok, true)
  assert.deepEqual(hv.readings[0].fieldAliases, ['customer:TEST FIELD SOUTH'], 'moving a reading to another field drops the old aliases')
})

test('Dry Corn keeps its typed moisture and ignores in-house readings', () => {
  const hv = harvest([scaleLoad('1', NORTH, '08:00', { moisturePct: 17.5 }), scaleLoad('2', NORTH, '09:00')], {
    readings: [{ id: 'r1', scope: 'range', moisturePct: 30, testedAt: at('07:00'), fieldKey: 'field:fn', fieldLabel: NORTH }],
  })
  const out = M.presentHarvest({ commodity: 'dry_corn', harvest: hv, program: F.defaultSilageProgram(), pricing: M.defaultPricing('dry_corn'), fields: FIELDS })
  const lines = byTicket(out)
  assert.equal(lines['1'].moisturePct, 17.5)
  assert.equal(lines['1'].moistureSource, 'typed')
  assert.equal(lines['2'].moistureNeeded, true)
  assert.equal(lines['2'].matched, false)
  assert.equal(out.moisture, null)
})
