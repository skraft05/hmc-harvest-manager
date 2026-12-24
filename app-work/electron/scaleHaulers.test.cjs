/**
 * Hauler company and truck profiles made from a scale file. Made-up data only.
 * node --test app-work/electron/scaleHaulers.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const Scale = require('../src/cass/scaleImport.cjs')
const Info = require('../src/cass/missingInfo.cjs')
const Haulers = require('../src/cass/scaleHaulers.cjs')

/** Both stores, with the actions the main window has. */
function stores(main = {}) {
  let ids = 0
  const state = { truckingCompanies: [], truckUnits: [], drivers: [], loads: [], ...main }
  const add = (list, prefix) => (item) => {
    const made = { id: `${prefix}${(ids += 1)}`, active: true, ...item }
    state[list] = [...state[list], made]
    return made
  }
  const update = (list) => (id, patch) => { state[list] = state[list].map((item) => (item.id === id ? { ...item, ...patch } : item)) }
  const cass = { harvests: Object.fromEntries(['hmc', ...M.CASS_IDS].map((id) => [id, { loads: [], assign: {}, held: [] }])), fields: [], contracts: [], pricing: {}, profileDismissals: [] }
  const api = { addCompany: add('truckingCompanies', 'c'), updateCompany: update('truckingCompanies'), addUnit: add('truckUnits', 'u'), updateUnit: update('truckUnits') }
  const save = (tickets) => Scale.saveTickets(cass, Scale.routeTickets(tickets).byCommodity, { hmcLoads: state.loads, newId: () => `h${(ids += 1)}`, whenText: () => '' })
  const create = (tickets, saved) => {
    const day = Haulers.harvestDayRows(tickets.filter((item) => item.commodity === 'hmc'), state.loads, Scale.hmcKey)
    const rows = Info.savedRows(cass).filter((row) => saved.has(Scale.savedKey(row.commodity, row.ticketNumber)))
    const made = Haulers.createProfiles([...rows, ...day], { companies: state.truckingCompanies, units: state.truckUnits, dismissed: cass.profileDismissals }, api)
    Haulers.linkWaiting(cass, made.all)
    for (const { id, patch } of Haulers.harvestDayPatches(day, made.all)) update('loads')(id, patch)
    return [made.companies.length, made.units.length]
  }
  const missing = () => Info.missingInfo(Info.savedRows(cass), { companies: state.truckingCompanies, units: state.truckUnits, fields: [], contracts: [], pricing: {} })
  const lines = (id = 'corn_silage') => M.presentHarvest({ commodity: id, harvest: cass.harvests[id], pricing: M.defaultPricing(id), contracts: [], growers: [], fields: [], truckingCompanies: state.truckingCompanies, truckUnits: state.truckUnits }).lines
  return { state, cass, save, missing, lines, create, run: (tickets) => create(tickets, save(tickets).saved) }
}
const ticket = (ticketNumber, haulerName, truckNumber, commodity = 'corn_silage') => ({ ticketNumber, haulerName, truckNumber, commodity, customer: 'Willowdale East', arrivedAt: '2026-09-09T15:00:00.000Z', tons: 25 })
const FILE = [ticket('501', 'Comet Hauling', '07'), ticket('502', 'Comet Hauling', '7', 'dry_corn'), ticket('503', 'Demo Trucking', '12'), ticket('504', 'Demo Trucking', '7'), ticket('505', 'Comet Hauling', '31', 'hmc'), ticket('506', '', '', 'hmc')]

test('a file makes one profile for each new company and truck, and links its loads', () => {
  const at = stores()
  assert.deepEqual(at.run(FILE), [2, 4])
  const [comet, demo] = at.state.truckingCompanies
  assert.deepEqual(at.state.truckUnits.map((unit) => [unit.companyId, M.truckKey(unit.truckNumber)]).sort(), [[comet.id, '7'], [comet.id, '31'], [demo.id, '12'], [demo.id, '7']].sort())
  assert.deepEqual(at.lines().map((line) => line.truckingCompanyId), [comet.id, demo.id, demo.id])
  const [waiting] = at.cass.harvests.hmc.held
  assert.equal(waiting.load.truckingCompanyId, comet.id)
  assert.equal(at.state.truckUnits.find((unit) => unit.id === waiting.load.truckUnitId).truckNumber, '31')
  assert.equal(M.companyProfileReady(comet), false, 'still flagged until contact details are typed')
  const missing = at.missing()
  assert.deepEqual([missing.haulers.map((item) => [item.name, item.count]), missing.trucks.length, missing.growers.length], [[['', 1]], 0, 1])
  assert.deepEqual(at.run(FILE), [0, 0])
})

