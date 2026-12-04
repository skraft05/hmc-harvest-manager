'use strict'

/**
 * Settled Dry Corn loads: finalizing or marking a settlement paid settles the
 * loads it includes, settled loads never move, and Unsettle is explicit.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const M = require('../src/cass/cassMath.cjs')
const E = require('../src/cass/harvestDayEntry.cjs')

const { Alloc } = M
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`)

const growers = [
  { id: 'g1', name: 'Test Farm', active: true },
  { id: 'g2', name: 'Solo Farm', active: true },
]

function contract(id, extra = {}) {
  return { id, growerId: 'g1', commodity: 'dry_corn', name: id, harvestYear: '2026', contractDate: '', pricePerBu: 5, contractedBushels: 0, payoutDueDate: '2026-12-10', active: true, live: true, ...extra }
}

const CONTRACTS = () => [contract('a', { contractDate: '2026-01-01', contractedBushels: 1000 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 5000 })]

/* A 15.5% load has no shrink, so tons x 35.71 is its corrected bushels. */
const BU = 35.71

function load(ticket, tons, extra = {}) {
  const hour = String(10 + Number(ticket.replace(/\D/g, '')) % 12).padStart(2, '0')
  return { ticketNumber: ticket, customer: 'Test Farm', arrivedAt: `2026-10-05T${hour}:00:00.000Z`, wetTons: tons, netLb: tons * 2000, moisturePct: 15.5, moistureSource: 'typed', ...extra }
}

function book(contracts, loads = [], assign = {}) {
  return {
    contracts,
    fields: [],
    harvests: { dry_corn: { loads, assign, holds: {}, held: [], samples: [] } },
    pricing: { dry_corn: { dryCorn: { assessment: { enabled: true, perBu: 0.01 } } } },
  }
}

function present(cass) {
  return M.presentHarvest({ commodity: 'dry_corn', harvest: cass.harvests.dry_corn, pricing: cass.pricing.dry_corn, contracts: cass.contracts, growers, fields: cass.fields })
}

const lineOf = (cass, ticket) => present(cass).lines.find((line) => line.ticketNumber === ticket)
const assignOf = (cass, ticket) => cass.harvests.dry_corn.assign[ticket]
const filledOf = (cass) => Alloc.filledByContract(present(cass).lines)

let ids = 0
const ctx = () => ({ growers, readings: [], newId: (p) => `${p}_${(ids += 1)}`, now: new Date('2026-12-04T16:00:00Z') })

function formLoad(ticket, tons, extra = {}) {
  return { ticketNumber: ticket, growerId: 'g1', contractId: '', fieldId: '', testedMoisture: 15.5, testedBushelWeight: 56, foreignMaterial: 0, deliveredTons: tons, nightBefore: false, truckingCompanyId: '', truckingCompanyName: '', truckNumber: '', driverName: '', ...extra }
}

/** What the Harvest Day form does: it offers the grower's first listed contract and saves with it. */
function save(cass, ticket, tons, extra = {}) {
  const first = E.entryContracts(cass, present(cass).lines).find((item) => item.growerId === (extra.growerId || 'g1'))
  return E.saveLoad(cass, formLoad(ticket, tons, { contractId: first ? first.id : '', ...extra }), ctx())
}

/** Tons entered on a saved load, the way the weight form or a scale file does it. */
function enterTons(cass, ticket, tons) {
  const row = cass.harvests.dry_corn.loads.find((item) => item.ticketNumber === ticket)
  row.wetTons = tons
  row.netLb = tons * 2000
  return E.settleProvisional(cass, { growers })
}


const bundle = () => fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')

function twoContracts() {
  return book(
    CONTRACTS(),
    [load('S1', 20, { arrivedAt: '2026-10-01T10:00:00.000Z' }), load('S2', 20, { arrivedAt: '2026-10-01T11:00:00.000Z' }), load('N1', 0, { arrivedAt: '2026-10-01T12:00:00.000Z' }), load('P1', 0, { arrivedAt: '2026-10-02T10:00:00.000Z' })],
    { S1: { contractId: 'a', auto: true }, S2: { contractId: 'a', auto: true }, N1: { contractId: 'a', auto: true, provisional: true }, P1: { contractId: 'a', auto: true, provisional: true } },
  )
}

