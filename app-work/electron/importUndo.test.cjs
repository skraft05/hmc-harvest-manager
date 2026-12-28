const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('node:url')
const forms = require('../src/cass/contractForms.cjs')
const { parseContractText } = require('../src/cass/contractImport.cjs')
const { buildReview, applyReview, defaultPicks } = require('../src/cass/importReview.cjs')
const U = require('../src/cass/importUndo.cjs')
const core = require('../src/season/seasonCore.cjs')
const Closed = require('../src/cass/closedSeasons.cjs')

const infoForm = 'Information Premium CS Form: $0.50/Ton Add-on to Contract Price\nGrower Name: Bernie Hoogland Primary County: Morgan\nCorn Acres: 90\nVariety(s): Pioneer 1366 Brand(s): Pioneer\nField 1 North pivot Lat 40.251 Long -103.812'
const contactPaper = 'Between Bernie Hoogland, (“Grower”)\nPricing: $42 / ton, standing at 30% dry matter\nNumber of Acres Contracted: 90\nGrower Contact: Jane Hoogland Telephone number: 970-555-0199'
const messyScan = 'Between Ye Hh 3:44 (“Grower”)\nPricing: $37 / ton, standing at 30% dry matter\nNumber of Acres Contracted: 384\nPreferred Payment Date: (30 days after harvest completion [J ) (December 10th, 2026, [J) (January 10th, 2027, X) (February 10,2027 J)'

function bernie() {
  const contract = forms.blankSilageContract('g1', 'corn_silage', 0, 'c1', new Date(2026, 5, 1))
  return {
    grower: { id: 'g1', name: 'Bernie Hoogland', contactName: 'Bernie Hoogland', phone: '970-555-0100' },
    contract: {
      ...contract,
      pricePerPayTon: 42,
      acres: 90,
      tranches: [{ id: 't1', option: 'dec_2026', label: 'December 10th, 2026', percentOfTons: 1, payoutDueDate: '2026-12-10' }],
      fields: [{ ...forms.blankField('Hoogland 3T'), acres: 40 }, { ...forms.blankField('Hoogland North'), acres: 50 }],
    },
  }
}

/* Import the way the page does: review, tick, apply, record the history entry. */
function doImport(state, text, tickIds = [], { removeFields = false, at = '2026-11-26T12:00:00Z', id } = {}) {
  const review = buildReview({ scan: parseContractText(text), grower: state.grower, contract: state.contract, commodity: 'corn_silage' })
  const picks = defaultPicks(review)
  for (const tickId of tickIds) picks.checked[tickId] = true
  picks.removeFields = removeFields
  const result = applyReview(review, picks, { grower: state.grower, contract: state.contract, commodity: 'corn_silage', now: new Date(at) })
  const entry = U.makeEntry(result, { contract: state.contract, grower: state.grower, now: new Date(at), id })
  return {
    entry,
    grower: { ...state.grower, ...result.growerPatch },
    contract: { ...state.contract, ...result.contractPatch },
  }
}

function undoAll(state, entry, ticked = {}) {
  const plan = U.planUndo(entry, state)
  const { restore, kept } = U.resolveUndo(plan, ticked)
  return { plan, kept, grower: { ...state.grower, ...restore.grower }, contract: { ...state.contract, ...restore.contract } }
}

async function freshCassStore(storage) {
  const keys = new Map(Object.entries(storage || {}))
  globalThis.localStorage = {
    getItem: (k) => (keys.has(k) ? keys.get(k) : null),
    setItem: (k, v) => keys.set(k, String(v)),
    removeItem: (k) => keys.delete(k),
  }
  const url = pathToFileURL(path.join(__dirname, '../src/cass/store.js'))
  url.searchParams.set('fresh', `${Date.now()}-${Math.random()}`)
  return { store: await import(url.href), keys }
}

test('undo history survives a restart: the CASS data is saved and read back with the import on record', async () => {
  const base = bernie()
  const after = doImport(base, contactPaper, ['grower:contactName', 'grower:phone'])
  assert.equal(after.grower.contactName, 'Jane Hoogland')

  const first = await freshCassStore({})
  first.store.updateCass((draft) => {
    draft.contracts.push(after.contract)
    draft.importHistory = U.pushEntry(draft.importHistory, after.entry)
  })
  first.store.flushCass()

  const second = await freshCassStore(Object.fromEntries(first.keys))
  const history = second.store.getCass().importHistory
  assert.deepEqual(Object.keys(history), ['c1'])
  assert.equal(history.c1.length, 1)
  const entry = history.c1[0]
  assert.equal(entry.at, '2026-11-26T12:00:00.000Z')
  assert.equal(entry.contractId, 'c1')
  assert.deepEqual(entry.before.grower, { contactName: 'Bernie Hoogland', phone: '970-555-0100' })
  assert.deepEqual(entry.wrote.grower, { contactName: 'Jane Hoogland', phone: '970-555-0199' })
  assert.deepEqual(entry.labels, ['Grower contact', 'Grower telephone'])

  const undone = undoAll({ grower: after.grower, contract: second.store.getCass().contracts[0] }, entry)
  assert.equal(undone.plan.conflicts.length, 0)
  assert.equal(undone.grower.contactName, 'Bernie Hoogland')
  assert.equal(undone.grower.phone, '970-555-0100')
})

