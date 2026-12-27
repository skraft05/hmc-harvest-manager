'use strict'

/**
 * Contract safety for High Moisture Corn and Dry Corn: deleting never takes a
 * paid load, turning a contract off never reprices its loads, an imported
 * contract is reviewed first, the information premium is paid, and pricing
 * options are never replaced without asking. Growers and values are made up.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const R = require('../src/cass/hmcRules.cjs')
const L = require('../src/cass/priceLock.cjs')
const M = require('../src/cass/cassMath.cjs')
const E = require('../src/cass/harvestDayEntry.cjs')
const I = require('../src/cass/hmcImportReview.cjs')

const DIST = path.join(__dirname, '../dist')
const main = fs.readFileSync(path.join(DIST, 'assets', fs.readFileSync(path.join(DIST, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
const between = (start, end) => {
  const at = main.indexOf(start)
  assert.ok(at >= 0, `not in the bundle: ${start}`)
  return main.slice(at, main.indexOf(end, at))
}

async function chunk() {
  if (!globalThis.document) globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) }
  return import(pathToFileURL(path.join(DIST, 'assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1])).href)
}

/* ------------------------------ deleting ------------------------------ */

const hmcLoad = (ticket, extra = {}) => ({ id: `l${ticket}`, ticketNumber: ticket, growerId: 'g1', contractId: 'c1', ...extra })
const PAID = { settled: true, settledAs: 'paid', paidDate: '2026-12-10' }

function store(state, alerts) {
  const code = [between('removeGrower:t=>{', ',setGrowerActive:'), between('removeContract:t=>{', ',setContractActive:')].join(',')
  const set = (fn) => Object.assign(state, fn(state))
  const onGrower = between('var __onGrower=', ';function Ur(')
  return new Function('e', 'n', '__hrDelBlock', 'alert', `${onGrower};return {${code}}`)(set, () => state, R.hmcRuleDeleteBlock, (text) => alerts.push(text))
}

test('the shipped store refuses to delete a grower or contract with a paid or finalized load, and names it', () => {
  const state = () => ({
    growers: [{ id: 'g1', name: 'Maple Test Farm' }, { id: 'g2', name: 'Other' }],
    contracts: [{ id: 'c1', name: 'North HMC', growerId: 'g1' }, { id: 'c2', name: 'South HMC', growerId: 'g1' }],
    loads: [hmcLoad('9001', PAID), hmcLoad('9002')],
    selectedGrowerId: 'g1',
    selectedContractId: 'c1',
  })
  const alerts = []
  const paid = state()
  store(paid, alerts).removeGrower('g1')
  store(paid, alerts).removeContract('c1')
  assert.deepEqual(paid, state(), 'nothing was deleted')
  assert.match(alerts[0], /^Maple Test Farm cannot be deleted: ticket 9001 \(paid 2026-12-10\) is a load already marked PAID\./)
  assert.match(alerts[1], /^North HMC cannot be deleted: .*9001.*PAID/)

  const open = state()
  open.loads = [hmcLoad('9002')]
  store(open, alerts).removeContract('c1')
  assert.deepEqual([open.contracts.map((c) => c.id), open.loads], [['c2'], []], 'a contract with only open loads still deletes')
  store(open, alerts).removeGrower('g1')
  assert.deepEqual([open.growers.map((g) => g.id), open.contracts], [['g2'], []])
  assert.equal(alerts.length, 2)

  const moved = state()
  moved.loads = [hmcLoad('9003', { ...PAID, growerId: 'gone' })]
  store(moved, alerts).removeGrower('g1')
  assert.equal(moved.growers.length, 2, 'a paid load on the grower’s contract counts too')
  assert.match(R.hmcRuleDeleteBlock('X', [hmcLoad('1', { settledAt: '2026-12-01', settledAs: 'final' })]), /ticket 1 is finalized/)
  assert.equal(R.hmcRuleDeleteBlock('X', [hmcLoad('1')]), '')
})

/* ------------------------------ dry corn ------------------------------ */

