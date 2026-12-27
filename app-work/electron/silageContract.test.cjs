'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const forms = require('../src/cass/contractForms.cjs')
const figuring = require('../src/harvest-day/figuring.cjs')
const Info = require('../src/cass/missingInfo.cjs')
const Q = require('../src/cass/quickbooksOnline.cjs')
const PaidSilage = require('../src/cass/paidSilage.cjs')
const Import = require('../src/cass/contractImport.cjs')
const Review = require('../src/cass/importReview.cjs')
const { formatPayoutDates } = require('../src/cass/growerSummary.cjs')

const GROWERS = [{ id: 'g1', name: 'Test Farm A' }]
const load = (ticketNumber, over = {}) => ({ ticketNumber, customer: 'Test Farm A', arrivedAt: '2027-09-05T15:00:00.000Z', wetTons: 30, moisturePct: 70, dryMatterPct: 30, ...over })
const contract = (id, over = {}) => ({ ...forms.blankSilageContract('g1', 'corn_silage', 0, id), harvestYear: '2027', name: id, pricePerPayTon: 42, ...over })
const figure = (loads, contracts, { commodity = 'corn_silage', price = 38, assign = {}, paid, pricing = {}, fields = [] } = {}) =>
  M.presentHarvest({
    commodity,
    harvest: { loads, samples: [], holds: {}, excluded: {}, assign, paid },
    program: figuring.defaultSilageProgram(),
    pricing: { ...M.defaultPricing(commodity), growerPerPayTon: price, ...pricing },
    contracts,
    growers: GROWERS,
    fields,
  }).lines
const calendar = (lines, contracts, commodity = 'corn_silage') => M.payoutCalendar({ commodity, growers: GROWERS, contracts, lines })
const hay = (over) => contract('hay', { commodity: 'alfalfa_silage', pricePerPayTon: 180, cuttings: { first: { on: true }, second: { on: true } }, ...over })

test('a price typed on a new contract is the price paid', () => {
  const [line] = figure([load('1')], [contract('c1')])
  assert.equal(line.growerPrice, 42)
  assert.equal(line.growerGross, 1260)
  assert.equal(figure([load('1')], [contract('c1', { active: false })])[0].growerPrice, 38)
})

test('an alfalfa contract price beats the Pricing Rules price for the cutting', () => {
  const loads = [load('1', { wetTons: 25, moisturePct: 50, dryMatterPct: 50 })]
  const options = { commodity: 'alfalfa_silage', price: 100, assign: { 1: { cutting: 'first' } }, pricing: { cuttings: { first: 110 } } }
  assert.equal(figure(loads, [hay()], options)[0].growerGross, 2556.82)
  assert.equal(figure(loads, [hay({ cuttings: { first: { on: true, price: 190 } } })], options)[0].growerPrice, 190)
  assert.equal(figure(loads, [hay({ live: true, pricePerPayTon: 0 })], options)[0].growerPrice, 110)
})

test('two contracts that fit leave the load unpriced until one is chosen', () => {
  const both = [contract('a'), contract('b', { pricePerPayTon: 45 })]
  const [line] = figure([load('1')], both)
  assert.equal(line.contractProblem, 'choose')
  assert.deepEqual(line.contractCandidates, ['a', 'b'])
  assert.equal(line.growerGross, null)
  assert.equal(line.growerId, 'g1')
  assert.equal(M.contractProblemText(line), '2 contracts fit. Choose one')
  const row = calendar([line], both).rows[0]
  assert.equal(row.total, 0)
  assert.match(M.calendarNotes(row, 'corn_silage').join(), /Not priced, not in the totals: 1 load \(ticket 1\)/)

  assert.equal(figure([load('1')], both, { assign: { 1: { contractId: '' } } })[0].contractProblem, 'choose')
  assert.equal(figure([load('1')], both, { assign: { 1: { contractId: 'b' } } })[0].growerGross, 1350)
  assert.equal(figure([load('1')], both, { assign: { 1: { contractId: 'none' } } })[0].growerPrice, 38)
})

const northSouth = (over = {}) => [
  contract('a', { fields: [{ id: 'f1', name: 'North' }], ...over }),
  contract('b', { pricePerPayTon: 45, fields: [{ id: 'f2', name: 'South' }], ...over }),
]
const BOOK = [
  { id: 'n', name: 'North', growerId: 'g1' },
  { id: 's', name: 'South', growerId: 'g1', scaleAliases: ['Pivot 9'] },
  { id: 'e', name: 'East', growerId: 'g1' },
]

