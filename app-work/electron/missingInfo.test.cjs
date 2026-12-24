/**
 * The questions asked after a scale import, and what each answer changes.
 * node --test app-work/electron/missingInfo.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const Scale = require('../src/cass/scaleImport.cjs')
const Info = require('../src/cass/missingInfo.cjs')
const { customerWithoutCommodity, commodityInCustomer } = require('../src/cass/commodities.cjs')

const HEADER = ['Ticket Time', 'Ticket Number', 'Truck Number', 'Hauler', 'Customer', 'Product', 'Net', 'Quantity', 'Units']
const row = (ticket, product, customer, truck = '12', hauler = 'Comet Hauling') => [46290.5, ticket, truck, hauler, customer, product, 50000, 25, 'Tons']

function saved(rows, extra = {}) {
  const draft = { harvests: Object.fromEntries(['hmc', ...M.CASS_IDS].map((id) => [id, { loads: [], assign: {}, held: [] }])), fields: [], contracts: [], pricing: {}, ...extra }
  let ids = 0
  const { tickets } = Scale.readScaleSheets([{ name: 'S', rows: [HEADER, ...rows] }])
  Scale.saveTickets(draft, Scale.routeTickets(tickets).byCommodity, { newId: () => `id${(ids += 1)}`, whenText: () => '' })
  return draft
}
const ask = (draft, ctx = {}, split) => Info.missingInfo(Info.savedRows(draft), { fields: draft.fields, contracts: draft.contracts, pricing: draft.pricing, ...ctx }, split)
const MIXED = [
  row(1, 'HMC', 'Rill Farm East', '', ''),
  row(2, 'Corn Silage', 'Rill Farm East'),
  row(3, 'Dry Corn', 'Rill Farm West'),
  row(4, 'Silage', 'Rill Farm East Sorghum', '14'),
]

test('each missing thing is asked once for every load that has it', () => {
  const missing = ask(saved(MIXED))
  assert.deepEqual(missing.haulers.map((item) => [item.name, item.count]), [['Comet Hauling', 3], ['', 1]])
  assert.deepEqual(missing.growers.map((item) => [item.name, item.count]), [['Rill Farm', 4]])
  assert.deepEqual(missing.growers[0].commodities, { hmc: 1, corn_silage: 1, dry_corn: 1, sorghum_silage: 1 })
  assert.deepEqual(missing.fields.map((item) => [item.onTicket, item.count]), [['Rill Farm East', 3], ['Rill Farm West', 1]])
  assert.deepEqual(missing.trucks.map((item) => [item.name, item.count]), [['12', 2], ['14', 1]])
})

test('one grower answer fills the grower on its loads in every commodity', () => {
  const draft = saved(MIXED)
  const [item] = ask(draft).growers
  const grower = { id: 'g1', name: 'R & Sons' }
  grower.scaleAliases = Info.growerAliases(grower, item.customers, [grower])
  Info.setGrower(draft, item, grower)
  assert.equal(draft.harvests.hmc.held[0].growerId, 'g1')
  for (const id of ['corn_silage', 'dry_corn', 'sorghum_silage']) {
    const { lines } = M.presentHarvest({ commodity: id, harvest: draft.harvests[id], pricing: M.defaultPricing(id), contracts: [], growers: [grower], fields: [] })
    assert.equal(lines[0].growerId, 'g1', id)
  }
  const after = ask(draft, { growers: [grower] })
  assert.deepEqual(after.growers, [])
  assert.equal(after.fields.find((field) => field.onTicket === 'Rill Farm East').growerId, 'g1')
})

test('a group can be answered one customer at a time', () => {
  const draft = saved(MIXED)
  const [group] = ask(draft).growers
  assert.equal(group.canSplit, true)
  assert.deepEqual(ask(draft, {}, new Set([group.key])).growers.map((item) => item.name).sort(), ['Rill Farm East', 'Rill Farm West'])
})

test('hauler, truck, and field answers reach every load, and are known in the next file', () => {
  const draft = saved(MIXED)
  const company = { id: 't1', name: 'Comet LLC', scaleAliases: ['Comet Hauling'] }
  const blank = ask(draft).haulers.find((item) => item.unnamed)
  Info.setHauler(draft, blank, company)
  assert.equal(draft.harvests.hmc.held[0].load.truckingCompanyId, 't1')
  const ctx = { companies: [company], growers: [{ id: 'g1', name: 'Rill Farm' }] }
  assert.deepEqual(ask(draft, ctx).haulers, [])
  assert.deepEqual(ask(draft, ctx).trucks.map((item) => item.companyId), ['t1', 't1'])
  const units = [{ id: 'u1', companyId: 't1', truckNumber: '12' }, { id: 'u2', companyId: 't1', truckNumber: '14' }]
  assert.deepEqual(ask(draft, { ...ctx, units }).trucks, [])

  const field = { id: 'f1', name: 'East', growerId: 'g1' }
  draft.fields.push(field)
  const item = { ...ask(saved(MIXED), ctx).fields.find((row) => row.onTicket === 'Rill Farm East') }
  assert.equal(item.name, 'East')
  Info.setField(draft, item, field)
  assert.equal(draft.harvests.corn_silage.assign[2].fieldId, 'f1')
  assert.equal(draft.harvests.sorghum_silage.assign[4].fieldId, 'f1')
  assert.equal(draft.harvests.hmc.held[0].load.scaleFieldName, 'East')
  assert.deepEqual(ask(draft, ctx).fields.map((row) => row.onTicket), ['Rill Farm West'])
})

test('an answer never replaces what is already chosen, and settled loads are left alone', () => {
  const draft = saved(MIXED)
  const item = ask(draft).fields.find((row) => row.onTicket === 'Rill Farm East')
  draft.harvests.corn_silage.assign[2] = { fieldId: 'mine' }
  draft.harvests.sorghum_silage.assign[4] = { settledAt: '2026-10-01' }
  Info.setField(draft, item, { id: 'f1', name: 'East' })
  assert.equal(draft.harvests.corn_silage.assign[2].fieldId, 'mine')
  assert.equal(draft.harvests.sorghum_silage.assign[4].fieldId, undefined)
})

test('a skipped item is not asked, and leaving loses nothing', () => {
  const draft = saved(MIXED)
  const [item] = ask(draft).haulers
  assert.ok(!ask(draft, { dismissed: [item.key] }).haulers.some((row) => row.key === item.key))
  assert.equal(draft.harvests.corn_silage.loads.length, 1)
})

test('values are asked by the commodity, checked, and never filled in for anyone', () => {
  const draft = saved(MIXED)
  const values = Info.missingValues(draft)
  assert.deepEqual(values.map((group) => [group.commodity, group.asks.map((one) => one.key)]), [['hmc', ['testedMoisture', 'testedBushelWeight']], ['dry_corn', ['moisturePct']]])
  const [moisture] = values[1].asks
  assert.equal(Info.setValue(draft, 'dry_corn', '3', moisture, '170'), false)
  assert.equal(draft.harvests.dry_corn.loads[0].moisturePct, undefined)
  assert.equal(Info.setValue(draft, 'dry_corn', '3', moisture, '17'), true)
  assert.deepEqual([draft.harvests.dry_corn.loads[0].moisturePct, draft.harvests.dry_corn.loads[0].moistureSource], [17, 'typed'])
  assert.deepEqual(Info.missingValues(draft).map((group) => group.commodity), ['hmc'])
})

test('commodity words in a scale customer are not part of the grower', () => {
  assert.equal(customerWithoutCommodity('HMC Rill Farm East'), 'Rill Farm East')
  assert.equal(customerWithoutCommodity('Rill Farm Corn Silage 40'), 'Rill Farm 40')
  assert.equal(customerWithoutCommodity('Sorghum'), 'Sorghum')
  assert.equal(commodityInCustomer('Rill Sorghum'), 'sorghum_silage')
  assert.equal(commodityInCustomer('Rill Sorghum and Alfalfa'), '')
})
