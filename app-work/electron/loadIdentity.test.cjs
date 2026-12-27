/**
 * Loads whose scale ticket number repeats: two locations, corrected loads, and
 * a scale that started its numbers again. Every name and number is invented.
 * node --test app-work/electron/loadIdentity.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const Scale = require('../src/cass/scaleImport.cjs')
const Identity = require('../src/cass/loadIdentity.cjs')
const Lab = require('../src/cass/labImport.cjs')

const HEADER = ['Ticket Time', 'Ticket Number', 'Truck', 'Hauler', 'Customer', 'Product', 'Net', 'Tons']
const GROWERS = [{ id: 'g1', name: 'Elm Farms' }, { id: 'g2', name: 'Oak Dairy' }]
const NORTH = { id: 'place-n', name: 'North', kind: 'scale', yard: '' }
const SOUTH = { id: 'place-s', name: 'South', kind: 'scale', yard: '' }

const row = ({ ticket = 5001, day = '09/14/2026', farm = 'Elm Farms', tons = 25, product = 'Corn Silage' } = {}) => [`${day} 10:15 AM`, ticket, 7, 'Pine Hauling', farm, product, tons * 2000, tons]
const file = (...rows) => Scale.routeTickets(Scale.readScaleSheets([{ name: 'Scale', rows: [HEADER, ...rows.map(row)] }]).tickets).byCommodity
const book = (...pileScales) => ({ pileScales, contracts: [], fields: [], labReview: [], harvests: Object.fromEntries(M.COMMODITIES.map((item) => [item.id, { loads: [], held: [], assign: {}, holds: {}, samples: [], moistureChoice: {} }])) })

let ids = 0
const save = (draft, byCommodity, more) => Scale.saveTickets(draft, byCommodity, { growers: GROWERS, newId: (kind) => `${kind}-${(ids += 1)}`, whenText: (iso) => iso, ...more })
const silage = (draft) => draft.harvests.corn_silage
const saved = (draft, id = 'corn_silage') => draft.harvests[id].loads.map((load) => [load.ticketNumber, load.customer, load.wetTons])
/** Save, giving every question the same answer: 'different', or the first load shown. */
function answered(draft, byCommodity, answer, more = {}) {
  const [asked] = Identity.planTickets(draft, byCommodity, { growers: GROWERS, ...more }).conflicts
  return save(draft, byCommodity, { ...more, answers: { [asked.key]: answer === 'same' ? asked.others[0].ref : 'different' } })
}

test('one number at two locations is two loads, without a question, and importing again changes nothing', () => {
  const draft = book(NORTH, SOUTH)
  const north = file({})
  const south = file({ farm: 'Oak Dairy', tons: 30 })
  save(draft, north, { place: 'place-n' })
  assert.deepEqual(save(draft, south, { place: 'place-s' }).conflicts, [])
  const both = [['5001', 'Elm Farms', 25], ['5001 (at South)', 'Oak Dairy', 30]]
  assert.deepEqual(saved(draft), both)
  for (const [tickets, place] of [[north, 'place-n'], [south, 'place-s']]) {
    const again = save(draft, tickets, { place })
    assert.deepEqual([again.conflicts, again.results.corn_silage.added], [[], 0])
  }
  assert.deepEqual(saved(draft), both)
})

test('even a load with the same farm, date and weight is its own load at another location', () => {
  const draft = book(NORTH, SOUTH)
  save(draft, file({}), { place: 'place-n' })
  save(draft, file({}), { place: 'place-s' })
  assert.equal(saved(draft).length, 2)
})