test('with two contracts each load is paid on the one that lists its field', () => {
  for (const commodity of ['corn_silage', 'alfalfa_silage']) {
    const both = northSouth({ commodity })
    const rates = (loads, assign) => figure(loads, both, { commodity, assign, fields: BOOK }).map((line) => [line.contractId, line.growerPrice])
    assert.deepEqual(rates([load('1'), load('2')], { 1: { fieldId: 'n' }, 2: { fieldId: 's' } }), [['a', 42], ['b', 45]])
    assert.deepEqual(rates([load('1', { fieldName: 'north' }), load('2', { fieldName: 'PIVOT 9' })]), [['a', 42], ['b', 45]])
    assert.deepEqual(rates([load('1', { customer: 'Test Farm A North' }), load('2', { customer: 'Test Farm A South' })]), [['a', 42], ['b', 45]])
  }
  const [line] = figure([load('1', { customer: 'Test Farm A North' })], northSouth())
  assert.equal(line.growerPrice, 42)
  assert.equal(line.contractField, 'North')
})

test('a load is asked about when its field is on no contract, on both, or not known', () => {
  const ask = (loads, contracts, assign) => {
    const [line] = figure([loads], contracts, { assign, fields: BOOK })
    assert.equal(line.growerGross, null)
    return [line.contractProblem, line.contractWhy]
  }
  assert.deepEqual(ask(load('1'), northSouth(), { 1: { fieldId: 'e' } }), ['choose', 'East is on no contract'])
  assert.deepEqual(ask(load('1'), northSouth({ fields: [{ id: 'f', name: 'North' }] }), { 1: { fieldId: 'n' } }), ['choose', 'North is on more than one contract'])
  assert.deepEqual(ask(load('1'), northSouth()), ['choose', 'No field on this load'])
  assert.deepEqual(ask(load('1'), northSouth({ fields: [{ id: 'f', name: 'Field 1' }] }), { 1: { fieldId: 'n' } }), ['choose', 'North is on no contract'])
  assert.deepEqual(ask(load('1', { customer: 'Test Farm A Section 7' }), northSouth({ fields: [{ id: 'f', name: 'Section 5' }] })), ['choose', 'No field on this load'])
})

test('a scale name or a missing price on one contract does not hide the other', () => {
  const [a, b] = northSouth()
  const south = { assign: { 1: { fieldId: 's' } }, fields: BOOK }
  assert.equal(figure([load('1')], [{ ...a, scaleNames: 'Test Farm A' }, b], south)[0].contractId, 'b')
  const [line] = figure([load('1')], [a, { ...b, pricePerPayTon: 0 }], south)
  assert.equal(line.growerGross, null)
  assert.equal(M.contractProblemText(line), 'The contract for South has no price')
  const named = [contract('a', { scaleNames: 'Test Farm A Pit 1' }), contract('b', { scaleNames: 'Test Farm A Pit 2' })]
  assert.equal(figure([load('1', { customer: 'Test Farm A Pit 2' })], named)[0].contractId, 'b')
})

test('fields match by ground when their names do not', () => {
  const ground = { township: '5N', range: '60W', section: '12', piece: 'NE' }
  const [a, b] = northSouth()
  const line = figure([load('1')], [a, { ...b, fields: [{ id: 'f2', name: 'Field 1', ...ground }] }], { assign: { 1: { fieldId: 'x' } }, fields: [{ id: 'x', name: 'Creek', growerId: 'g1', ...ground }] })[0]
  assert.equal(line.contractId, 'b')
})

test('haylage and small grains growers stay on 12% moisture', () => {
  for (const commodity of ['alfalfa_silage', 'small_grains_silage']) {
    const [line] = figure([load('1', { wetTons: 25, moisturePct: 50, dryMatterPct: 50 })], [contract('k', { commodity, pricePerPayTon: 180, payTargetDmPct: 36 })], { commodity })
    assert.equal(line.payTons, 25 * (50 / 88))
    assert.equal(line.growerGross, 2556.82)
  }
  assert.equal(figure([load('1')], [contract('c', { payTargetDmPct: 35 })])[0].payTons, 30 * (30 / 35))
})

test('silage over the moisture limit is still paid in full', () => {
  const [line] = figure([load('1', { moisturePct: 75, dryMatterPct: 25 })], [contract('c')])
  assert.equal(line.overCap, true)
  assert.equal(line.growerOnCheck, 1050)
})