const growers = [{ id: 'g1', name: 'Maple Test Farm', active: true }]
const dryContract = (id, extra = {}) => ({ id, growerId: 'g1', commodity: 'dry_corn', name: id, harvestYear: '2026', contractDate: '2026-01-01', pricePerBu: 5.25, contractedBushels: 0, payoutDueDate: '2026-12-10', active: true, live: true, ...extra })
const dryLoad = (ticket) => ({ ticketNumber: ticket, customer: 'Maple Test Farm', arrivedAt: '2026-10-05T15:00:00.000Z', wetTons: 25, netLb: 50000, moisturePct: 15.5, moistureSource: 'typed' })
const book = (contracts, loads, assign = {}) => ({ contracts, fields: [], harvests: { dry_corn: { loads, assign, holds: {}, held: [], samples: [] } }, pricing: { dry_corn: { dryCorn: { defaultPricePerBu: 3.5 } } } })
const present = (cass) => M.presentHarvest({ commodity: 'dry_corn', harvest: cass.harvests.dry_corn, pricing: cass.pricing.dry_corn, contracts: cass.contracts, growers, fields: [] })

test('turning a dry corn contract off keeps its loads on it at its price, placed by hand or by name', () => {
  const cass = book([dryContract('a')], [dryLoad('7001'), dryLoad('7002'), dryLoad('7003')], {
    7001: { contractId: 'a' },
    7002: { contractId: 'a', auto: true, provisional: true },
  })
  const before = present(cass).lines.map((line) => [line.ticketNumber, line.contractId, line.growerPrice, line.growerNet])
  assert.ok(before.every(([, id, price]) => id === 'a' && price === 5.25))

  assert.equal(E.setContractActive(cass, growers, 'a', false), 3)
  assert.equal(cass.contracts[0].active, false)
  const after = () => present(cass).lines.map((line) => [line.ticketNumber, line.contractId, line.growerPrice, line.growerNet])
  assert.deepEqual(after(), before)
  assert.deepEqual(cass.harvests.dry_corn.assign['7002'], { contractId: 'a' }, 'it can no longer be moved to another contract')

  cass.contracts.push(dryContract('b', { pricePerBu: 4 }))
  assert.deepEqual(after(), before, 'a new contract does not take them')
  const listed = E.entryContracts(cass, present(cass).lines)
  assert.deepEqual(listed.map((c) => [c.id, c.active]), [['b', true], ['a', false]])
  assert.equal(E.contractPrice(listed[1], cass.pricing.dry_corn.dryCorn), 5.25)

  E.setContractActive(cass, growers, 'a', true)
  assert.deepEqual(after(), before)
})

test('a dry corn contract knows every load on it, and a grower’s settled dry corn loads are found', () => {
  const cass = book([dryContract('a'), dryContract('b')], [dryLoad('7001'), dryLoad('7002')], {
    7001: { contractId: 'a', settled: true, settledAs: 'paid', paidDate: '2026-12-10' },
    7002: { contractId: 'b', split: [{ contractId: 'a', bushels: 100 }, { contractId: 'b', bushels: 200 }] },
    gone: { contractId: 'b' },
  })
  assert.deepEqual(E.loadsOnContract(cass, growers, 'a').sort(), ['7001', '7002'])
  assert.deepEqual(E.loadsOnContract(cass, growers, 'b'), ['7002'], 'a load that is no longer in the book does not hold a contract')
  assert.match(R.hmcRuleDeleteBlock('Maple Test Farm', E.settledForGrower(cass, 'g1')), /7001 \(Dry Corn\) \(paid 2026-12-10\)/)
  assert.deepEqual(E.settledForGrower(cass, 'g2'), [])
})

