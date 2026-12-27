/**
 * Load entry checks: impossible moistures, arrival times, changing a saved load,
 * and taking back a delete or an import. Every name and value here is made up.
 * node --test app-work/electron/loadEntry.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { moistureProblem } = require('../src/cass/moistureLimits.cjs')
const Arrival = require('../src/cass/arrival.cjs')
const Edit = require('../src/cass/loadEdit.cjs')
const Undo = require('../src/cass/undoStep.cjs')
const Lab = require('../src/cass/labImport.cjs')

const src = (name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'cass', name), 'utf8')
const dist = (...parts) => fs.readFileSync(path.join(__dirname, '..', 'dist', ...parts), 'utf8')
const shippedMain = () => dist('assets', dist('index.html').match(/assets\/(main-[\w-]+\.js)/)[1])

test('a moisture that cannot be right is stopped, with what to type', () => {
  for (const value of [0.27, '2.7', 270]) {
    assert.match(moistureProblem(value, 'hmc'), /can’t be right for High Moisture Corn\. It must be from 10% to 45%\. For 27%, enter 27\./, String(value))
  }
  for (const value of ['', null, 10, 27, '45']) assert.equal(moistureProblem(value, 'hmc'), '', String(value))
  assert.match(moistureProblem('abc', 'hmc'), /must be a number/)
  assert.match(moistureProblem(1.62, 'dry_corn'), /For 16\.2%, enter 16\.2/)
  assert.equal(moistureProblem(16.2, 'dry_corn'), '')
  assert.match(moistureProblem(6.5, 'corn_silage'), /For 65%, enter 65/)
  assert.equal(moistureProblem(65, 'corn_silage'), '')
  assert.equal(moistureProblem(10.5, 'alfalfa_haylage'), '')
})

test('an empty date and time mean now, worked out at the save', () => {
  const now = new Date(2026, 8, 20, 21, 5)
  assert.deepEqual(Arrival.shown('', '', now), { date: '2026-09-20', time: '21:05' })
  assert.deepEqual(Arrival.stamp('', '', now), { date: '2026-09-20', timeArrived: '21:05', createdAt: now.toISOString() }, 'the local day, also in the evening')
  assert.equal(Arrival.problem('', '', now), '')
  assert.match(Arrival.problem('2026-09-18', '', now), /Enter the time/)
  assert.equal(Arrival.problem('2026-09-18', '07:30', now), '')
  assert.match(Arrival.problem('2026-10-18', '07:30', now), /future/)
  assert.match(Arrival.problem('0026-09-18', '07:30', now), /Check the date/)
  assert.equal(Arrival.nextDate('2026-09-18', now), '2026-09-18')
  assert.equal(Arrival.nextDate('2026-09-20', now), '')
})

test('a change to a saved load writes back only what was changed', () => {
  const load = { ticketNumber: '7003', customer: 'Test Farm Home', arrivedAt: new Date(2026, 8, 18, 7, 30, 12).toISOString(), wetTons: 25, grossLb: 80000, tareLb: 30000, truckNumber: 'T1', scaleNote: 'kept' }
  const assigned = { contractId: 'c1', split: [{ contractId: 'c1', tons: 25 }] }
  const start = Edit.formOf({ load, assigned, line: { growerId: 'g1', contractId: 'c1' }, fieldId: 'f1' })
  assert.deepEqual([start.date, start.time], ['2026-09-18', '07:30'])
  assert.equal(Edit.changedIn(start, { ...start }).size, 0)
  const form = { ...start, truck: 'T9' }
  const out = Edit.applied({ load, assigned, form, changed: Edit.changedIn(start, form), use: {}, dry: false })
  assert.deepEqual(out.row, { ...load, truckNumber: 'T9' }, 'the arrival time keeps its seconds')
  assert.deepEqual(out.assigned, assigned)
  const later = { ...start, time: '09:45' }
  const when = { arrivedAt: new Date(2026, 8, 18, 9, 45).toISOString() }
  assert.equal(Edit.applied({ load, assigned, form: later, changed: Edit.changedIn(start, later), use: { when }, dry: false }).row.arrivedAt, when.arrivedAt)
})

test('undo puts back only its own step, and refuses when that part changed again', () => {
  const store = (loads, other = 1) => ({ cass: { harvests: { corn_silage: { loads }, dry_corn: { loads: [other] } }, labReview: [] }, hmc: { loads: [] } })
  const before = store(['a', 'b'])
  const after = store(['a'])
  const back = Undo.rollback(before, after, store(['a'], 2))
  assert.deepEqual(Object.keys(back), ['harvests.corn_silage'])
  const draft = structuredClone(store(['a'], 2).cass)
  Undo.putBack(draft, back)
  assert.deepEqual([draft.harvests.corn_silage.loads, draft.harvests.dry_corn.loads], [['a', 'b'], [2]], 'later work on another crop stays')
  assert.equal(Undo.rollback(before, after, store(['a', 'c'])), null)
})

test('the lab import leaves out a 2.7% reading and says which one', () => {
  const rows = [['Ticket Number', 'Feedstuff', 'Moisture (%)'], ['7001', 'High Moisture Corn', 2.7], ['7002', 'High Moisture Corn', 27], ['7003', 'High Moisture Corn', 270]]
  const read = Lab.readLabSheets([{ name: 'Lab', rows }], 'lab.csv')
  assert.deepEqual(read.results.map((row) => row.ticket), ['7002'])
  const warning = read.warnings.join(' ')
  assert.match(warning, /7001/)
  assert.match(warning, /7001: Moisture 2\.7% can’t be right for High Moisture Corn/)
  assert.ok(!warning.includes('7002'))
})

test('the shipped High Moisture Corn form asks and checks before it saves', () => {
  const main = shippedMain()
  assert.ok(!main.includes('24.7 or 0.247'), 'a fraction is no longer suggested')
  assert.ok(main.includes('function __me(){let __stop=__mp||'))
  assert.ok(main.includes('disabled:!ne,onClick:__me'))
  assert.ok(main.includes('z=R.some(e=>e.id===r)?r:null'), 'no first grower')
  for (const id of ['loadContract', 'loadDate', 'loadTime']) assert.ok(main.includes(`id:\`${id}\``), id)
  assert.ok(main.includes('let __mp=window.HmcCass.moistureProblem(h.testedMoisture,`hmc`);if(__mp){v(__mp);return}'), 'the Load audit editor checks too')
})

test('deletes ask first and can be taken back, and so can imports', () => {
  assert.match(src('heldLoads.jsx'), /confirm\([\s\S]*saveStep/)
  assert.match(src('handLoad.jsx'), /confirm\([\s\S]*saveStep|saveStep[\s\S]*confirm\(/)
  for (const file of ['labImport.jsx', 'scaleImport.jsx']) assert.match(src(file), /Undo this import/, file)
})