test('a load never uses a contract from another year by itself', () => {
  const old = contract('old', { harvestYear: '2026' })
  const [line] = figure([load('1')], [old])
  assert.equal(line.contractId, '')
  assert.equal(line.growerGross, null)
  assert.equal(M.contractProblemText(line), 'No 2027 contract')
  assert.equal(figure([load('1')], [old, contract('new', { pricePerPayTon: 44 })])[0].growerPrice, 44)
  assert.deepEqual(M.contractsForYear([old, contract('new')], 'corn_silage', '2027').map((item) => item.id), ['new'])
})

test('a load waiting for its contract is not missing a grower', () => {
  const contracts = [contract('a', { scaleNames: 'North Pit' }), contract('b', { scaleNames: 'North Pit' })]
  const row = Info.rowOf(load('1', { customer: 'North Pit' }), 'corn_silage', { contractId: '' })
  assert.equal(Info.lookup({ growers: GROWERS, contracts }).growerId(row), 'g1')
})

test('a load paid in full keeps its price, and one paid in part is owed at the contract price', () => {
  const posted = (net) => {
    const record = {
      commodity: 'corn_silage', role: 'grower', realmId: 'r1', environment: 'sandbox', settlementId: 's1',
      qboTxnId: 'B1', qboBillId: 'B1', qboBillPaymentId: 'P1', txnDate: '2027-10-10', postedAt: '2027-10-10T12:00:00.000Z',
      loads: [{ loadId: '1', baseLoadId: '1', ticketNumber: '1', tons: 30, rate: 38, net }],
    }
    const state = { quickbooksOnline: { ...Q.defaultQbOnlineState(), environment: 'sandbox', postedLoads: Q.recordPostedLoads({}, record) }, harvests: { corn_silage: { loads: [load('1')] } } }
    return PaidSilage.stampPaidPrices(state).harvests.corn_silage.paid
  }
  assert.deepEqual(posted(1140), { 1: { rate: 38, tons: 30, net: 1140 } })
  const [full] = figure([load('1')], [contract('c1')], { paid: posted(1140) })
  assert.equal(full.growerGross, 1140)
  assert.equal(full.contractId, 'c1')
  assert.equal(figure([load('1')], [contract('a'), contract('b')], { paid: posted(1140) })[0].growerGross, 1140)
  assert.equal(figure([load('1')], [contract('c1')], { paid: posted(570) })[0].growerGross, 1260)
})

test('payment dates follow the harvest year of the contract', () => {
  const dates = (harvestYear) => forms.payoutOptions('corn_silage', { harvestYear }).map((option) => option.due)
  assert.deepEqual(dates('2026'), ['', '2026-12-10', '2027-01-10', '2027-02-10', '2027-03-10', '2027-05-10', '2027-07-10'])
  assert.deepEqual(dates('2027'), ['', '2027-12-10', '2028-01-10', '2028-02-10', '2028-03-10', '2028-05-10', '2028-07-10'])
  const december = contract('c1', { tranches: [{ id: 't', option: 'dec_2026', label: 'December 10th, 2026', percentOfTons: 1, payoutDueDate: '2026-12-10' }] })
  assert.deepEqual(calendar(figure([load('1')], [december]), [december]).dates.map((date) => date.key), ['2027-12-10'])
  assert.deepEqual(formatPayoutDates(december, 'corn_silage'), ['2027-12-10'])
  assert.equal(forms.contractYear({ contractDate: '2028-03-01' }), 2028)
  assert.equal(forms.blankSilageContract('g1', 'corn_silage', 0, 'x', new Date(2028, 1, 1)).harvestYear, '2028')
})

test('the 30 days run from the last load of each harvest window, or from a typed date', () => {
  const corn = contract('c1')
  const loads = [load('1'), load('2', { arrivedAt: '2027-09-20T15:00:00.000Z' })]
  assert.deepEqual(calendar(figure(loads, [corn]), [corn]).dates.map((date) => date.key), ['2027-10-20'])
  const fixed = contract('c1', { lastHarvestDate: '2027-09-25' })
  assert.deepEqual(calendar(figure(loads, [fixed]), [fixed]).dates.map((date) => date.key), ['2027-10-25'])

  const cut = [load('1', { arrivedAt: '2027-06-01T15:00:00.000Z' }), load('2', { arrivedAt: '2027-07-10T15:00:00.000Z' })]
  const assign = { 1: { cutting: 'first' }, 2: { cutting: 'second' } }
  const datesOf = (item) => calendar(figure(cut, [item], { commodity: 'alfalfa_silage', assign }), [item], 'alfalfa_silage').dates.map((date) => date.key)
  assert.deepEqual(datesOf(hay()), ['2027-07-01', '2027-08-09'])
  assert.deepEqual(datesOf(hay({ cuttings: { first: { on: true, lastHarvestDate: '2027-06-05' }, second: { on: true } } })), ['2027-07-05', '2027-08-09'])
})