test('loads saved before profiles were made are linked by importing the file again', () => {
  const at = stores()
  at.save(FILE)
  at.cass.harvests.corn_silage.loads[0].moisturePct = 61.5
  const before = structuredClone(at.cass.harvests)
  assert.deepEqual(at.lines().map((line) => line.truckingCompanyId), ['', '', ''])
  assert.deepEqual(at.run(FILE), [2, 4])
  assert.ok(at.lines().every((line) => line.truckingCompanyId))
  assert.deepEqual(at.cass.harvests.corn_silage.loads, before.corn_silage.loads)
  assert.equal(at.cass.harvests.hmc.held.length, 2)
})

test('spellings that differ in case, spacing, or punctuation are one company and one truck', () => {
  const at = stores()
  assert.deepEqual(at.run([ticket('1', 'Q&V Hauling', 'T-12'), ticket('2', 'q & v  hauling', 'T 12'), ticket('3', 'Q. & V. Hauling', 't12')]), [1, 1])
  assert.equal(new Set(at.lines().map((line) => line.truckingCompanyId)).size, 1)
  assert.deepEqual([at.missing().haulers, at.missing().trucks], [[], []])
})

test('what a person decided is kept', () => {
  const at = stores({
    truckingCompanies: [{ id: 'mine', name: 'Comet LLC', phone: '555', active: true, scaleAliases: ['Comet Hauling'] }, { id: 'old', name: 'Retired Hauling', active: false }],
    truckUnits: [{ id: 'other', companyId: 'old', truckNumber: '31', active: true }],
  })
  at.cass.profileDismissals = ['hauler:not ours']
  const file = [...FILE, ticket('507', 'Retired Hauling', '40'), ticket('508', 'Not Ours', '41'), ticket('509', 'N/A', '42'), ticket('510', 'Wrong Name', '43')]
  at.save(file)
  at.cass.harvests.corn_silage.assign['510'] = { truckingCompanyId: 'mine' }
  at.cass.harvests.hmc.held[1].load = { ...at.cass.harvests.hmc.held[1].load, haulerName: 'Demo Trucking', truckingCompanyId: 'mine', truckingCompanyName: 'Comet LLC' }
  at.run(file)
  assert.deepEqual(at.state.truckingCompanies.map((item) => item.name), ['Comet LLC', 'Retired Hauling', 'Demo Trucking'])
  assert.equal(at.state.truckingCompanies[0].phone, '555')
  assert.deepEqual(at.state.truckUnits.filter((unit) => ['40', '41', '42'].includes(unit.truckNumber)), [])
  assert.equal(at.state.truckUnits.find((unit) => unit.truckNumber === '43').companyId, 'mine')
  assert.notEqual(at.cass.harvests.hmc.held[0].load.truckUnitId, 'other', "another company's truck is not used")
  assert.equal(at.cass.harvests.hmc.held[1].load.truckingCompanyId, 'mine')
})

test('a matched waiting ticket keeps the name of its company on the next import', () => {
  const at = stores({ truckingCompanies: [{ id: 'mine', name: 'Comet LLC', scaleAliases: ['Comet Hauling'] }] })
  at.run(FILE)
  at.run(FILE)
  assert.equal(at.cass.harvests.hmc.held[0].load.truckingCompanyName, 'Comet LLC')
})

test('a truck with no hauler is saved alone and joins its company when a file names one', () => {
  const at = stores()
  assert.deepEqual(at.run([ticket('1', '', '26')]), [0, 1])
  assert.equal(at.missing().trucks.length, 1, 'its owner is still asked for')
  assert.deepEqual(at.run([ticket('2', 'Comet Hauling', '26')]), [1, 0])
  assert.equal(at.state.truckUnits[0].companyId, at.state.truckingCompanies[0].id)
})