test('history for contracts that no longer exist is dropped when the data is read back', async () => {
  const after = doImport(bernie(), contactPaper, ['grower:contactName'])
  const saved = { contracts: [after.contract], importHistory: { c1: [after.entry], gone: [{ ...after.entry, id: 'x', contractId: 'gone' }] } }
  const { store } = await freshCassStore({ 'hmc-cass-v1': JSON.stringify(saved) })
  assert.deepEqual(Object.keys(store.getCass().importHistory), ['c1'])
  const empty = await freshCassStore({})
  assert.deepEqual(empty.store.getCass().importHistory, {})
})

test('clearing the season also clears the saved undo history', async () => {
  const { store } = await freshCassStore({})
  const blank = store.blankState()
  const cass = { ...blank, contracts: [{ id: 'c1', commodity: 'corn_silage' }, { id: 'c2', commodity: 'dry_corn' }], importHistory: { c1: [{ id: 'x' }], c2: [{ id: 'y' }] } }
  const seasons = { corn_silage: Closed.closeSeason({ commodity: 'corn_silage', hmc: {}, cass }) }
  const plan = core.planClose({ commodities: ['corn_silage'], seasons, hmc: {}, cass, blankCass: blank, closed: Closed })
  assert.deepEqual(plan.cassPatch.importHistory, { c2: [{ id: 'y' }] })
})

test('history is bounded: the newest 5 imports per contract are kept, newest first', async () => {
  let history = {}
  for (let i = 1; i <= 7; i += 1) {
    const state = bernie()
    const entry = U.makeEntry({ growerPatch: {}, contractPatch: { acres: 100 + i }, labels: ['Acres contracted'] }, { contract: state.contract, grower: state.grower, now: new Date(Date.UTC(2026, 10, i)), id: `imp${i}` })
    history = U.pushEntry(history, entry)
  }
  assert.deepEqual(history.c1.map((entry) => entry.id), ['imp7', 'imp6', 'imp5', 'imp4', 'imp3'])
  const other = bernie()
  other.contract.id = 'c2'
  history = U.pushEntry(history, U.makeEntry({ growerPatch: {}, contractPatch: { acres: 1 }, labels: ['Acres contracted'] }, { contract: other.contract, grower: other.grower, id: 'o1' }))
  assert.equal(history.c1.length, 5)
  assert.equal(history.c2.length, 1)
  assert.deepEqual(U.removeEntry(history, 'c2', 'o1').c2, undefined)
  assert.equal(U.removeEntry(history, 'c1', 'imp7').c1[0].id, 'imp6')

  const { store } = await freshCassStore({ 'hmc-cass-v1': JSON.stringify({ contracts: [bernie().contract], importHistory: { c1: [...history.c1, ...history.c1] } }) })
  assert.equal(store.getCass().importHistory.c1.length, 5, 'an over-long saved history is cut to 5 when read back')
})

test('untouched fields are restored without asking (Example C)', () => {
  const base = bernie()
  const after = doImport(base, contactPaper, ['grower:contactName', 'grower:phone'])
  const out = undoAll({ grower: after.grower, contract: after.contract }, after.entry)
  assert.deepEqual(out.plan.conflicts, [])
  assert.equal(out.grower.contactName, 'Bernie Hoogland')
  assert.equal(out.grower.phone, '970-555-0100')
  assert.deepEqual(out.kept, [])
})

