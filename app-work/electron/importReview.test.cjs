const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const forms = require('../src/cass/contractForms.cjs')
const { parseContractText } = require('../src/cass/contractImport.cjs')
const { buildReview, applyReview, defaultPicks, rowsOf } = require('../src/cass/importReview.cjs')
const { auditAll } = require('../src/cass/auditChecks.cjs')

const messyScan = 'Between Ye Hh 3:44 (“Grower”)\nPricing: $37 / ton, standing at 30% dry matter\nNumber of Acres Contracted: 384\nPreferred Payment Date: (30 days after harvest completion [J ) (December 10th, 2026, [J) (January 10th, 2027, X) (February 10,2027 J)\nGrower Contact: clin 4 Telephone number: 920 28 133'
const infoForm = 'Information Premium CS Form: $0.50/Ton Add-on to Contract Price\nGrower Name: Bernie Hoogland Primary County: Morgan\nCorn Acres: 90\nVariety(s): Pioneer 1366 Brand(s): Pioneer\nField 1 North pivot Lat 40.251 Long -103.812'
const contactPaper = 'Between Bernie Hoogland, (“Grower”)\nPricing: $42 / ton, standing at 30% dry matter\nNumber of Acres Contracted: 90\nGrower Contact: Jane Hoogland Telephone number: 970-555-0199'

function bernie() {
  const contract = forms.blankSilageContract('g1', 'corn_silage', 0, 'c1', new Date(2026, 5, 1))
  return {
    grower: { id: 'g1', name: 'Bernie Hoogland', contactName: 'Bernie Hoogland', phone: '970-555-0100', address: '', lienHolder: '' },
    contract: {
      ...contract,
      pricePerPayTon: 42,
      acres: 90,
      tranches: [{ id: 't1', option: 'dec_2026', label: 'December 10th, 2026', percentOfTons: 1, payoutDueDate: '2026-12-10' }],
      fields: [
        { ...forms.blankField('Hoogland 3T'), acres: 40, township: '4N', range: '58W', section: '12' },
        { ...forms.blankField('Hoogland North'), acres: 50, crossroads: 'CR 8 and CR K' },
      ],
    },
  }
}

const review = (text, state = bernie()) => ({ ...state, review: buildReview({ scan: parseContractText(text), grower: state.grower, contract: state.contract, commodity: 'corn_silage' }) })
const rowOf = (r, key) => rowsOf(r).find((row) => row.key === key || row.id === key)

/* Same patch rules as the page: grower merge, then Object.assign on the contract. */
function run(state, picks) {
  const result = applyReview(state.review, picks, { grower: state.grower, contract: state.contract, commodity: 'corn_silage', now: new Date('2026-11-26T12:00:00Z') })
  const grower = { ...state.grower, ...result.growerPatch }
  const contract = { ...state.contract, ...result.contractPatch }
  return { result, grower, contract }
}
const tick = (state, ...ids) => {
  const picks = defaultPicks(state.review)
  for (const id of ids) picks.checked[id] = true
  return picks
}

test('Example A: a scan with a different price, acres and payout date is only reviewed, never applied by default', () => {
  const state = review(messyScan)
  const price = rowOf(state.review, 'pricePerPayTon')
  assert.equal(price.current, '$42.00')
  assert.equal(price.paper, '$37.00')
  assert.equal(price.differs, true)
  assert.equal(price.checked, false)
  const acres = rowOf(state.review, 'acres')
  assert.deepEqual([acres.current, acres.paper, acres.checked, acres.differs], ['90', '384', false, true])
  assert.equal(state.review.payoutRow.current, 'December 10th, 2026 — 100%')
  assert.equal(state.review.payoutRow.paper, 'January 10th, 2027 — 100%')
  assert.equal(state.review.payoutRow.checked, false)

  const none = run(state, defaultPicks(state.review))
  assert.deepEqual(none.result.labels, [])
  assert.deepEqual(none.contract, state.contract)
  assert.deepEqual(none.grower, state.grower)

  const price37 = run(state, tick(state, 'contract:pricePerPayTon'))
  assert.equal(price37.contract.pricePerPayTon, 37)
  assert.equal(price37.contract.acres, 90)
  assert.equal(price37.contract.tranches[0].option, 'dec_2026')

  const payout = run(state, tick(state, 'payouts'))
  assert.deepEqual(payout.contract.tranches.map((row) => [row.option, row.percentOfTons, row.payoutDueDate]), [['jan_2027', 1, '2027-01-10']])
  assert.equal(payout.contract.pricePerPayTon, 42)
})