test('the location is asked only when there are several, and a file imported before is known', () => {
  const tickets = file({}).corn_silage
  assert.equal(Identity.asksLocation(book(NORTH), tickets), false)
  assert.equal(Identity.asksLocation(book(NORTH, { ...SOUTH, kind: 'pit' }), tickets), false)
  assert.equal(Identity.asksLocation(book({ ...NORTH, yard: 'Home' }, { ...SOUTH, yard: 'Home' }), tickets), false)
  // The only location is still remembered, so a second one can be added later.
  assert.equal(Identity.locationOfFile(book(NORTH), tickets), 'place-n')
  const draft = book(NORTH, SOUTH)
  assert.equal(Identity.asksLocation(draft, tickets), true)
  assert.equal(Identity.locationOfFile(draft, tickets), '')
  save(draft, file({}), { place: 'place-s' })
  assert.equal(Identity.locationOfFile(draft, tickets), 'place-s')
})

test('a location column in the file is used, and nothing is asked', () => {
  const rows = [[...HEADER, 'Location'], [...row(), 'North'], [...row({ farm: 'Oak Dairy' }), 'South']]
  const { tickets } = Scale.readScaleSheets([{ name: 'Scale', rows }])
  const draft = book(NORTH, SOUTH)
  assert.equal(Identity.asksLocation(draft, tickets), false)
  assert.deepEqual(save(draft, Scale.routeTickets(tickets).byCommodity).conflicts, [])
  assert.deepEqual(silage(draft).loads.map((load) => [load.ticketNumber, load.scalePlace]), [['5001', 'place-n'], ['5001 (at South)', 'place-s']])
})

for (const [name, change] of [
  ['farm', { farm: 'Oak Dairy' }],
  ['date', { day: '09/16/2026' }],
  ['weight', { tons: 31 }],
  ['commodity', { product: 'Sorghum Silage' }],
]) {
  test(`a repeated number with a different ${name} stops, inside a file and against a saved load`, () => {
    const inside = book()
    const [first] = save(inside, file({}, change)).conflicts
    assert.deepEqual([first.others[0].differs, first.others[0].inFile, saved(inside)], [[name], true, [['5001', 'Elm Farms', 25]]])

    const later = book()
    save(later, file({}))
    const before = structuredClone(later.harvests)
    const { conflicts, results } = save(later, file(change))
    assert.deepEqual(conflicts.map((item) => item.others[0].differs), [[name]])
    assert.equal(Object.values(results)[0].stopped, 1)
    assert.deepEqual([later.harvests.corn_silage.loads, later.harvests.sorghum_silage.loads], [before.corn_silage.loads, before.sorghum_silage.loads])
  })
}

test('a row repeated exactly counts once', () => {
  const { byCommodity, repeats } = Scale.routeTickets(Scale.readScaleSheets([{ name: 'Scale', rows: [HEADER, row(), row()] }]).tickets)
  assert.deepEqual([byCommodity.corn_silage.length, repeats], [1, 1])
})

test('a different load shares no grower, contract, field or moisture, and does not ask again', () => {
  const draft = book()
  save(draft, file({}))
  silage(draft).assign['5001'] = { contractId: 'k1', fieldId: 'f1' }
  silage(draft).samples.push({ id: 's', ticketNumber: '5001', moisturePct: 65, dryMatterPct: 35 })
  const later = file({ farm: 'Oak Dairy', tons: 30 })
  answered(draft, later, 'different')
  assert.deepEqual(saved(draft), [['5001', 'Elm Farms', 25], ['5001 (restarted)', 'Oak Dairy', 30]])
  assert.deepEqual(silage(draft).assign['5001'], { contractId: 'k1', fieldId: 'f1' })
  const { contractId, fieldId } = silage(draft).assign['5001 (restarted)'] || {}
  assert.deepEqual([contractId || '', fieldId || ''], ['', ''])
  assert.deepEqual(M.matchedLoads(silage(draft)).map(({ sample }) => sample?.moisturePct ?? null), [65, null])
  for (const tickets of [file({}), later, file({}, { farm: 'Oak Dairy', tons: 30 })]) assert.deepEqual(save(draft, tickets).conflicts, [])
  assert.equal(saved(draft).length, 2)
})