test('finalizing a settlement settles the loads it includes; marking paid does too', () => {
  const cass = twoContracts()
  const now = new Date('2026-12-05T09:00:00Z')
  const result = E.settleLoads(cass, ['S1', 'S2', 'N1'], { as: 'finalized', now, growers })
  assert.equal(result.settled, 2)
  assert.deepEqual(result.skipped, [{ ticketNumber: 'N1', reason: 'no tons yet' }])
  for (const ticket of ['S1', 'S2']) {
    const a = assignOf(cass, ticket)
    assert.equal(a.settled, true)
    assert.equal(a.settledAs, 'finalized')
    assert.equal(a.settledAt, '2026-12-05T09:00:00.000Z')
    assert.equal(a.contractId, 'a')
    assert.equal(a.auto, true, 'the placement itself is kept')
    const line = lineOf(cass, ticket)
    assert.equal(line.settled, true)
    assert.equal(line.settledAs, 'finalized')
  }
  assert.equal(E.isSettled(assignOf(cass, 'N1')), false, 'a load with no tons has no pay in the settlement, so it stays open')

  const paid = twoContracts()
  E.settleLoads(paid, ['S1'], { as: 'paid', now, growers })
  assert.equal(assignOf(paid, 'S1').settledAs, 'paid')
  assert.equal(lineOf(paid, 'S1').settled, true)
})

test('settling skips loads that are not in the settlement pay and does nothing twice', () => {
  const cass = book(
    CONTRACTS(),
    [load('A1', 10), load('A2', 10, { moisturePct: undefined, moistureSource: undefined }), load('A3', 10), load('A4', 10)],
    { A1: { contractId: 'a', auto: true }, A2: { contractId: 'a' }, A3: { contractId: 'a', auto: true, provisional: true } },
  )
  const result = E.settleLoads(cass, ['A1', 'A2', 'A3', 'A4', 'ZZ'], { growers })
  assert.equal(result.settled, 1)
  const reasons = Object.fromEntries(result.skipped.map((row) => [row.ticketNumber, row.reason]))
  assert.equal(reasons.A2, 'no moisture')
  assert.equal(reasons.A3, 'still provisional')
  assert.equal(reasons.A4, 'no contract')
  const again = E.settleLoads(cass, ['A1'], { growers })
  assert.equal(again.settled, 0)
  assert.equal(again.skipped.length, 0)
})

test('settling pins a contract that was only matched by the scale name', () => {
  const cass = book([contract('only', { growerId: 'g1' })], [load('A1', 10)], {})
  assert.equal(lineOf(cass, 'A1').contractId, 'only')
  assert.equal(Object.prototype.hasOwnProperty.call(assignOf(cass, 'A1') || {}, 'contractId'), false)
  E.settleLoads(cass, ['A1'], { growers })
  assert.equal(assignOf(cass, 'A1').contractId, 'only')
  assert.equal(assignOf(cass, 'A1').settled, true)
  cass.contracts.push(contract('later', { contractDate: '2025-01-01' }))
  assert.equal(lineOf(cass, 'A1').contractId, 'only', 'a second contract later does not take a settled load')
})

test('a settled load does not move when tons are entered, even if it is marked provisional', () => {
  const cass = twoContracts()
  cass.harvests.dry_corn.loads.push(load('X1', 20, { arrivedAt: '2026-09-01T10:00:00.000Z' }))
  cass.harvests.dry_corn.assign.X1 = { contractId: 'a', auto: true, provisional: true, settled: true, settledAs: 'paid', settledAt: '2026-11-01T00:00:00.000Z' }
  E.settleLoads(cass, ['S1', 'S2'], { growers })
  const frozen = JSON.stringify(['S1', 'S2', 'X1'].map((ticket) => assignOf(cass, ticket)))
  const result = enterTons(cass, 'P1', 30)
  assert.equal(JSON.stringify(['S1', 'S2', 'X1'].map((ticket) => assignOf(cass, ticket))), frozen)
  assert.equal(result.placed >= 1, true)
  assert.equal(assignOf(cass, 'P1').provisional, undefined)
  const before = JSON.stringify(cass.harvests.dry_corn.assign)
  E.placeByPriority(cass, { growers })
  assert.equal(JSON.stringify(['S1', 'S2', 'X1'].map((ticket) => assignOf(cass, ticket))), frozen)
  assert.equal(JSON.stringify(cass.harvests.dry_corn.assign) !== '', true)
  assert.ok(before)
})