test('unreadable handwriting is rejected: no name, contact or phone row is offered', () => {
  const state = review(messyScan)
  assert.equal(rowOf(state.review, 'name'), undefined)
  assert.equal(rowOf(state.review, 'contactName'), undefined)
  assert.equal(rowOf(state.review, 'phone'), undefined)
  assert.equal(state.review.growerRows.length, 0)
})

test('Example B: the Information Premium form adds a field and fills blanks, and removes nothing by default', () => {
  const state = review(infoForm)
  assert.equal(rowOf(state.review, 'name'), undefined, 'the same grower name is hidden')
  assert.equal(rowOf(state.review, 'acres'), undefined, 'the same acres are hidden')
  assert.ok(state.review.same >= 2)
  const varieties = rowOf(state.review, 'varieties')
  assert.deepEqual([varieties.current, varieties.paper, varieties.checked, varieties.differs], ['', 'Pioneer 1366', true, false])
  const premium = rowOf(state.review, 'infoPremiumAddon')
  assert.deepEqual([premium.current, premium.paper, premium.checked], ['Off', 'On', true])
  assert.equal(state.review.fieldRows.length, 1)
  assert.equal(state.review.fieldRows[0].kind, 'add')
  assert.equal(state.review.fieldRows[0].checked, true)
  assert.deepEqual(state.review.removable.map((row) => row.name), ['Hoogland 3T', 'Hoogland North'])

  const out = run(state, defaultPicks(state.review))
  assert.deepEqual(out.contract.fields.map((field) => field.name), ['Hoogland 3T', 'Hoogland North', 'Field 1'])
  assert.equal(out.contract.fields[0].acres, 40)
  assert.equal(out.contract.fields[1].crossroads, 'CR 8 and CR K')
  assert.equal(out.contract.fields[2].location, 'North pivot')
  assert.equal(out.contract.fields[2].latitude, 40.251)
  assert.equal(out.contract.fields[2].longitude, -103.812)
  assert.equal(out.contract.varieties, 'Pioneer 1366')
  assert.equal(out.contract.infoPremiumAddon, true)
  assert.equal(out.contract.acres, 90)

  const picks = defaultPicks(state.review)
  picks.removeFields = true
  const removed = run(state, picks)
  assert.deepEqual(removed.contract.fields.map((field) => field.name), ['Field 1'])
  assert.ok(removed.result.labels.some((label) => /Removed 2 fields/.test(label)))
})

test('Example C: a new contact name and phone are shown as different and only change the grower when ticked', () => {
  const state = review(contactPaper)
  assert.equal(rowOf(state.review, 'pricePerPayTon'), undefined, 'same price hidden')
  assert.equal(rowOf(state.review, 'acres'), undefined, 'same acres hidden')
  const contact = rowOf(state.review, 'contactName')
  const phone = rowOf(state.review, 'phone')
  assert.deepEqual([contact.current, contact.paper, contact.differs, contact.checked], ['Bernie Hoogland', 'Jane Hoogland', true, false])
  assert.deepEqual([phone.current, phone.paper, phone.differs, phone.checked], ['970-555-0100', '970-555-0199', true, false])
  assert.equal(state.review.growerRows.length, 2)

  const untouched = run(state, defaultPicks(state.review))
  assert.deepEqual(untouched.grower, state.grower)

  const both = run(state, tick(state, 'grower:contactName', 'grower:phone'))
  assert.equal(both.grower.contactName, 'Jane Hoogland')
  assert.equal(both.grower.phone, '970-555-0199')
  assert.deepEqual(both.result.undo.grower, { contactName: 'Bernie Hoogland', phone: '970-555-0100' })

  const onlyName = run(state, tick(state, 'grower:contactName'))
  assert.equal(onlyName.grower.contactName, 'Jane Hoogland')
  assert.equal(onlyName.grower.phone, '970-555-0100')
})

