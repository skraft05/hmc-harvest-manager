/**
 * node --test app-work/electron/cass.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const figuring = require('../src/harvest-day/figuring.cjs')
const { payTonsFor } = require('./silageSettlement.cjs')
const { wetTonValueFromDryHay } = require('./silageContract.cjs')
const demo = require('../src/harvest-day/demo-lines.json')

function program(overrides = {}) {
  const p = figuring.defaultSilageProgram()
  return { ...p, ...overrides }
}

function harvest(loads, extra = {}) {
  return { loads, samples: [], holds: {}, excluded: {}, assign: {}, ...extra }
}

const load = (ticket, customer, wetTons, dm, extra = {}) => ({
  ticketNumber: ticket,
  customer,
  arrivedAt: '2026-09-25T15:00:00.000Z',
  wetTons,
  dryMatterPct: dm,
  moisturePct: dm == null ? null : 100 - dm,
  ...extra,
})

test('dry hay pay tons are hay at 12% moisture, matching the contract Exhibit B', () => {
  const pay = figuring.payTonsFor(10, 36, 'alfalfa_silage')
  assert.ok(Math.abs(pay - 10 * (36 / 88)) < 1e-9)
  assert.ok(Math.abs(payTonsFor(10, 36, 'small_grains_silage') - pay) < 1e-9)
  // Exhibit B: $70 / ton hay at 36% DM is $28.63 a wet ton (it rounds $/lb first).
  assert.equal(wetTonValueFromDryHay(70, 36), 28.63)
  assert.ok(Math.abs((pay / 10) * 70 - 28.63) < 0.01)
  assert.equal(figuring.payTonsFor(25.7, 25.5, 'corn_silage'), 25.7 * (25.5 / 30))
})

test('trucking on adjusted ton + miles is the adjusted load price plus the mileage', () => {
  const fields = [{ id: 'f1', name: 'Hoogland 3T', acres: 40, year: '2026', milesManual: 12 }]
  const p = program({ trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 4, perMile: 3, flatPerLoad: 0, straightTonRate: 0 } })
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bernie Hoogland 3T', 30, 33)]),
    program: p,
    pricing: M.defaultPricing('corn_silage'),
    fields,
  })
  const line = out.lines[0]
  assert.ok(Math.abs(line.payTons - 33) < 1e-9)
  assert.equal(line.miles, 12)
  assert.equal(line.pgcil.trucking, Math.round((33 * 4 + 12 * 3) * 100) / 100)
})

test('grower pay uses the contract price and the contract decides the commodity', () => {
  const growers = [{ id: 'g1', name: 'Bernie Hoogland' }]
  const contracts = [
    { id: 'c-corn', growerId: 'g1', commodity: 'corn_silage', pricePerPayTon: 50, scaleNames: 'Hoogland 3T', active: true },
    { id: 'c-alf', growerId: 'g1', commodity: 'alfalfa_silage', pricePerPayTon: 200, scaleNames: 'Hoogland 3T', active: true },
    { id: 'c-corn2', growerId: 'g1', commodity: 'corn_silage', pricePerPayTon: 44, scaleNames: 'Hoogland Q', active: true },
  ]
  const pricing = { ...M.defaultPricing('corn_silage'), growerPerPayTon: 40 }
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bernie Hoogland 3T', 30, 30), load('2', 'Bernie Hoogland Q', 30, 30), load('3', 'Somebody Else', 30, 30)]),
    program: program(),
    pricing,
    contracts,
    growers,
  })
  assert.equal(out.lines[0].contractId, 'c-corn')
  assert.equal(out.lines[0].growerAmount, 1500)
  assert.equal(out.lines[1].contractId, 'c-corn2')
  assert.equal(out.lines[1].growerAmount, 1320)
  assert.equal(out.lines[2].contractId, '')
  assert.equal(out.lines[2].growerAmount, 1200)
})

test('a scale customer keeps the grower when the field is added to the name', () => {
  const growers = [
    { id: 'bath', name: 'Keith Bath' },
    { id: 'bernie', name: 'Bernie Hoogland' },
    { id: 'gerritt', name: 'Gerritt Hoogland' },
    { id: 'meeks', name: 'Nick Meeks' },
  ]
  const contracts = [
    { id: 'bath-corn', growerId: 'bath', commodity: 'corn_silage', pricePerPayTon: 37, active: true, harvestYear: '2026' },
    { id: 'bernie-corn', growerId: 'bernie', commodity: 'corn_silage', pricePerPayTon: 50, active: true, harvestYear: '2026' },
    { id: 'gerritt-corn', growerId: 'gerritt', commodity: 'corn_silage', pricePerPayTon: 48, active: true, harvestYear: '2026' },
    { id: 'meeks-a', growerId: 'meeks', commodity: 'corn_silage', pricePerPayTon: 40, scaleNames: 'Schluntz', active: true, harvestYear: '2026' },
    { id: 'meeks-b', growerId: 'meeks', commodity: 'corn_silage', pricePerPayTon: 41, scaleNames: 'Surfine', active: true, harvestYear: '2026' },
  ]
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([
      load('1', 'Bath Home Sprinkler', 20, 30),
      load('2', 'Bernie Hoogland 3T', 20, 30),
      load('3', 'gerritt hoogland q farm', 20, 30),
      load('4', 'Nick Meeks Schluntz', 20, 30),
      load('5', 'Nick Meeks Eben Ezer', 20, 30),
    ]),
    program: program(),
    pricing: M.defaultPricing('corn_silage'),
    contracts,
    growers,
  })
  assert.equal(out.lines[0].growerId, 'bath')
  assert.equal(out.lines[0].contractId, 'bath-corn')
  assert.equal(out.lines[0].contractPinned, false)
  assert.equal(out.lines[1].growerId, 'bernie')
  assert.equal(out.lines[1].contractId, 'bernie-corn')
  assert.equal(out.lines[2].growerId, 'gerritt')
  assert.equal(out.lines[2].contractId, 'gerritt-corn')
  assert.equal(out.lines[3].contractId, 'meeks-a')
  assert.equal(out.lines[4].growerId, 'meeks')
  assert.equal(out.lines[4].contractId, '')

  const pinned = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bath Home Sprinkler', 20, 30)], { assign: { 1: { contractId: 'none' } } }),
    program: program(),
    pricing: M.defaultPricing('corn_silage'),
    contracts,
    growers,
  })
  assert.equal(pinned.lines[0].contractId, '')
  assert.equal(pinned.lines[0].contractPinned, true)
  assert.equal(pinned.lines[0].growerId, 'bath')

  const proposals = M.proposeGrowers(
    ['Nick Meeks Schluntz', 'Nick Meeks Surfine', 'Bernie Hoogland 3T', 'Bath Home Sprinkler'],
    [],
    [{ name: 'Home Sprinkler' }],
  )
  assert.deepEqual(proposals.find((row) => row.name === 'Nick Meeks').customers, ['Nick Meeks Schluntz', 'Nick Meeks Surfine'])
  assert.equal(proposals.find((row) => row.customers.includes('Bernie Hoogland 3T')).name, 'Bernie Hoogland')
  assert.equal(proposals.find((row) => row.customers.includes('Bath Home Sprinkler')).name, 'Bath')
})

test('over-cap loads stay paid and hold only takes the grower off the check', () => {
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'A Farm', 20, 30), load('2', 'A Farm', 20, 31)], { holds: { 2: true } }),
    program: program({ chopping: { basis: 'adjusted_ton', rate: 10 } }),
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 50, maxMoisturePct: 68 },
  })
  const [first, second] = out.lines
  assert.equal(first.overCap, true)
  assert.equal(first.growerOnCheck, 1000)
  assert.equal(second.holdGrower, true)
  assert.equal(second.growerOnCheck, null)
  assert.ok(second.growerHeld > 0)
  assert.ok(second.pgcil.chopping > 0)
})

test('2026 corn silage uses the 80 mile deduct and the $0.50 information premium', () => {
  const fields = [{ id: 'f1', name: 'Far Field', acres: 10, year: '2026', milesManual: 100 }]
  const pricing = M.defaultPricing('corn_silage')
  assert.equal(pricing.includedMiles, 80)
  assert.equal(pricing.extraMileDeductPerTon, 0.15)
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Far Field', 20, 30)]),
    program: program(),
    pricing: { ...pricing, growerPerPayTon: 40 },
    fields,
    contracts: [{ id: 'c1', commodity: 'corn_silage', growerId: 'g1', active: true, pricePerPayTon: 40, infoPremiumAddon: true, scaleNames: 'Far Field', harvestYear: '2026' }],
    growers: [{ id: 'g1', name: 'Far Field' }],
  })
  const line = out.lines[0]
  assert.equal(line.mileageDeduct, Math.round(20 * 20 * 0.15 * 100) / 100)
  assert.equal(line.growerPrice, 40.5)
})

test('small grains deduct comes off the grower check past 80 miles', () => {
  const fields = [{ id: 'f1', name: 'Far Field', acres: 10, year: '2026', milesManual: 100 }]
  const pricing = { ...M.defaultPricing('small_grains_silage'), growerPerPayTon: 80 }
  const out = M.presentHarvest({
    commodity: 'small_grains_silage',
    harvest: harvest([load('1', 'Far Field', 20, 35.2)]),
    program: program(),
    pricing,
    fields,
  })
  const line = out.lines[0]
  assert.equal(line.mileageDeduct, Math.round(20 * 20 * 0.15 * 100) / 100)
  assert.equal(line.growerAmount, Math.round((line.payTons * 80 - 60) * 100) / 100)
})

test('settlements split by grower, chopper, and hauler', () => {
  const growers = [{ id: 'g1', name: 'A Farm' }, { id: 'g2', name: 'B Ranch' }]
  const truckUnits = [{ id: 'u1', companyId: 'tc1', truckNumber: '22' }]
  const fields = [
    { id: 'f1', name: 'A Farm', acres: 10, year: '2026', milesManual: 5, chopperId: 'ch1', truckingCompanyId: 'tc2' },
    { id: 'f2', name: 'B Ranch', acres: 10, year: '2026', milesManual: 8, chopperId: 'ch2', truckingCompanyId: 'tc2' },
  ]
  const p = program({
    chopping: { basis: 'adjusted_ton', rate: 10 },
    trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 2, perMile: 1, flatPerLoad: 0, straightTonRate: 0 },
    fuelSurcharge: { basis: 'percent_trucking', rate: 10 },
  })
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'A Farm', 30, 30, { truckNumber: '22' }), load('2', 'B Ranch', 30, 30), load('3', 'A Farm', 30, 30)], {
      assign: { 3: { chopperId: 'ch2' } },
    }),
    program: p,
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 50 },
    growers,
    fields,
    truckUnits,
  })
  assert.equal(out.lines[0].truckingCompanyId, 'tc1')
  assert.equal(out.lines[1].truckingCompanyId, 'tc2')
  const growerA = M.settlementFor('grower', 'g1', out.lines)
  assert.equal(growerA.totals.loads, 2)
  assert.equal(growerA.net, 3000)
  const ch2 = M.settlementFor('chopper', 'ch2', out.lines)
  assert.equal(ch2.totals.loads, 2)
  assert.equal(ch2.net, 600)
  const tc2 = M.settlementFor('trucking', 'tc2', out.lines)
  assert.equal(tc2.totals.loads, 2)
  assert.equal(tc2.net, Math.round(((60 + 8) * 1.1 + (60 + 5) * 1.1) * 100) / 100)
  assert.deepEqual(M.settlementParties('trucking', out.lines).sort(), ['tc1', 'tc2'])
})

test('a scale hauler name and a leading-zero truck number fill the hauler', () => {
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([
      load('1', 'A Farm', 30, 30, { truckNumber: '03', haulerName: 'High Plains' }),
      load('2', 'A Farm', 30, 30, { truckNumber: '3' }),
      load('3', 'A Farm', 30, 30, { truckNumber: '40', haulerName: 'Other Haul' }),
    ]),
    program: program(),
    pricing: M.defaultPricing('corn_silage'),
    truckingCompanies: [
      { id: 'hp', name: 'High Plains', active: true },
      { id: 'oh', name: 'Other Haul', active: true },
    ],
    truckUnits: [{ id: 'u', companyId: 'hp', truckNumber: '3', active: true }],
  })
  assert.equal(out.lines[0].truckingCompanyId, 'hp')
  assert.equal(out.lines[1].truckingCompanyId, 'hp')
  assert.equal(out.lines[2].truckingCompanyId, 'oh')
  assert.equal(M.truckKey('03'), M.truckKey('3'))
  const trucks = M.settlementParties('truck', out.lines)
  assert.deepEqual(trucks, ['3', '40'])
  const one = M.settlementFor('truck', '03', out.lines)
  assert.equal(one.totals.loads, 2)
  assert.equal(one.truckLabel, '03')
  const hauler = M.settlementFor('trucking', 'hp', out.lines)
  assert.equal(hauler.trucks.length, 1)
  assert.equal(hauler.trucks[0].key, '3')
  assert.equal(hauler.trucks[0].totals.loads, 2)
})

test('hauler settlement and load sheets section each truck', async () => {
  const mem = new Map()
  global.localStorage = {
    getItem: (key) => (mem.has(key) ? mem.get(key) : null),
    setItem: (key, value) => mem.set(key, value),
    removeItem: (key) => mem.delete(key),
  }
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([
      load('1', 'A Farm', 10, 30, { truckNumber: '22' }),
      load('2', 'B Ranch', 12, 30, { truckNumber: '40' }),
    ]),
    program: program({
      trucking: { mode: 'straight_ton', straightTonRate: 1, perMile: 0, flatPerLoad: 0, adjustedTonRate: 0 },
      fuelSurcharge: { basis: 'percent_trucking', rate: 0 },
    }),
    pricing: M.defaultPricing('corn_silage'),
    truckingCompanies: [{ id: 'tc', name: 'High Plains', active: true }],
    truckUnits: [
      { id: 'a', companyId: 'tc', truckNumber: '22', active: true },
      { id: 'b', companyId: 'tc', truckNumber: '40', active: true },
    ],
  })
  const hauler = M.settlementFor('trucking', 'tc', out.lines)
  const { settlementSheet, loadSheet } = await import('../src/cass/docs.js')
  const programNorm = require('../src/harvest-day/figuring.cjs').normalizeProgram(program())
  const sheet = settlementSheet({
    kind: 'trucking',
    commodity: 'corn_silage',
    settlement: hauler,
    party: { name: 'High Plains' },
    company: { legalName: 'Kraft' },
    program: programNorm,
    pricing: M.defaultPricing('corn_silage'),
  })
  const loadsHtml = loadSheet({
    kind: 'trucking',
    commodity: 'corn_silage',
    settlement: hauler,
    party: { name: 'High Plains' },
  })
  assert.match(sheet, /High Plains/)
  assert.match(sheet, />22</)
  assert.match(sheet, />40</)
  assert.ok(loadsHtml.indexOf('Truck 22') < loadsHtml.indexOf('Truck 40'))
  assert.match(loadsHtml, /All trucks/)
  const truckSheet = loadSheet({
    kind: 'truck',
    commodity: 'corn_silage',
    settlement: M.settlementFor('truck', '22', out.lines),
    party: { name: 'Truck 22' },
  })
  assert.match(truckSheet, /Truck 22/)
  assert.equal(truckSheet.includes('Truck 40'), false)
})

test('alfalfa swathing and merging and an other piece price the loads', () => {
  const fields = [{ id: 'f1', name: 'North', acres: 10, year: '2026', milesManual: 4 }]
  const out = M.presentHarvest({
    commodity: 'alfalfa_silage',
    harvest: harvest([load('1', 'North', 30, 40), load('2', 'North', 20, 40), load('3', 'North', 10, 40)]),
    program: program({
      chopping: { basis: 'acre', rate: 7 },
      swathing: { basis: 'acre', rate: 55 },
      merging: { basis: 'straight_ton', rate: 1 },
      extras: [
        { id: 'bag', name: 'Bagging', method: 'acre', rate: 3, perMile: 0 },
        { id: 'flat', name: 'Wait', method: 'flat_load', rate: 25, perMile: 0 },
      ],
      trucking: { mode: 'flat_load', flatPerLoad: 100, adjustedTonRate: 0, straightTonRate: 0, perMile: 0 },
      fuelSurcharge: { basis: 'none', rate: 0 },
    }),
    pricing: M.defaultPricing('alfalfa_silage'),
    fields,
  })
  const totals = M.summarize(out.lines)
  assert.equal(totals.chopping, 70)
  assert.equal(totals.swathing, 550)
  assert.equal(totals.merging, 60)
  assert.equal(totals.other, 105)
  assert.equal(out.lines[0].pgcil.merging, 30)
  assert.equal(out.lines[2].pgcil.merging, 10)
  assert.equal(
    totals.pgcil,
    Math.round(
      (totals.packing + totals.cover + totals.inoculant + totals.labour + totals.chopping + totals.swathing + totals.merging + totals.trucking + totals.fuelSurcharge + totals.other) * 100,
    ) / 100,
  )
  assert.equal(M.settlementFor('chopper', out.lines[0].chopperId, out.lines).net, 70 + 550 + 60)

  const corn = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('9', 'A Farm', 10, 30)]),
    program: program({ extras: [{ id: 'fee', name: 'Scale fee', method: 'flat_load', rate: 15, perMile: 0 }] }),
    pricing: M.defaultPricing('corn_silage'),
  })
  assert.equal(corn.lines[0].pgcil.other, 15)
  assert.equal(corn.lines[0].pgcil.swathing, 0)
  assert.equal(M.summarize(corn.lines).other, 15)
})

test('alfalfa cuttings keep their own price and acres', () => {
  const fields = [{ id: 'f1', name: 'North', acres: 40, year: '2026' }]
  const growers = [{ id: 'g1', name: 'North' }]
  const contract = {
    id: 'c1',
    growerId: 'g1',
    commodity: 'alfalfa_silage',
    pricePerPayTon: 100,
    scaleNames: 'North',
    active: true,
    cuttings: {
      first: { on: true, acres: 40, price: 180 },
      second: { on: true, acres: 25, price: '' },
      third: { on: true, acres: 8, price: 0 },
      fourth: { on: false, acres: 12, price: 175 },
    },
    fields: [{ name: 'North', acres: 40, acresByCutting: { first: 15 } }],
  }
  const pricing = {
    ...M.defaultPricing('alfalfa_silage'),
    growerPerPayTon: 90,
    cuttings: { first: 200, second: 150, third: 160, fourth: 0 },
  }
  const out = M.presentHarvest({
    commodity: 'alfalfa_silage',
    harvest: harvest(
      [load('1', 'North', 10, 40), load('2', 'North', 10, 40), load('3', 'North', 10, 40), load('4', 'North', 10, 40)],
      { assign: { 1: { contractId: 'c1', cutting: 'first' }, 2: { contractId: 'c1', cutting: 'second' }, 3: { contractId: 'c1', cutting: 'third' }, 4: { contractId: 'c1' } } },
    ),
    program: program({ chopping: { basis: 'adjusted_ton', rate: 0 }, swathing: { basis: 'acre', rate: 10 } }),
    pricing,
    contracts: [contract],
    growers,
    fields,
  })
  assert.equal(out.lines[0].cutting, 'first')
  assert.equal(out.lines[0].growerPrice, 180)
  assert.equal(out.lines[1].cutting, 'second')
  assert.equal(out.lines[1].growerPrice, 150)
  assert.equal(out.lines[2].cutting, 'third')
  assert.equal(out.lines[2].growerPrice, 160)
  assert.equal(out.lines[3].cutting, '')
  assert.equal(out.lines[3].growerPrice, 100)
  const swath = (ticket) => out.lines.find((line) => line.ticketNumber === ticket).pgcil.swathing
  assert.equal(swath('1'), 150)
  assert.equal(swath('2'), 250)
  assert.equal(swath('3'), 80)
  assert.equal(swath('4'), 400)

  const only = M.presentHarvest({
    commodity: 'alfalfa_silage',
    harvest: harvest([load('9', 'North', 10, 40)], { assign: { 9: { contractId: 'c1' } } }),
    program: program(),
    pricing,
    contracts: [{ ...contract, cuttings: { first: true, second: false, third: { on: false }, fourth: { on: false } }, pricePerPayTon: 110, fields: [] }],
    growers,
    fields,
  })
  assert.equal(only.lines[0].cutting, 'first')
  assert.equal(only.lines[0].growerPrice, 200)
})

test('a delivery location sets the miles, and a grower field is remembered by name', () => {
  const fields = [{ id: 'f1', name: 'North', acres: 40, year: '2026', lat: 40.1, lng: -103.5, pileScaleId: 'scale1', routeMiles: 12, growerId: 'g1' }]
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'North', 20, 30)], { assign: { 1: { destinationId: 'pit1', destinationMiles: 18.5 } } }),
    program: program({ trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 0, perMile: 2, flatPerLoad: 0, straightTonRate: 0 } }),
    pricing: M.defaultPricing('corn_silage'),
    fields,
    pileScales: [{ id: 'pit1', name: 'Home pit', kind: 'pit', lat: 40.2, lng: -103.2 }],
  })
  assert.equal(out.lines[0].miles, 18.5)
  assert.equal(out.lines[0].destinationId, 'pit1')
  assert.equal(out.lines[0].destinationName, 'Home pit')
  assert.equal(out.lines[0].mileSource, 'destination')
  assert.equal(out.lines[0].pgcil.trucking, Math.round(18.5 * 2 * 100) / 100)

  const inherited = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('2', 'North', 20, 30)]),
    program: program(),
    pricing: M.defaultPricing('corn_silage'),
    fields,
    pileScales: [{ id: 'scale1', name: 'Main scale', kind: 'scale' }],
  })
  assert.equal(inherited.lines[0].fieldId, 'f1')
  assert.equal(inherited.lines[0].destinationId, 'scale1')
  assert.equal(inherited.lines[0].destinationName, 'Main scale')
  assert.equal(inherited.lines[0].miles, 12)

  const book = M.rememberFields(
    [],
    'g1',
    [{ name: 'North', location: 'CR 23', crossroads: 'Lindell', latitude: 40.1, longitude: -103.4, acres: 40, landownerName: 'Bath', landownerPhone: '9705550100', landownerAddress: '16134 County Road 23' }],
    '2026',
    () => 'field-1',
  )
  assert.equal(book.length, 1)
  assert.equal(book[0].landownerName, 'Bath')
  assert.equal(book[0].lat, 40.1)
  assert.equal(book[0].address, 'CR 23')
  const again = M.rememberFields(book, 'g1', [{ name: 'North', acres: 42, latitude: 40.2, longitude: -103.5, landownerName: 'Bath' }], '2027', () => 'field-2')
  assert.equal(again.length, 1)
  assert.equal(again[0].id, 'field-1')
  assert.equal(again[0].acres, 42)
  assert.equal(again[0].year, '2027')
  assert.equal(again[0].address, 'CR 23')
  assert.equal(again[0].crossroads, 'Lindell')
  assert.equal(again[0].landownerPhone, '9705550100')
  const recalled = M.contractFieldsFromBook(again, 'g1', (field) => `${field.id}-c`)
  assert.equal(recalled[0].name, 'North')
  assert.equal(recalled[0].landownerName, 'Bath')
  assert.equal(recalled[0].latitude, 40.2)
  assert.equal(recalled[0].location, 'CR 23')
  assert.equal(M.contractFieldsFromBook(again, 'someone-else').length, 0)
  assert.equal(M.rememberFields(book, 'g1', [{ name: 'Field 1' }], '2027').length, 1)
})

test('bills of lading use scale weights and invoices total the picked loads', () => {
  const sale = {
    pricePerTon: 60,
    tons: 100,
    freightMode: 'per_ton',
    freightRate: 5,
    loads: [
      { id: 'a', grossLb: 80000, tareLb: 30000 },
      { id: 'b', tons: 24.5 },
      { id: 'c', netLb: 51000 },
    ],
    invoices: [],
  }
  assert.equal(M.loadTons(sale.loads[0]), 25)
  assert.equal(M.loadTons(sale.loads[1]), 24.5)
  assert.equal(M.loadTons(sale.loads[2]), 25.5)
  const totals = M.saleTotals(sale)
  assert.equal(totals.delivered.tons, 75)
  assert.equal(totals.delivered.total, 75 * 65)
  assert.equal(totals.remainingTons, 25)
  const inv = M.invoiceFor(sale, ['a', 'c'])
  assert.equal(inv.tons, 50.5)
  assert.equal(inv.amount, 50.5 * 65)
  sale.invoices.push({ loadIds: inv.loadIds, amount: inv.amount })
  assert.deepEqual(M.saleTotals(sale).unbilledLoads.map((l) => l.id), ['b'])
  assert.equal(M.quoteEstimate({ tons: 100, pricePerTon: 60, freightMode: 'per_mile', freightRate: 3, miles: 20, estimatedLoads: 4 }).total, 6000 + 240)
})

test('a commodity statement keeps shrink, interest, and the dry-matter pound', () => {
  const line = (ticket, day, grower, truck) => ({
    ticketNumber: ticket,
    customer: grower,
    growerId: grower,
    truckNumber: truck,
    arrivedAt: day,
    matched: true,
    wetTons: 10,
    payTons: 10,
    moisturePct: 70,
    growerOnCheck: 400,
    growerHeld: 0,
    pgcil: {
      chopping: 100,
      swathing: 0,
      merging: 0,
      other: 20,
      trucking: 50,
      fuelSurcharge: 5,
      packing: 30,
      cover: 10,
      inoculant: 5,
      labour: 15,
      total: 235,
    },
  })
  const statement = M.commodityStatement(
    [line('1', '2026-09-01T12:00:00.000Z', 'Bath', '3'), line('2', '2026-09-11T12:00:00.000Z', 'Meeks', '7')],
    { shrinkPercent: 10, annualInterestPercent: 8, dayCountBasis: 365, asOf: '2026-10-01' },
  )
  assert.equal(statement.loads, 2)
  assert.equal(statement.days, 2)
  assert.equal(statement.growers, 2)
  assert.equal(statement.trucks, 2)
  assert.equal(statement.wetTons, 20)
  assert.equal(statement.payTons, 20)
  assert.equal(statement.avgMoisturePct, 70)
  assert.equal(statement.dmPounds, 12000)
  assert.equal(statement.grower.total, 800)
  assert.equal(statement.chopping.total, 200)
  assert.equal(statement.trucking.total, 110)
  assert.equal(statement.pgcil.total, 120)
  assert.equal(statement.other.total, 40)
  const shrink = M.money((1270 * 10) / 90)
  const interest = M.money((1270 + shrink) * 0.08 * (30 / 365))
  assert.equal(statement.shrink.total, shrink)
  assert.equal(statement.interest.total, interest)
  assert.equal(statement.interestDays, 30)
  assert.equal(statement.allIn.total, M.money(1270 + shrink + interest))
  assert.equal(statement.allIn.perPayTon, statement.allIn.total / 20)
  assert.equal(statement.allIn.perDmPound, statement.allIn.total / 12000)
  const docs = require('../src/cass/docs.js')
  const html = docs.commodityStatementSheet({ commodity: 'corn_silage', statement, company: { legalName: 'Kraft Family Dairies' } })
  assert.match(html, /Corn Silage Commodity Statement/)
  assert.match(html, /Shrink \$/)
  assert.match(html, /Interest \$/)
  assert.match(html, /\$ \/ DM pound/)
  assert.match(docs.statementFile('Commodity statement', html), /<!DOCTYPE html>/)
})

test('high moisture corn joins each commodity statement and the one-sheet total', () => {
  const settings = {
    feedShrinkPercent: 10,
    pgcil: { packingPerTon: 6, grindingPerTon: 5, coveringPerTon: 4, inoculantPerTon: 5.94, labourPerTon: 5, electricityPerTon: 0 },
    interest: { annualRatePercent: 8.5, dayCountBasis: 365, pgcilStartMode: 'first_load', carryThroughDate: '' },
    fees: { padDockPerLoad: 25, pullOutPerLoad: 0 },
  }
  const contract = {
    id: 'corn-a',
    growerId: 'bath',
    tranches: [{ id: 't1', option: 'opt1', cmePrice: 4, basis: 0.2, percentOfTons: 1, payoutDueDate: '2026-12-10' }],
  }
  const other = {
    id: 'corn-b',
    growerId: 'bath',
    tranches: [{ id: 't2', option: 'opt1', cmePrice: 9, basis: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }],
  }
  const load = {
    id: 'load-1',
    growerId: 'bath',
    contractId: 'corn-a',
    date: '2026-09-01',
    deliveredTons: 20,
    testedMoisture: 28,
    testedBushelWeight: 56,
    padDockApplied: true,
    truckNumber: '12',
  }
  const statement = M.hmcCommodityStatement({
    loads: [load],
    contracts: [contract, other],
    settings,
    asOf: '2026-10-01',
  })
  assert.equal(statement.loads, 1)
  assert.equal(statement.days, 1)
  assert.equal(statement.growers, 1)
  assert.equal(statement.trucks, 1)
  assert.equal(statement.wetTons, 20)
  assert.equal(statement.payTons, 17.5)
  assert.equal(statement.avgMoisturePct, 28)
  assert.equal(statement.dmPounds, 28800)
  assert.equal(statement.chopping.total, 0)
  assert.equal(statement.trucking.total, 0)
  assert.equal(statement.other.total, 0)
  assert.equal(statement.pgcil.total, 453.95)
  assert.equal(statement.grower.total, 2624.68)
  assert.equal(statement.shrink.total, 615.79)
  assert.equal(statement.interest.total, 3.17)
  assert.equal(statement.allIn.total, M.money(2624.68 + 453.95 + 615.79 + 3.17))
  const loose = M.hmcCommodityStatement({
    loads: [{ ...load, contractId: '' }],
    contracts: [other, contract],
    settings,
    asOf: '2026-10-01',
  })
  assert.equal(loose.loads, 1)
  assert.equal(loose.wetTons, 20, 'tons still count')
  assert.equal(loose.grower.total, 0, 'a load with no picked contract is unpriced')
  const gone = M.hmcCommodityStatement({ loads: [{ ...load, contractId: 'deleted' }], contracts: [other, contract], settings, asOf: '2026-10-01' })
  assert.equal(gone.grower.total, 0)
  const silage = M.commodityStatement(
    [
      {
        ticketNumber: '9',
        customer: 'Bath',
        growerId: 'bath',
        truckNumber: '12',
        arrivedAt: '2026-09-01T12:00:00.000Z',
        matched: true,
        wetTons: 10,
        payTons: 10,
        moisturePct: 70,
        growerOnCheck: 100,
        growerHeld: 0,
        pgcil: { chopping: 10, swathing: 0, merging: 0, other: 0, trucking: 5, fuelSurcharge: 0, packing: 4, cover: 0, inoculant: 0, labour: 0, total: 19 },
      },
    ],
    { shrinkPercent: 0, annualInterestPercent: 0, asOf: '2026-10-01' },
  )
  const total = M.combineCommodityStatements([statement, silage])
  assert.equal(total.loads, 2)
  assert.equal(total.growers, 1)
  assert.equal(total.trucks, 1)
  assert.equal(total.days, 1)
  assert.equal(total.wetTons, 30)
  assert.equal(total.grower.total, M.money(statement.grower.total + silage.grower.total))
  assert.equal(total.allIn.total, M.money(statement.allIn.total + silage.allIn.total))
  assert.equal(total.allIn.perPayTon, total.allIn.total / total.payTons)
  const docs = require('../src/cass/docs.js')
  const html = docs.commodityStatementBoard({
    company: { legalName: 'Kraft Family Dairies' },
    rows: [
      { commodity: 'corn_silage', statement: silage },
      { commodity: 'hmc', statement },
    ],
  })
  assert.match(html, /All Commodities Statement/)
  assert.match(html, /High Moisture Corn/)
  assert.match(html, /Corn Silage/)
  assert.match(html, />Total</)
  const hmcSheet = docs.commodityStatementSheet({ commodity: 'hmc', statement, company: { legalName: 'Kraft Family Dairies' } })
  assert.match(hmcSheet, /High Moisture Corn Commodity Statement/)
})

test('the Badger corn silage download prices every matched load', () => {
  const loads = demo.lines.map((l) => ({ ...l }))
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest(loads),
    program: program(),
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 45 },
  })
  const matched = out.lines.filter((l) => l.matched)
  assert.equal(out.lines.length, demo.lines.length)
  assert.ok(matched.length > 400)
  for (const line of matched) {
    assert.ok(Math.abs(line.payTons - line.wetTons * (line.dryMatterPct / 30)) < 1e-9)
    assert.equal(line.growerAmount, Math.round(line.payTons * 45 * 100) / 100)
  }
  const t = M.summarize(out.lines)
  assert.ok(Math.abs(t.growerOnCheck - matched.reduce((s, l) => s + l.growerAmount, 0)) < 0.01)
})

test('scale names without a finished profile are flagged and known fields are kept', () => {
  const loads = [
    { customer: 'Bath Home Sprinkler', truckNumber: '57', haulerName: 'Badger Trucking', driverName: 'Sam Jones' },
    { customer: 'Nutrien', truckNumber: '03', haulerName: 'Badger Trucking' },
    { customer: 'Keith Bath', truckNumber: '12' },
  ]
  const gaps = M.profileGaps({
    loads,
    growers: [],
    fields: [{ name: 'Home Sprinkler' }],
    truckingCompanies: [],
    truckUnits: [],
    drivers: [],
  })
  assert.equal(gaps.growers.find((row) => row.customers.includes('Bath Home Sprinkler')).name, 'Bath')
  assert.ok(gaps.growers.some((row) => row.name === 'Nutrien'))
  const matchedGrower = M.profileGaps({
    loads,
    growers: [{ id: 'bath', name: 'Keith Bath', active: true }],
    fields: [{ name: 'Home Sprinkler' }],
    dismissed: ['grower:nutrien'],
  })
  assert.equal(matchedGrower.growers.find((row) => row.customers.includes('Bath Home Sprinkler')), undefined)
  assert.equal(matchedGrower.growers.find((row) => row.name === 'Nutrien'), undefined)
  assert.equal(gaps.haulers.length, 1)
  assert.equal(gaps.haulers[0].name, 'Badger Trucking')
  assert.deepEqual(gaps.haulers[0].trucks.sort(), ['03', '57'])
  assert.deepEqual(gaps.haulers[0].drivers, ['Sam Jones'])
  assert.equal(gaps.trucks.map((row) => row.truckNumber).sort().join(','), '03,12,57')
  assert.equal(gaps.drivers[0].name, 'Sam Jones')
  assert.equal(gaps.drivers[0].phone, undefined)
  assert.match(gaps.haulers[0].message, /does not have a hauler company profile built/)

  const started = M.profileGaps({
    loads,
    growers: [{ id: 'bath', name: 'Keith Bath', active: true }, { id: 'nutrien', name: 'Nutrien', active: true }],
    fields: [{ name: 'Home Sprinkler' }],
    truckingCompanies: [{ id: 'badger', name: 'Badger Trucking', phone: '', address: '', contactName: '', cityStateZip: '', active: true }],
    truckUnits: [{ id: 't3', companyId: 'badger', truckNumber: '3', active: true }],
    drivers: [{ id: 'sam', name: 'Sam Jones', phone: '', companyId: '', active: true }],
    dismissed: ['grower:bath'],
  })
  assert.equal(started.growers.find((row) => row.name === 'Nutrien'), undefined)
  assert.equal(started.growers.find((row) => row.name === 'Bath'), undefined)
  assert.equal(started.haulers[0].companyId, 'badger')
  assert.equal(started.haulers[0].started, true)
  assert.equal(started.trucks.map((row) => row.truckNumber).sort().join(','), '12,57')
  assert.equal(started.drivers[0].driverId, 'sam')

  const ready = M.profileGaps({
    loads: [{ customer: 'Keith Bath', truckNumber: '57', haulerName: 'Badger Trucking', driverName: 'Sam Jones' }],
    growers: [{ id: 'bath', name: 'Keith Bath', active: true }],
    truckingCompanies: [{ id: 'badger', name: 'Badger Trucking', contactName: 'Pat', phone: '555-0100', address: '1 Yard Rd', cityStateZip: 'Yuma, CO 80759', active: true }],
    truckUnits: [{ id: 't57', companyId: 'badger', truckNumber: '57', active: true }],
    drivers: [{ id: 'sam', name: 'Sam Jones', phone: '555-0199', companyId: 'badger', active: true }],
  })
  assert.deepEqual(ready, { growers: [], haulers: [], trucks: [], drivers: [] })

  const otherCompany = M.profileGaps({
    loads: [{ truckNumber: '57', haulerName: 'Other Hauling' }],
    truckingCompanies: [
      { id: 'badger', name: 'Badger Trucking', contactName: 'Pat', phone: '555-0100', address: '1 Yard Rd', cityStateZip: 'Yuma, CO 80759', active: true },
      { id: 'other', name: 'Other Hauling', phone: '', active: true },
    ],
    truckUnits: [{ id: 't57', companyId: 'badger', truckNumber: '57', active: true }],
  })
  assert.equal(otherCompany.trucks.length, 1)
  assert.equal(otherCompany.haulers[0].name, 'Other Hauling')

  const { parseScaleRow } = require('./scaleTickets.cjs')
  const ticket = parseScaleRow({
    'Ticket Number': '10',
    Customer: 'Bath Home',
    Product: 'Corn Silage',
    'Truck Number': '57',
    Hauler: 'Badger Trucking',
    Driver: 'Sam Jones',
    Quantity: 20,
    Units: 'Tons',
  })
  assert.equal(ticket.driverName, 'Sam Jones')
  assert.equal(ticket.haulerName, 'Badger Trucking')
  assert.equal(ticket.truckNumber, '57')
  assert.equal(parseScaleRow({ 'Ticket Number': '11', Customer: 'Bath', Product: 'Corn Silage', Quantity: 1 }).driverName, '')
})

test('dashboard progress keeps every commodity and uses corrected bushels for high moisture corn', () => {
  assert.equal(M.silageContractAcres({ cuttings: { first: { on: true, acres: 100 }, second: { on: true, acres: 80 } }, acres: 10 }), 180)
  assert.equal(M.silageContractAcres({ fields: [{ acres: 384 }], acres: 10 }), 384)
  const rows = M.growerProgress({
    commodity: 'all',
    growers: [{ id: 'bath', name: 'Keith Bath', active: true }],
    hmcContracts: [{ id: 'h1', growerId: 'bath', acres: 50, contractedBushels: 1000, contractedTons: 28, active: true }],
    hmcLoads: [{ growerId: 'bath', deliveredTons: 20, testedMoisture: 28 }],
    cassContracts: [{ id: 'c1', growerId: 'bath', commodity: 'corn_silage', acres: 384, active: true }],
    linesByCommodity: {
      corn_silage: [{ growerId: 'bath', wetTons: 20, payTons: 18 }],
    },
  })
  const hmc = rows.find((row) => row.commodity === 'hmc')
  const silage = rows.find((row) => row.commodity === 'corn_silage')
  assert.equal(hmc.correctedBushels, 20 * (1 - (0.28 - 0.155)) * 35.71)
  assert.equal(hmc.progress, hmc.correctedBushels / 1000)
  assert.equal(hmc.tone, 'active')
  assert.equal(silage.acres, 384)
  assert.equal(silage.payTons, 18)
  assert.equal(silage.progress, null)
  const onlyCorn = M.growerProgress({
    commodity: 'corn_silage',
    growers: [{ id: 'bath', name: 'Keith Bath', active: true }],
    hmcContracts: [{ id: 'h1', growerId: 'bath', contractedBushels: 1000, active: true }],
    hmcLoads: [{ growerId: 'bath', deliveredTons: 20, testedMoisture: 28 }],
    cassContracts: [],
    linesByCommodity: { corn_silage: [{ growerId: 'bath', wetTons: 5, payTons: 4 }] },
  })
  assert.deepEqual(onlyCorn.map((row) => row.commodity), ['corn_silage'])
  assert.equal(M.growerProgress({
    commodity: 'hmc',
    growers: [{ id: 'bath', name: 'Keith Bath', active: true }],
    hmcLoads: [{ growerId: 'bath', deliveredTons: 20, testedMoisture: 28 }],
    hmcContracts: [{ id: 'h1', growerId: 'bath', contractedBushels: 1000, active: true }],
  }).find((row) => row.commodity === 'hmc').correctedBushels, 20 * (1 - (0.28 - 0.155)) * 35.71)
})

test('in-house choppers, packers, and haulers keep their own rates, fuel, and mobilization', () => {
  const pay = 10 * (40 / 70) // choppers are paid at 30% moisture
  const out = M.presentHarvest({
    commodity: 'alfalfa_silage',
    harvest: harvest([
      load('1', 'Keith Bath', 10, 40),
      load('2', 'Keith Bath', 10, 40, { truckNumber: '57' }),
    ], { assign: { 2: { chopperId: 'custom' } } }),
    program: program({
      chopping: { basis: 'adjusted_ton', rate: 5 },
      swathing: { basis: 'adjusted_ton', rate: 1 },
      merging: { basis: 'adjusted_ton', rate: 1 },
      choppingInhouse: { basis: 'adjusted_ton', rate: 2 },
      swathingInhouse: { basis: 'adjusted_ton', rate: 3 },
      mergingInhouse: { basis: 'adjusted_ton', rate: 4 },
    }),
    pricing: { ...M.defaultPricing('alfalfa_silage'), defaultChopperId: 'house' },
    choppers: [
      { id: 'house', name: 'Kraft Chopping', operatorType: 'inhouse' },
      { id: 'custom', name: 'Valley Chopping', operatorType: 'custom' },
    ],
    growers: [{ id: 'g1', name: 'Keith Bath' }],
    contracts: [{ id: 'alf', growerId: 'g1', commodity: 'alfalfa_silage', pricePerPayTon: 70, active: true }],
    truckingCompanies: [{ id: 'badger', name: 'Badger Trucking' }],
    truckUnits: [{ id: 'u57', companyId: 'badger', truckNumber: '57', active: true }],
  })
  const house = out.lines[0]
  const custom = out.lines[1]
  assert.equal(house.chopperId, 'house')
  assert.equal(custom.chopperId, 'custom')
  assert.equal(house.pgcil.chopping, M.money(pay * 2))
  assert.equal(house.pgcil.swathing, M.money(pay * 3))
  assert.equal(house.pgcil.merging, M.money(pay * 4))
  assert.equal(custom.pgcil.chopping, M.money(pay * 5))
  assert.equal(custom.pgcil.swathing, M.money(pay * 1))
  const chopper = M.settlementFor('chopper', 'house', out.lines, {
    commodity: 'alfalfa_silage',
    company: { fuelUse: { alfalfa_silage: { redGallons: 10, redPricePerGallon: 4, defGallons: 2, defPricePerGallon: 3, mobilizationFee: 500 } } },
  })
  assert.equal(chopper.fuel.deduct, 46)
  assert.equal(chopper.mobilization, 500)
  assert.equal(chopper.net, M.money(chopper.gross + 500 - 46))
  const hauler = M.settlementFor('trucking', 'badger', out.lines, {
    commodity: 'alfalfa_silage',
    company: { fuelUse: { alfalfa_silage: { clearGallons: 20, clearPricePerGallon: 3.5, defGallons: 1, defPricePerGallon: 4, mobilizationFee: 150 } } },
  })
  assert.equal(hauler.fuel.deduct, M.money(20 * 3.5 + 4))
  assert.equal(hauler.net, M.money(hauler.gross + 150 - hauler.fuel.deduct))
  const supplied = M.packerBill(
    { name: 'Pile Packing', operatorType: 'custom', service: { alfalfa_silage: { payBasis: 'hour', rate: 80, hours: 10, comeFullLeaveFull: true, redGallons: 50, redPricePerGallon: 4, mobilizationFee: 200 } } },
    'alfalfa_silage',
    100,
  )
  assert.equal(supplied.pay, 800)
  assert.equal(supplied.fuelDeduct, 0)
  assert.equal(supplied.net, 1000)
  const purchased = M.packerBill(
    { name: 'Private Packing', operatorType: 'custom', service: { alfalfa_silage: { payBasis: 'ton', rate: 1.5, comeFullLeaveFull: false, redGallons: 10, redPricePerGallon: 3, defGallons: 1, defPricePerGallon: 4, mobilizationFee: 25 } } },
    'alfalfa_silage',
    100,
  )
  assert.equal(purchased.pay, 150)
  assert.equal(purchased.fuelDeduct, 34)
  assert.equal(purchased.net, M.money(150 + 25 - 34))
})

test('the payout calendar splits landowner checks and lists the lien holder on the grower check', () => {
  const docs = require('../src/cass/docs.js')
  const growers = [{
    id: 'g1',
    name: 'Keith Bath',
    landownerSplit: true,
    landownerSplitPercent: 25,
    landownerName: 'Owner Ranch',
    lienHolder: 'Farm Credit',
    lienHolderPhone: '9705550100',
    lienHolderAddress: '100 Main',
  }]
  const lines = [{
    growerId: 'g1',
    contractId: 'c1',
    growerOnCheck: 1000,
    growerGross: 1000,
    mileageDeduct: 0,
    growerHeld: 0,
    matched: true,
    wetTons: 10,
    payTons: 10,
    moisturePct: 70,
    arrivedAt: '2026-09-25T15:00:00.000Z',
    pgcil: { chopping: 0, swathing: 0, merging: 0, trucking: 0, fuelSurcharge: 0, packing: 0, cover: 0, inoculant: 0, labour: 0, other: 0 },
  }]
  const calendar = M.payoutCalendar({
    commodity: 'corn_silage',
    growers,
    contracts: [{
      id: 'c1',
      growerId: 'g1',
      commodity: 'corn_silage',
      active: true,
      tranches: [
        { option: 'dec_2026', percentOfTons: 0.5, payoutDueDate: '2026-12-10' },
        { option: 'jan_2027', percentOfTons: 0.5, payoutDueDate: '2027-01-10' },
      ],
    }],
    lines,
  })
  const row = calendar.rows[0]
  assert.equal(row.cells['2026-12-10'], 375)
  assert.equal(row.landowner.cells['2026-12-10'], 125)
  assert.equal(row.landowner.name, 'Owner Ranch')
  assert.equal(row.lien.name, 'Farm Credit')
  assert.equal(row.lien.cells['2026-12-10'], 375)
  assert.equal(row.lien.joint, true)
  assert.equal(row.total + row.landowner.total, 1000)
  const sheet = docs.settlementSheet({
    kind: 'grower',
    commodity: 'corn_silage',
    settlement: M.settlementFor('grower', 'g1', lines),
    party: growers[0],
    company: { legalName: 'Kraft Family Dairies' },
    program: program(),
    pricing: M.defaultPricing('corn_silage'),
  })
  assert.match(sheet, /Farm Credit/)
  assert.match(sheet, /9705550100/)
  assert.match(sheet, /Owner Ranch/)
  assert.match(sheet, /25% of each payout/)
  const hmc = M.payoutCalendar({
    commodity: 'hmc',
    growers,
    contracts: [{ id: 'h1', growerId: 'g1', active: true, tranches: [{ percentOfTons: 1, payoutDueDate: '2026-12-10', cmePrice: 4.2, basis: 0 }] }],
    loads: [{ id: 'l1', growerId: 'g1', contractId: 'h1', deliveredTons: 20, testedMoisture: 28 }],
    settings: {},
  })
  const bushels = 20 * (1 - (0.28 - 0.155)) * 35.71
  const net = bushels * 4.24
  assert.equal(hmc.rows[0].landowner.cells['2026-12-10'], M.money(net * 0.25))
  assert.equal(hmc.rows[0].cells['2026-12-10'], M.money(net - M.money(net * 0.25)))
  assert.equal(hmc.rows[0].lien.name, 'Farm Credit')
})

test('each CASS commodity exports its own folder of contracts, settlements, load sheets, and dairy analytics', async () => {
  const { buildCassExport, buildCassExports, storeZip, CASS_EXPORT_KINDS } = await import('../src/cass/cassExport.js')
  assert.deepEqual(
    CASS_EXPORT_KINDS.map((kind) => kind.label),
    [
      'Contracts',
      'Settlement sheets',
      'Grower load sheets',
      'Chopper settlement sheet',
      'Hauler settlement sheet',
      'Hauler load sheets',
      'Truck settlement sheets',
      'Truck load sheets',
      'Packer settlement sheet',
      'Dairy analytics',
    ],
  )
  const growers = [{ id: 'bath', name: 'Keith Bath' }]
  const choppers = [{ id: 'ch1', name: 'Valley Chopping' }]
  const packers = [{ id: 'pk1', name: 'Yard Packing', operatorType: 'custom', active: true, address: '400 Pit Road', phone: '9705550140', service: { corn_silage: { payBasis: 'ton', rate: 1.5, comeFullLeaveFull: false, redGallons: 10, redPricePerGallon: 3, defGallons: 1, defPricePerGallon: 4, mobilizationFee: 25 } } }]
  const truckingCompanies = [{ id: 'badger', name: 'Badger Trucking', phone: '3085550100', active: true }]
  const truckUnits = [{ id: 'u57', companyId: 'badger', truckNumber: '57', active: true }]
  const fields = [{ id: 'f1', name: 'Home Sprinkler', acres: 40, chopperId: 'ch1', year: '2026' }]
  const contracts = [
    { id: 'corn-c', growerId: 'bath', commodity: 'corn_silage', name: 'Bath corn', pricePerPayTon: 37, active: true, harvestYear: '2026' },
    { id: 'alf-c', growerId: 'bath', commodity: 'alfalfa_silage', name: 'Bath alfalfa', pricePerPayTon: 70, active: true, harvestYear: '2026' },
  ]
  const corn = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([
      load('10632', 'Keith Bath Home Sprinkler', 30, 33, { truckNumber: '57' }),
      load('10633', 'Somebody Else', 10, 30, { truckNumber: '' }),
    ]),
    program: program(),
    pricing: { ...M.defaultPricing('corn_silage'), defaultChopperId: 'ch1' },
    contracts,
    growers,
    fields,
    truckUnits,
    truckingCompanies,
  })
  const packet = buildCassExport({
    commodity: 'corn_silage',
    lines: corn.lines,
    contracts,
    growers,
    choppers,
    packers,
    truckingCompanies,
    company: { legalName: 'Kraft Family Dairies' },
    program: corn.program,
    pricing: corn.pricing,
    fields,
    dairySettings: { feedShrinkPercent: 10, interest: { annualRatePercent: 8.5, dayCountBasis: 365 } },
    asOf: '2026-10-01',
  })
  const paths = packet.files.map((file) => file.relativePath)
  assert.ok(paths.every((path) => path.startsWith('Corn Silage/')))
  assert.ok(paths.some((path) => path.includes('01 Contracts') && path.includes('Keith Bath') && path.includes('Bath corn')))
  assert.ok(!paths.some((path) => path.includes('Bath alfalfa') || path.startsWith('Alfalfa')))
  assert.ok(paths.some((path) => path.includes('02 Settlement sheets') && path.includes('Keith Bath')))
  assert.ok(paths.some((path) => path.includes('03 Grower load sheets')))
  assert.ok(paths.some((path) => path.includes('04 Chopper settlement') && path.includes('Valley Chopping')))
  assert.ok(paths.some((path) => path.includes('05 Hauler settlement') && path.includes('Badger Trucking')))
  const haulerLoads = packet.files.find((file) => file.relativePath.includes('06 Hauler load sheets') && file.relativePath.includes('Badger Trucking'))
  assert.ok(haulerLoads)
  assert.match(haulerLoads.content, /Truck 57/)
  assert.ok(paths.some((path) => path.includes('07 Truck settlement sheets') && path.includes('Truck 57')))
  assert.ok(paths.some((path) => path.includes('08 Truck load sheets') && path.includes('Truck 57')))
  const packerSheet = packet.files.find((file) => file.relativePath.includes('10 Packer settlement') && file.relativePath.includes('Yard Packing'))
  assert.ok(packerSheet)
  assert.match(packerSheet.content, /Packing Settlement Sheet/)
  assert.match(packerSheet.content, /Yard Packing/)
  assert.match(packerSheet.content, /Fuel purchased from the main company/)
  assert.equal(packet.counts.packerSettlements, 1)
  const dairy = packet.files.find((file) => file.relativePath.includes('09 Dairy analytics'))
  assert.match(dairy.content, /Commodity Statement/)
  assert.equal(packet.counts.contracts, 1)
  assert.ok(packet.counts.settlements >= 1)
  assert.ok(packet.counts.haulerSettlements >= 1)
  assert.ok(packet.counts.truckSettlements >= 1)
  assert.equal(packet.counts.dairyAnalytics, 1)
  assert.ok(paths.some((path) => path.includes('Unassigned grower')))
  assert.ok(paths.some((path) => path.includes('No truck number')))

  const alfalfa = M.presentHarvest({
    commodity: 'alfalfa_silage',
    harvest: harvest([load('200', 'Keith Bath', 12, 40, { truckNumber: '57' })]),
    program: program(),
    pricing: M.defaultPricing('alfalfa_silage'),
    contracts,
    growers,
    truckUnits,
    truckingCompanies,
  })
  const both = buildCassExports([
    {
      commodity: 'corn_silage',
      lines: corn.lines,
      contracts,
      growers,
      choppers,
      truckingCompanies,
      program: corn.program,
      pricing: corn.pricing,
      fields,
      company: { legalName: 'Kraft Family Dairies' },
      dairySettings: { feedShrinkPercent: 10, interest: { annualRatePercent: 8.5, dayCountBasis: 365 } },
      asOf: '2026-10-01',
    },
    {
      commodity: 'alfalfa_silage',
      lines: alfalfa.lines,
      contracts,
      growers,
      choppers,
      truckingCompanies,
      program: alfalfa.program,
      pricing: alfalfa.pricing,
      company: { legalName: 'Kraft Family Dairies' },
    },
  ])
  assert.ok(both.files.some((file) => file.relativePath.startsWith('Corn Silage/')))
  assert.ok(both.files.some((file) => file.relativePath.startsWith('Alfalfa Haylage/')))
  assert.equal(both.files.filter((file) => file.relativePath.endsWith('READ ME — How to open these files.txt')).length, 1)
  assert.ok(both.files.some((file) => file.relativePath.startsWith('Alfalfa Haylage/') && file.relativePath.includes('Bath alfalfa')))
  assert.ok(!both.files.some((file) => file.relativePath.startsWith('Corn Silage/') && file.relativePath.includes('Bath alfalfa')))

  const zip = storeZip(packet.files.slice(0, 2))
  assert.equal(zip[0], 0x50)
  assert.equal(zip[1], 0x4b)
  assert.equal(zip[2], 0x03)
  assert.equal(zip[3], 0x04)
  assert.equal(zip[8], 0)
  assert.equal(zip[9], 0)
  const nameLen = zip[26] | (zip[27] << 8)
  const name = new TextDecoder().decode(zip.slice(30, 30 + nameLen))
  assert.equal(name, packet.files[0].relativePath)
  const dataLen = zip[22] | (zip[23] << 8) | (zip[24] << 16) | (zip[25] << 24)
  const data = new TextDecoder().decode(zip.slice(30 + nameLen, 30 + nameLen + dataLen))
  assert.equal(data, packet.files[0].content)
})

test('corn silage leaves off swathing and prices support vehicles by the flat rate or owned depreciation', () => {
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bath', 10, 30), load('2', 'Bath', 10, 30)], { assign: { 2: { chopperId: 'custom' } } }),
    program: program({
      chopping: { basis: 'adjusted_ton', rate: 5 },
      swathing: { basis: 'adjusted_ton', rate: 9 },
      merging: { basis: 'acre', rate: 40 },
      supportVehicles: { rate: 20 },
      choppingInhouse: {
        costMode: 'owned',
        purchasePrice: 100000,
        salvageValue: 20000,
        expectedLifeYears: 10,
        annualHoursOfUse: 1000,
        hours: 100,
        unitCount: 1,
        rate: 50,
      },
      supportVehiclesInhouse: { costMode: 'adjusted_ton', rate: 1.5 },
    }),
    pricing: { ...M.defaultPricing('corn_silage'), defaultChopperId: 'house' },
    choppers: [
      { id: 'house', name: 'Kraft Chopping', operatorType: 'inhouse' },
      { id: 'custom', name: 'Valley', operatorType: 'custom' },
    ],
  })
  const house = out.lines[0]
  const custom = out.lines[1]
  assert.equal(house.payTons, 10)
  assert.equal(house.pgcil.swathing, 0)
  assert.equal(house.pgcil.merging, 0)
  assert.equal(custom.pgcil.swathing, 0)
  assert.equal(custom.pgcil.chopping, 50)
  assert.equal(house.pgcil.chopping, 800)
  assert.equal(house.pgcil.supportVehiclesInhouse, 15)
  assert.equal(house.pgcil.supportVehicles, 35)
  assert.equal(custom.pgcil.supportVehicles, 20)
  assert.equal(custom.pgcil.supportVehiclesInhouse || 0, 0)
  assert.equal(M.settlementFor('chopper', 'house', out.lines).gross, 815)
  const alfalfa = M.presentHarvest({
    commodity: 'alfalfa_silage',
    harvest: harvest([load('3', 'North', 10, 40)]),
    program: program({ swathing: { basis: 'straight_ton', rate: 2 } }),
    pricing: M.defaultPricing('alfalfa_silage'),
  })
  assert.equal(alfalfa.lines[0].pgcil.swathing, 20)
})

test('chopper company rates replace the commodity cards, and a private packer is added only when chosen', () => {
  const saved = program({
    chopping: { basis: 'adjusted_ton', rate: 5 },
    swathing: { basis: 'adjusted_ton', rate: 9 },
    supportVehicles: { rate: 20 },
    choppingInhouse: { costMode: 'adjusted_ton', rate: 9 },
  })
  const owned = (hours) => ({
    costMode: 'owned',
    purchasePrice: 100000,
    salvageValue: 20000,
    expectedLifeYears: 10,
    annualHoursOfUse: 1000,
    hours,
    unitCount: 1,
    rate: 0,
  })
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bath', 10, 30), load('2', 'Bath', 10, 30), load('3', 'Bath', 10, 30)], {
      assign: { 1: { chopperId: 'house' }, 2: { chopperId: 'custom' }, 3: { chopperId: 'other' } },
    }),
    program: saved,
    pricing: { ...M.defaultPricing('corn_silage'), defaultChopperId: 'house' },
    choppers: [
      {
        id: 'house',
        operatorType: 'inhouse',
        rates: { corn_silage: { chopping: owned(10), support: { costMode: 'adjusted_ton', rate: 1.5 }, swathing: { basis: 'adjusted_ton', rate: 9 } } },
      },
      {
        id: 'custom',
        operatorType: 'custom',
        rates: { corn_silage: { chopping: { basis: 'adjusted_ton', rate: 4 }, support: { rate: 7 }, swathing: { basis: 'adjusted_ton', rate: 9 } } },
      },
      { id: 'other', operatorType: 'inhouse', rates: { corn_silage: { chopping: owned(20), support: { costMode: 'adjusted_ton', rate: 0 } } } },
    ],
  })
  assert.equal(saved.chopping.rate, 5)
  assert.equal(saved.supportVehicles.rate, 20)
  assert.equal(out.lines[0].pgcil.chopping, 80)
  assert.equal(out.lines[0].pgcil.swathing, 0)
  assert.equal(out.lines[0].pgcil.supportVehiclesInhouse, 15)
  assert.equal(out.lines[0].pgcil.supportVehicles, 15)
  assert.equal(out.lines[1].pgcil.chopping, 40)
  assert.equal(out.lines[1].pgcil.swathing, 0)
  assert.equal(out.lines[1].pgcil.supportVehicles, 7)
  assert.equal(out.lines[2].pgcil.chopping, 160)
  assert.equal(out.lines[2].pgcil.supportVehicles, 0)
  assert.equal(M.settlementFor('chopper', 'house', out.lines).gross, 95)
  const direct = M.presentHarvest({
    commodity: 'alfalfa_silage',
    harvest: harvest([load('4', 'North', 10, 40)], { assign: { 4: { chopperId: 'custom' } } }),
    program: program({ chopping: { basis: 'adjusted_ton', rate: 5 }, swathing: { basis: 'adjusted_ton', rate: 1 } }),
    pricing: M.defaultPricing('alfalfa_silage'),
    choppers: [{ id: 'custom', operatorType: 'custom', rates: { alfalfa_silage: { chopping: { basis: 'straight_ton', rate: 3 }, swathing: { basis: 'straight_ton', rate: 2 }, merging: { basis: 'acre', rate: 0 }, support: { rate: 6 } } } }],
  })
  assert.equal(direct.lines[0].pgcil.chopping, 30)
  assert.equal(direct.lines[0].pgcil.swathing, 20)
  assert.equal(direct.lines[0].pgcil.supportVehicles, 6)
  const packers = [
    { id: 'p', name: 'South', operatorType: 'custom', service: { corn_silage: { payBasis: 'ton', rate: 2 } } },
    { id: 'h', name: 'Dairy', operatorType: 'inhouse', service: { corn_silage: { payBasis: 'ton', rate: 9 } } },
    { id: 'off', name: 'Skip', operatorType: 'custom', privatePacker: false, service: { corn_silage: { payBasis: 'ton', rate: 5 } } },
  ]
  assert.equal(M.campaignPackerBills(packers, 'corn_silage', 100, false).length, 0)
  const yes = M.campaignPackerBills(packers, 'corn_silage', 100, true)
  assert.equal(yes.length, 1)
  assert.equal(yes[0].name, 'South')
  assert.equal(yes[0].pay, 200)
  assert.equal(M.campaignPackerBills([{ operatorType: 'custom', service: { corn_silage: { payBasis: 'ton', rate: 2, tonsOverride: 40 } } }], 'corn_silage', 100, true)[0].pay, 80)
  assert.equal(M.campaignPackerBills([{ operatorType: 'custom', service: { corn_silage: { payBasis: 'hour', rate: 80, hours: 10 } } }], 'corn_silage', 100, true)[0].pay, 800)
  assert.equal(M.packerBill({ privatePacker: false, operatorType: 'custom', service: { corn_silage: { payBasis: 'ton', rate: 2 } } }, 'corn_silage', 10).pay, 20)
  assert.equal(M.normalizePricing('corn_silage', {}).privatePacker, false)
  assert.equal(M.normalizePricing('corn_silage', { privatePacker: true }).privatePacker, true)
})

test('the same legal piece cannot be contracted twice, and a second crop has to fit', () => {
  assert.equal(M.legalKey({ township: 'T8N', range: 'R60W', section: 'section 14', piece: 'NE 1/4' }), '8N|60W|14|NE')
  assert.equal(M.legalLabel({ township: '8N', range: '60W', section: '14', piece: 'NE' }), '8N 60W Sec 14 NE 1/4')
  const growers = [{ id: 'dad', name: 'Dad Kraft' }, { id: 'son', name: 'Son Kraft' }]
  const dad = { id: 'f-dad', name: 'Home', acres: 80, township: '8N', range: '60W', section: '14', piece: 'NE', pieceAcres: 160, latitude: 40.5, longitude: -103.2 }
  const son = { id: 'f-son', name: 'Home quarter', acres: 80, township: '8 N', range: '60 W', section: '14', piece: 'NE', latitude: 40.51, longitude: -103.21 }
  const report = (sonField, extra = {}) => M.fieldGroundReport({
    growers,
    hmcContracts: [{ id: 'hmc', growerId: 'dad', harvestYear: '2026', fields: [dad] }],
    silageContracts: [{ id: 'corn', growerId: 'son', commodity: 'corn_silage', harvestYear: '2026', fields: [sonField] }],
    ...extra,
  })
  const reasons = (result) => result.findings.filter((item) => item.level === 'block').map((item) => item.reason)
  assert.ok(reasons(report(son)).includes('needs-split'))
  assert.ok(reasons(report({ ...son, commodity: undefined, splitCrop: false, acres: 80 })).includes('needs-split'))
  const sameCrop = report({ ...son, acres: 40 })
  const cornOnly = {
    growers,
    silageContracts: [
      { id: 'a', growerId: 'dad', commodity: 'corn_silage', harvestYear: '2026', fields: [dad] },
      { id: 'b', growerId: 'son', commodity: 'corn_silage', harvestYear: '2026', fields: [son] },
    ],
  }
  assert.ok(reasons(M.fieldGroundReport(cornOnly)).includes('same-crop'))
  assert.ok(reasons(M.fieldGroundReport({
    growers,
    silageContracts: [
      { id: 'a', growerId: 'dad', commodity: 'corn_silage', harvestYear: '2026', fields: [{ ...dad, splitCrop: true }] },
      { id: 'b', growerId: 'son', commodity: 'corn_silage', harvestYear: '2026', fields: [{ ...son, splitCrop: true }] },
    ],
  })).includes('same-crop'))
  const nextYear = M.fieldGroundReport({
    growers,
    hmcContracts: [{ id: 'hmc', growerId: 'dad', harvestYear: '2025', fields: [dad] }],
    silageContracts: [{ id: 'corn', growerId: 'son', commodity: 'corn_silage', harvestYear: '2026', fields: [son] }],
  })
  assert.equal(reasons(nextYear).length, 0)
  assert.equal(reasons(report({ ...son, piece: 'SW' })).length, 0)
  const split = report({ ...son, splitCrop: true, pieceAcres: 160, acres: 80 })
  assert.equal(reasons(split).length, 0)
  assert.ok(split.findings.some((item) => item.reason === 'split'))
  assert.ok(reasons(report({ ...son, splitCrop: true, pieceAcres: 160, acres: 90 })).includes('acres'))
  const closePin = M.fieldGroundReport({
    growers,
    hmcContracts: [{ id: 'hmc', growerId: 'dad', harvestYear: '2026', fields: [{ id: 'a', name: 'Dad field', acres: 80, latitude: 40.5, longitude: -103.2 }] }],
    silageContracts: [{ id: 'corn', growerId: 'son', commodity: 'corn_silage', harvestYear: '2026', fields: [{ id: 'b', name: 'Son field', acres: 40, latitude: 40.5004, longitude: -103.2 }] }],
  })
  assert.ok(reasons(closePin).includes('needs-split'))
  const farPin = M.fieldGroundReport({
    growers,
    hmcContracts: [{ id: 'hmc', growerId: 'dad', harvestYear: '2026', fields: [{ id: 'a', name: 'Dad field', acres: 80, latitude: 40.5, longitude: -103.2 }] }],
    silageContracts: [{ id: 'corn', growerId: 'son', commodity: 'corn_silage', harvestYear: '2026', fields: [{ id: 'b', name: 'Son field', acres: 40, latitude: 40.52, longitude: -103.2 }] }],
  })
  assert.equal(reasons(farPin).length, 0)
  const named = M.fieldGroundReport({
    growers,
    silageContracts: [
      { id: 'a', growerId: 'dad', commodity: 'corn_silage', harvestYear: '2026', fields: [{ id: 'a', name: 'Home quarter', acres: 10 }] },
      { id: 'b', growerId: 'dad', commodity: 'corn_silage', harvestYear: '2026', fields: [{ id: 'b', name: 'Home quarter', acres: 12 }] },
    ],
  })
  assert.ok(reasons(named).includes('duplicate-name'))
  const crops = ['corn_silage', 'sorghum_silage', 'alfalfa_silage', 'small_grains_silage'].map((commodity, index) => ({
    id: commodity,
    growerId: 'son',
    commodity,
    harvestYear: '2026',
    fields: [{ id: `c${index}`, name: commodity, acres: 20, township: '8N', range: '60W', section: '14', piece: 'NE', pieceAcres: 160, splitCrop: true }],
  }))
  const four = M.fieldGroundReport({ growers, hmcContracts: [{ id: 'hmc', growerId: 'dad', harvestYear: '2026', fields: [{ ...dad, acres: 20 }] }], silageContracts: crops.slice(0, 3) })
  assert.equal(reasons(four).length, 0)
  const five = M.fieldGroundReport({ growers, hmcContracts: [{ id: 'hmc', growerId: 'dad', harvestYear: '2026', fields: [{ ...dad, acres: 20 }] }], silageContracts: crops })
  assert.ok(reasons(five).includes('too-many'))
  const book = M.rememberFields([], 'dad', [{ name: 'Home', township: '8N', range: '60W', section: '14', piece: 'NE', pieceAcres: 160, splitCrop: true, acres: 80, latitude: 40.5, longitude: -103.2 }], '2026', () => 'saved')
  assert.equal(book[0].township, '8N')
  assert.equal(book[0].piece, 'NE')
  assert.equal(book[0].pieceAcres, 160)
  assert.equal(book[0].splitCrop, true)
  const recalled = M.contractFieldsFromBook(book, 'dad', () => 'back')
  assert.equal(M.scaleTicket({ grossLb: '80000', tareLb: '28000' }).netLb, 52000)
  assert.equal(M.scaleTicket({ grossLb: '80000', tareLb: '28000' }).wetTons, 26)
  assert.equal(M.scaleTicket({ netLb: '40000' }).wetTons, 20)
  assert.equal(M.scaleTicket({ grossLb: '80000', tareLb: '28000', netLb: '50000' }).netMismatch, true)
  assert.equal(M.scaleTicket({ grossLb: '80000', tareLb: '28000', netLb: '50000' }).wetTons, 26)
  assert.equal(M.scaleTicket({ grossLb: '10000', tareLb: '12000', netLb: '4000' }).wetTons, 2)
  assert.equal(M.scaleTicket({}).wetTons, 0)
  const hand = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest(
      [load('55', 'Someone Else', 26, 30, { grossLb: 80000, tareLb: 28000, netLb: 52000 })],
      { assign: { 55: { fieldId: 'home', contractId: 'c1' } } },
    ),
    program: program(),
    pricing: M.defaultPricing('corn_silage'),
    fields: [{ id: 'home', name: 'Home', growerId: 'g1', year: '2026', routeMiles: 14, active: true }],
    contracts: [{ id: 'c1', growerId: 'g1', commodity: 'corn_silage', harvestYear: '2026', pricePerPayTon: 40, active: true }],
    growers: [{ id: 'g1', name: 'Keith Bath' }],
  })
  assert.equal(hand.lines[0].fieldId, 'home')
  assert.equal(hand.lines[0].miles, 14)
  assert.equal(hand.lines[0].contractId, 'c1')
  assert.equal(hand.lines[0].wetTons, 26)
  assert.equal(recalled[0].section, '14')
  assert.equal(recalled[0].splitCrop, true)
  assert.equal(sameCrop.findings.length > 0, true)
})

test('Dairy AllAnalytics forwards choppers and homeLocation and sheets avoid Fuel/Net overlap', async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const { pathToFileURL } = require('node:url')
  const dairySrc = fs.readFileSync(path.join(__dirname, '../src/cass/dairy.jsx'), 'utf8')
  assert.match(dairySrc, /choppers:\s*s\.choppers/)
  assert.match(dairySrc, /truckingCompanies/)
  assert.match(dairySrc, /homeLocation:\s*s\.homeLocation/)
  assert.ok(dairySrc.indexOf('{Hmc ? <Hmc /> : null}') < dairySrc.indexOf('<HmcStatementBar />'))

  const settSrc = fs.readFileSync(path.join(__dirname, '../src/cass/settlements.jsx'), 'utf8')
  assert.ok(settSrc.indexOf('<Header kicker="Settlements"') < settSrc.lastIndexOf('<PayoutCalendar commodity={commodity} />'))
  assert.ok(settSrc.indexOf('{Hmc ? <Hmc /> : null}') < settSrc.indexOf('<PayoutCalendar commodity={commodity} />'))

  const { packerSettlementSheet, commodityStatementBoard } = await import(pathToFileURL(path.join(__dirname, '../src/cass/docs.js')).href)
  const packerHtml = packerSettlementSheet({
    commodity: 'corn_silage',
    bill: { operatorType: 'custom', tons: 85.4, pay: 150, mobilization: 50, red: 0, def: 0, net: 200, service: { payBasis: 'ton', rate: 1.75, comeFullLeaveFull: true } },
    party: { name: 'Custom Packer LLC' },
    company: { legalName: 'Kraft Family Dairies' },
  })
  assert.doesNotMatch(packerHtml, /class="xl val"[^>]*>Come full, leave full/)
  assert.match(packerHtml, /colspan="6"[^>]*white-space:normal[^>]*>Come full, leave full/)
  assert.match(packerHtml, /Net payment due/)

  const boardHtml = commodityStatementBoard({
    company: { legalName: 'Kraft Family Dairies' },
    rows: [{ commodity: 'corn_silage', statement: M.commodityStatement([], {}) }],
  })
  assert.match(boardHtml, /font-size:6\.8pt/)
})