test('the printed contract carries its own year, dates and blank price', () => {
  const model = (over) => ({ grower: GROWERS[0], company: {}, contract: contract('c1', over) })
  const html = forms.contractHtml('corn_silage', model({
    tranches: [{ id: 't1', option: 'jul_2027', percentOfTons: 0.5 }, { id: 't2', option: 'date_2028-03-22', percentOfTons: 0.5, payoutDueDate: '2028-03-22' }],
  }))
  assert.match(html, /December 10th, 2027/)
  assert.match(html, /July 10th, 2028, ☑/)
  assert.match(html, /by April 15th, 2027/)
  assert.match(html, /Paid on March 22, 2028 \(50% of tons\)/)
  assert.doesNotMatch(html, /2026/)
  const blank = forms.contractHtml('alfalfa_silage', model({ pricePerPayTon: 0 }))
  assert.match(blank, /Agreed dry hay base Price: \$_+ \/dry ton/)
  assert.doesNotMatch(blank, /\$110/)
})

test('a printed 2027 contract reads back with its year and payment choices', () => {
  const written = contract('c1', { tranches: ['dec_2026', 'mar_2027'].map((option) => ({ id: option, option, percentOfTons: 0.5 })) })
  const text = forms.fillParagraphs('corn_silage', { grower: GROWERS[0], company: {}, contract: written }).join('\n')
  const scan = Import.parseContractText(text)
  assert.equal(scan.harvestYear, '2027')
  assert.equal(scan.commodity, 'corn_silage')
  const fresh = { ...forms.blankSilageContract('g1', 'corn_silage', 0, 'c2', new Date(2026, 5, 1)) }
  const review = Review.buildReview({ scan, grower: GROWERS[0], contract: fresh, commodity: 'corn_silage' })
  assert.deepEqual(review.mismatch, [])
  const { contractPatch } = Review.applyReview(review, Review.defaultPicks(review), { grower: GROWERS[0], contract: fresh, commodity: 'corn_silage' })
  assert.equal(contractPatch.harvestYear, '2027')
  assert.deepEqual(contractPatch.tranches.map((row) => [row.option, row.payoutDueDate]), [['dec_2026', '2027-12-10'], ['mar_2027', '2028-03-10']])

  // Leaving the year as it was keeps the dates that are on the paper.
  const picks = Review.defaultPicks(review)
  picks.checked['contract:harvestYear'] = false
  const kept = Review.applyReview(review, picks, { grower: GROWERS[0], contract: fresh, commodity: 'corn_silage' })
  assert.deepEqual(kept.contractPatch.tranches.map((row) => row.option), ['date_2027-12-10', 'date_2028-03-10'])
})

test("another grower's, crop's or year's paper starts with nothing ticked", () => {
  const scan = (over) => ({ growerName: 'Test Farm A', price: 50, acres: 10, commodity: 'corn_silage', harvestYear: '2027', payouts: [], ...over })
  const review = (over, grower = GROWERS[0]) => Review.buildReview({ scan: scan(over), grower, contract: contract('c1', { live: true, acres: 0 }), commodity: 'corn_silage' })
  const ticked = (result) => Object.values(Review.defaultPicks(result).checked).filter(Boolean).length
  assert.equal(review({}).mismatch.length, 0)
  assert.ok(ticked(review({})) > 0)
  for (const [over, words] of [[{ growerName: 'Sample Ranch B' }, /names Sample Ranch B/], [{ commodity: 'sorghum_silage' }, /Sorghum Silage contract/], [{ harvestYear: '2026' }, /2026 harvest/]]) {
    const result = review(over)
    assert.match(result.mismatch.join(), words)
    assert.equal(ticked(result), 0)
  }
  const dale = { id: 'g2', name: 'Dale Sample Farms LLC' }
  for (const growerName of ['Dale Sample', 'D. Sample', 'Dale Sampie', '']) assert.deepEqual(review({ growerName }, dale).mismatch, [])
  assert.equal(review({ growerName: 'Rick Sample' }, dale).mismatch.length, 1)
})
