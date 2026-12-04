'use strict'

/**
 * Dry Corn loads with no tons yet are placed provisionally on the priority
 * contract and placed again, in load date order, when tons are entered.
 * Settled loads, loads placed by hand or pinned, and loads with tons already
 * placed by the split rule never move.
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

test('a load with no tons yet is placed provisionally on the priority contract', () => {
  const cass = book(CONTRACTS())
  const first = save(cass, 'P1', 0)
  assert.equal(first.ok, true)
  assert.match(first.saved, /No tons yet, so this load is placed provisionally on a\./)
  assert.match(first.saved, /placed again by contract date when tons are entered/)
  save(cass, 'P2', 0)
  save(cass, 'P3', 0)
  for (const ticket of ['P1', 'P2', 'P3']) {
    assert.deepEqual({ ...assignOf(cass, ticket), fieldId: undefined, truckingCompanyId: undefined }, { contractId: 'a', auto: true, provisional: true, fieldId: undefined, truckingCompanyId: undefined })
    const line = lineOf(cass, ticket)
    assert.equal(line.contractId, 'a')
    assert.equal(line.contractProvisional, true)
    assert.equal(line.contractAuto, true)
  }
  assert.equal(filledOf(cass).get('a') || 0, 0, 'no tons means no bushels counted yet')
})

test('a grower with a single contract is not given a provisional placement', () => {
  const cass = book([contract('only', { growerId: 'g2', contractedBushels: 100 })])
  const result = save(cass, 'P1', 0, { growerId: 'g2' })
  assert.equal(result.ok, true)
  assert.equal(result.saved, undefined)
  assert.deepEqual(assignOf(cass, 'P1').provisional, undefined)
  assert.equal(assignOf(cass, 'P1').contractId, 'only')
})

test('tons entered fill the priority contract first and the load that crosses its amount rolls over', () => {
  const cass = book(CONTRACTS())
  save(cass, 'P1', 0)
  save(cass, 'P2', 0)
  save(cass, 'P3', 0)

  let result = enterTons(cass, 'P2', 20)
  assert.equal(result.moved, 0)
  assert.equal(assignOf(cass, 'P2').contractId, 'a')
  assert.equal(assignOf(cass, 'P2').provisional, undefined, 'a load with tons is no longer provisional')
  assert.equal(assignOf(cass, 'P2').auto, true)
  near(filledOf(cass).get('a'), 20 * BU, 1e-6)
  assert.equal(assignOf(cass, 'P1').provisional, true)
  assert.equal(assignOf(cass, 'P1').contractId, 'a')

  result = enterTons(cass, 'P1', 10)
  const p1 = assignOf(cass, 'P1')
  assert.equal(p1.contractId, 'a')
  assert.deepEqual(p1.split.map((part) => part.contractId), ['a', 'b'])
  assert.equal(p1.provisional, undefined)
  const filled = filledOf(cass)
  near(filled.get('a'), 1000, 1e-6)
  near(filled.get('b'), 30 * BU - 1000, 1e-6)
  assert.equal(result.split, 1)

  assert.equal(assignOf(cass, 'P3').contractId, 'b', 'a load still without tons follows the open contract')
  assert.equal(assignOf(cass, 'P3').provisional, true)
  assert.equal(result.moved, 1)
  assert.match(result.note, /1 load placed by contract date moved to another contract\./)

  enterTons(cass, 'P3', 5)
  assert.equal(assignOf(cass, 'P3').contractId, 'b')
  assert.equal(assignOf(cass, 'P3').split, undefined)
  assert.equal(assignOf(cass, 'P3').provisional, undefined)
  near(filledOf(cass).get('a'), 1000, 1e-6)
})

test('entering tons can move many provisional loads at once', () => {
  const cass = book(CONTRACTS())
  for (const ticket of ['P1', 'P2', 'P3', 'P4']) save(cass, ticket, 0)
  const result = save(cass, 'F1', 30)
  assert.equal(result.ok, true)
  assert.match(result.saved, /Split by contract amount: 1000 bu to a \(now at its amount\)/)
  assert.match(result.saved, /4 loads placed by contract date moved to another contract\./)
  for (const ticket of ['P1', 'P2', 'P3', 'P4']) {
    assert.equal(assignOf(cass, ticket).contractId, 'b')
    assert.equal(assignOf(cass, ticket).provisional, true)
  }
  assert.equal(assignOf(cass, 'F1').contractId, 'a')
  assert.equal(assignOf(cass, 'F1').split.length, 2)
})

test('provisional loads are placed again in load date order, not ticket order', () => {
  const cass = book(
    CONTRACTS(),
    [load('X1', 20, { arrivedAt: '2026-10-06T10:00:00.000Z' }), load('X2', 20, { arrivedAt: '2026-10-05T10:00:00.000Z' })],
    { X1: { contractId: 'a', auto: true, provisional: true }, X2: { contractId: 'a', auto: true, provisional: true } },
  )
  const result = E.settleProvisional(cass, { growers })
  assert.equal(assignOf(cass, 'X2').contractId, 'a')
  assert.equal(assignOf(cass, 'X2').split, undefined, 'the earlier load keeps the priority contract whole')
  assert.deepEqual(assignOf(cass, 'X1').split.map((part) => part.contractId), ['a', 'b'])
  near(filledOf(cass).get('a'), 1000, 1e-6)
  assert.equal(result.split, 1)
})

test('settling again changes nothing', () => {
  const cass = book(CONTRACTS())
  save(cass, 'P1', 0)
  save(cass, 'P2', 0)
  enterTons(cass, 'P1', 30)
  const before = JSON.stringify(cass.harvests.dry_corn.assign)
  const again = E.settleProvisional(cass, { growers })
  assert.equal(again.placed, 0)
  assert.equal(again.moved, 0)
  assert.equal(JSON.stringify(cass.harvests.dry_corn.assign), before)
})

test('settled, manual, pinned and already-split loads never move', () => {
  const split = [{ contractId: 'a', share: 0.4 }, { contractId: 'b', share: 0.6 }]
  const loads = [
    load('M1', 5, { arrivedAt: '2026-10-01T10:00:00.000Z' }),
    load('M2', 0, { arrivedAt: '2026-10-01T11:00:00.000Z' }),
    load('S1', 0, { arrivedAt: '2026-10-01T12:00:00.000Z' }),
    load('S2', 12, { arrivedAt: '2026-10-01T13:00:00.000Z' }),
    load('F1', 10, { arrivedAt: '2026-10-02T10:00:00.000Z' }),
    load('P1', 0, { arrivedAt: '2026-10-03T10:00:00.000Z' }),
  ]
  const assign = {
    M1: { contractId: 'b' },
    M2: { contractId: 'b' },
    S1: { contractId: 'a', auto: true, provisional: true, settled: true },
    S2: { contractId: 'a', auto: true, provisional: true, settledAt: '2026-11-01' },
    F1: { contractId: 'a', auto: true, split },
    P1: { contractId: 'a', auto: true, provisional: true },
  }
  const cass = book(CONTRACTS(), loads, assign)
  const frozen = JSON.parse(JSON.stringify(assign))
  delete frozen.P1

  const result = enterTons(cass, 'P1', 30)
  for (const ticket of Object.keys(frozen)) assert.deepEqual(assignOf(cass, ticket), frozen[ticket], `${ticket} did not move`)
  const p1 = assignOf(cass, 'P1')
  assert.equal(p1.provisional, undefined)
  assert.equal(p1.contractId === 'a' || p1.contractId === 'b', true)
  assert.equal(result.placed, 1)

  const mine = present(cass)
  const out = Alloc.filledByContract(mine.lines)
  // A holds S2's 12 tons and 40% of F1; P1 takes whatever of A's 1000 bu is left.
  near(out.get('a'), 1000, 1e-6)
  assert.equal(E.isSettled(frozen.S1), true)
})

test('a load set by hand in the Load list stays where it was put, even when it has no tons', () => {
  const cass = book(CONTRACTS())
  save(cass, 'P1', 0)
  save(cass, 'P2', 0)
  // Load list contract box: setAssign drops split, auto and provisional and pins the choice.
  const next = { ...assignOf(cass, 'P2') }
  delete next.split
  delete next.auto
  delete next.provisional
  next.contractId = 'b'
  cass.harvests.dry_corn.assign.P2 = next
  save(cass, 'F1', 30)
  assert.equal(assignOf(cass, 'P2').contractId, 'b')
  assert.equal(assignOf(cass, 'P2').provisional, undefined)
  assert.equal(assignOf(cass, 'P2').auto, undefined)
  enterTons(cass, 'P1', 3)
  assert.deepEqual({ contractId: assignOf(cass, 'P2').contractId }, { contractId: 'b' })
  assert.equal(lineOf(cass, 'P2').contractPinned, true)
  assert.equal(lineOf(cass, 'P2').contractProvisional, false)
})

test('loads that already have tons and were placed by the split rule do not move when another load gets tons', () => {
  const cass = book(CONTRACTS())
  save(cass, 'F1', 20)
  save(cass, 'F2', 10)
  save(cass, 'F3', 10)
  const snapshot = JSON.stringify(['F1', 'F2', 'F3'].map((ticket) => assignOf(cass, ticket)))
  save(cass, 'P1', 0)
  enterTons(cass, 'P1', 4)
  assert.equal(JSON.stringify(['F1', 'F2', 'F3'].map((ticket) => assignOf(cass, ticket))), snapshot)
  assert.equal(assignOf(cass, 'P1').contractId, 'b', 'A is full, so the new tons roll to B')
})

test('a contract amount that is changed later does not move a load that already has tons', () => {
  const cass = book(CONTRACTS())
  save(cass, 'F1', 20)
  save(cass, 'P1', 0)
  cass.contracts[0].contractedBushels = 100
  const before = JSON.stringify(assignOf(cass, 'F1'))
  enterTons(cass, 'P1', 2)
  assert.equal(JSON.stringify(assignOf(cass, 'F1')), before)
  assert.equal(assignOf(cass, 'P1').contractId, 'b')
})

test('the Place waiting loads button also places loads with no tons provisionally, and leaves fixed loads alone', () => {
  const loads = [load('W1', 0, { arrivedAt: '2026-10-01T10:00:00.000Z' }), load('W2', 20, { arrivedAt: '2026-10-02T10:00:00.000Z' }), load('H1', 20, { arrivedAt: '2026-10-03T10:00:00.000Z' })]
  const cass = book(CONTRACTS(), loads, { H1: { contractId: 'b' } })
  const result = E.placeByPriority(cass, { growers })
  assert.equal(result.placed, 2)
  assert.equal(assignOf(cass, 'W2').contractId, 'a')
  assert.equal(assignOf(cass, 'W2').provisional, undefined)
  assert.equal(assignOf(cass, 'W1').provisional, true)
  assert.deepEqual(assignOf(cass, 'H1'), { contractId: 'b' })
})

test('a warning when every contract is full: new loads, provisional loads and the Load list banner', () => {
  const empty = book(CONTRACTS())
  assert.deepEqual(E.fullGrowers(empty, growers), [])
  const full = book(
    [contract('a', { contractDate: '2026-01-01', contractedBushels: 500 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 500 })],
    [load('F1', 500 / BU, { arrivedAt: '2026-10-01T10:00:00.000Z' }), load('F2', 500 / BU, { arrivedAt: '2026-10-01T11:00:00.000Z' })],
    { F1: { contractId: 'a' }, F2: { contractId: 'b' } },
  )
  const over = save(book(full.contracts, full.harvests.dry_corn.loads, JSON.parse(JSON.stringify(full.harvests.dry_corn.assign))), 'N2', 1)
  assert.match(over.saved, /Every contract is at its amount; this load went on b, past its amount\./)
  const warnings = E.fullGrowers(full, growers)
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].growerId, 'g1')
  assert.match(warnings[0].message, /Every Dry Corn contract for Test Farm is at its amount\. New loads go on b, past its amount\./)

  const provisional = save(full, 'P1', 0)
  assert.match(provisional.saved, /Every contract is at its amount, so this load is held provisionally on b, past its amount, until tons are entered\./)
  assert.equal(assignOf(full, 'P1').contractId, 'b')
  assert.equal(assignOf(full, 'P1').provisional, true)

  const again = save(full, 'P2', 0)
  assert.match(again.saved, /Every contract is at its amount: loads with no tons yet stay provisionally on b, past its amount\./)

  const noted = enterTons(full, 'P1', 3)
  assert.equal(noted.overfilled >= 1, true)
  assert.equal(assignOf(full, 'P1').contractId, 'b')
  assert.equal(assignOf(full, 'P1').provisional, undefined)
})

test('a grower whose contract has no amount is never reported as full', () => {
  const cass = book([contract('a', { contractDate: '2026-01-01', contractedBushels: 100 }), contract('b', { contractDate: '2026-02-01' })], [load('F1', 10)], { F1: { contractId: 'a' } })
  assert.deepEqual(E.fullGrowers(cass, growers), [])
  save(cass, 'P1', 0)
  assert.equal(assignOf(cass, 'P1').contractId, 'b')
  assert.equal(assignOf(cass, 'P1').provisional, true)
})

test('existing Dry Corn data with no provisional marks is left alone', () => {
  const loads = [load('E1', 12), load('E2', 12), load('E3', 12)]
  const assign = { E1: { contractId: 'a', auto: true }, E2: { contractId: 'a', auto: true, split: [{ contractId: 'a', share: 0.5 }, { contractId: 'b', share: 0.5 }] }, E3: { contractId: 'b' } }
  const cass = book(CONTRACTS(), loads, JSON.parse(JSON.stringify(assign)))
  const result = E.settleProvisional(cass, { growers })
  assert.equal(result.placed, 0)
  assert.deepEqual(cass.harvests.dry_corn.assign, assign)
})

test('the shipped bundle carries the provisional rule and its two notices', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')
  for (const text of ['settleProvisional', 'data-provisional-load', 'data-contracts-full', 'placed provisionally']) assert.ok(bundle.includes(text), text)
})
