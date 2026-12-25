'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const L = require('../src/cass/priceLock.cjs')
const R = require('../src/cass/hmcRules.cjs')
const Sync = require('../src/cass/cmeSync.cjs')
const Math2 = require('../src/cass/cassMath.cjs')
const Settled = require('../src/cass/hmcSettled.cjs')
const Audit = require('../src/cass/auditChecks.cjs')

// Made-up growers, contracts and prices throughout.
const NOW = new Date(2027, 2, 10, 14, 0)
const TODAY = '2027-03-10'
const PRICES = { ZCU27: 4.41, ZCZ27: 4.5025, ZCH28: 4.62, ZCK28: 4.7, ZCN28: 4.75 }
const QUOTES = (over = {}) =>
  Object.fromEntries(
    Object.entries({ ...PRICES, ...over }).map(([symbol, pricePerBu]) => [symbol, { symbol, pricePerBu, fetchedAt: NOW.toISOString(), marketTimestamp: NOW.toISOString(), providerLabel: 'Test board', stale: false }]),
  )
const row = (id, option, patch = {}) => ({ id, option, label: id, cmePrice: 0, basis: 0.25, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2027-12-10', ...patch })
const offer = (patch = {}) => ({ id: 'c1', growerId: 'g1', name: 'North field', harvestYear: '2027', active: true, correctionSlope: 0.25, contractedTons: 500, contractedBushels: 17857, tranches: [row('t1', 'opt2_dec_2026')], priceLock: L.openLock(), ...patch })
const sign = (contract = offer(), opts = {}) => L.signContract(contract, { signedOn: TODAY, quotes: QUOTES(), now: NOW, ...opts })
const price = (contract, index = 0) => contract.tranches[index].cmePrice
const later = (days) => new Date(NOW.getTime() + days * 86400000)
const load = (id, patch = {}) => ({ id, ticketNumber: id, date: '2027-09-20', growerId: 'g1', contractId: 'c1', deliveredTons: 25, testedMoisture: 28, testedBushelWeight: 56, foreignMaterial: 0.5, ...patch })

test('signing today locks every month that has a price, with its source and date', () => {
  const signed = sign(offer(), { quotes: QUOTES({ ZCU27: 0 }) })
  assert.deepEqual(Object.keys(signed.priceLock.months), ['ZCZ27', 'ZCH28', 'ZCK28', 'ZCN28'], 'September has no price, so it is not locked')
  assert.deepEqual(signed.priceLock.months.ZCH28, { price: 4.62, source: 'board', provider: 'Test board', quotedAt: NOW.toISOString(), lockedAt: NOW.toISOString() })
  assert.equal(signed.priceLock.signedOn, TODAY)
  assert.equal(price(signed), 4.5025)
  assert.deepEqual(L.missingKeys(signed), [])
})

test('today’s price is never used for a past date, an old quote or a price from another day', () => {
  for (const [why, opts] of [
    ['past date', { signedOn: '2027-03-09' }],
    ['paper has other prices', { usePaper: true }],
    ['stale', { quotes: Object.fromEntries(Object.entries(QUOTES()).map(([k, q]) => [k, { ...q, stale: true }])) }],
    ['fetched yesterday', { quotes: Object.fromEntries(Object.entries(QUOTES()).map(([k, q]) => [k, { ...q, fetchedAt: later(-1).toISOString() }])) }],
    ['market closed for a week', { quotes: Object.fromEntries(Object.entries(QUOTES()).map(([k, q]) => [k, { ...q, marketTimestamp: later(-7).toISOString() }])) }],
    ['no quotes', { quotes: {} }],
  ]) {
    const signed = sign(offer({ tranches: [row('t1', 'opt2_dec_2026', { cmePrice: 4.9, cmeSource: 'auto' })] }), opts)
    assert.deepEqual(signed.priceLock.months, {}, why)
    assert.equal(price(signed), 0, `${why}: held as unpriced`)
    assert.deepEqual(L.missingKeys(signed), ['ZCZ27'], why)
  }
  assert.throws(() => sign(offer(), { signedOn: '2027-03-11' }), /future/)
  assert.throws(() => sign(offer(), { signedOn: '' }), /date/)
  assert.throws(() => sign(sign()), /already signed/)
})

test('a paper price fills a missing month once, and is not a way around the admin change', () => {
  const waiting = sign(offer(), { signedOn: '2027-02-01' })
  const priced = L.enterPaperPrice(waiting, 'ZCZ27', '4.38', NOW)
  assert.equal(price(priced), 4.38)
  assert.equal(priced.priceLock.months.ZCZ27.source, 'paper')
  assert.throws(() => L.enterPaperPrice(priced, 'ZCZ27', 4.4, NOW), /already locked/)
  assert.throws(() => L.enterPaperPrice(waiting, 'ZCZ27', 0, NOW), /price/)
})

test('nothing moves a signed contract: CME sync, a typed price, a season change of the clock', () => {
  const signed = sign()
  const market = { quotesBySymbol: QUOTES({ ZCZ27: 5.9 }) }
  assert.deepEqual(Sync.planHmcContractCmeSync([signed], null, market).updates, [])
  assert.deepEqual(Sync.collectContractSpecs([signed]).filter((spec) => spec.symbol === 'ZCH28'), [])
  const edited = { ...signed, tranches: [{ ...signed.tranches[0], cmePrice: 5.9, cmeSource: 'auto' }] }
  assert.equal(price(L.applyLock(edited, later(400))), 4.5025)
  assert.equal(L.applyLock(signed, later(400)), signed, 'the same object when nothing changed')

  const undated = sign(offer({ harvestYear: '', tranches: [row('t1', 'opt3_mar_2027', { payoutDueDate: '' })] }))
  assert.equal(price(undated), 4.62)
  assert.equal(price(L.applyLock({ ...undated }, later(400))), 4.62, 'a contract with no harvest year keeps the season it was signed in')
})

test('changing the option uses the price locked for the new month, with its payout date', () => {
  const signed = sign()
  const market = { quotesBySymbol: QUOTES({ ZCK28: 6 }) }
  const may = Sync.switchTrancheOption(signed.tranches[0], { id: 'opt4_may_2027', shortLabel: 'Option 4', defaultDue: '2027-05-10' }, signed, market)
  assert.equal(may.cmePrice, 4.7)
  assert.equal(may.payoutDueDate, '2028-05-10', 'the May of this harvest year')
  const average = Sync.switchTrancheOption(signed.tranches[0], { id: 'opt6_average', shortLabel: 'Option 6', defaultDue: '2026-12-10' }, signed, market)
  assert.equal(average.cmePrice, 4.5965, 'mean of the five locked months')
  const noSept = sign(offer(), { quotes: QUOTES({ ZCU27: 0 }) })
  const held = Sync.switchTrancheOption(noSept.tranches[0], { id: 'opt6_average', shortLabel: 'Option 6', defaultDue: '2026-12-10' }, noSept, market)
  assert.equal(held.cmePrice, 0, 'an average with a month missing is asked for, not worked out from four')
  const added = Sync.newTrancheWithQuote(row('t2', 'opt5_jul_2027', { payoutDueDate: '2027-07-10' }), signed, market)
  assert.equal(added.cmePrice, 4.75)
  assert.equal(added.payoutDueDate, '2028-07-10')
})

test('changing a locked price takes admin and a reason, and keeps the old price', () => {
  const signed = sign()
  const change = { key: 'ZCZ27', price: 4.45, reason: 'Typing error on the paper', admin: true, now: later(3) }
  assert.throws(() => L.changeLockedPrice(signed, { ...change, admin: false }), /admin/)
  assert.throws(() => L.changeLockedPrice(signed, { ...change, reason: ' ' }), /reason/)
  const next = L.changeLockedPrice(signed, change)
  assert.equal(price(next), 4.45)
  const last = next.priceLock.history.at(-1)
  assert.deepEqual([last.from, last.to, last.reason, last.at], [4.5025, 4.45, 'Typing error on the paper', later(3).toISOString()])
  assert.throws(() => L.unsignContract(signed, { reason: 'x', admin: false }), /admin/)
  assert.equal(L.isSigned(L.unsignContract(signed, { reason: 'Signed the wrong one', admin: true, now: NOW })), false)
})

test('contracts from before price locks: a typed price is kept, a board price is asked for', () => {
  const old = (id, tranche, patch = {}) => ({ ...offer({ id, tranches: [tranche] }), priceLock: undefined, ...patch })
  const contracts = [
    old('typed', row('a', 'opt2_dec_2026', { cmePrice: 4.33, cmeSource: 'manual' })),
    old('older', row('b', 'opt2_dec_2026', { cmePrice: 4.21 })),
    old('board', row('c', 'opt2_dec_2026', { cmePrice: 4.9, cmeSource: 'auto', cmeSymbol: 'ZCZ27' })),
    old('offer', row('d', 'opt2_dec_2026', { cmePrice: 4.9, cmeSource: 'auto', cmeSymbol: 'ZCZ27' }), { growerId: 'g2' }),
  ]
  const growers = [{ id: 'g1', name: 'Test Grower', contractDate: '2027-01-15' }, { id: 'g2', name: 'Prospect' }]
  const { contracts: next } = L.reconcile({ contracts, loads: [], growers, now: NOW })
  assert.deepEqual(next.map((c) => [c.priceLock.status, price(c)]), [['signed', 4.33], ['signed', 4.21], ['signed', 0], ['open', 4.9]])
  assert.equal(next[2].priceLock.signedOn, '2027-01-15')
  assert.deepEqual(next.map((c) => L.missingKeys(c).length), [0, 0, 1, 0])

  const twoPrices = old('two', row('e', 'opt2_dec_2026', { cmePrice: 4.33, percentOfTons: 0.5 }))
  twoPrices.tranches.push(row('f', 'opt2_dec_2026', { cmePrice: 4.6, percentOfTons: 0.5 }))
  const kept = L.reconcile({ contracts: [twoPrices], loads: [], growers, now: NOW }).contracts[0]
  assert.deepEqual([price(kept, 0), price(kept, 1)], [4.33, 4.6], 'two rows of one month keep their own prices')
  assert.equal(L.reconcile({ contracts: next, loads: [], growers, now: later(1) }).contracts, next, 'a second look changes nothing')
})

test('a lock survives an older copy of the contract, and the later edit wins on both stations', () => {
  const signed = sign()
  const first = L.reconcile({ contracts: [signed], loads: [], growers: [], now: NOW })
  assert.equal(first.contracts[0], signed)
  const oldCopy = offer({ priceLock: undefined, tranches: [row('t1', 'opt2_dec_2026', { cmePrice: 5.9, cmeSource: 'auto' })] })
  const saved = JSON.parse(JSON.stringify(first.locks))
  assert.equal(price(L.reconcile({ contracts: [oldCopy], loads: [], growers: [], known: saved, now: later(9) }).contracts[0]), 4.5025)
  const changed = L.changeLockedPrice(signed, { key: 'ZCZ27', price: 4.4, reason: 'r', admin: true, now: later(1) })
  assert.equal(price(L.reconcile({ contracts: [changed], loads: [], growers: [], known: saved, now: later(9) }).contracts[0]), 4.4)
  const a = sign(offer(), { now: NOW }).priceLock
  const b = { ...a, updatedAt: later(1).toISOString() }
  assert.equal(L.newerLock(a, b), a)
  assert.equal(L.newerLock(b, a), a)
})

test('loads already paid keep the pricing they were paid on; unpaid loads are held until the paper price', () => {
  const before = offer({ priceLock: undefined, tranches: [row('t1', 'opt2_dec_2026', { cmePrice: 4.8, cmeSource: 'auto' })] })
  const growers = [{ id: 'g1', name: 'Test Grower' }]
  const loads = [load('paid', { settled: true, settledAs: 'paid', settledAt: '2027-11-01' }), load('open')]
  const total = (contracts, list) => Math2.hmcCommodityStatement({ contracts, loads: list, growers, settings: {}, asOf: '2027-12-01' }).grower.total
  const paidOnly = total([before], [loads[0]])
  assert.ok(paidOnly > 0)

  const next = L.reconcile({ contracts: [before], loads, growers, now: NOW })
  assert.equal(price(next.contracts[0]), 0)
  assert.equal(next.loads[0].paidPricing[0].cmePrice, 4.8)
  assert.equal(next.loads[1], loads[1])
  assert.equal(total(next.contracts, next.loads), paidOnly, 'only the paid load is in the total')
  assert.equal(R.hmcRuleLoadBlock(next.contracts, load('new')), '', 'corn can still be received')

  const priced = L.enterPaperPrice(next.contracts[0], 'ZCZ27', 4.3, NOW)
  const expected = paidOnly + total([priced], [loads[1]])
  assert.ok(Math.abs(total([priced], next.loads) - expected) < 0.011, 'paid at 4.80, the rest at the paper price')

  const [contracts, view] = R.hmcRulePaidView([priced], next.loads)
  assert.equal(contracts.length, 2)
  assert.equal(contracts[0], priced)
  assert.equal(contracts[1].contractedBushels, 0, 'the contracted bushels are not counted twice')
  assert.equal(view[1], next.loads[1])
  const plain = [[priced], [loads[1]]]
  const same = R.hmcRulePaidView(...plain)
  assert.ok(same[0] === plain[0] && same[1] === plain[1])
})

test('Audit all lists the signed contracts that need their paper price', () => {
  const waiting = sign(offer(), { signedOn: '2027-02-01' })
  const run = (contracts, loads = []) => Audit.auditAll({ growers: [{ id: 'g1', name: 'Test Grower', active: true }], hmc: { contracts, loads, settings: {} }, asOf: '2027-12-01' }).findings.map((item) => item.title)
  assert.ok(run([waiting]).includes('Signed contract needs its paper price'))
  assert.ok(!run([waiting]).includes('Pricing option has no price'), 'listed once')
  assert.ok(!run([sign()]).includes('Signed contract needs its paper price'))
  assert.ok(run([offer()], [load('a')]).includes('Contract with loads is not marked signed'))
})

test('the shipped printed contract shows the locked prices, and says when they are not locked', () => {
  const dist = path.join(__dirname, '../dist')
  const name = fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)[1]
  const main = fs.readFileSync(path.join(dist, 'assets', name), 'utf8')
  const from = main.indexOf('_i=`<p><strong>')
  const template = main.slice(from, main.indexOf('`', from + 4) + 1)
  const start = main.indexOf('function vi(e){return`<span class="fill">')
  const code = main.slice(start, main.indexOf('function wi(e)', start))
  const print = new Function('ae', 'ue', 'K', 'U', 'HmcCass', '__hrLight', `const globalThis={HmcCass},window={HmcCass},Y={getState:()=>({})};let ${template};${code};return Ci`)(
    (t) => (t.option === 'opt7_set_offer' ? t.setPricePerBu : t.cmePrice + t.basis),
    35.714,
    (n, d) => Number(n).toFixed(d),
    (s) => String(s),
    { cme: { printParts: L.printParts }, fillBuyerMarkup: (s) => s },
    require('../src/cass/hmcRules.cjs').hmcRuleLightLimit,
  )
  const text = (contract) => print({ name: 'Test Grower', contractDate: '2027-01-02' }, contract).replace(/<[^>]*>/g, '')
  const signed = text(sign())
  for (const part of ['Sept CME board $ 4.410', 'Dec CME board $ 4.5025', 'March CME board $ 4.620', 'May CME board $ 4.700', 'July CME board $ 4.750', 'this 10 day of March 2027']) assert.ok(signed.includes(part), part)
  assert.ok(!signed.includes('not locked'))
  const open = text(offer({ tranches: [row('t1', 'opt2_dec_2026', { cmePrice: 4.9, cmeSource: 'auto' })] }))
  assert.ok(open.includes('Dec CME board $ 4.900 (not locked)'))
  assert.ok(open.includes('this 2 day of January 2027'))
  const waiting = text(sign(offer(), { signedOn: '2027-02-01' }))
  assert.match(waiting, /Dec CME board \$ _+ BU/)
  assert.ok(!waiting.includes('$ 0.25 /bu'), 'the basis alone is not printed as a price')
})

test('marking paid keeps the pricing on the load, also after Finalize; Unsettle lets go of it', () => {
  const contracts = [sign()]
  const settle = (loads, as) => Settled.settleLoads({ growerId: 'g1', contracts, loads, bushelsOf: () => 900, as, now: NOW }).loads
  const finalized = settle([load('a')], 'finalized')
  assert.equal(finalized[0].paidPricing, undefined, 'finalized is not paid yet')
  const paid = settle(finalized, 'paid')
  assert.equal(paid[0].settledAs, 'paid')
  assert.equal(paid[0].paidPricing[0].cmePrice, 4.5025)
  assert.equal(settle(paid, 'paid')[0], paid[0])
  assert.equal(Settled.unsettleLoads(paid, ['a']).loads[0].paidPricing, undefined)
})
