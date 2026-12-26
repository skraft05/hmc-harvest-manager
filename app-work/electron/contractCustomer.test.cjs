'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const M = require('../src/cass/cassMath.cjs')
const forms = require('../src/cass/contractForms.cjs')
const figuring = require('../src/harvest-day/figuring.cjs')
const { parseContractText } = require('../src/cass/contractImport.cjs')
const { buildReview, applyReview, defaultPicks } = require('../src/cass/importReview.cjs')

function program() {
  return figuring.defaultSilageProgram()
}

function harvest(loads) {
  return { loads, samples: [], holds: {}, excluded: {}, assign: {} }
}

const load = (ticket, customer, wetTons, dm) => ({
  ticketNumber: ticket,
  customer,
  arrivedAt: '2026-09-25T15:00:00.000Z',
  wetTons,
  dryMatterPct: dm,
  moisturePct: 100 - dm,
})

test('a new contract is the starting template until it has a price or the customer file is imported', () => {
  const template = forms.blankSilageContract('g1', 'corn_silage', 0, 'c-new', new Date(2026, 5, 1))
  assert.equal(template.live, false)
  const pricing = { ...M.defaultPricing('corn_silage'), growerPerPayTon: 40 }
  const figure = (contract) => M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bernie Hoogland', 30, 30)]),
    program: program(),
    pricing,
    contracts: [contract],
    growers: [{ id: 'g1', name: 'Bernie Hoogland' }],
  })
  const before = figure(template)
  assert.equal(before.lines[0].contractId, '')
  assert.equal(before.lines[0].growerAmount, 1200)
  assert.ok(Math.abs(before.lines[0].payTons - 30) < 1e-9)
  const typed = figure({ ...template, pricePerPayTon: 99 })
  assert.equal(typed.lines[0].contractId, 'c-new')
  assert.equal(typed.lines[0].growerAmount, 2970)

  const scan = parseContractText('Between Bernie Hoogland, (“Grower”)\nPricing: $55 / ton, standing at 35% dry matter\nSilage over 60% moisture will not be accepted.\nPreferred Payment Date: March 15th, 2027 ☑\nNumber of Acres Contracted: 10')
  assert.equal(scan.payTargetDmPct, 35)
  assert.equal(scan.maxMoisturePct, 60)
  assert.deepEqual(scan.customDueDates, ['2027-03-15'])
  const review = buildReview({ scan, grower: { id: 'g1', name: '' }, contract: template, commodity: 'corn_silage' })
  const applied = applyReview(review, defaultPicks(review), { grower: { id: 'g1' }, contract: template, commodity: 'corn_silage', now: new Date('2026-11-28T00:00:00Z') })
  const live = { ...template, ...applied.contractPatch }
  assert.equal(live.live, true)
  assert.equal(live.pricePerPayTon, 55)
  assert.equal(live.payTargetDmPct, 35)
  assert.equal(live.maxMoisturePct, 60)
  assert.equal(live.tranches.some((row) => row.payoutDueDate === '2027-03-15'), true)

  const after = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bernie Hoogland', 30, 40)]),
    program: program(),
    pricing,
    contracts: [live],
    growers: [{ id: 'g1', name: 'Bernie Hoogland' }],
  })
  assert.equal(after.lines[0].contractId, 'c-new')
  assert.equal(after.lines[0].growerPrice, 55)
  assert.ok(Math.abs(after.lines[0].payTons - 30 * (40 / 35)) < 1e-9)
  assert.equal(after.lines[0].overCap, false)
})

test('a missing imported value keeps the starting default, and the templates and HMC labels stay', () => {
  const template = forms.blankSilageContract('g1', 'alfalfa_silage', 0, 'c-hay', new Date(2026, 5, 1))
  const scan = parseContractText('Between Ada Farm, (“Grower”)\nAgreed dry hay base Price: $80 /dry ton\nNumber of Acres Contracted: 12')
  assert.equal(scan.payTargetDmPct, null)
  assert.equal(scan.maxMoisturePct, null)
  const review = buildReview({ scan, grower: { id: 'g1', name: '' }, contract: template, commodity: 'alfalfa_silage' })
  const applied = applyReview(review, defaultPicks(review), { grower: { id: 'g1' }, contract: template, commodity: 'alfalfa_silage' })
  assert.equal(applied.contractPatch.payTargetDmPct, undefined)
  assert.equal(applied.contractPatch.maxMoisturePct, undefined)
  assert.equal(forms.templateDefaults('alfalfa_silage').payTargetDmPct, 88)
  assert.equal(forms.templateDefaults('alfalfa_silage').maxMoisturePct, 66.9)
  assert.equal(forms.templateDefaults('corn_silage').payTargetDmPct, 30)
  assert.equal(forms.templateDefaults('corn_silage').maxMoisturePct, 68)
  const hmc = M.COMMODITIES.find((item) => item.id === 'hmc')
  assert.equal(hmc.label, 'High Moisture Corn')
  assert.equal(hmc.short, 'HMC')
  for (const name of Object.values(forms.TEMPLATE_FILES)) {
    assert.equal(fs.existsSync(path.join(__dirname, '../dist/templates', name)), true)
  }
})

test('a contract saved before this change still prices the load', () => {
  const out = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: harvest([load('1', 'Bernie Hoogland', 10, 30)]),
    program: program(),
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 1 },
    contracts: [{ id: 'c-old', growerId: 'g1', commodity: 'corn_silage', pricePerPayTon: 42, active: true }],
    growers: [{ id: 'g1', name: 'Bernie Hoogland' }],
  })
  assert.equal(out.lines[0].contractId, 'c-old')
  assert.equal(out.lines[0].growerAmount, 420)
})
