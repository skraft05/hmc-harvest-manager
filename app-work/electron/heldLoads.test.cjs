/**
 * node --test app-work/electron/heldLoads.test.cjs
 *
 * Loads keyed in on Harvest Day with no grower or field are flagged
 * "Needs grower / field" and parked. They must stay out of settlements,
 * exports, Audit all, Math Check, and the season counts until the office
 * assigns a grower. Sample names here are made up.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const M = require('../src/cass/cassMath.cjs')
const H = require('../src/cass/heldLoads.cjs')
const MC = require('../src/cass/mathCheck.cjs')
const Season = require('../src/season/seasonCore.cjs')
const { auditAll } = require('../src/cass/auditChecks.cjs')

const F = M.F
const src = (name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'cass', name), 'utf8')

function row(ticket, wetTons, moisturePct, extra = {}) {
  const netLb = wetTons * 2000
  return {
    ticketNumber: ticket,
    customer: '',
    arrivedAt: '2026-10-05T15:00:00.000Z',
    arrivedWall: 'Oct 5, 9:00 AM',
    wetTons,
    grossLb: netLb + 30000,
    tareLb: 30000,
    netLb,
    truckNumber: '4',
    handEntered: true,
    moisturePct,
    ...extra,
  }
}

function heldEntry(ticket, wetTons = 24, moisturePct = 18) {
  return { ticketNumber: ticket, growerId: '', contractId: '', fieldId: '', row: row(ticket, wetTons, moisturePct), assign: { truckingCompanyId: '', chopperId: '' } }
}

function dryHarvest(over = {}) {
  return { loads: [{ ...row('D1', 25, 18), customer: 'Test Farm North' }], samples: [], holds: {}, excluded: {}, assign: {}, held: [], ...over }
}

function dryCtx(harvest = dryHarvest()) {
  return {
    commodity: 'dry_corn',
    harvest,
    program: F.defaultSilageProgram(),
    pricing: undefined,
    contracts: [{ id: 'c1', growerId: 'g1', commodity: 'dry_corn', pricePerBu: 5, harvestYear: '2026', active: true, live: true, scaleNames: 'Test Farm', contractedBushels: 5000, acres: 80, payoutDueDate: '2026-12-15' }],
    growers: [{ id: 'g1', name: 'Test Farm', active: true }],
    fields: [],
    choppers: [],
    truckUnits: [],
    truckingCompanies: [],
    pileScales: [],
    homeLocation: { name: '', lat: null, lng: null },
  }
}

let counter = 0
const nextId = (prefix) => `${prefix}-${++counter}`

test('a load with no grower is parked under the flag and a repeat of the ticket replaces it', () => {
  const harvest = dryHarvest()
  const first = H.holdLoad(harvest, heldEntry('D9'), nextId)
  assert.equal(first.ok, true)
  assert.match(first.message, /Saved ticket D9 under Needs grower \/ field/)
  assert.equal(H.FLAG_TEXT, 'Needs grower / field')
  assert.equal(H.heldCount(harvest), 1)
  assert.deepEqual(H.missingParts(harvest.held[0]), ['grower', 'field'])
  const again = H.holdLoad(harvest, heldEntry('D9', 30, 20), nextId)
  assert.equal(again.ok, true)
  assert.equal(H.heldCount(harvest), 1, 'the same ticket replaces the parked copy')
  assert.equal(harvest.held[0].row.wetTons, 30)
  assert.equal(harvest.held[0].id, first.entry.id, 'and keeps its place')
  assert.equal(H.hasTicket(harvest, ' D9 '), true)
  assert.equal(H.holdLoad(harvest, heldEntry(''), nextId).ok, false, 'a ticket number is still required')
})

test('parked loads do not reach settlements, the grower groups, or the totals', () => {
  const plain = M.presentHarvest(dryCtx())
  const harvest = dryHarvest()
  H.holdLoad(harvest, heldEntry('D9'), nextId)
  H.holdLoad(harvest, heldEntry('D10', 22, 21), nextId)
  const withHeld = M.presentHarvest(dryCtx(harvest))
  assert.deepEqual(withHeld.lines.map((line) => line.ticketNumber), ['D1'])
  assert.deepEqual(withHeld.lines, plain.lines)
  assert.deepEqual(M.summarize(withHeld.lines), M.summarize(plain.lines))
  for (const kind of ['grower', 'truck']) {
    const id = kind === 'grower' ? withHeld.lines[0].growerId : '4'
    const before = M.settlementFor(kind, id, plain.lines)
    const after = M.settlementFor(kind, id, withHeld.lines)
    assert.equal(after.lines.length, before.lines.length)
    assert.equal(after.gross ?? after.total ?? 0, before.gross ?? before.total ?? 0)
  }
  assert.equal(M.settlementFor('grower', '', withHeld.lines).lines.length, 0, 'nothing sits in an unnamed grower settlement')
})

test('parked loads stay out of Audit all and the audit says they are waiting', () => {
  const harvest = dryHarvest()
  H.holdLoad(harvest, heldEntry('D9'), nextId)
  const cass = { harvests: { dry_corn: harvest, hmc: { held: [{ ticketNumber: 'H1' }] } } }
  const input = { cassContexts: { dry_corn: dryCtx(harvest) }, hmc: { loads: [], contracts: [], settings: {} }, growers: [{ id: 'g1', name: 'Test Farm', active: true }], asOf: '2026-11-25' }
  const clean = auditAll({ ...input, cassContexts: { dry_corn: dryCtx() } })
  const report = auditAll({ ...input, heldLoads: H.heldTickets(cass) })
  assert.equal(report.loadsChecked, clean.loadsChecked)
  assert.equal(report.errors, clean.errors, 'a parked load is not an audit error')
  assert.equal(report.warnings, clean.warnings)
  assert.ok(!report.findings.some((finding) => /D9/.test(finding.message) && finding.severity !== 'info'))
  const note = report.findings.find((finding) => finding.title === 'Loads waiting for a grower / field' && /Dry Corn/i.test(finding.message))
  assert.ok(note && note.severity === 'info', 'a Dry Corn note names the waiting load')
  assert.match(note.message, /D9/)
  assert.ok(report.findings.some((finding) => finding.title === 'Loads waiting for a grower / field' && /High Moisture Corn/.test(finding.message) && /H1/.test(finding.message)))
})

test('parked loads are not drawn into Math Check', () => {
  const harvest = dryHarvest()
  H.holdLoad(harvest, heldEntry('D9'), nextId)
  const sources = (h) => ({ cassContext: (id) => (id === 'dry_corn' ? dryCtx(h) : { ...dryCtx(), commodity: id, harvest: dryHarvest({ loads: [] }) }), hmc: { loads: [], contracts: [] } })
  const pool = MC.loadPool(sources(harvest))
  assert.deepEqual(pool, MC.loadPool(sources(dryHarvest())))
  assert.ok(pool.some((item) => item.key === 'D1'))
  assert.ok(!pool.some((item) => item.key === 'D9'))
  assert.match(src('mathCheck.jsx'), /Needs grower \/ field on Harvest Day and left out of this check/)
})

test('assigning a grower and field moves the load into the real loads and the numbers then include it', () => {
  const harvest = dryHarvest()
  const { entry } = H.holdLoad(harvest, heldEntry('D9', 24, 15), nextId)
  const done = H.releaseCassLoad(harvest, entry.id, { customer: 'Test Farm North', contractId: 'c1', fieldId: 'field-1' })
  assert.equal(done.ok, true)
  assert.equal(H.heldCount(harvest), 0)
  assert.deepEqual(harvest.assign.D9, { truckingCompanyId: '', chopperId: '', contractId: 'c1', fieldId: 'field-1' })
  const lines = M.presentHarvest(dryCtx(harvest)).lines
  const line = lines.find((item) => item.ticketNumber === 'D9')
  assert.ok(line, 'the assigned load is now a line')
  assert.equal(line.growerId, 'g1')
  assert.equal(line.contractId, 'c1')
  assert.equal(lines.length, 2)
  assert.equal(H.releaseCassLoad(harvest, entry.id, { customer: 'x' }).ok, false, 'it cannot be assigned twice')
})

test('assigning refuses a ticket that is already on the loads list', () => {
  const harvest = dryHarvest()
  const { entry } = H.holdLoad(harvest, heldEntry('D1'), nextId)
  const done = H.releaseCassLoad(harvest, entry.id, { customer: 'Test Farm North', contractId: 'c1' })
  assert.equal(done.ok, false)
  assert.match(done.message, /already on the loads list/)
  assert.equal(harvest.loads.length, 1)
  assert.equal(H.heldCount(harvest), 1, 'the parked copy is kept')
})

test('removing a parked load drops it without touching real loads', () => {
  const harvest = dryHarvest()
  const { entry } = H.holdLoad(harvest, heldEntry('D9'), nextId)
  H.removeHeld(harvest, entry.id)
  assert.equal(H.heldCount(harvest), 0)
  assert.equal(harvest.loads.length, 1)
})

test('a parked HMC load keeps its whole record and becomes a normal load on assignment', () => {
  const harvest = { loads: [], held: [] }
  const load = { id: 'l-1', growerId: '', contractId: '', fieldId: '', ticketNumber: '33066', testedBushelWeight: 53.6, testedMoisture: 24.7, deliveredTons: 30, createdAt: '2026-10-05T15:00:00.000Z' }
  const { entry } = H.holdLoad(harvest, { ticketNumber: load.ticketNumber, growerId: '', contractId: '', fieldId: '', load }, nextId)
  const made = H.hmcLoadFrom(entry, { growerId: 'g1', contractId: 'hc1', fieldId: 'f1' })
  assert.deepEqual(made, { ...load, growerId: 'g1', contractId: 'hc1', fieldId: 'f1' })
  assert.deepEqual(H.heldTickets({ harvests: { hmc: harvest, dry_corn: { held: [] } } }), { hmc: ['33066'] })
})

test('the season counts and archive see parked loads so a reset does not lose track of them', () => {
  const counts = Season.liveCounts({}, { harvests: { dry_corn: { loads: [row('D1', 25, 18)], held: [heldEntry('D9')] }, hmc: { held: [heldEntry('H1')] } } })
  assert.deepEqual([counts.dry_corn.loads, counts.dry_corn.waiting, counts.hmc.waiting], [1, 1, 1])
})

test('the stored book gives every commodity and the HMC list a parked-loads list', () => {
  const store = src('store.js')
  assert.match(store, /held: \[\] \}/, 'every harvest starts with an empty parked list')
  assert.match(store, /harvests\.hmc = blankHarvest\(\)/)
  assert.match(store, /next\.harvests\.hmc = \{ \.\.\.blankHarvest\(\)/, 'a saved book without the list loads with one')
})

test('the entry forms always save: Dry Corn and the other CASS commodities hold a load when no grower is chosen', () => {
  const hand = src('handLoad.jsx')
  assert.ok(!hand.includes("Choose the grower.'"), 'no grower is no longer a refusal')
  assert.match(hand, /M\.Held\.holdLoad/)
  assert.match(hand, /waits under \$\{M\.Held\.FLAG_TEXT\}/)
  assert.match(src('cass.jsx'), /<HeldLoads commodity=\{commodity\} \/>/, 'the list shows under the silage forms')
  assert.match(src('dryCornDay.jsx'), /<HeldLoads key=\{`held-\$\{active\}`\} commodity=\{active\} \/>/, 'and above the Harvest Day form, for HMC and Dry Corn alike')
  const list = src('heldLoads.jsx')
  assert.match(list, /data-held-flag/)
  assert.match(list, /Needs grower \/ field|Held\.FLAG_TEXT/)
  assert.match(list, /Held\.releaseCassLoad/)
  assert.match(list, /store\.addLoad\(Held\.hmcLoadFrom/)
})

test('the shipped screens bundle includes the parked-loads list and HMC hook', () => {
  const cass = fs.readFileSync(path.join(__dirname, '..', 'dist', 'assets', 'cass.js'), 'utf8')
  assert.ok(cass.includes('data-held-loads') && cass.includes('holdHmcLoad') && cass.includes('Needs grower / field'))
})