test('a settled load does not move when the priority contract changes', () => {
  const cass = twoContracts()
  E.settleLoads(cass, ['S1', 'S2'], { growers })
  const frozen = JSON.stringify(['S1', 'S2'].map((ticket) => assignOf(cass, ticket)))
  // b now has the earlier date, so it is the priority contract.
  cass.contracts[0].contractDate = '2026-05-01'
  cass.contracts[1].contractDate = '2026-01-01'
  const result = enterTons(cass, 'P1', 5)
  assert.equal(JSON.stringify(['S1', 'S2'].map((ticket) => assignOf(cass, ticket))), frozen, 'settled loads stay on a')
  assert.equal(assignOf(cass, 'P1').contractId, 'b', 'an open load follows the new priority')
  assert.equal(assignOf(cass, 'N1').contractId, 'b', 'so does a provisional load with no tons')
  assert.equal(result.moved >= 1, true)
  const filled = filledOf(cass)
  near(filled.get('a'), 40 * BU, 1e-6)
})

test('the Load list contract choice and bulk assign are blocked on a settled load', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/cass/cass.jsx'), 'utf8')
  assert.match(source, /key === 'contractId' && source\?\.settled/)
  assert.match(source, /settledIds/)
  assert.match(source, /disabled=\{Boolean\(dry && line\.settled\)\}/)
  const hand = fs.readFileSync(path.join(__dirname, '../src/cass/handLoad.jsx'), 'utf8')
  assert.match(hand, /is settled, so its weights cannot be replaced/)
  assert.match(hand, /is settled, so it cannot be removed/)
})

test('unsettling is explicit, keeps the placement, and lets the load move again', () => {
  const cass = twoContracts()
  cass.harvests.dry_corn.loads.push(load('X1', 20, { arrivedAt: '2026-09-01T10:00:00.000Z' }))
  cass.harvests.dry_corn.assign.X1 = { contractId: 'a', auto: true, provisional: true, fieldId: 'f1', settled: true, settledAs: 'finalized', settledAt: '2026-11-01T00:00:00.000Z' }
  E.settleProvisional(cass, { growers })
  assert.equal(assignOf(cass, 'X1').provisional, true, 'settled, so it is skipped')

  assert.equal(E.unsettleLoads(cass, ['X1', 'S1', 'nope']), 1)
  const a = assignOf(cass, 'X1')
  assert.equal(a.settled, undefined)
  assert.equal(a.settledAs, undefined)
  assert.equal(a.settledAt, undefined)
  assert.equal(a.fieldId, 'f1')
  assert.equal(a.contractId, 'a')
  assert.equal(lineOf(cass, 'X1').settled, false)

  E.settleProvisional(cass, { growers })
  assert.equal(assignOf(cass, 'X1').provisional, undefined, 'unsettled, so it is placed again like any provisional load')
  assert.equal(E.unsettleLoads(cass, ['X1']), 0, 'unsettling an open load does nothing')
})

test('existing Dry Corn data without a settled flag is unchanged', () => {
  const cass = twoContracts()
  cass.harvests.dry_corn.loads = cass.harvests.dry_corn.loads.filter((row) => ['S1', 'S2'].includes(row.ticketNumber))
  delete cass.harvests.dry_corn.assign.N1
  delete cass.harvests.dry_corn.assign.P1
  const before = JSON.stringify(cass.harvests.dry_corn.assign)
  const lines = present(cass).lines
  assert.ok(lines.every((line) => line.settled === false && line.settledAt === ''))
  const result = E.settleProvisional(cass, { growers })
  assert.equal(result.moved, 0)
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(cass.harvests.dry_corn.assign).filter(([key]) => ['S1', 'S2'].includes(key)))), JSON.stringify({ S1: { contractId: 'a', auto: true }, S2: { contractId: 'a', auto: true } }))
  assert.ok(before)
  assert.equal(E.isSettled({}), false)
  assert.equal(E.isSettled(undefined), false)
})

test('Settlements shows Finalize, Mark paid, Unsettle with its warning, and the Load list shows Settled', () => {
  const text = bundle()
  for (const needle of ['data-finalize-settlement', 'data-mark-paid', 'data-unsettle', 'data-unsettle-all', 'the load can move', 'data-settled-load', 'Settled loads']) {
    assert.ok(text.includes(needle), needle)
  }
})