test('blank spots on file are checked by default and blanks on the paper never overwrite', () => {
  const state = review('Between Bernie Hoogland, (“Grower”)\nGrower Contact: Jane Hoogland Telephone number: 970-555-0100', { ...bernie(), grower: { id: 'g1', name: 'Bernie Hoogland', contactName: '', phone: '(970) 555-0100', address: '123 Main St' } })
  const contact = rowOf(state.review, 'contactName')
  assert.deepEqual([contact.checked, contact.differs, contact.current], [true, false, ''])
  assert.equal(rowOf(state.review, 'phone'), undefined, 'the same phone written another way is hidden')
  assert.equal(rowOf(state.review, 'address'), undefined, 'a value the paper lacks gets no row')
  const out = run(state, defaultPicks(state.review))
  assert.equal(out.grower.contactName, 'Jane Hoogland')
  assert.equal(out.grower.address, '123 Main St')
  assert.equal(out.contract.pricePerPayTon, 42)
  assert.equal(out.contract.acres, 90)
})

test('landowner split and the information premium only turn on, never off', () => {
  const state = bernie()
  state.grower.landownerSplit = true
  state.contract.infoPremiumAddon = true
  const r = buildReview({ scan: { landownerSplit: false, infoPremium: false, notes: [] }, grower: state.grower, contract: state.contract, commodity: 'corn_silage' })
  assert.equal(rowsOf(r).length, 0)
  const out = applyReview(r, defaultPicks(r), { ...state, commodity: 'corn_silage' })
  assert.deepEqual(out.growerPatch, {})
  assert.deepEqual(out.contractPatch, {})
  const off = bernie()
  const on = buildReview({ scan: { landownerSplit: true, infoPremium: true, notes: [] }, grower: off.grower, contract: off.contract, commodity: 'corn_silage' })
  assert.deepEqual(on.growerRows.map((row) => [row.key, row.value, row.checked]), [['landownerSplit', true, true]])
  assert.deepEqual(on.contractRows.map((row) => [row.key, row.value]), [['infoPremiumAddon', true]])
})

test('a field with the same name only has its blanks filled, and a different value is kept', () => {
  const state = bernie()
  state.contract.fields[0].location = 'Old pivot'
  const r = buildReview({
    scan: { fields: [{ name: 'hoogland 3t', location: 'New pivot', latitude: 40.1, longitude: -103.5 }], notes: [] },
    grower: state.grower,
    contract: state.contract,
    commodity: 'corn_silage',
  })
  assert.equal(r.fieldRows.length, 1)
  assert.equal(r.fieldRows[0].kind, 'fill')
  assert.deepEqual(Object.keys(r.fieldRows[0].fill).sort(), ['latitude', 'longitude'])
  assert.match(r.kept.join(' '), /kept Old pivot/)
  const out = applyReview(r, defaultPicks(r), { ...state, commodity: 'corn_silage' })
  const fields = out.contractPatch.fields
  assert.equal(fields.length, 2)
  assert.equal(fields[0].location, 'Old pivot')
  assert.equal(fields[0].latitude, 40.1)
  assert.equal(fields[0].acres, 40)
  assert.equal(state.contract.fields[0].latitude, null, 'the saved contract was not mutated')
})

test('an empty placeholder field is filled instead of leaving it empty beside the new one', () => {
  const fresh = forms.blankSilageContract('g1', 'corn_silage', 0, 'c9', new Date(2026, 5, 1))
  const r = buildReview({ scan: { fields: [{ name: 'Field 1', location: 'North pivot', latitude: 40.2, longitude: -103.8 }], notes: [] }, grower: { id: 'g1' }, contract: fresh, commodity: 'corn_silage' })
  assert.equal(r.fieldRows[0].kind, 'fill')
  assert.deepEqual(r.removable, [])
  const out = applyReview(r, defaultPicks(r), { grower: { id: 'g1' }, contract: fresh, commodity: 'corn_silage' })
  assert.equal(out.contractPatch.fields.length, 1)
  assert.equal(out.contractPatch.fields[0].location, 'North pivot')
})