test('both screens that turn a dry corn contract off keep its loads on it', () => {
  const source = (name) => fs.readFileSync(path.join(__dirname, '../src/cass', name), 'utf8')
  assert.match(source('dryCornContracts.jsx'), /onClick=\{\(\) => setNote\(\{ id: contractId, text: toggleDryContract\(/)
  assert.match(source('contractPage.jsx'), /if \(M\.isDryCorn\(commodity\)\) setSwitched\(\{ id: contract\.id, text: toggleDryContract\(/)
})

/* ------------------------------- import ------------------------------- */

const PAPER = [
  'Number of Acres Contracted: 1,120',
  'Varieties Planted: Test Hybrid 88',
  'Grower’s Lien holder/Lender Example Farm Bank Telephone number: 970-555-0199',
  'Lien holder/Lender Address: 9 Sample Street',
  'Grower Contact: Pat Example Telephone number: 970-555-0111',
  'Grower Address: 77 Paper Road',
  'Landowner Split:   ☑Yes   ☐No',
  'If separate checks for landowner are needed, name the lien holder.',
  'Landowner Contact: Sam Sample Telephone number: 970-555-0122',
  'Landowner Address 5 Owner Lane',
  'Filled out and returned? ☑ YES ☐ NO 04/10/2026',
].join('\n')

test('an imported HMC contract replaces nothing until it is ticked, and money terms always start unticked', () => {
  const grower = { id: 'g1', name: 'Maple Test Farm', lienHolder: 'First Test Bank', phone: '(970) 555-0111', address: '1 File Road', landownerSplit: false }
  const contract = { id: 'c1', name: 'North HMC', acres: 100, fields: [{ id: 'f1', name: 'Home' }] }
  const review = I.buildReview({ scan: { rawText: PAPER, landownerSplit: false, address: 'Landowner Split: ☐Yes ☐No' }, grower, contract })
  const rows = Object.fromEntries([...review.growerRows, ...review.contractRows].map((row) => [row.id, row]))
  assert.deepEqual([rows['grower:lienHolder'].current, rows['grower:lienHolder'].paper, rows['grower:lienHolder'].checked], ['First Test Bank', 'Example Farm Bank', false])
  assert.equal(rows['grower:landownerSplit'].checked, false)
  assert.equal(rows['contract:infoPremiumAddon'].checked, false)
  assert.equal(rows['contract:acres'].checked, false)
  assert.equal(rows['grower:phone'], undefined, 'the same number written another way is not a change')
  assert.equal(rows['grower:contactName'].checked, true, 'nothing on file, so it is ticked')

  const first = I.applyReview(review, I.defaultPicks(review))
  for (const key of ['lienHolder', 'landownerSplit', 'address', 'name']) assert.equal(key in first.growerPatch, false, key)
  const all = I.applyReview(review, Object.fromEntries(Object.keys(rows).map((id) => [id, true])))
  assert.equal(all.growerPatch.landownerSplit, true)
  assert.equal(all.growerPatch.lienHolder, 'Example Farm Bank')
  assert.equal(all.contractPatch.acres, 1120, 'the comma in the acres is read')
  assert.equal(Math.round(all.contractPatch.contractedTons), 7616)
  assert.equal(all.contractPatch.infoPremiumAddon, true)
  assert.equal(all.contractPatch.infoPremiumReturnedOn, '2026-04-10')
})

test('a blank HMC form offers nothing: labels, unticked boxes and printed terms are not values', () => {
  const blank = PAPER.replace('1,120', '').replace('Test Hybrid 88', '').replace('Example Farm Bank ', '').replace('Pat Example ', '').replace('Sam Sample ', '')
    .replace(/970-555-01\d\d/g, '').replace('9 Sample Street', '').replace('77 Paper Road', '').replace('5 Owner Lane', '').replace(/☑/g, '☐')
  const scan = { rawText: blank, infoPremiumAddon: true, lienHolder: '. If separate checks for landowner', address: 'Landowner Split: ☐Yes ☐No', landownerAddress: 'GROWER:BUYER: {{buyerName}}', varieties: 'Grower’s Lien holder/Lender Telephone number:', fieldLocation: '(nearest crossroads)' }
  const review = I.buildReview({ scan, grower: { id: 'g1', name: 'Maple Test Farm' }, contract: { id: 'c1', name: 'N' } })
  assert.deepEqual([review.growerRows, review.contractRows], [[], []])
})

test('the main window writes only what the review hands it, and sync from company never touches the grower', () => {
  assert.equal(main.includes('Apply extracted values'), false)
  assert.match(main, /onApply:_e/)
  assert.equal(main.includes('address:H.address||_.mailingAddress'), false)
  assert.match(main, /data-info-premium-date/)
  assert.match(main, /form returned and signed off by Apr 15/)
  assert.equal(fs.readFileSync(path.join(__dirname, '../src/cass/contractPage.jsx'), 'utf8').includes('company.mailingAddress'), false)
})

/* ------------------------- information premium ------------------------- */

const option = (id, name, extra = {}) => ({ id, option: name, label: id, cmePrice: 4, basis: 0.25, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2026-12-10', ...extra })
const reconcile = (contract, loads = []) => L.reconcile({ contracts: [contract], loads, growers, now: new Date(2026, 11, 20) })

test('a returned information premium form pays $0.066 a bushel on every priced option', async () => {
  const contract = { id: 'c1', growerId: 'g1', harvestYear: '2026', infoPremiumAddon: true, infoPremiumReturnedOn: '2026-04-15', correctionSlope: 0.25, tranches: [option('t1', 'opt2_dec_2026', { percentOfTons: 0.5 }), option('t2', 'opt3_mar_2027', { percentOfTons: 0.5 })] }
  const on = reconcile(contract).contracts[0]
  assert.deepEqual(on.tranches.map(R.hmcRuleTranchePrice), [4.316, 4.316])
  assert.equal(R.hmcRuleTranchePrice(option('s', 'opt7_set_offer', { setPricePerBu: 4.4, infoPremium: 0.066 })), 4.4 + 0.066)
  assert.equal(reconcile(on).contracts[0], on, 'a second look changes nothing')
  const off = reconcile({ ...on, infoPremiumAddon: false }).contracts[0]
  assert.deepEqual(off.tranches.map((t) => [R.hmcRuleTranchePrice(t), 'infoPremium' in t]), [[4.25, false], [4.25, false]])
  const unpriced = reconcile({ ...contract, tranches: [option('t1', 'opt2_dec_2026', { cmePrice: 0, basis: 0 })] }).contracts[0]
  assert.equal(R.hmcRuleTranchePrice(unpriced.tranches[0]), 0, 'a premium alone is not a price')
  assert.ok(L.printContract(on).tranches.every((t) => !('infoPremium' in t)), 'the printed option prices stay as agreed')

  const source = await chunk()
  const calc = source[main.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1].split(',').map((p) => p.trim().split(' as ')).find(([, as]) => as === main.match(/(\w+)\(\{testedBushelWeight:n\.testedBushelWeight/)[1])[0]]
  const pay = (c) => calc({ testedBushelWeight: 56, testedMoisture: 15.5, foreignMaterial: 0, deliveredTons: 28, correctionSlope: 0.25, tranches: c.tranches })
  const [withForm, without] = [pay(on), pay(off)]
  assert.ok(Math.abs(withForm.grossPayout - without.grossPayout - withForm.correctedBushels * 0.066) < 0.02, `${withForm.grossPayout} ${without.grossPayout}`)
})

test('the premium pays only when returned and signed off on or before April 15 of the season year', () => {
  const base = { id: 'c1', growerId: 'g1', harvestYear: '2026', infoPremiumAddon: true, tranches: [option('t1', 'opt2_dec_2026')] }
  const priceOf = (contract, loads = []) => R.hmcRuleTranchePrice(reconcile(contract, loads).contracts[0].tranches[0])
  for (const [returnedOn, expected] of [[undefined, 4.25], ['', 4.25], ['not-a-date', 4.25], ['2026-02-30', 4.25], ['2026-04-14', 4.316], ['2026-04-15', 4.316], ['2026-04-16', 4.25], ['2026-05-01', 4.25]]) {
    assert.equal(priceOf({ ...base, infoPremiumReturnedOn: returnedOn }), expected, String(returnedOn))
  }
  assert.equal(priceOf({ ...base, harvestYear: '2027', infoPremiumReturnedOn: '2027-04-15' }), 4.316)
  assert.equal(priceOf({ ...base, harvestYear: '2027', infoPremiumReturnedOn: '2027-04-16' }), 4.25)
  assert.equal(priceOf({ ...base, infoPremiumAddon: false, infoPremiumReturnedOn: '2026-04-15' }), 4.25, 'the tick is still required')

  const onTime = reconcile({ ...base, infoPremiumReturnedOn: '2026-04-15' }).contracts[0]
  const late = reconcile({ ...onTime, infoPremiumReturnedOn: '2026-04-16' }, [hmcLoad('9001', PAID)])
  assert.equal(R.hmcRuleTranchePrice(late.contracts[0].tranches[0]), 4.25, 'a late date takes the premium off unpaid loads')
  assert.equal(R.hmcRuleTranchePrice(late.loads[0].paidPricing[0]), 4.316, 'the load already paid keeps its paid amount')
})

test('a load already paid keeps its pay when the premium starts', () => {
  const contract = { id: 'c1', growerId: 'g1', harvestYear: '2026', infoPremiumAddon: true, infoPremiumReturnedOn: '2026-04-15', tranches: [option('t1', 'opt2_dec_2026')] }
  const next = reconcile(contract, [hmcLoad('9001', PAID)])
  assert.equal(R.hmcRuleTranchePrice(next.contracts[0].tranches[0]), 4.316)
  assert.equal(R.hmcRuleTranchePrice(next.loads[0].paidPricing[0]), 4.25)
  const paidNow = reconcile(next.contracts[0], [hmcLoad('9002', PAID)])
  assert.equal(R.hmcRuleTranchePrice(paidNow.loads[0].paidPricing[0]), 4.316)
})

/* ------------------------------- options ------------------------------- */

test('a second option takes what is left, never over 100%, and options 6 and 7 ask before they replace', () => {
  const half = [option('Opt 2', 'opt2_dec_2026', { percentOfTons: 0.6 })]
  assert.deepEqual(R.hmcRuleOptionPlan(half, 'opt3_mar_2027', 'Opt 3'), { removed: [], share: 0.4, ask: '', full: '' })
  const full = R.hmcRuleOptionPlan([option('Opt 2', 'opt2_dec_2026')], 'opt3_mar_2027', 'Opt 3')
  assert.match(full.full, /already add up to 100%/)
  const alone = R.hmcRuleOptionPlan(half, 'opt7_set_offer', 'Opt 7')
  assert.deepEqual([alone.removed.length, alone.share, alone.full], [1, 1, ''])
  assert.match(alone.ask, /Picking Opt 7 removes Opt 2 \(60% of tons\)/)
  const back = R.hmcRuleOptionPlan([option('Opt 7', 'opt7_set_offer')], 'opt2_dec_2026', 'Opt 2')
  assert.match(back.ask, /Option 6 or Option 7 cannot be combined.*\n\nPicking Opt 2 removes Opt 7 \(100% of tons\)/)
  const six = [option('Dec', 'opt6_average', { percentOfTons: 0.5 })]
  assert.deepEqual(R.hmcRuleOptionPlan(six, 'opt6_average', 'Opt 6'), { removed: [], share: 0.5, ask: '', full: '' }, 'both halves of option 6 stay')
  assert.equal(R.hmcRuleOptionPlan(half, 'opt7_set_offer', 'Opt 7', 'Opt 2').ask, '', 'switching the only row removes nothing')
})

test('the shipped add-option button changes nothing on Cancel', () => {
  const body = between('function de(e){if(!W)return;', 'function pe(e)')
  const run = (tranches, id, answer) => {
    const out = { asked: 0, alerts: 0, saved: null }
    const window = { confirm: () => { out.asked += 1; return answer }, alert: () => { out.alerts += 1 } }
    const options = [{ id: 'opt2_dec_2026', shortLabel: 'Opt 2', combinable: true }, { id: 'opt7_set_offer', shortLabel: 'Opt 7', combinable: false }]
    new Function('W', 'fe', '__hrOptPlan', 'window', 'ce', 'mn', '__cass', `${body};de(${JSON.stringify(id)})`)({ tranches }, options, R.hmcRuleOptionPlan, window, (patch) => { out.saved = patch.tranches }, (row) => row, undefined)
    return out
  }
  const rows = [option('Opt 2', 'opt2_dec_2026')]
  assert.deepEqual(run(rows, 'opt7_set_offer', false), { asked: 1, alerts: 0, saved: null })
  const yes = run(rows, 'opt7_set_offer', true).saved
  assert.deepEqual(yes.map((row) => [row.option, row.percentOfTons]), [['opt7_set_offer', 1]])
  assert.deepEqual(run(rows, 'opt2_dec_2026', true), { asked: 0, alerts: 1, saved: null })
})

/* ----------------------------- App health ----------------------------- */

test('App health reports a load on a missing contract and never relinks it', () => {
  assert.equal(main.includes('Relinked to “${i.name}”'), false)
  assert.match(main, /id:`load-no-contract-\$\{e\.id\}`,severity:`error`/)
})
