'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const M = require('../src/cass/cassMath.cjs')
const E = require('../src/cass/harvestDayEntry.cjs')

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`)

const growers = [
  { id: 'g1', name: 'Test Farm', active: true },
  { id: 'g2', name: 'Other Farm', active: true },
]

function book() {
  return {
    contracts: [
      { id: 'dc1', growerId: 'g1', commodity: 'dry_corn', name: 'Dry Corn — Contract 1', harvestYear: '2026', pricePerBu: 4.5, active: true, live: true, fields: [{ id: 'cf1', name: 'North 80', active: true }] },
      { id: 'dc_old', growerId: 'g1', commodity: 'dry_corn', name: 'Old', pricePerBu: 9, active: false },
      { id: 'cs1', growerId: 'g1', commodity: 'corn_silage', name: 'Silage', active: true },
    ],
    fields: [{ id: 'bf1', growerId: 'g1', name: 'Home Quarter', active: true }],
    harvests: {
      dry_corn: {
        loads: [
          { ticketNumber: 'D1', customer: 'Test Farm', arrivedAt: '2026-10-05T15:00:00.000Z', wetTons: 25, grossLb: 80000, tareLb: 30000, netLb: 50000, moisturePct: 18, moistureSource: 'typed' },
          { ticketNumber: 'D2', customer: 'Test Farm', arrivedAt: '2026-10-05T16:00:00.000Z', wetTons: 24, grossLb: 78000, tareLb: 30000, netLb: 48000, truckNumber: '7', haulerName: 'Scale Hauler' },
        ],
        assign: { D1: { contractId: 'dc1' } },
        holds: {},
        held: [],
        samples: [],
      },
    },
    pricing: { dry_corn: { dryCorn: { defaultPricePerBu: 3.75 } } },
  }
}

const settings = () => M.normalizePricing('dry_corn', book().pricing.dry_corn).dryCorn

function formLoad(extra = {}) {
  return {
    id: 'l_x',
    growerId: 'g1',
    contractId: 'dc1',
    fieldId: '',
    date: '2026-12-04',
    timeArrived: '09:00',
    ticketNumber: 'D9',
    testedMoisture: 17.2,
    testedBushelWeight: 56.1,
    foreignMaterial: 0.4,
    deliveredTons: 26.5,
    nightBefore: false,
    truckingCompanyId: 'tc1',
    truckingCompanyName: 'Badger Trucking',
    truckNumber: '21',
    driverName: 'Sam',
    ...extra,
  }
}

const NOW = new Date('2026-12-04T16:00:00Z')
let ids = 0
const ctx = (extra = {}) => ({ growers, readings: [], newId: (p) => `${p}_${(ids += 1)}`, now: NOW, ...extra })

function present(cass) {
  return M.presentHarvest({
    commodity: 'dry_corn',
    harvest: cass.harvests.dry_corn,
    pricing: cass.pricing.dry_corn,
    contracts: cass.contracts,
    growers,
    fields: cass.fields,
  })
}

test('the form sees only active Dry Corn contracts, with contract fields and the grower field book', () => {
  const list = E.entryContracts(book())
  assert.deepEqual(list.map((c) => c.id), ['dc1'])
  assert.deepEqual(list[0].fields, [
    { id: 'contract:cf1', name: 'North 80', location: '', active: true },
    { id: 'bf1', name: 'Home Quarter', location: '', active: true },
  ])
})

test('the price is the live contract price, else the Pricing rules default', () => {
  assert.equal(E.contractPrice({ pricePerBu: 4.5 }, settings()), 4.5)
  assert.equal(E.contractPrice({ pricePerBu: 0 }, settings()), 3.75)
  assert.equal(E.contractPrice({ pricePerBu: 4.5, live: false }, settings()), 3.75)
  assert.equal(E.contractPrice(null, settings()), 3.75)
})

test('the result strip shows the Dry Corn figuring under the HMC names', () => {
  const g = E.calculate({ testedMoisture: 17.2, testedBushelWeight: 56.1, deliveredTons: 26.5, contractPricePerBu: 4.5 }, settings())
  const calc = M.DC.calculateDryCornLoad({ wetTons: 26.5, moisturePct: 17.2, pricePerBu: 4.5, settings: settings() })
  near(g.correctedTons, calc.correctedTons)
  near(g.correctedBushels, calc.correctedBushels)
  near(g.premiumPerLoad, calc.premium)
  near(g.coloradoCornAssessment, calc.assessment)
  assert.equal(g.netPayout, calc.netPay)
  assert.equal(g.blendedPricePerBu, 4.5)
  assert.equal(g.unpriced, false)
  assert.equal(g.correctedTonsLabel, 'Corrected tons @ 15.5%')
  assert.equal(g.payoutLabel, '−$0.05 / bu')
  assert.equal(g.statusLabel, 'Wet')
  assert.equal(g.ccaHint, '−$0.01 / corrected bu')
  assert.equal(g.foreignMaterialPass, false, 'a discount colors the premium cell as a loss')
  assert.notEqual(g.moistureBand, 'too_wet')
})

test('a load over the moisture limit is flagged, and a $0 price is UNPRICED with no dollars', () => {
  assert.equal(E.calculate({ testedMoisture: 27, deliveredTons: 20, contractPricePerBu: 4 }, settings()).moistureBand, 'too_wet')
  const free = E.calculate({ testedMoisture: 17, deliveredTons: 20, contractPricePerBu: 0 }, settings())
  assert.equal(free.unpriced, true)
  assert.equal(free.netPayout, 0)
  assert.equal(free.premiumPerLoad, 0)
  assert.ok(free.correctedBushels > 0, 'bushels still show')
})

test('a ticket is a duplicate only when it already has a moisture', () => {
  const hv = book().harvests.dry_corn
  assert.deepEqual(E.findLoad(hv, ' D1 '), { ticketNumber: 'D1', date: '2026-10-05' })
  assert.equal(E.findLoad(hv, 'D2'), null, 'a scale load waiting for its moisture can be completed from the form')
  assert.equal(E.findLoad(hv, 'D404'), null)
})

test('saving with a grower and contract adds the load to the Dry Corn book and pays it like the load list', () => {
  const cass = book()
  const before = structuredClone(cass.harvests.dry_corn.loads)
  const result = E.saveLoad(cass, formLoad({ fieldId: 'contract:cf1' }), ctx())
  assert.deepEqual(result, { ok: true, message: '' })
  const hv = cass.harvests.dry_corn
  assert.deepEqual(hv.loads.slice(0, 2), before, 'loads already saved are left as they were')
  const row = hv.loads[2]
  assert.equal(row.ticketNumber, 'D9')
  assert.equal(row.wetTons, 26.5)
  assert.equal(row.moisturePct, 17.2)
  assert.equal(row.moistureSource, 'typed')
  assert.equal(row.testWeightLbsBu, 56.1)
  assert.equal(row.foreignMaterial, 0.4)
  assert.equal(row.truckNumber, '21')
  assert.equal(row.haulerName, 'Badger Trucking')
  assert.equal(row.driverName, 'Sam')
  assert.equal(row.handEntered, true)
  assert.equal(row.arrivedAt, NOW.toISOString())
  const field = cass.fields.find((item) => item.name === 'North 80')
  assert.ok(field && field.growerId === 'g1', 'a contract field is added to the field book, as the old hand entry did')
  assert.deepEqual(hv.assign.D9, { contractId: 'dc1', fieldId: field.id, truckingCompanyId: 'tc1' })
  assert.equal(row.customer, 'Test Farm North 80')
  const line = present(cass).lines.find((item) => item.ticketNumber === 'D9')
  const g = E.calculate({ testedMoisture: 17.2, deliveredTons: 26.5, contractPricePerBu: E.contractPrice(cass.contracts[0], settings()) }, settings())
  assert.equal(line.contractId, 'dc1')
  assert.equal(line.fieldId, field.id)
  assert.equal(line.dryCorn.netPay, g.netPayout, 'the form preview and the settlement agree to the cent')
  assert.equal(line.growerOnCheck, g.netPayout)
})

test('a moisture from a GAC reading saves as a GAC moisture, and the label catalog keeps the field', () => {
  const cass = book()
  const reading = { id: 'r1', gacUnit: 'GAC-B', sampleId: 'D9', moisturePct: 17.2, testWeightLbsBu: 56.3, temperatureF: 58, date: '12/4/2026', time: '9:14 AM', receivedAt: '2026-12-04T09:14:00', status: 'pending' }
  E.saveLoad(cass, formLoad(), ctx({ readings: [reading] }))
  const row = cass.harvests.dry_corn.loads.find((item) => item.ticketNumber === 'D9')
  assert.equal(row.moistureSource, 'gac')
  assert.equal(row.gacUnit, 'GAC-B')
  assert.equal(row.gacReadingId, 'r1')
  assert.equal(row.temperatureF, 58)
  assert.equal(row.testWeightLbsBu, 56.1, 'the bushel weight in the form wins')
  const choice = E.entryContracts(cass)[0]
  assert.deepEqual(E.labelExtra(cass, 'contract:cf1', choice), { fieldId: '', fieldName: 'North 80' })
  assert.deepEqual(E.labelExtra(cass, 'bf1', choice), { fieldId: 'bf1', fieldName: 'Home Quarter' })
})

test('no grower or contract parks the load under Needs grower / field, and assigning it later adds it', () => {
  const cass = book()
  const result = E.saveLoad(cass, formLoad({ growerId: '', contractId: '' }), ctx())
  assert.equal(result.ok, true)
  assert.match(result.message, /Needs grower \/ field/)
  const hv = cass.harvests.dry_corn
  assert.equal(hv.loads.length, 2)
  assert.equal(hv.held.length, 1)
  assert.equal(hv.held[0].row.moisturePct, 17.2)
  assert.equal(hv.held[0].assign.truckingCompanyId, 'tc1')
  const released = M.Held.releaseCassLoad(hv, hv.held[0].id, { customer: 'Test Farm', contractId: 'dc1', fieldId: '' })
  assert.equal(released.ok, true)
  assert.equal(hv.held.length, 0)
  assert.equal(hv.loads[2].ticketNumber, 'D9')
})

test('saving a parked ticket with its grower takes it off the parked list', () => {
  const cass = book()
  E.saveLoad(cass, formLoad({ growerId: '', contractId: '' }), ctx())
  E.saveLoad(cass, formLoad(), ctx())
  assert.equal(cass.harvests.dry_corn.held.length, 0)
  assert.equal(cass.harvests.dry_corn.loads.filter((load) => load.ticketNumber === 'D9').length, 1)
})

test('a scale load waiting for its moisture gets the moisture and keeps its scale weights', () => {
  const cass = book()
  const result = E.saveLoad(cass, formLoad({ ticketNumber: 'D2', deliveredTons: 30, truckNumber: '99' }), ctx())
  assert.equal(result.ok, true)
  assert.match(result.saved, /Saved the moisture on ticket D2/)
  const hv = cass.harvests.dry_corn
  assert.equal(hv.loads.length, 2, 'no second copy of the ticket')
  const row = hv.loads[1]
  assert.equal(row.wetTons, 24, 'scale tons stay')
  assert.equal(row.netLb, 48000)
  assert.equal(row.truckNumber, '7', 'scale truck stays')
  assert.equal(row.moisturePct, 17.2)
  assert.equal(hv.assign.D2.contractId, 'dc1')
})

test('a duplicate ticket and a moisture over 60% are refused without changing the book', () => {
  const cass = book()
  const before = JSON.stringify(cass)
  assert.equal(E.saveLoad(cass, formLoad({ ticketNumber: 'D1' }), ctx()).ok, false)
  assert.equal(E.saveLoad(cass, formLoad({ testedMoisture: 61 }), ctx()).ok, false)
  assert.equal(E.saveLoad(cass, formLoad({ ticketNumber: ' ' }), ctx()).ok, false)
  assert.equal(JSON.stringify(cass), before)
})

test('Recent loads reads Dry Corn lines oldest first with what only the load keeps', () => {
  const cass = book()
  E.saveLoad(cass, formLoad(), ctx())
  const lines = present(cass).lines
  const list = E.entryLoads(lines, cass.harvests.dry_corn)
  assert.deepEqual(list.map((row) => row.ticketNumber), ['D1', 'D2', 'D9'])
  const d9 = list[2]
  assert.equal(d9.growerId, 'g1')
  assert.equal(d9.contractId, 'dc1')
  assert.equal(d9.testedMoisture, 17.2)
  assert.equal(d9.testedBushelWeight, 56.1)
  assert.equal(d9.deliveredTons, 26.5)
  assert.equal(d9.foreignMaterial, 0.4)
  assert.equal(d9.truckingCompanyName, 'Badger Trucking')
  assert.equal(d9.driverName, 'Sam')
})

test('the label commodity list starts with Dry Corn and keeps the others', () => {
  assert.deepEqual(E.labelCommodities(['High Moisture Corn', 'dry corn', 'Wheat']), ['Dry Corn', 'High Moisture Corn', 'Wheat'])
  assert.deepEqual(E.labelCommodities(undefined), ['Dry Corn'])
})

/* ------------------------------- the shipped screen ------------------------------- */

function shippedScreen() {
  const dist = path.join(__dirname, '..', 'dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const main = fs.readFileSync(path.join(dist, 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const at = main.indexOf('function as(__p){')
  assert.ok(at > 0, 'the Harvest Day screen takes props')
  return main.slice(at, main.indexOf('function os(e){', at))
}

test('the shipped Harvest Day screen asks for the Dry Corn adapter and falls back to HMC code without it', () => {
  const screen = shippedScreen()
  assert.ok(screen.startsWith('function as(__p){let __dc=window.HmcCass?.useHarvestDayEntry?.(__p?.commodity)||null,e=Y(e=>e.growers),'))
  for (const part of [
    't=__dc?__dc.contracts:__t0,n=__dc?__dc.loads:__n0,__L=__dc?__dc.calculateNew:L,',
    'r=__dc?__dc.selectedGrowerId:__r0,i=__dc?__dc.setSelectedGrowerId:__i0,',
    '(0,J.useState)(__dc?__dc.labelCommodity:d.defaultCommodity)',
    'ee=__dc?__dc.contractPrice(B):B?.tranches[0]?ae(B.tranches[0]):0',
    'return e?(__dc?__dc.findLoad(e):wt(n,e))??null:null',
    'if(!ne)return null;let L=__L,e=Number(y.testedBushelWeight)',
    '__dc&&(__tk={...__tk,source:__dc.labelSource,...__dc.labelExtra(y.fieldId,B)});',
    'i=window.HmcCass.saveRecord(()=>{let __r=(__dc?__dc.save:z&&B?a:window.HmcCass.holdHmcLoad)(',
    'window.HmcCass?.dropHeldTicket?.(__dc?__dc.commodity:`hmc`,',
    'i.saved&&S(i.saved),',
    'when it matches the ticket.`,...__dc?.header})',
    '(__dc?__dc.labelCommodities(d.commodities):d.commodities).map(',
    'r=__dc?__dc.contractPrice(n):n?.tranches?.[0]?ae(n.tranches[0]):0,i0=(__dc?__dc.calculate:L)({',
  ]) {
    assert.ok(screen.includes(part), part)
  }
  assert.ok(screen.includes('title:`HMC Harvest`,lead:`Enter ticket'), 'HMC keeps its heading; Dry Corn overrides it')
  assert.ok(screen.includes('__tk={source:`gac-hmc`,sampleId:n,'), 'HMC labels are still catalogued as HMC')
})

test('the adapter header, texts, and label source are what the shared screen shows for Dry Corn', () => {
  assert.equal(E.HEADER.title, 'Dry Corn Harvest')
  assert.equal(E.HEADER.kicker, 'Pit entry')
  assert.equal(E.LABEL_SOURCE, 'gac-dry-corn')
  assert.match(E.TEXT.nightBefore, /pay is unchanged/)
  const hook = fs.readFileSync(path.join(__dirname, '../src/cass/harvestDayEntry.jsx'), 'utf8')
  assert.match(hook, /if \(!dry\) return null/, 'HMC gets no adapter')
  for (const key of ['contracts', 'loads', 'selectedGrowerId', 'setSelectedGrowerId', 'contractPrice', 'calculate', 'findLoad', 'save', 'labelCommodity', 'labelCommodities', 'labelSource', 'labelExtra', 'header', 'text']) {
    assert.match(hook, new RegExp(`\\b${key}\\b`), key)
  }
  const built = fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')
  assert.ok(built.includes('useHarvestDayEntry') && built.includes('Dry Corn Harvest'), 'the built CASS bundle carries the adapter')
})