test('an HMC load already on Harvest Day gets only its blanks, and not when it differs or is settled', () => {
  const at = stores({ loads: [{ id: 'a', ticketNumber: '901' }, { id: 'b', ticketNumber: '902', truckNumber: '88' }, { id: 'c', ticketNumber: '903', settledAt: 'x' }] })
  at.run(['901', '902', '903'].map((number) => ticket(number, 'Comet Hauling', '31', 'hmc')))
  const [a, b, c] = at.state.loads
  assert.deepEqual([a.truckingCompanyName, a.truckNumber, a.truckingCompanyId, a.truckUnitId], ['Comet Hauling', '31', at.state.truckingCompanies[0].id, at.state.truckUnits[0].id])
  assert.deepEqual([b, c], [{ id: 'b', ticketNumber: '902', truckNumber: '88' }, { id: 'c', ticketNumber: '903', settledAt: 'x' }])
})

test('close names are offered as possible duplicates and never merged alone', () => {
  for (const [a, b] of [['Comet Hauling', 'Comet Trucking LLC'], ['Anderson Hauling', 'Andersen Hauling'], ['Rill', 'Rill Family Transport']]) assert.ok(Haulers.looksAlike(a, b), `${a} / ${b}`)
  for (const [a, b] of [['QX Farms', 'JD Farms'], ['Demo Trucking', 'Comet Trucking'], ['Route 101 Hauling', 'Route 102 Hauling']]) assert.ok(!Haulers.looksAlike(a, b), `${a} / ${b}`)
  const at = stores()
  assert.deepEqual(at.run([ticket('1', 'Anderson Hauling', '1'), ticket('2', 'Andersen Hauling', '1')]), [2, 2])
  const [pair] = Haulers.possibleDuplicates(at.state.truckingCompanies)
  assert.deepEqual(Haulers.possibleDuplicates(at.state.truckingCompanies, [pair.key]), [])
})

test('combining moves names, trucks, drivers, and open loads, and leaves settled ones', () => {
  const at = stores()
  const file = [ticket('1', 'Anderson Hauling', '1'), ticket('2', 'Andersen Hauling', '01'), ticket('3', 'Andersen Hauling', '5'), ticket('4', 'Andersen Hauling', '01', 'hmc')]
  at.run(file)
  const [keep, drop] = at.state.truckingCompanies
  const [own, twin, five] = at.state.truckUnits
  Object.assign(drop, { phone: '555' })
  at.state.drivers = [{ id: 'd', companyId: drop.id, truckUnitId: twin.id }]
  at.state.loads = [{ id: 'x', truckingCompanyId: drop.id, truckUnitId: twin.id }, { id: 'y', truckingCompanyId: drop.id, settledAt: 'x' }]
  at.cass.harvests.corn_silage.assign = { 3: { truckingCompanyId: drop.id }, 9: { truckingCompanyId: drop.id, settled: true } }
  at.cass.pricing.dry_corn = { defaultTruckingCompanyId: drop.id }
  const done = Haulers.combineMain(at.state, keep.id, drop.id)
  Object.assign(at.state, done.state)
  Haulers.combineCass(at.cass, keep, drop.id, done.units)
  assert.equal(at.state.truckingCompanies[0].phone, '555')
  assert.deepEqual(at.state.truckUnits.filter((unit) => unit.active).map((unit) => [unit.id, unit.companyId]), [[own.id, keep.id], [five.id, keep.id]])
  assert.deepEqual(at.state.drivers, [{ id: 'd', companyId: keep.id, truckUnitId: own.id }])
  assert.deepEqual(at.state.loads.map((load) => load.truckingCompanyId), [keep.id, drop.id])
  assert.deepEqual(Object.values(at.cass.harvests.corn_silage.assign).map((item) => item.truckingCompanyId), [keep.id, drop.id])
  assert.deepEqual([at.cass.harvests.hmc.held[0].load.truckingCompanyId, at.cass.harvests.hmc.held[0].load.truckUnitId], [keep.id, own.id])
  assert.equal(at.cass.pricing.dry_corn.defaultTruckingCompanyId, keep.id)
  assert.ok(at.lines().every((line) => line.truckingCompanyId === keep.id))
  assert.deepEqual(Haulers.possibleDuplicates(at.state.truckingCompanies), [])
  assert.deepEqual(at.run(file), [0, 0], 'the next import knows both names')
})