test('a third load with the number gets a number of its own too', () => {
  const draft = book()
  save(draft, file({}))
  answered(draft, file({ tons: 30 }), 'different')
  const [asked] = save(draft, file({ tons: 35 })).conflicts
  assert.equal(asked.others.length, 2)
  answered(draft, file({ tons: 35 }), 'different')
  assert.deepEqual(saved(draft).map(([ticket]) => ticket), ['5001', '5001 (restarted)', '5001 (restarted 2)'])
})

test('a corrected load takes the file and keeps its test; another farm drops the contract', () => {
  const draft = book()
  save(draft, file({}))
  silage(draft).assign['5001'] = { contractId: 'k1', fieldId: 'f1', truckingCompanyId: 'c1' }
  silage(draft).samples.push({ id: 's', ticketNumber: '5001', moisturePct: 65, dryMatterPct: 35 })
  answered(draft, file({ tons: 26 }), 'same')
  assert.deepEqual([saved(draft), silage(draft).assign['5001'].contractId], [[['5001', 'Elm Farms', 26]], 'k1'])
  answered(draft, file({ tons: 26, farm: 'Oak Dairy' }), 'same')
  assert.deepEqual(saved(draft), [['5001', 'Oak Dairy', 26]])
  assert.deepEqual([silage(draft).assign['5001'].contractId, silage(draft).assign['5001'].truckingCompanyId], [undefined, 'c1'])
  assert.equal(M.matchedLoads(silage(draft))[0].sample.moisturePct, 65)
  // The first file is older than the correction, so it neither asks nor undoes it.
  assert.deepEqual([save(draft, file({})).conflicts, saved(draft)], [[], [['5001', 'Oak Dairy', 26]]])
})

test('a corrected commodity moves the load and leaves nothing behind', () => {
  const draft = book()
  save(draft, file({}))
  silage(draft).samples.push({ id: 's', ticketNumber: '5001', moisturePct: 65, dryMatterPct: 35 })
  answered(draft, file({ product: 'Sorghum Silage' }), 'same')
  assert.deepEqual([saved(draft), silage(draft).samples, saved(draft, 'sorghum_silage')], [[], [], [['5001', 'Elm Farms', 25]]])
  assert.equal(M.matchedLoads(draft.harvests.sorghum_silage)[0].sample.moisturePct, 65)
})

test('a settled load is never changed, and the answer is remembered', () => {
  const draft = book()
  save(draft, file({}))
  silage(draft).assign['5001'] = { contractId: 'k1', settled: true }
  const later = file({ tons: 31 })
  assert.equal(save(draft, later).conflicts[0].others[0].settled, true)
  answered(draft, later, 'same')
  assert.deepEqual([saved(draft), save(draft, later).conflicts], [[['5001', 'Elm Farms', 25]], []])
  answered(draft, file({ tons: 32 }), 'different')
  assert.deepEqual(saved(draft).map(([ticket, , tons]) => [ticket, tons]), [['5001', 25], ['5001 (restarted)', 32]])
})

test('HMC: a saved load and a waiting one are both compared, and a new farm goes back to waiting', () => {
  const draft = book()
  const main = { id: 'l1', ticketNumber: '5001', growerId: 'g1', contractId: 'k1', date: '2026-09-14', createdAt: new Date('2026-09-14T10:15').toISOString(), deliveredTons: 25, testedMoisture: 27, testedBushelWeight: 54 }
  const hmcLoads = [main]
  const later = file({ product: 'HMC', farm: 'Oak Dairy', tons: 30 })
  assert.deepEqual(save(draft, file({ product: 'HMC' }), { hmcLoads }).conflicts, [])
  assert.deepEqual(save(draft, later, { hmcLoads }).conflicts[0].others[0].differs, ['farm', 'weight'])

  const apart = structuredClone(draft)
  assert.deepEqual(answered(apart, later, 'different', { hmcLoads }).fill, [])
  const [entry] = apart.harvests.hmc.held
  assert.deepEqual([entry.ticketNumber, entry.growerId, entry.contractId, entry.load.testedMoisture, entry.load.deliveredTons], ['5001 (restarted)', 'g2', '', null, 30])
  assert.deepEqual(save(apart, later, { hmcLoads }).conflicts, [])

  const moved = answered(draft, later, 'same', { hmcLoads })
  assert.deepEqual([moved.remove, Scale.correctedLoads(hmcLoads, moved)], [['l1'], []])
  const [waiting] = draft.harvests.hmc.held
  assert.deepEqual([waiting.growerId, waiting.contractId, waiting.load.testedMoisture, waiting.load.deliveredTons], ['g2', '', 27, 30])
})

