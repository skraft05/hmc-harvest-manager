/**
 * node --test app-work/electron/silageIntake.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  excelSerialToLocalIso,
  customerMatchesSample,
  parseScaleRows,
  parseScaleRow,
  parseScaleXls,
  matchScaleLoads,
} = require('./scaleTickets.cjs')
const {
  judgeMoisture,
  tonsAtTargetDm,
  dryHayDollarsPerLb,
  wetTonValueFromDryHay,
  mileageDeduct,
} = require('./silageContract.cjs')
const { parseLabMoistureCsv } = require('./labMoisture.cjs')
const { resolveHarvestProfile } = require('./harvestProfiles.cjs')
const { settleHarvestLoad, summarizeSettlement } = require('./silageSettlement.cjs')
const { calculatePgcil, defaultSilageProgram } = require('./silagePgcil.cjs')
const figuring = require('../src/harvest-day/figuring.cjs')
const { buildMixedHarvestDaysFromParsed } = require('./harvestDayBuild.cjs')

test('excel ticket time keeps the scale wall clock', () => {
  const iso = excelSerialToLocalIso(46290.01526079861)
  const when = new Date(iso)
  assert.equal(when.getFullYear(), 2026)
  assert.equal(when.getMonth(), 8)
  assert.equal(when.getDate(), 25)
  assert.equal(when.getHours(), 0)
  assert.equal(when.getMinutes(), 21)
})

test('scale customer names match lab sample ids', () => {
  assert.equal(
    customerMatchesSample('Bath Home Sprinkler', { growerHint: 'BATH HOME', fieldHint: '' }),
    true,
  )
  assert.equal(
    customerMatchesSample('Nick Meeks Schluntz', {
      growerHint: 'MEEKS',
      fieldHint: 'SCHLONTZ',
    }),
    true,
  )
  assert.equal(
    customerMatchesSample('Nick Meeks Surfine', {
      growerHint: 'MEEKS',
      fieldHint: 'SCHLONTZ',
    }),
    false,
  )
  assert.equal(
    customerMatchesSample('Bernie Hoogland 3T', { growerHint: 'HOOGLAND', fieldHint: '3T' }),
    true,
  )
  assert.equal(
    customerMatchesSample('gerritt hoogland q farm', {
      growerHint: 'HOOGLAND',
      fieldHint: '3T',
    }),
    false,
  )
  assert.equal(
    customerMatchesSample('Kraft Linear', { growerHint: 'LINEAR', fieldHint: '' }),
    true,
  )
})

test('generic Silage is not corn until the file says so', () => {
  const plain = parseScaleRows([
    {
      'Ticket Time': 46290.5,
      'Ticket Number': 10,
      Customer: 'Bath Home Sprinkler',
      Product: 'Silage',
      Gross: 80000,
      Tare: 40000,
      Net: 40000,
      Quantity: 20,
      Units: 'Tons',
    },
    {
      'Ticket Time': 46290.6,
      'Ticket Number': 11,
      Customer: 'DFA Dairy Farmers of America',
      Product: 'Milk',
      Quantity: 44.4,
      Units: 'Tons',
    },
  ])
  assert.equal(plain.tickets.length, 2)
  assert.equal(plain.harvestLoads.length, 0)

  const corn = parseScaleRows(
    [
      {
        'Ticket Time': 46290.5,
        'Ticket Number': 10,
        Customer: 'Bath Home Sprinkler',
        Product: 'Silage',
        Quantity: 20,
        Units: 'Tons',
      },
    ],
    { genericSilageProfileId: 'corn_silage' },
  )
  assert.equal(corn.harvestLoads.length, 1)
  assert.equal(corn.harvestLoads[0].profileId, 'corn_silage')
  assert.equal(corn.harvestLoads[0].ticketNumber, '10')
  assert.equal(corn.harvestLoads[0].tons, 20)
})

test('one mixed scale and lab import keeps named commodities separate', () => {
  const parsed = parseScaleRows(
    [
      {
        'Ticket Time': 46290.5,
        'Ticket Number': 101,
        Customer: 'Bath Corn',
        Product: 'Corn Silage',
        Quantity: 20,
        Units: 'Tons',
      },
      {
        'Ticket Time': 46290.5,
        'Ticket Number': 102,
        Customer: 'Bath Hay',
        Product: 'Alfalfa Haylage',
        Quantity: 15,
        Units: 'Tons',
      },
      {
        'Ticket Time': 46290.5,
        'Ticket Number': 103,
        Customer: 'Bath HMC',
        Product: 'High Moisture Corn',
        Quantity: 10,
        Units: 'Tons',
      },
    ],
    { genericSilageProfileId: 'corn_silage' },
  )
  const at = parsed.harvestLoads[0].arrivedAt
  const built = buildMixedHarvestDaysFromParsed({
    scale: parsed,
    lab: {
      samples: [
        {
          sampleId: 'BATH CORN 12:00 PM',
          labNumber: '1',
          feedstuff: 'CORN SILAGE',
          moisturePct: 70,
          dryMatterPct: 30,
          sampledAt: at,
          parsedId: { growerHint: 'BATH CORN', fieldHint: '', time: '12:00 PM', raw: '' },
        },
        {
          sampleId: 'BATH HAY 12:00 PM',
          labNumber: '2',
          feedstuff: 'ALFALFA HAYLAGE',
          moisturePct: 60,
          dryMatterPct: 40,
          sampledAt: at,
          parsedId: { growerHint: 'BATH HAY', fieldHint: '', time: '12:00 PM', raw: '' },
        },
      ],
    },
    opts: {},
  })
  assert.equal(built.commodities.corn_silage.loads.length, 1)
  assert.equal(built.commodities.corn_silage.loads[0].ticketNumber, '101')
  assert.equal(built.commodities.corn_silage.samples.length, 1)
  assert.equal(built.commodities.alfalfa_silage.loads.length, 1)
  assert.equal(built.commodities.alfalfa_silage.loads[0].ticketNumber, '102')
  assert.equal(built.commodities.alfalfa_silage.samples.length, 1)
  assert.equal(built.commodities.corn_silage.samples[0].customer, 'Bath Corn')
  assert.deepEqual(built.hmcTickets.map((ticket) => [ticket.ticketNumber, ticket.tons]), [['103', 10]], 'HMC tickets come back for Harvest Day')
  assert.deepEqual(built.warnings, [])
})

test('equal-time lab tests and old tests stay unmatched instead of being guessed', () => {
  const arrived = excelSerialToLocalIso(46290.5)
  const load = { id: '1', ticketNumber: '1', customer: 'Bath Home', tons: 20, arrivedAt: arrived }
  const sample = (id, sampledAt) => ({
    sampleId: id,
    moisturePct: 70,
    dryMatterPct: 30,
    sampledAt,
    parsedId: { growerHint: 'BATH HOME', fieldHint: '', time: null, raw: '' },
  })
  const tied = matchScaleLoads({ loads: [load], samples: [sample('a', arrived), sample('b', arrived)] })
  assert.equal(tied.assignments.length, 0)
  assert.equal(tied.unmatched.length, 1)
  const old = new Date(Date.parse(arrived) - 24 * 60 * 60 * 1000 - 1).toISOString()
  const stale = matchScaleLoads({ loads: [load], samples: [sample('old', old)] })
  assert.equal(stale.assignments.length, 0)
  assert.equal(stale.unmatched.length, 1)
})

test('scale rows keep the truck number and a hauler column when the file has one', () => {
  const path = require('node:path')
  const ticket = parseScaleRow(
    {
      'Ticket Time': 46290.5,
      'Ticket Number': 10632,
      Truck: '57',
      Hauler: 'High Plains Trucking',
      Customer: 'gerritt hoogland q farm',
      Product: 'Silage',
      Quantity: 25.7,
      Units: 'Tons',
    },
    'corn_silage',
  )
  assert.equal(ticket.truckNumber, '57')
  assert.equal(ticket.haulerName, 'High Plains Trucking')

  const file = parseScaleXls(path.join(__dirname, '../../incoming/scale download badger corn silage.xls'), {
    genericSilageProfileId: 'corn_silage',
  })
  assert.equal(file.harvestLoads.length, 529)
  assert.ok(file.harvestLoads.every((load) => load.truckNumber))
  assert.equal(file.harvestLoads.find((load) => load.ticketNumber === '10632').truckNumber, '57')
  const trucks = require('../src/harvest-day/demo-trucks.json')
  for (const load of file.harvestLoads) {
    assert.equal(trucks[load.ticketNumber], load.truckNumber)
  }
})

test('FD64769 moisture columns parse', () => {
  const csv = [
    'Account,Lab Number,Date Received,Date Reported,Feedstuff,Date Sampled,Sample ID,Client Name,Sample Location,Moisture AsFed,Dry Matter AsFed',
    '16649,64826,09/29/2026,09/30/2026,CORN SILAGE,09/27/2026,BATH HOME 11:30 AM,KRAFT DAIRIES - BCF,,74.5,25.5',
    '16649,64769,09/29/2026,09/30/2026,ALFALFA HAYLAGE,,HAYLAGE BCF 41.1%,BCF,,55.4,44.6',
  ].join('\n')
  const parsed = parseLabMoistureCsv(csv)
  assert.equal(parsed.samples.length, 2)
  assert.equal(parsed.warnings.some((w) => /Moisture/.test(w)), false)
  assert.equal(parsed.samples[0].moisturePct, 74.5)
  assert.equal(parsed.samples[0].dryMatterPct, 25.5)
  assert.equal(parsed.samples[0].parsedId.growerHint, 'BATH HOME')
  assert.ok(parsed.samples[0].sampledAt)
  assert.equal(resolveHarvestProfile({ feedstuff: parsed.samples[1].feedstuff }).id, 'alfalfa_silage')
})

test('contract moisture caps and exhibit B dollars', () => {
  assert.equal(judgeMoisture('corn_silage', 68).accepted, true)
  assert.equal(judgeMoisture('corn_silage', 68.1).accepted, false)
  assert.equal(judgeMoisture('alfalfa_silage', 66.9).accepted, true)
  assert.equal(judgeMoisture('alfalfa_silage', 67).accepted, false)
  assert.equal(judgeMoisture('small_grains_silage', 66.9).accepted, true)
  assert.equal(judgeMoisture('sorghum_silage', 70).status, 'refused')

  assert.equal(tonsAtTargetDm(30, 40, 30), 40)
  assert.equal(dryHayDollarsPerLb(70, 88), 0.03977)
  assert.equal(wetTonValueFromDryHay(70, 36), 28.63)
  assert.equal(wetTonValueFromDryHay(70, 100), 79.54)
  assert.equal(mileageDeduct(10, 80), 0)
  assert.equal(mileageDeduct(10, 90), 15)
})

test('nearest match stays on the named farm', () => {
  const arrived = excelSerialToLocalIso(46298.5)
  const loads = [
    {
      id: '1',
      ticketNumber: '1',
      customer: 'Nick Meeks Schluntz',
      tons: 22,
      arrivedAt: arrived,
    },
    {
      id: '2',
      ticketNumber: '2',
      customer: 'Nick Meeks Surfine',
      tons: 18,
      arrivedAt: arrived,
    },
  ]
  const samples = [
    {
      labNumber: '1',
      sampleId: 'MEEKS - SCHLONTZ 12:00 PM',
      moisturePct: 66,
      dryMatterPct: 34,
      sampledAt: arrived,
      parsedId: { growerHint: 'MEEKS', fieldHint: 'SCHLONTZ', time: '12:00 PM', raw: '' },
    },
    {
      labNumber: '2',
      sampleId: 'MEEKS SURFINE WEST 12:00 PM',
      moisturePct: 60,
      dryMatterPct: 40,
      sampledAt: arrived,
      parsedId: { growerHint: 'MEEKS SURFINE', fieldHint: '', time: '12:00 PM', raw: '' },
    },
  ]
  const { assignments, unmatched } = matchScaleLoads({ loads, samples, mode: 'nearest' })
  assert.equal(unmatched.length, 0)
  const schluntz = assignments.find((row) => row.ticketNumber === '1')
  const surfine = assignments.find((row) => row.ticketNumber === '2')
  assert.equal(schluntz.moisturePct, 66)
  assert.equal(surfine.moisturePct, 60)
})

test('a load over the moisture cap is still paid', () => {
  const paid = settleHarvestLoad({
    ticketNumber: '10632',
    customer: 'Bath Home Sprinkler',
    wetTons: 25.7,
    moisturePct: 74.5,
    dryMatterPct: 25.5,
    matched: true,
    profileId: 'corn_silage',
    growerPerTon: 40,
    truckPerTon: 8,
    choppingPerTon: 12,
  })
  assert.equal(paid.contractStatus, 'refused')
  assert.equal(paid.overCap, true)
  assert.equal(paid.includeGrower, true)
  assert.ok(Math.abs(paid.payTons - 25.7 * (25.5 / 30)) < 0.0001)
  assert.equal(paid.growerOnCheck, paid.growerAmount)
  assert.equal(paid.growerHeld, null)
  assert.match(paid.stopReason, /harvest stop/)
  assert.equal(paid.truckAmount, Math.round(paid.payTons * 8 * 100) / 100)
  assert.equal(paid.choppingAmount, Math.round(paid.payTons * 12 * 100) / 100)

  const held = settleHarvestLoad({
    ticketNumber: '10632',
    customer: 'Bath Home Sprinkler',
    wetTons: 25.7,
    moisturePct: 74.5,
    dryMatterPct: 25.5,
    matched: true,
    profileId: 'corn_silage',
    holdGrower: true,
    growerPerTon: 40,
    truckPerTon: 8,
    choppingPerTon: 12,
  })
  assert.equal(held.holdGrower, true)
  assert.equal(held.includeGrower, false)
  assert.equal(held.payTons, paid.payTons)
  assert.equal(held.truckAmount, paid.truckAmount)
  assert.equal(held.choppingAmount, paid.choppingAmount)
  assert.equal(held.growerOnCheck, null)
  assert.equal(held.growerHeld, paid.growerAmount)

  const summary = summarizeSettlement([paid, held])
  assert.equal(summary.refused, 2)
  assert.equal(summary.held, 1)
  assert.equal(summary.growerOnCheck, paid.growerAmount)
  assert.equal(summary.truck, held.truckAmount + paid.truckAmount)
})

test('packing, cover, inoculant, and labour use the HMC formulas', () => {
  const program = defaultSilageProgram()
  program.packingHp = { costMode: 'lease', leasePricePerHour: 100, unitCount: 1, label: 'Packer' }
  program.labourDetail = {
    hoursBasis: 'total_estimate',
    estimatedTotalHours: 10,
    estimatedTotalTons: 100,
    useActualCampaign: false,
    roles: [{ id: 'packer', label: 'Packer operator(s)', headcount: 2, wagePerHour: 20, hoursAdjust: 0 }],
  }
  program.plasticDetail = {
    cover: { productName: 'Black & white', widthFt: 40, lengthFt: 100, costPerRollWithShipping: 500 },
    oxygenBarrierEnabled: false,
    densityLbPerSqFt: 50,
  }
  program.inoculantDetail = {
    pricePerUnit: 250,
    tonsCoveredPerUnit: 500,
    doseMode: 'single',
    waterPricePer1000Gallons: 0,
  }
  program.chopping = { basis: 'acre', rate: 55 }
  program.trucking = { mode: 'adjusted_ton_miles', adjustedTonRate: 4, perMile: 1.5 }
  program.fuelSurcharge = { basis: 'percent_trucking', rate: 10 }

  const costs = calculatePgcil(
    { adjustedTons: 30, straightTons: 25, acres: 2, miles: 10 },
    program,
  )
  assert.equal(costs.packing, 300)
  assert.equal(costs.cover, 150)
  assert.equal(costs.inoculant, 15)
  assert.equal(costs.labour, 120)
  assert.equal(costs.electricity, undefined)
  assert.equal(costs.chopping, 110)
  assert.equal(costs.swathing, 0)
  assert.equal(costs.merging, 0)
  assert.equal(costs.other, 0)
  assert.deepEqual(costs.extras, [])
  assert.equal(costs.trucking, 135)
  assert.equal(costs.fuelSurcharge, 13.5)
  assert.equal(costs.total, 843.5)
  assert.equal(costs.rates.packingPerHour, 100)
  assert.equal(costs.rates.coveringPerTon, 5)
  program.electricityDetail = { mode: 'shore', shoreBillPerHour: 40 }
  assert.equal(
    calculatePgcil({ adjustedTons: 30, straightTons: 25, acres: 2, miles: 10 }, program).total,
    costs.total,
  )

  program.trucking = { mode: 'straight_ton_miles', straightTonRate: 3, perMile: 2 }
  assert.equal(calculatePgcil({ adjustedTons: 30, straightTons: 25, miles: 10 }, program).trucking, 95)
  program.trucking = { mode: 'flat_load', flatPerLoad: 250 }
  assert.equal(calculatePgcil({ adjustedTons: 30, straightTons: 25, miles: 10 }, program).trucking, 250)

  const priced = defaultSilageProgram()
  priced.swathing = { basis: 'adjusted_ton', rate: 2 }
  priced.merging = { basis: 'straight_ton', rate: 1 }
  priced.trucking = { mode: 'flat_load', flatPerLoad: 100 }
  priced.extras = [
    { id: 'wait', name: 'Wait time', method: 'flat_load', rate: 20 },
    { id: 'fuel', name: 'Extra fuel', method: 'percent_trucking', rate: 10 },
    { id: 'road', name: 'Road', method: 'adjusted_ton_miles', rate: 1, perMile: 0.5 },
  ]
  const extraCosts = calculatePgcil({ adjustedTons: 10, straightTons: 8, acres: 2, miles: 5 }, priced)
  assert.equal(extraCosts.swathing, 20)
  assert.equal(extraCosts.merging, 8)
  assert.equal(extraCosts.trucking, 100)
  assert.equal(extraCosts.extras.find((row) => row.id === 'wait').amount, 20)
  assert.equal(extraCosts.extras.find((row) => row.id === 'fuel').amount, 10)
  assert.equal(extraCosts.extras.find((row) => row.id === 'road').amount, 12.5)
  assert.equal(extraCosts.other, 42.5)
  assert.equal(
    extraCosts.total,
    Math.round(
      (extraCosts.packing +
        extraCosts.chopping +
        extraCosts.swathing +
        extraCosts.merging +
        extraCosts.trucking +
        extraCosts.cover +
        extraCosts.inoculant +
        extraCosts.labour +
        extraCosts.fuelSurcharge +
        extraCosts.other) *
        100,
    ) / 100,
  )
  const kept = figuring.normalizeProgram({
    extras: [{ id: 'blank', name: '', method: 'mile', rate: 0, perMile: 0 }],
  })
  assert.equal(kept.extras.length, 1)
  assert.equal(kept.extras[0].method, 'mile')
  assert.equal(kept.swathing.rate, 0)
  assert.equal(kept.merging.basis, 'adjusted_ton')

  const owned = figuring.equipmentPerHour({
    costMode: 'owned',
    purchasePrice: 100000,
    salvageValue: 20000,
    expectedLifeYears: 10,
    annualHoursOfUse: 1000,
    maintenanceCostPerHour: 2,
    operatingCostPerHour: 5,
    unitCount: 2,
  })
  assert.equal(owned, 30)
  assert.equal(figuring.defaultGallonsPerTon('single'), 0.25 / 1.12)
})

test('silage ignores loader and mill; HMC still counts them', () => {
  const program = defaultSilageProgram()
  program.labourDetail = {
    hoursBasis: 'total_estimate',
    estimatedTotalHours: 10,
    estimatedTotalTons: 100,
    useActualCampaign: false,
    roles: [
      { id: 'packer', label: 'Packer operator(s)', headcount: 1, wagePerHour: 10, hoursAdjust: 0 },
      { id: 'loader', label: 'Loader operator(s)', headcount: 1, wagePerHour: 50, hoursAdjust: 0 },
      { id: 'mill', label: 'Mill operator (if any)', headcount: 1, wagePerHour: 40, hoursAdjust: 0 },
    ],
  }
  program.loaderEquipment = { costMode: 'lease', leasePricePerHour: 80, unitCount: 1, label: 'Loader' }
  program.grindEquipment = { costMode: 'lease', leasePricePerHour: 20, unitCount: 1, label: 'Mill' }
  const silage = calculatePgcil({ adjustedTons: 100, straightTons: 100, acres: 0, miles: 0 }, program)
  assert.equal(silage.labour, 100)
  assert.equal(silage.total, 100)
  assert.equal(figuring.normalizeProgram(program).labourDetail.roles.some((role) => role.id === 'loader'), false)
  assert.equal(figuring.normalizeProgram(program).labourDetail.roles.some((role) => role.id === 'mill'), false)

  const hmc = figuring.calculateHmcPgcil(figuring.normalizeProgram(program, { keepCrew: true }))
  assert.equal(hmc.labourPerTon, 10)
  assert.equal(hmc.loaderPerTon, 8)
  assert.equal(hmc.grindMillPerTon, 2)
  assert.equal(defaultSilageProgram().labourDetail.roles.map((role) => role.id).join(','), 'packer,scalehouse')
})

test('an added labour position is paid on every commodity', () => {
  const program = defaultSilageProgram()
  program.labourDetail.hoursBasis = 'total_estimate'
  program.labourDetail.estimatedTotalHours = 10
  program.labourDetail.estimatedTotalTons = 100
  program.labourDetail.useActualCampaign = false
  program.labourDetail.roles[0].headcount = 1
  program.labourDetail.roles[0].wagePerHour = 10
  const added = figuring.newLabourRole('Rake hand')
  added.headcount = 2
  added.wagePerHour = 15
  program.labourDetail.roles.push(added)
  const costs = calculatePgcil({ adjustedTons: 100, straightTons: 100, acres: 0, miles: 0 }, program)
  assert.equal(costs.labour, 400)
  const silage = figuring.normalizeProgram(program)
  assert.equal(silage.labourDetail.roles.some((role) => role.label === 'Rake hand' && role.custom), true)
  assert.equal(silage.labourDetail.roles.some((role) => role.id === 'loader'), false)
  const hmc = figuring.normalizeProgram(program, { keepCrew: true })
  assert.equal(hmc.labourDetail.roles.some((role) => role.label === 'Rake hand'), true)
  assert.equal(hmc.labourDetail.roles.some((role) => role.id === 'loader'), true)
  assert.equal(hmc.labourDetail.roles.some((role) => role.id === 'mill'), true)
  assert.equal(figuring.calculateHmcPgcil(hmc).labourPerTon, 4)
})

test('saved plastics and inoculant models fill a commodity', () => {
  let parts = figuring.normalizeParts({})
  const cover = figuring.savePart(parts, 'cover', {
    productName: '9 mil bunker',
    widthFt: 40,
    lengthFt: 100,
    costPerRollWithShipping: 400,
  })
  parts = cover.parts
  assert.equal(parts.covers.length, 1)
  const renamed = figuring.savePart(parts, 'cover', { ...cover.part, costPerRollWithShipping: 450 })
  parts = renamed.parts
  assert.equal(parts.covers.length, 1)
  assert.equal(parts.covers[0].costPerRollWithShipping, 450)

  const program = defaultSilageProgram()
  figuring.applyPart(program, 'cover', renamed.part)
  assert.equal(program.plasticDetail.cover.productName, '9 mil bunker')
  assert.equal(program.plasticDetail.cover.costPerRollWithShipping, 450)
  assert.equal(program.plasticDetail.coverPartId, renamed.part.id)
  const covered = calculatePgcil({ adjustedTons: 100 }, program)
  assert.equal(covered.rates.coveringPerTon, 450 / ((40 * 100 * 45) / 2000))

  const first = figuring.savePart(parts, 'inoculant', {
    company: 'Lallemand',
    productName: 'Biotal',
    unitLabel: 'pail',
    pricePerUnit: 250,
    tonsCoveredPerUnit: 500,
    waterGallonsPerUnit: 110,
    doseMode: 'single',
  })
  parts = first.parts
  const second = figuring.savePart(parts, 'inoculant', {
    company: 'Lallemand',
    productName: 'Biotal II',
    pricePerUnit: 300,
    tonsCoveredPerUnit: 400,
    doseMode: 'double',
  })
  parts = second.parts
  assert.equal(parts.inoculants.length, 2)
  assert.equal(figuring.partLabel('inoculant', second.part), 'Lallemand — Biotal II')
  figuring.applyPart(program, 'inoculant', second.part)
  assert.equal(program.inoculantDetail.company, 'Lallemand')
  assert.equal(program.inoculantDetail.productName, 'Biotal II')
  assert.equal(program.inoculantDetail.pricePerUnit, 300)
  assert.equal(program.inoculantDetail.doseMode, 'double')
  program.inoculantDetail.doseMode = 'single'
  const resaved = figuring.savePart(parts, 'inoculant', { ...program.inoculantDetail, id: program.inoculantDetail.partId })
  assert.equal(resaved.parts.inoculants.length, 2)
  assert.equal(resaved.parts.inoculants.find((item) => item.productName === 'Biotal').doseMode, 'single')
  assert.equal(resaved.parts.inoculants.find((item) => item.productName === 'Biotal II').doseMode, 'single')

  const barrier = figuring.savePart(resaved.parts, 'barrier', {
    productName: 'Clear barrier',
    widthFt: 20,
    lengthFt: 50,
    costPerRollWithShipping: 100,
  })
  figuring.applyPart(program, 'barrier', barrier.part)
  assert.equal(program.plasticDetail.oxygenBarrierEnabled, true)
  assert.equal(program.plasticDetail.oxygenBarrier.productName, 'Clear barrier')
  figuring.clearPartLink(program, 'cover')
  assert.equal(program.plasticDetail.coverPartId, '')
  assert.equal(program.plasticDetail.cover.costPerRollWithShipping, 450)

  const biotal = resaved.parts.inoculants.find((item) => item.productName === 'Biotal')
  const branched = figuring.savePart(resaved.parts, 'inoculant', {
    id: biotal.id,
    company: 'Lallemand',
    productName: 'Biotal Plus',
    pricePerUnit: 10,
    tonsCoveredPerUnit: 100,
  })
  assert.equal(branched.parts.inoculants.length, 3)
  assert.equal(branched.parts.inoculants.find((item) => item.id === biotal.id).productName, 'Biotal')
  assert.equal(branched.part.productName, 'Biotal Plus')
  assert.notEqual(branched.part.id, biotal.id)
})

test('dropping a lab test rematches the load to the other sample', () => {
  const arrived = excelSerialToLocalIso(46298.5)
  const later = new Date(Date.parse(arrived) + 3 * 60 * 60 * 1000).toISOString()
  const loads = [
    {
      id: '1',
      ticketNumber: '1',
      customer: 'Bath Home Sprinkler',
      tons: 30,
      arrivedAt: arrived,
    },
  ]
  const samples = [
    {
      labNumber: '1',
      sampleId: 'BATH HOME 9 AM',
      moisturePct: 80,
      dryMatterPct: 20,
      sampledAt: arrived,
      parsedId: { growerHint: 'BATH HOME', fieldHint: '', time: '9:00 AM', raw: '' },
    },
    {
      labNumber: '2',
      sampleId: 'BATH HOME 12 PM',
      moisturePct: 64,
      dryMatterPct: 36,
      sampledAt: later,
      parsedId: { growerHint: 'BATH HOME', fieldHint: '', time: '12:00 PM', raw: '' },
    },
  ]
  const first = matchScaleLoads({ loads, samples, mode: 'nearest' })
  assert.equal(first.assignments[0].sampleId, 'BATH HOME 9 AM')
  const next = matchScaleLoads({
    loads,
    samples,
    mode: 'nearest',
    excludedSampleIds: ['BATH HOME 9 AM'],
  })
  assert.equal(next.assignments[0].sampleId, 'BATH HOME 12 PM')
  assert.equal(next.assignments[0].moisturePct, 64)

  const catalog = require('./scaleTickets.cjs').catalogLabSamples(samples, loads)
  const rematched = figuring.rematchLoads(
    loads.map((load) => ({ ...load, wetTons: load.tons })),
    catalog,
    ['BATH HOME 9 AM'],
  )
  assert.equal(rematched[0].sample.sampleId, 'BATH HOME 12 PM')
})

test('field mileage follows the selected pile scale, and acres split by pay tons', () => {
  const fields = [
    {
      id: 'bath',
      name: 'Bath Home Sprinkler',
      acres: 80,
      year: '2026',
      lat: 40.5,
      lng: -101.5,
      pileScaleId: 'quail',
      routeMiles: 12.4,
      milesManual: '',
    },
    {
      id: 'bath-old',
      name: 'Bath Home Sprinkler',
      acres: 10,
      year: '2025',
      routeMiles: 4,
      milesManual: '',
    },
  ]
  const piles = [{ id: 'quail', name: 'Quail scale', lat: 40.7, lng: -101.3 }]
  const routed = figuring.mileageForLoad({ customer: 'Bath Home Sprinkler' }, fields, '2026')
  assert.equal(routed.miles, 12.4)
  assert.equal(routed.source, 'route')
  assert.equal(routed.field.pileScaleId, piles[0].id)

  fields[0].milesManual = 9
  const manual = figuring.mileageForLoad({ customer: 'Bath Home Sprinkler' }, fields, '2026')
  assert.equal(manual.miles, 9)
  assert.equal(manual.source, 'manual')
  assert.notEqual(manual.miles, figuring.straightLineMiles(fields[0], piles[0]))

  const lines = [
    { ticketNumber: '1', customer: 'Bath Home Sprinkler', payTons: 30, arrivedAt: '2026-09-25T10:00:00.000Z' },
    { ticketNumber: '2', customer: 'Bath Home Sprinkler', payTons: 10, arrivedAt: '2026-09-25T11:00:00.000Z' },
  ]
  const shares = figuring.acreShares(lines, fields, () => '2026')
  assert.equal(shares.get('1'), 60)
  assert.equal(shares.get('2'), 20)

  const imported = figuring.parseScoutingTable(
    'field,acres,lat,lng,year\nKraft Linear,140,40.58,-101.54,2026',
  )
  assert.equal(imported[0].name, 'Kraft Linear')
  assert.equal(imported[0].acres, 140)
  assert.equal(imported[0].lat, 40.58)
  assert.equal(figuring.milesFromOsrm({ routes: [{ distance: 16093.44 }] }), 10)
  assert.equal(figuring.payTonsFor(25.7, 25.5, 'corn_silage'), 25.7 * (25.5 / 30))
})

test('a sample that fits two customers is not assigned', () => {
  const arrived = excelSerialToLocalIso(46298.4)
  const loads = [
    {
      id: 'g',
      ticketNumber: 'g',
      customer: 'gerritt hoogland q farm',
      tons: 12,
      arrivedAt: arrived,
    },
    {
      id: 'b',
      ticketNumber: 'b',
      customer: 'Bernie Hoogland 3T',
      tons: 20,
      arrivedAt: arrived,
    },
  ]
  const samples = [
    {
      labNumber: '9',
      sampleId: 'HOOGLAND 9:20 PM',
      moisturePct: 57.3,
      dryMatterPct: 42.7,
      sampledAt: arrived,
      parsedId: { growerHint: 'HOOGLAND', fieldHint: '', time: '9:20 PM', raw: '' },
    },
  ]
  const { assignments, unmatched } = matchScaleLoads({ loads, samples, mode: 'nearest' })
  assert.equal(assignments.length, 0)
  assert.equal(unmatched.length, 2)
})