test('a field edited by hand since the import is a conflict showing current, before and wrote', () => {
  const base = bernie()
  const after = doImport(base, contactPaper, ['grower:contactName', 'grower:phone'])
  const edited = { ...after.grower, phone: '970-555-0123' }
  const plan = U.planUndo(after.entry, { grower: edited, contract: after.contract })
  assert.equal(plan.conflicts.length, 1)
  assert.deepEqual(
    { ...plan.conflicts[0], beforeValue: undefined },
    { id: 'grower:phone', scope: 'grower', key: 'phone', label: 'Grower telephone', current: '970-555-0123', before: '970-555-0100', wrote: '970-555-0199', beforeValue: undefined },
  )
  assert.deepEqual(plan.restore.grower, { contactName: 'Bernie Hoogland' }, 'the untouched contact still goes back')

  const unticked = undoAll({ grower: edited, contract: after.contract }, after.entry, {})
  assert.equal(unticked.grower.contactName, 'Bernie Hoogland')
  assert.equal(unticked.grower.phone, '970-555-0123', 'a hand edit is not overwritten unless ticked')
  assert.deepEqual(unticked.kept, ['Grower telephone'])

  const ticked = undoAll({ grower: edited, contract: after.contract }, after.entry, { 'grower:phone': true })
  assert.equal(ticked.grower.phone, '970-555-0100')
  assert.deepEqual(ticked.kept, [])
})

test('hand-edited fields, payouts and price on the contract are detected (Examples A and B)', () => {
  const a = doImport(bernie(), messyScan, ['contract:pricePerPayTon', 'payouts'])
  assert.equal(a.contract.pricePerPayTon, 37)
  assert.equal(a.contract.tranches[0].option, 'jan_2027')
  const handEdited = { ...a.contract, pricePerPayTon: 38.5 }
  const plan = U.planUndo(a.entry, { grower: a.grower, contract: handEdited })
  assert.deepEqual(plan.conflicts.map((row) => [row.label, row.current, row.before, row.wrote]), [['Price ($ / pay ton)', '$38.50', '$42.00', '$37.00']])
  const out = undoAll({ grower: a.grower, contract: handEdited }, a.entry)
  assert.equal(out.contract.pricePerPayTon, 38.5)
  assert.equal(out.contract.tranches[0].option, 'dec_2026', 'the untouched payout list is restored')

  const b = doImport(bernie(), infoForm, [], { removeFields: true })
  assert.deepEqual(b.contract.fields.map((field) => field.name), ['Field 1'])
  const clean = undoAll({ grower: b.grower, contract: b.contract }, b.entry)
  assert.deepEqual(clean.contract.fields.map((field) => field.name), ['Hoogland 3T', 'Hoogland North'])
  assert.equal(clean.contract.varieties, '')
  assert.equal(clean.contract.infoPremiumAddon, false)
  const tweaked = { ...b.contract, fields: b.contract.fields.map((field) => ({ ...field, acres: 5 })) }
  const conflict = U.planUndo(b.entry, { grower: b.grower, contract: tweaked }).conflicts
  assert.deepEqual(conflict.map((row) => [row.label, row.current, row.before, row.wrote]), [['Fields', 'Field 1', 'Hoogland 3T; Hoogland North', 'Field 1']])
})

test('a value that was not set before the import is put back as not set', () => {
  const base = bernie()
  delete base.contract.yearPlanted
  const entry = U.makeEntry({ growerPatch: {}, contractPatch: { yearPlanted: '2026' }, labels: ['Year planted'] }, { contract: base.contract, grower: base.grower })
  const saved = JSON.parse(JSON.stringify(entry))
  const out = undoAll({ grower: base.grower, contract: { ...base.contract, yearPlanted: '2026' } }, saved)
  assert.equal(out.contract.yearPlanted, undefined)
})

test('the last-import note follows the history', () => {
  const first = doImport(bernie(), contactPaper, ['grower:contactName'], { id: 'a', at: '2026-11-01T00:00:00Z' })
  const second = doImport({ grower: first.grower, contract: first.contract }, contactPaper.replace('Jane', 'June'), ['grower:contactName'], { id: 'b', at: '2026-11-02T00:00:00Z' })
  assert.deepEqual(U.lastImportOf(first.entry), { at: '2026-11-01T00:00:00.000Z', changed: ['Grower contact'] })
  assert.equal(U.lastImportOf(undefined), null)
  assert.equal(second.entry.before.grower.contactName, 'Jane Hoogland')
})

test('the contract page keeps undo in the saved CASS data and asks before overwriting a hand edit', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/cass/contractPage.jsx'), 'utf8')
  assert.doesNotMatch(source, /new Map\(\)/)
  assert.match(source, /importHistory/)
  assert.match(source, /Undo selected/)
  assert.match(source, /Current value/)
  assert.match(source, /Before the import/)
  assert.match(source, /The import wrote/)
  assert.equal(source.match(/= saveRecord\(\(\) => \{/g).length, 2, 'the import and its undo are on the disk before they are said to be done')
})