test('HMC: a corrected weight fills the tons of the saved load', () => {
  const draft = book()
  const hmcLoads = [{ id: 'l1', ticketNumber: '5001', growerId: 'g1', date: '2026-09-14', deliveredTons: 25 }]
  const out = answered(draft, file({ product: 'HMC', tons: 26 }), 'same', { hmcLoads })
  assert.deepEqual([out.fill[0].deliveredTons, out.remove, out.patches.l1.netLb], [26, [], 52000])
})

test('loads saved before locations and file rows were remembered do not ask when nothing changed', () => {
  const draft = book(NORTH, SOUTH)
  silage(draft).loads.push({ ticketNumber: '5001', customer: 'Elm Farms', arrivedAt: new Date('2026-09-14T10:15').toISOString(), wetTons: 25, product: 'Corn Silage', importCommodity: 'corn_silage' })
  const { conflicts, results } = save(draft, file({}), { place: 'place-n' })
  assert.deepEqual([conflicts, results.corn_silage.updated, silage(draft).loads.length], [[], 1, 1])
})

test('an HMC load an earlier version filled from the scale does not ask about the day it was typed', () => {
  const draft = book()
  const hmcLoads = [{ id: 'l1', ticketNumber: '5001', growerId: 'g1', date: '2026-09-16', deliveredTons: 25, tonsFromScale: true }]
  assert.deepEqual(save(draft, file({ product: 'HMC' }), { hmcLoads }).conflicts, [])
  assert.deepEqual(save(draft, file({ product: 'HMC', day: '09/18/2026' }), { hmcLoads }).conflicts[0].others[0].differs, ['date'])
})

test('the same number in another season is another load, without a question', () => {
  const draft = book()
  save(draft, file({ day: '09/14/2025' }))
  assert.deepEqual(save(draft, file({ farm: 'Oak Dairy' })).conflicts, [])
  assert.deepEqual(saved(draft).map(([ticket]) => ticket), ['5001', '5001 (2026 season)'])
})

test('one answer for every conflict of a file', () => {
  const draft = book()
  const many = (tons) => file(...Array.from({ length: 40 }, (_, n) => ({ ticket: 6000 + n, tons })))
  save(draft, many(25))
  const answers = Identity.answerAll(draft, many(30), { growers: GROWERS }, 'different')
  assert.deepEqual([save(draft, many(30), { answers }).conflicts, saved(draft).length], [[], 80])
})

test('a lab result that fits two loads is asked about, and offers both', () => {
  const draft = book()
  save(draft, file({}))
  answered(draft, file({ farm: 'Oak Dairy', tons: 30 }), 'different')
  const { results } = Lab.readLabSheets([{ name: 'Lab', rows: [['Ticket', 'Lab Number', 'Feedstuff', 'Date Sampled', 'Moisture'], ['5001', 'L1', 'Corn Silage', '9/14/2026', 64]] }], 'lab.csv')
  const plan = Lab.planImport({ results, cass: draft, growers: GROWERS })
  assert.equal(plan.rows[0].status, 'review')
  assert.deepEqual(plan.rows[0].suggested.map((load) => load.ticketNumber), ['5001', '5001 (restarted)'])
  Lab.matchByHand(draft, plan.rows[0].result, plan.rows[0].suggested[1], { updateLoad: () => ({ ok: true }) })
  assert.deepEqual(M.matchedLoads(silage(draft)).map(({ sample }) => sample?.moisturePct ?? null), [null, 64])
})