test('a blank contract gets payouts checked by default; cuttings only turn on', () => {
  const state = bernie()
  state.contract.tranches = []
  const r = buildReview({ scan: { payouts: ['dec_2026', 'jan_2027'], cuttings: { first: true, second: false }, notes: [] }, grower: state.grower, contract: state.contract, commodity: 'corn_silage' })
  assert.equal(r.payoutRow.checked, true)
  assert.match(r.payoutRow.paper, /December 10th, 2026 — 50%; January 10th, 2027 — 50%/)
  const out = applyReview(r, defaultPicks(r), { ...state, commodity: 'corn_silage' })
  assert.equal(out.contractPatch.tranches.length, 2)
  assert.equal(out.contractPatch.cuttings.first.on, true)
  assert.equal(out.contractPatch.cuttings.second.on, false)
  const same = buildReview({ scan: { payouts: ['dec_2026'], notes: [] }, grower: state.grower, contract: { ...state.contract, tranches: [{ option: 'dec_2026', label: 'x', percentOfTons: 1 }] }, commodity: 'corn_silage' })
  assert.equal(same.payoutRow, null)
})

test('cancel changes nothing, and undo restores the grower and contract values', () => {
  const state = review(`${contactPaper}\nVariety(s): Pioneer 1366`)
  const before = JSON.stringify([state.grower, state.contract])
  const result = applyReview(state.review, { checked: {}, removeFields: false }, { grower: state.grower, contract: state.contract, commodity: 'corn_silage' })
  assert.deepEqual([result.growerPatch, result.contractPatch, result.labels], [{}, {}, []])
  assert.equal(JSON.stringify([state.grower, state.contract]), before)

  const out = run(state, tick(state, 'grower:contactName', 'grower:phone', 'contract:varieties'))
  assert.equal(out.contract.lastImport.at, '2026-11-26T12:00:00.000Z')
  assert.deepEqual(out.contract.lastImport.changed, ['Grower contact', 'Grower telephone', 'Varieties'])
  const grower = { ...out.grower, ...out.result.undo.grower }
  const contract = { ...out.contract, ...out.result.undo.contract }
  assert.equal(grower.contactName, 'Bernie Hoogland')
  assert.equal(grower.phone, '970-555-0100')
  assert.equal(contract.varieties, '')
  assert.equal(contract.lastImport, null)
  assert.deepEqual({ ...contract, lastImport: undefined }, { ...state.contract, lastImport: undefined })
})

test('undo also restores the fields and payout options that an import replaced', () => {
  const state = review(infoForm)
  const picks = defaultPicks(state.review)
  picks.removeFields = true
  const out = run(state, picks)
  const restored = { ...out.contract, ...out.result.undo.contract }
  assert.deepEqual(restored.fields.map((field) => field.name), ['Hoogland 3T', 'Hoogland North'])
  assert.equal(restored.infoPremiumAddon, false)
})

test('Audit all lists a contract changed by an import', () => {
  const state = bernie()
  const contract = { ...state.contract, active: true, lastImport: { at: '2026-11-26T12:00:00.000Z', changed: ['Price ($ / pay ton)'] } }
  const report = auditAll({ cassContexts: { corn_silage: { commodity: 'corn_silage', harvest: { loads: [], samples: [], holds: {}, excluded: {}, assign: {} }, contracts: [contract], growers: [state.grower], fields: [], pricing: {}, program: {} } }, growers: [state.grower], cassContracts: [contract], truckUnits: [], truckingCompanies: [], asOf: '2026-11-26' })
  const found = report.findings.find((row) => row.title === 'Contract changed by an import')
  assert.ok(found, report.findings.map((row) => row.title).join(', '))
  assert.equal(found.severity, 'info')
  assert.match(found.message, /2026-11-26: Price \(\$ \/ pay ton\)/)
})

test('the contract page uses the review: no direct apply, undo and cancel exist', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/cass/contractPage.jsx'), 'utf8')
  assert.doesNotMatch(source, /Apply extracted values/)
  assert.match(source, /Undo this import/)
  assert.match(source, /Changes the grower for every commodity/)
  assert.match(source, /Remove fields not on the paper/)
  assert.match(source, /Use the paper&apos;s value/)
})