test('a number typed on a form names the loads that have it and what another can be saved as', () => {
  const draft = book(NORTH, SOUTH)
  assert.equal(Identity.typedTicket(draft, 'corn_silage', '5001'), null)
  save(draft, file({}), { place: 'place-n' })
  const { loads, fresh } = Identity.typedTicket(draft, 'corn_silage', '5001')
  assert.deepEqual([loads.map((load) => load.label), fresh.map((item) => item.label)], [['5001'], ['5001 (at South)', '5001 (restarted)']])
  assert.equal(Identity.typedTicket(draft, 'corn_silage', '5001 (at South)'), null)
})

test('HMC tickets A5001 and B5001 with the same farm, time and weight save as two loads keeping their letters', () => {
  const draft = book()
  const rows = file({ ticket: 'A5001', product: 'HMC' }, { ticket: 'B5001', product: 'HMC' })
  const out = save(draft, rows)
  assert.deepEqual(out.conflicts, [])
  assert.deepEqual(draft.harvests.hmc.held.map((entry) => entry.ticketNumber), ['A5001', 'B5001'])
})

test('a load already saved without its letter matches when re-imported with its letter, without doubling', () => {
  const draft = book()
  const hmcLoads = [{ id: 'l1', ticketNumber: '5001', growerId: 'g1', date: '2026-09-14', deliveredTons: 25, scaleCustomer: 'Elm Farms' }]
  const out = save(draft, file({ ticket: 'A5001', product: 'HMC' }, { ticket: 'B5001', product: 'HMC' }), { hmcLoads })
  assert.deepEqual(out.conflicts, [])
  assert.equal(out.results.hmc.filled, 1)
  assert.deepEqual(draft.harvests.hmc.held.map((entry) => entry.ticketNumber), ['B5001'])
})

test('an HMC load saved without a long prefix matches the same ticket again, and silage never dropped letters', () => {
  const draft = book()
  save(draft, file({ ticket: '5001', product: 'HMC' }))
  const again = save(draft, file({ ticket: 'HMC5001', product: 'HMC' }))
  assert.deepEqual([again.conflicts, draft.harvests.hmc.held.map((entry) => entry.ticketNumber)], [[], ['5001']])
  save(draft, file({ ticket: '6001' }, { ticket: 'SIL6001' }))
  assert.deepEqual(saved(draft).map(([ticket]) => ticket), ['6001', 'SIL6001'])
})

test('a lettered ticket typed on the form finds the load saved without letters, but not another letter', () => {
  const draft = book()
  save(draft, file({ ticket: '5001', product: 'HMC' }))
  assert.deepEqual(Identity.typedTicket(draft, 'hmc', 'A5001').loads.map((load) => load.label), ['5001'])
  const other = book()
  save(other, file({ ticket: 'A5001', product: 'HMC' }))
  assert.equal(Identity.typedTicket(other, 'hmc', 'B5001'), null)
})

test('a note under the old digits belongs only to its own load', () => {
  const draft = book()
  draft.harvests.hmc.assign = { 5001: { loadId: 'a', scaleTons: 25 } }
  const loads = Identity.savedLoads(draft, [{ id: 'a', ticketNumber: 'A5001', deliveredTons: 25 }, { id: 'b', ticketNumber: 'B5001', deliveredTons: 30 }])
  assert.deepEqual(loads.map((load) => load.scaleTons), [25, null])
})

test('the main window keeps ticket letters when it looks for a repeated number', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const dist = path.join(__dirname, '../dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const main = fs.readFileSync(path.join(dist, 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const rule = main.match(/function Ct\(e\)\{.*?\}function wt\(e,t,n\)\{.*?\)\}/)[0]
  const find = new Function(`${rule};return wt`)()
  const loads = [{ id: 'a', ticketNumber: 'A5001' }]
  assert.equal(find(loads, 'B5001'), undefined)
  assert.equal(find(loads, 'a 5001').id, 'a')
})
