const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const XLSX = require('xlsx')

const rfvMath = require('../src/cass/rfvMath.cjs')
const cmeQuotes = require('./cmeQuotes.cjs')
const cmeSync = require('../src/cass/cmeSync.cjs')
const hmcRules = require('../src/cass/hmcRules.cjs')
const { auditAll } = require('../src/cass/auditChecks.cjs')

const STORE_WORKBOOK = '/cursor/stores/bc-ea2d612f-8327-43b8-8dd6-a82ebf4da83f/internal/rfv-forage/RFV_Forage_Pricing_Calculator.xlsx'
const FIXED_WORKBOOK = '/cursor/stores/bc-ea2d612f-8327-43b8-8dd6-a82ebf4da83f/docs/RFV_Forage_Pricing_Calculator_fixed.xlsx'

const WORKBOOK_REF_AT_460 = [
  { id: 'dry_corn', medianRfv: null, multiplierLow: null, multiplierHigh: null, priceLow: null, priceHigh: null, medianPrice: 4.6, cpAf: 1.0801164647318493 },
  { id: 'corn_silage', medianRfv: 130, multiplierLow: 8, multiplierHigh: 8, priceLow: 36.8, priceHigh: 36.8, medianPrice: 36.8, cpAf: 0.7215686274509803 },
  { id: 'grain_sorghum_silage', medianRfv: 115, multiplierLow: 6.769230769230769, multiplierHigh: 7.384615384615385, priceLow: 31.138461538461534, priceHigh: 33.96923076923077, medianPrice: 32.55384615384615, cpAf: 0.6028490028490028 },
  { id: 'forage_sorghum_silage', medianRfv: 102.5, multiplierLow: 5.846153846153846, multiplierHigh: 6.769230769230769, priceLow: 26.89230769230769, priceHigh: 31.138461538461534, medianPrice: 29.015384615384612, cpAf: 0.5689291101055806 },
  { id: 'small_grains_silage', medianRfv: 100, multiplierLow: 18.05128205128205, multiplierHigh: 18.05128205128205, priceLow: 83.03589743589743, priceHigh: 83.03589743589743, medianPrice: 83.03589743589743, cpAf: 0.3629191321499013 },
  { id: 'alfalfa_1', medianRfv: 132.5, multiplierLow: 21.661538461538463, multiplierHigh: 26.174358974358974, priceLow: 99.64307692307692, priceHigh: 120.40205128205127, medianPrice: 110.0225641025641, cpAf: 0.3472934472934473 },
  { id: 'alfalfa_2', medianRfv: 145, multiplierLow: 24.369230769230768, multiplierHigh: 27.979487179487176, priceLow: 112.09846153846152, priceHigh: 128.705641025641, medianPrice: 120.40205128205126, cpAf: 0.36005398110661263 },
  { id: 'alfalfa_3', medianRfv: 155, multiplierLow: 26.174358974358974, multiplierHigh: 29.784615384615382, priceLow: 120.40205128205127, priceHigh: 137.00923076923075, medianPrice: 128.705641025641, cpAf: 0.3656410256410256 },
  { id: 'alfalfa_4', medianRfv: 165, multiplierLow: 27.979487179487176, multiplierHigh: 31.58974358974359, priceLow: 128.705641025641, priceHigh: 145.3128205128205, medianPrice: 137.00923076923075, cpAf: 0.3706959706959707 },
]

function evaluateSheetFormula(ws, ref, seen = new Set()) {
  if (seen.has(ref)) throw new Error(`Formula cycle at ${ref}`)
  seen.add(ref)
  const cell = ws[ref]
  if (!cell) return null
  if (!cell.f) return cell.v
  const expr = cell.f.replace(/\$([A-Z]+)\$(\d+)|([A-Z]+)(\d+)/g, (_, a, b, c2, d2) => {
    const target = (a || c2) + (b || d2)
    return String(Number(evaluateSheetFormula(ws, target, new Set(seen))))
  })
  return Function(`"use strict"; return (${expr})`)()
}

test('RFV calculator matches exact workbook formulas & values at $4.60/bu across all 9 rows (and fixed xlsx G12:L14 recomputation)', () => {
  const state = rfvMath.defaultRfvState({ workbookExample: true })
  const result = rfvMath.evaluateRfv(state)
  assert.equal(result.rows.length, 9)
  assert.ok(Math.abs(result.anchorCpCostPerLb - 0.7215686274509803) < 1e-12)

  for (let i = 0; i < WORKBOOK_REF_AT_460.length; i += 1) {
    const ref = WORKBOOK_REF_AT_460[i]
    const row = result.rows[i]
    assert.equal(row.id, ref.id)
    assert.ok(Math.abs(row.medianPrice - ref.medianPrice) < 1e-9, `${row.id} medianPrice mismatch`)
    assert.ok(Math.abs(row.pricePerLbCpAf - ref.cpAf) < 1e-9, `${row.id} cpAf mismatch`)
    if (ref.medianRfv != null) {
      assert.ok(Math.abs(row.medianRfv - ref.medianRfv) < 1e-9, `${row.id} medianRfv`)
      assert.ok(Math.abs(row.multiplierLow - ref.multiplierLow) < 1e-9, `${row.id} multLow`)
      assert.ok(Math.abs(row.multiplierHigh - ref.multiplierHigh) < 1e-9, `${row.id} multHigh`)
      assert.ok(Math.abs(row.priceLow - ref.priceLow) < 1e-9, `${row.id} priceLow`)
      assert.ok(Math.abs(row.priceHigh - ref.priceHigh) < 1e-9, `${row.id} priceHigh`)
    }
  }

  if (fs.existsSync(STORE_WORKBOOK)) {
    const wb = XLSX.readFile(STORE_WORKBOOK)
    assert.deepEqual(wb.SheetNames, ['Forage Pricing Calculator'])
    const ws = wb.Sheets['Forage Pricing Calculator']
    assert.equal(ws.B4.v, 4.6)
    assert.ok(Math.abs(ws.B8.v - result.anchorCpCostPerLb) < 1e-12)
  }

  if (fs.existsSync(FIXED_WORKBOOK)) {
    const wbFixed = XLSX.readFile(FIXED_WORKBOOK)
    assert.deepEqual(wbFixed.SheetNames, ['Forage Pricing Calculator'])
    const wsFixed = wbFixed.Sheets['Forage Pricing Calculator']
    assert.equal(wsFixed.B4.v, 4.6)
    assert.equal(wsFixed.B5.v, 8)
    assert.equal(wsFixed.B6.v, 130)
    assert.equal(wsFixed.B7.v, 30)
    assert.ok(Math.abs(wsFixed.B8.v - result.anchorCpCostPerLb) < 1e-12)

    // Verify every single fixed row 12-14 cell now carries self-referenced formulas & matches app math on recomputation:
    for (const r of [12, 13, 14]) {
      assert.equal(wsFixed[`G${r}`].f, `(E${r}+F${r})/2`)
      assert.equal(wsFixed[`H${r}`].f, `$B$5*(E${r}/$B$6)*(C${r}/$B$7)`)
      assert.equal(wsFixed[`I${r}`].f, `$B$5*(F${r}/$B$6)*(C${r}/$B$7)`)
      assert.equal(wsFixed[`J${r}`].f, `H${r}*$B$4`)
      assert.equal(wsFixed[`K${r}`].f, `I${r}*$B$4`)
      assert.equal(wsFixed[`L${r}`].f, `(J${r}+K${r})/2`)
    }

    for (let i = 0; i < 9; i += 1) {
      const r = 10 + i
      const row = result.rows[i]
      assert.ok(Math.abs(wsFixed[`L${r}`].v - row.medianPrice) < 1e-12, `Fixed L${r} cached value mismatch`)
      assert.ok(Math.abs(evaluateSheetFormula(wsFixed, `L${r}`) - row.medianPrice) < 1e-12, `Fixed L${r} formula recompute mismatch`)
      assert.ok(Math.abs(wsFixed[`M${r}`].v - row.pricePerLbCpAf) < 1e-12, `Fixed M${r} cached value mismatch`)
      if (r >= 11) {
        assert.ok(Math.abs(evaluateSheetFormula(wsFixed, `G${r}`) - row.medianRfv) < 1e-12, `Fixed G${r} recompute mismatch`)
        assert.ok(Math.abs(evaluateSheetFormula(wsFixed, `H${r}`) - row.multiplierLow) < 1e-12, `Fixed H${r} recompute mismatch`)
        assert.ok(Math.abs(evaluateSheetFormula(wsFixed, `I${r}`) - row.multiplierHigh) < 1e-12, `Fixed I${r} recompute mismatch`)
        assert.ok(Math.abs(evaluateSheetFormula(wsFixed, `J${r}`) - row.priceLow) < 1e-12, `Fixed J${r} recompute mismatch`)
        assert.ok(Math.abs(evaluateSheetFormula(wsFixed, `K${r}`) - row.priceHigh) < 1e-12, `Fixed K${r} recompute mismatch`)
      }
    }
  }
})

test('RFV Pricing Rules patch matches CASS pay bases (30% DM silage vs 88% DM / 12% moisture hay)', () => {
  const state = rfvMath.defaultRfvState({ workbookExample: true })
  const evaluated = rfvMath.evaluateRfv(state)
  const patch = rfvMath.buildCassPricingPatch(evaluated, {
    corn_silage: { payTargetDmPct: 30 },
    sorghum_silage: { payTargetDmPct: 30 },
    small_grains_silage: { payTargetDmPct: 88 },
    alfalfa_silage: { payTargetDmPct: 88 },
  })
  assert.equal(patch.corn_silage.growerPerPayTon, 36.8)
  assert.equal(patch.sorghum_silage.growerPerPayTon, 32.55)
  assert.equal(patch.small_grains_silage.growerPerPayTon, 83.04)
  assert.equal(patch.alfalfa_silage.cuttings.first, 110.02)
  assert.equal(patch.alfalfa_silage.cuttings.second, 120.4)
  assert.equal(patch.alfalfa_silage.cuttings.third, 128.71)
  assert.equal(patch.alfalfa_silage.cuttings.fourth, 137.01)

  const scaled = rfvMath.buildCassPricingPatch(evaluated, {
    alfalfa_silage: { payTargetDmPct: 30 },
  })
  assert.equal(scaled.alfalfa_silage.cuttings.first, 37.51)
})

test('Corn futures mapping resolves all HMC option tranches with year rollover and December fallback', () => {
  const dec26 = rfvMath.decemberCornContractForYear(2026)
  assert.equal(dec26.year, 2026)
  assert.equal(dec26.monthCode, 'Z')
  assert.equal(dec26.symbol, 'ZCZ26')
  assert.equal(dec26.cmeQuoteCode, 'ZCZ6')
  assert.equal(dec26.tradingViewSymbol, 'CBOT:ZCZ2026')
  assert.equal(dec26.cnbcSymbol, 'CZ26')
  assert.equal(dec26.yahooSymbol, 'ZCZ26.CBT')
  assert.equal(dec26.barchartSymbol, 'ZCZ26')
  assert.equal(dec26.label, 'Dec 2026 CME Corn (ZCZ26)')
  assert.equal(rfvMath.decemberCornContractForYear('2027-10-01').symbol, 'ZCZ27')
  assert.equal(rfvMath.deriveSeasonYear('Season 2028', 2026), 2028)

  const c2026 = { harvestYear: '2026' }
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'opt1_sept_2026' }).symbol, 'ZCU26')
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'opt2_dec_2026' }).symbol, 'ZCZ26')
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'opt3_mar_2027' }).symbol, 'ZCH27')
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'opt4_may_2027' }).symbol, 'ZCK27')
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'opt5_jul_2027' }).symbol, 'ZCN27')
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'opt6_average' }).symbol, 'ZCZ26')
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'custom_unknown_tranche' }).symbol, 'ZCZ26')
  assert.equal(rfvMath.cornContractForTranche(c2026, { option: 'opt7_set_offer' }), null)

  const c2027 = { harvestYear: '2027' }
  assert.equal(rfvMath.cornContractForTranche(c2027, { option: 'opt1_sept_2026' }).symbol, 'ZCU27')
  assert.equal(rfvMath.cornContractForTranche(c2027, { option: 'opt2_dec_2026' }).symbol, 'ZCZ27')
  assert.equal(rfvMath.cornContractForTranche(c2027, { option: 'opt3_mar_2027' }).symbol, 'ZCH28')
  assert.equal(rfvMath.cornContractForTranche(c2027, { option: 'opt4_may_2027' }).symbol, 'ZCK28')
  assert.equal(rfvMath.cornContractForTranche(c2027, { option: 'opt5_jul_2027' }).symbol, 'ZCN28')
  assert.equal(rfvMath.cornContractForTranche(c2027, { option: 'opt6_average' }).symbol, 'ZCZ27')

  // Contract missing harvestYear with a March due date in 2027 resolves to ZCH27 (not double-rolled to 2028)
  const legacyNoHarvestYear = { tranches: [{ option: 'opt3_mar_2027', payoutDueDate: '2027-03-10' }] }
  assert.equal(rfvMath.cornContractForTranche(legacyNoHarvestYear, legacyNoHarvestYear.tranches[0]).symbol, 'ZCH27')
})

test('RFV rows remain unpriced when no CME price or manual override exists', () => {
  const state = rfvMath.defaultRfvState({ seasonYear: 2026 })
  const ev = rfvMath.evaluateRfv(state, { quotesByYear: {} })
  assert.equal(ev.effective.priced, false)
  assert.equal(ev.anchorCpCostPerLb, null)
  assert.ok(ev.rows.every((r) => r.priced === false && r.medianPrice === null && r.pricePerLbCpAf === null))
  assert.equal(rfvMath.buildCassPricingPatch(ev), null)
})

test('cmeQuotes.cjs uses cmegroup.com primary with CBOT tick parser, populates all board months, and falls back in exact order', async () => {
  assert.deepEqual(cmeQuotes.FALLBACK_CHAIN, ['cmegroup', 'tradingview', 'cnbc', 'yahoo'])
  assert.equal(cmeQuotes.PROVIDERS[0].id, 'auto')
  assert.equal(cmeQuotes.PROVIDERS[1].id, 'cmegroup')

  assert.equal(cmeQuotes.parseCbotTickPrice("439'6"), 439.75)
  assert.equal(cmeQuotes.parseCbotTickPrice("456'4"), 456.5)
  assert.equal(cmeQuotes.parseCbotTickPrice("498'0"), 498)
  assert.equal(cmeQuotes.parseCbotTickPrice('439-6'), 439.75)
  assert.equal(cmeQuotes.parseCbotTickPrice('-'), null)
  assert.deepEqual(cmeQuotes.normalizeCornPrice("439'6", 'USX'), { pricePerBu: 4.3975, rawQuoteCents: 439.75 })
  assert.deepEqual(cmeQuotes.normalizeCornPrice(439.75), { pricePerBu: 4.3975, rawQuoteCents: 439.75 })
  assert.deepEqual(cmeQuotes.normalizeCornPrice(4.3975), { pricePerBu: 4.3975, rawQuoteCents: 439.75 })
  assert.deepEqual(cmeQuotes.normalizeCornPrice('484.50'), { pricePerBu: 4.845, rawQuoteCents: 484.5 })
  assert.equal(cmeQuotes.normalizeCornPrice(0), null)

  const sampleCmeBoard = JSON.stringify({
    quoteDelayed: true,
    quoteDelay: '10 minutes',
    tradeDate: '27 Nov 2026',
    quotes: [
      { quoteCode: 'ZCZ6', expirationMonth: 'DEC 2026', expirationDate: '20261201', last: '-', close: '-', priorSettle: "439'6", updated: '2026-11-27T01:03:26.865Z', productName: 'Corn Futures' },
      { quoteCode: 'ZCH7', expirationMonth: 'MAR 2027', expirationDate: '20270301', last: "456'4", close: '-', priorSettle: "456'0", updated: '2026-11-27T01:07:01.823Z', productName: 'Corn Futures' },
      { quoteCode: 'ZCK7', expirationMonth: 'MAY 2027', expirationDate: '20270501', last: '-', close: '-', priorSettle: "465'6", updated: '2026-11-27T01:13:26.986Z', productName: 'Corn Futures' },
      { quoteCode: 'ZCN7', expirationMonth: 'JUL 2027', expirationDate: '20270701', last: '-', close: '-', priorSettle: "473'6", updated: '2026-11-27T01:13:38.233Z', productName: 'Corn Futures' },
      { quoteCode: 'ZCU7', expirationMonth: 'SEP 2027', expirationDate: '20270901', last: '-', close: '-', priorSettle: "469'4", updated: '2026-11-27T01:14:01.726Z', productName: 'Corn Futures' },
      { quoteCode: 'ZCZ7', expirationMonth: 'DEC 2027', expirationDate: '20271201', last: '-', close: '-', priorSettle: "484'4", updated: '2026-11-27T01:14:16.781Z', productName: 'Corn Futures' },
    ],
  })

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-cme-test-'))
  try {
    // 1) Primary CME Group succeeds and caches all active board months
    const batch = await cmeQuotes.fetchCornQuotes({
      contracts: [
        { symbol: 'ZCU26' }, // expired — absent on active board and all fallbacks
        { symbol: 'ZCZ26' },
        { symbol: 'ZCH27' },
        { symbol: 'ZCK27' },
        { symbol: 'ZCN27' },
      ],
      userDataDir: dir,
      cmeGroupFetcher: async () => ({ status: 200, body: sampleCmeBoard }),
      requestFn: async ({ url }) => {
        // Only called for expired ZCU26 after cmegroup reports unlisted
        if (url.includes('tradingview.com')) return { status: 200, body: JSON.stringify({ data: [] }) }
        if (url.includes('quote.cnbc.com')) return { status: 200, body: JSON.stringify({ FormattedQuoteResult: { FormattedQuote: [{ code: '0', symbol: 'CU26' }] } }) }
        return { status: 404, body: '{}' }
      },
    })
    assert.equal(batch.ok, true)
    assert.equal(batch.resultsBySymbol.ZCU26.ok, false)
    assert.equal(batch.resultsBySymbol.ZCU26.quote, null)
    assert.equal(batch.resultsBySymbol.ZCZ26.quote.provider, 'cmegroup')
    assert.equal(batch.resultsBySymbol.ZCZ26.quote.pricePerBu, 4.3975)
    assert.equal(batch.resultsBySymbol.ZCH27.quote.pricePerBu, 4.565)
    assert.equal(batch.resultsBySymbol.ZCK27.quote.pricePerBu, 4.6575)
    assert.equal(batch.resultsBySymbol.ZCN27.quote.pricePerBu, 4.7375)
    assert.equal(batch.quotesBySymbol.ZCU27.pricePerBu, 4.695)
    assert.equal(batch.quotesByYear['2026'].pricePerBu, 4.3975)

    // 2) CME Group fails -> falls back to TradingView
    const resTv = await cmeQuotes.fetchCornQuote({
      symbol: 'ZCH27',
      userDataDir: dir,
      cmeGroupFetcher: async () => {
        throw new Error('HTTP 403')
      },
      requestFn: async ({ url }) => {
        assert.ok(url.includes('scanner.tradingview.com'))
        return {
          status: 200,
          body: JSON.stringify({
            data: [{ s: 'CBOT:ZCH2027', d: ['ZCH2027', 'Corn Futures Mar 2027', 456.5, 455, 458, 454, 0.5, 1795709400, 'delayed_streaming_600'] }],
          }),
        }
      },
    })
    assert.equal(resTv.ok, true)
    assert.equal(resTv.quote.provider, 'tradingview')
    assert.equal(resTv.quote.symbol, 'ZCH27')
    assert.equal(resTv.quote.pricePerBu, 4.565)

    // 3) CME Group + TradingView fail -> falls back to CNBC
    const res2 = await cmeQuotes.fetchDecemberCornQuote({
      year: 2027,
      userDataDir: dir,
      cmeGroupFetcher: async () => {
        throw new Error('Blocked')
      },
      requestFn: async ({ url }) => {
        if (url.includes('tradingview.com')) throw new Error('HTTP 503')
        if (url.includes('quote.cnbc.com')) {
          assert.ok(url.includes('CZ27'))
          return {
            status: 200,
            body: JSON.stringify({
              FormattedQuoteResult: {
                FormattedQuote: [{ code: '0', symbol: 'CZ27', last: '484.50', last_time: '2026-11-26T16:10:00-06:00', realTime: 'false' }],
              },
            }),
          }
        }
        throw new Error('unexpected url')
      },
    })
    assert.equal(res2.ok, true)
    assert.equal(res2.quote.provider, 'cnbc')
    assert.equal(res2.quote.symbol, 'ZCZ27')
    assert.equal(res2.quote.pricePerBu, 4.845)

    // 4) CME Group + TradingView + CNBC fail -> falls back to Yahoo
    const res3 = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
      cmeGroupFetcher: async () => {
        throw new Error('Timeout')
      },
      requestFn: async ({ url }) => {
        if (url.includes('yahoo.com')) {
          return {
            status: 200,
            body: JSON.stringify({
              chart: { result: [{ meta: { symbol: 'ZCZ26.CBT', regularMarketPrice: 441.25, regularMarketTime: 1795709400, currency: 'USX' } }] },
            }),
          }
        }
        throw new Error('blocked')
      },
    })
    assert.equal(res3.ok, true)
    assert.equal(res3.quote.provider, 'yahoo')
    assert.equal(res3.quote.pricePerBu, 4.4125)

    // 5) Offline / all fail -> keeps cached quote for 2026 and marks it STALE
    const offlineCached = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
      cmeGroupFetcher: async () => {
        throw new Error('ENOTFOUND offline')
      },
      requestFn: async () => {
        throw new Error('ENOTFOUND offline')
      },
    })
    assert.equal(offlineCached.ok, false)
    assert.equal(offlineCached.stale, true)
    assert.equal(offlineCached.cachedQuote.pricePerBu, 4.4125)
    assert.equal(offlineCached.cachedQuote.stale, true)

    // 6) Offline on a year with NO cached quote -> stays null (UNPRICED)
    const offlineEmpty = await cmeQuotes.fetchDecemberCornQuote({
      year: 2031,
      userDataDir: dir,
      cmeGroupFetcher: async () => {
        throw new Error('ENOTFOUND offline')
      },
      requestFn: async () => {
        throw new Error('ENOTFOUND offline')
      },
    })
    assert.equal(offlineEmpty.ok, false)
    assert.equal(offlineEmpty.stale, false)
    assert.equal(offlineEmpty.cachedQuote, null)

    // 7) Per-company Barchart key & manual mode
    const barchartMissing = await cmeQuotes.fetchDecemberCornQuote({ year: 2026, userDataDir: dir, provider: 'barchart_ondemand' })
    assert.equal(barchartMissing.ok, false)
    assert.ok(barchartMissing.error.includes('API key'))

    const s = cmeQuotes.writeSettings(dir, { provider: 'barchart_ondemand', barchartApiKey: 'bc-secret-9988' })
    const pub = cmeQuotes.publicSettings(s)
    assert.equal(pub.provider, 'barchart_ondemand')
    assert.equal(pub.apiKeyConfigured, true)
    assert.equal(pub.apiKeyHint, '••••9988')
    assert.equal('barchartApiKey' in pub, false)

    const barchartOk = await cmeQuotes.fetchCornQuote({
      symbol: 'ZCK27',
      userDataDir: dir,
      requestFn: async ({ url }) => {
        assert.ok(url.includes('apikey=bc-secret-9988'))
        assert.ok(url.includes('ZCK27'))
        return {
          status: 200,
          body: JSON.stringify({ status: { code: 200 }, results: [{ symbol: 'ZCK27', lastPrice: 465.75, tradeTimestamp: '2026-11-26T16:15:00-06:00' }] }),
        }
      },
    })
    assert.equal(barchartOk.ok, true)
    assert.equal(barchartOk.quote.provider, 'barchart_ondemand')
    assert.equal(barchartOk.quote.pricePerBu, 4.6575)

    const manualMode = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
      provider: 'manual',
      cmeGroupFetcher: async () => {
        throw new Error('Manual mode must not hit CME Group')
      },
      requestFn: async () => {
        throw new Error('Manual mode must not fetch network')
      },
    })
    assert.equal(manualMode.ok, false)
    assert.equal(manualMode.manualOnly, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('HMC all-tranche sync auto-fills Options 1-6, protects manual overrides/clears, handles option & year switches, and keeps unpriced rules intact', () => {
  const quotesBySymbol = {
    ZCZ26: { year: 2026, monthCode: 'Z', symbol: 'ZCZ26', providerLabel: 'CME Group Delayed CBOT', delayLabel: 'Delayed 10 minutes', pricePerBu: 4.3975, fetchedAt: '2026-11-27T01:03:00.000Z', stale: false },
    ZCH27: { year: 2027, monthCode: 'H', symbol: 'ZCH27', providerLabel: 'CME Group Delayed CBOT', delayLabel: 'Delayed 10 minutes', pricePerBu: 4.565, fetchedAt: '2026-11-27T01:07:00.000Z', stale: false },
    ZCK27: { year: 2027, monthCode: 'K', symbol: 'ZCK27', providerLabel: 'CME Group Delayed CBOT', delayLabel: 'Delayed 10 minutes', pricePerBu: 4.6575, fetchedAt: '2026-11-27T01:13:00.000Z', stale: false },
    ZCN27: { year: 2027, monthCode: 'N', symbol: 'ZCN27', providerLabel: 'CME Group Delayed CBOT', delayLabel: 'Delayed 10 minutes', pricePerBu: 4.7375, fetchedAt: '2026-11-27T01:13:00.000Z', stale: false },
    ZCZ27: { year: 2027, monthCode: 'Z', symbol: 'ZCZ27', providerLabel: 'CME Group Delayed CBOT', delayLabel: 'Delayed 10 minutes', pricePerBu: 4.845, fetchedAt: '2026-11-27T01:14:00.000Z', stale: false },
    ZCH28: { year: 2028, monthCode: 'H', symbol: 'ZCH28', providerLabel: 'CME Group Delayed CBOT', delayLabel: 'Delayed 10 minutes', pricePerBu: 4.98, fetchedAt: '2026-11-26T02:19:00.000Z', stale: false },
  }

  const contracts = [
    {
      id: 'c_all_opts',
      harvestYear: '2026',
      tranches: [
        { id: 't_sep', option: 'opt1_sept_2026', cmePrice: 0, basis: 0.35, percentOfTons: 0.1 }, // ZCU26 expired -> stays 0
        { id: 't_dec', option: 'opt2_dec_2026', cmePrice: 0, basis: 0.35, percentOfTons: 0.2 },
        { id: 't_mar', option: 'opt3_mar_2027', cmePrice: 0, basis: 0.35, percentOfTons: 0.2 },
        { id: 't_may', option: 'opt4_may_2027', cmePrice: 0, basis: 0.35, percentOfTons: 0.2 },
        { id: 't_jul', option: 'opt5_jul_2027', cmePrice: 0, basis: 0.35, percentOfTons: 0.2 },
        { id: 't_avg', option: 'opt6_average', cmePrice: 0, basis: 0.35, percentOfTons: 0.1 },
        { id: 't_set', option: 'opt7_set_offer', cmePrice: 0, setPricePerBu: 5.1, basis: 0, percentOfTons: 0 },
      ],
    },
    {
      id: 'c_manual',
      harvestYear: '2026',
      tranches: [
        { id: 'tm1', option: 'opt3_mar_2027', cmePrice: 4.85, cmeSource: 'manual', basis: 0.35, percentOfTons: 0.5 },
        { id: 'tm2', option: 'opt4_may_2027', cmePrice: 0, cmeSource: 'manual', basis: 0.35, percentOfTons: 0.3 },
        { id: 'tm3', option: 'opt2_dec_2026', cmePrice: 4.72, basis: 0.35, percentOfTons: 0.2 }, // legacy pre-existing manual price
      ],
    },
    {
      id: 'c_2027',
      harvestYear: '2027',
      tranches: [
        { id: 't27_dec', option: 'opt2_dec_2026', cmePrice: 0, basis: 0.25, percentOfTons: 0.5 },
        { id: 't27_mar', option: 'opt3_mar_2027', cmePrice: 0, basis: 0.25, percentOfTons: 0.5 },
      ],
    },
  ]

  const plan = cmeSync.planHmcContractCmeSync(contracts, null, { quotesBySymbol })
  assert.equal(plan.updates.length, 2)
  assert.equal(plan.updatedTranches, 6)

  const u0 = plan.updates[0].tranches
  assert.equal(u0[0].cmePrice, 0, 'Expired Sept ZCU26 stays 0 / UNPRICED')
  assert.equal(u0[1].cmePrice, 4.3975)
  assert.equal(u0[1].cmeSymbol, 'ZCZ26')
  assert.equal(u0[2].cmePrice, 4.565)
  assert.equal(u0[2].cmeSymbol, 'ZCH27')
  assert.equal(u0[3].cmePrice, 4.6575)
  assert.equal(u0[3].cmeSymbol, 'ZCK27')
  assert.equal(u0[4].cmePrice, 4.7375)
  assert.equal(u0[4].cmeSymbol, 'ZCN27')
  assert.equal(u0[5].cmePrice, 0, 'the average has no price while September has none')
  const five = { ...quotesBySymbol, ZCU26: { ...quotesBySymbol.ZCZ26, symbol: 'ZCU26', monthCode: 'U', pricePerBu: 4.1025 } }
  const averaged = cmeSync.planHmcContractCmeSync([contracts[0]], null, { quotesBySymbol: five }).updates[0].tranches[5]
  assert.equal(averaged.cmePrice, 4.492, 'the mean of the five months the contract states')
  assert.equal(averaged.cmeSymbol, '')
  assert.equal(u0[6].cmePrice, 0, 'Set offer stays non-CME')
  assert.equal(hmcRules.hmcRuleContractPriced({ tranches: [u0[0]] }), false, 'ZCU26 with $0 CME + basis stays UNPRICED')

  const u1 = plan.updates[1].tranches
  assert.equal(u1[0].cmePrice, 4.845)
  assert.equal(u1[0].cmeSymbol, 'ZCZ27')
  assert.equal(u1[1].cmePrice, 4.98)
  assert.equal(u1[1].cmeSymbol, 'ZCH28')

  // Protected manual & cleared $0 contract unchanged
  assert.equal(contracts[1].tranches[0].cmePrice, 4.85)
  assert.equal(contracts[1].tranches[1].cmePrice, 0)
  assert.equal(contracts[1].tranches[2].cmePrice, 4.72)

  // Option switching on an auto tranche updates to the new month's price or clears when expired
  const market = cmeSync.normalizeCmeMarket({ quotesBySymbol })
  const switchedToMay = cmeSync.switchTrancheOption(
    u0[1],
    { id: 'opt4_may_2027', shortLabel: 'Option 4', defaultDue: '2027-05-10' },
    contracts[0],
    market,
  )
  assert.equal(switchedToMay.cmePrice, 4.6575)
  assert.equal(switchedToMay.cmeSymbol, 'ZCK27')
  assert.equal(switchedToMay.cmeSource, 'auto')

  const switchedToExpiredSept = cmeSync.switchTrancheOption(
    u0[1],
    { id: 'opt1_sept_2026', shortLabel: 'Option 1', defaultDue: '2026-12-10' },
    contracts[0],
    market,
  )
  assert.equal(switchedToExpiredSept.cmePrice, 0)
  assert.equal(switchedToExpiredSept.cmeSymbol, 'ZCU26')

  // A price typed for one month is not the price of another month
  const manualSwitch = cmeSync.switchTrancheOption(
    contracts[1].tranches[0],
    { id: 'opt5_jul_2027', shortLabel: 'Option 5', defaultDue: '2027-07-10' },
    contracts[1],
    market,
  )
  assert.equal(manualSwitch.option, 'opt5_jul_2027')
  assert.equal(manualSwitch.cmePrice, 4.7375, 'an unsigned offer follows the board for its new month')
  assert.equal(manualSwitch.payoutDueDate, '2027-07-10')

  // Harvest year edit resyncs auto tranches to 2027 while sparing manual tranches
  const resynced2027 = cmeSync.resyncContractOnHarvestYearChange(
    { harvestYear: '2026', tranches: [u0[1], u0[2], contracts[1].tranches[0]] },
    '2027',
    market,
  )
  assert.equal(resynced2027[0].cmePrice, 4.845)
  assert.equal(resynced2027[0].cmeSymbol, 'ZCZ27')
  assert.equal(resynced2027[1].cmePrice, 4.98)
  assert.equal(resynced2027[1].cmeSymbol, 'ZCH28')
  assert.equal(resynced2027[2].cmePrice, 4.85)
  assert.equal(resynced2027[2].cmeSource, 'manual')

  // Offline error marks previously auto-synced tranche STALE without discarding last good price
  const stalePlan = cmeSync.planHmcContractCmeSync(
    [{ id: 'c_stale', harvestYear: '2026', tranches: [u0[2]] }],
    'ZCH27',
    { ok: false, symbol: 'ZCH27', error: 'ENOTFOUND offline', cachedQuote: quotesBySymbol.ZCH27 },
  )
  assert.equal(stalePlan.updates[0].tranches[0].cmePrice, 4.565)
  assert.equal(stalePlan.updates[0].tranches[0].cmeStale, true)
})

test('rfvExport.js builds printable HTML & CSV and auditChecks validates RFV state without breaking default audit', async () => {
  const { rfvScheduleHtml, rfvScheduleCsv } = await import('../src/cass/rfvExport.js')
  const state = rfvMath.defaultRfvState({ workbookExample: true, seasonYear: 2026 })
  const evaluated = rfvMath.evaluateRfv(state)
  const html = rfvScheduleHtml({ evaluated, company: { legalName: 'Oak Ridge Dairy' } })
  const csv = rfvScheduleCsv({ evaluated, company: { legalName: 'Oak Ridge Dairy' } })
  assert.ok(html.includes('Oak Ridge Dairy'))
  assert.ok(html.includes('ZCZ26'))
  assert.ok(html.includes('$36.80'))
  assert.ok(csv.includes('Corn Silage,70,30,8.5,130,130,130,8,8,36.8,36.8,36.8,$/ton'))

  const baselineAudit = auditAll({ growers: [], cassContexts: {}, hmc: { loads: [], contracts: [] } })
  assert.equal(baselineAudit.sections.some((s) => s.id === 'rfv'), false)

  const badState = rfvMath.defaultRfvState()
  badState.rows[5].rfvLow = 200
  badState.rows[5].rfvHigh = 140
  const rfvAudit = auditAll({ growers: [], cassContexts: {}, hmc: { loads: [], contracts: [] }, rfv: badState })
  const rfvSec = rfvAudit.sections.find((s) => s.id === 'rfv')
  assert.ok(rfvSec && rfvSec.errors >= 1)
})

test('Custom per-row multipliers override formula multipliers, persist through normalizeRfvState, validate bounds, and reset to defaults', () => {
  const baseState = rfvMath.defaultRfvState({ workbookExample: true })
  const baseEval = rfvMath.evaluateRfv(baseState)
  const baseAlf1 = baseEval.rows.find((r) => r.id === 'alfalfa_1')
  assert.equal(baseAlf1.multiplierLowCustom, false)
  assert.equal(baseAlf1.multiplierHighCustom, false)

  // Apply custom multipliers on alfalfa_1 and corn_silage
  const customState = rfvMath.normalizeRfvState({
    ...baseState,
    rows: baseState.rows.map((r) => {
      if (r.id === 'alfalfa_1') return { ...r, customMultiplierLow: 25, customMultiplierHigh: 30 }
      if (r.id === 'corn_silage') return { ...r, customMultiplierLow: 9.5, customMultiplierHigh: 9.5 }
      return r
    }),
  })
  const customEval = rfvMath.evaluateRfv(customState)
  const alf1 = customEval.rows.find((r) => r.id === 'alfalfa_1')
  const corn = customEval.rows.find((r) => r.id === 'corn_silage')

  assert.equal(alf1.multiplierLowCustom, true)
  assert.equal(alf1.multiplierHighCustom, true)
  assert.equal(alf1.multiplierLow, 25)
  assert.equal(alf1.multiplierHigh, 30)
  assert.ok(Math.abs(alf1.formulaMultiplierLow - baseAlf1.multiplierLow) < 1e-12)
  assert.ok(Math.abs(alf1.formulaMultiplierHigh - baseAlf1.multiplierHigh) < 1e-12)
  assert.ok(Math.abs(alf1.priceLow - 25 * 4.6) < 1e-12)
  assert.ok(Math.abs(alf1.priceHigh - 30 * 4.6) < 1e-12)
  assert.ok(Math.abs(alf1.medianPrice - 27.5 * 4.6) < 1e-12)

  assert.equal(corn.multiplierLowCustom, true)
  assert.equal(corn.multiplierHighCustom, true)
  assert.ok(Math.abs(corn.medianPrice - 9.5 * 4.6) < 1e-12)

  // Pricing patch reflects custom multipliers
  const patch = rfvMath.buildCassPricingPatch(customEval, {
    corn_silage: { payTargetDmPct: 30 },
    alfalfa_silage: { payTargetDmPct: 88 },
  })
  assert.equal(patch.corn_silage.growerPerPayTon, 43.7)
  assert.equal(patch.alfalfa_silage.cuttings.first, 126.5)

  // Validation catches custom multiplierLow > multiplierHigh
  const invertedState = rfvMath.normalizeRfvState({
    ...baseState,
    rows: baseState.rows.map((r) => (r.id === 'alfalfa_1' ? { ...r, customMultiplierLow: 32, customMultiplierHigh: 28 } : r)),
  })
  const invertedIssues = rfvMath.validateRfvState(rfvMath.evaluateRfv(invertedState))
  assert.ok(invertedIssues.some((i) => i.severity === 'error' && i.title === 'Multiplier Low exceeds Multiplier High'))

  // Resetting custom multipliers to null restores exact formula defaults
  const resetState = rfvMath.normalizeRfvState({
    ...customState,
    rows: customState.rows.map((r) => ({ ...r, customMultiplierLow: null, customMultiplierHigh: null })),
  })
  const resetEval = rfvMath.evaluateRfv(resetState)
  const resetAlf1 = resetEval.rows.find((r) => r.id === 'alfalfa_1')
  assert.equal(resetAlf1.multiplierLowCustom, false)
  assert.equal(resetAlf1.multiplierHighCustom, false)
  assert.ok(Math.abs(resetAlf1.medianPrice - baseAlf1.medianPrice) < 1e-12)
})

test('Demand rating 1-5 scales forage $/ton prices cleanly from 1.00x to 1.20x while keeping Dry Corn $/bu unchanged', async () => {
  const expectedMultipliers = [
    [1, 1.0, 'Normal'],
    [2, 1.05, 'Moderate'],
    [3, 1.1, 'High'],
    [4, 1.15, 'Very High'],
    [5, 1.2, 'Extreme'],
  ]

  const baseState = rfvMath.defaultRfvState({ workbookExample: true })
  const baseEval = rfvMath.evaluateRfv(baseState)
  const baseCornSilage = baseEval.rows.find((r) => r.id === 'corn_silage')
  const baseAlf2 = baseEval.rows.find((r) => r.id === 'alfalfa_2')

  for (const [rating, mult, label] of expectedMultipliers) {
    const state = rfvMath.normalizeRfvState({ ...baseState, demandRating: rating })
    assert.equal(state.demandRating, rating)
    const ev = rfvMath.evaluateRfv(state)
    assert.equal(ev.demandFactor.rating, rating)
    assert.equal(ev.demandFactor.multiplier, mult)
    assert.equal(ev.demandFactor.label, label)

    const dryCorn = ev.rows.find((r) => r.id === 'dry_corn')
    const cornSilage = ev.rows.find((r) => r.id === 'corn_silage')
    const alf2 = ev.rows.find((r) => r.id === 'alfalfa_2')

    assert.equal(dryCorn.medianPrice, 4.6, 'Dry Corn $/bu must not be scaled by forage demand rating')
    assert.ok(Math.abs(cornSilage.medianPrice - baseCornSilage.medianPrice * mult) < 1e-12)
    assert.ok(Math.abs(alf2.medianPrice - baseAlf2.medianPrice * mult) < 1e-12)
    assert.ok(Math.abs(alf2.priceLow - baseAlf2.priceLow * mult) < 1e-12)
    assert.ok(Math.abs(alf2.priceHigh - baseAlf2.priceHigh * mult) < 1e-12)
    assert.ok(Math.abs(alf2.pricePerLbCpAf - baseAlf2.pricePerLbCpAf * mult) < 1e-12)
  }

  // Clamping & defaults for out-of-range demand ratings
  assert.equal(rfvMath.normalizeDemandRating(undefined), 1)
  assert.equal(rfvMath.normalizeDemandRating(0), 1)
  assert.equal(rfvMath.normalizeDemandRating(99), 5)

  // Combined custom multiplier + demand rating 5 (1.20x)
  const combined = rfvMath.evaluateRfv({
    ...baseState,
    demandRating: 5,
    rows: baseState.rows.map((r) => (r.id === 'corn_silage' ? { ...r, customMultiplierLow: 10, customMultiplierHigh: 10 } : r)),
  })
  const combinedCorn = combined.rows.find((r) => r.id === 'corn_silage')
  assert.ok(Math.abs(combinedCorn.medianPrice - 10 * 4.6 * 1.2) < 1e-12)

  // Exports include demand rating metadata
  const { rfvScheduleHtml, rfvScheduleCsv } = await import('../src/cass/rfvExport.js')
  const html = rfvScheduleHtml({ evaluated: combined, company: { legalName: 'Oak Ridge Dairy' } })
  const csv = rfvScheduleCsv({ evaluated: combined, company: { legalName: 'Oak Ridge Dairy' } })
  assert.ok(html.includes('5/5 (1.20x +20%)'))
  assert.ok(csv.includes('Market Demand Rating (1-5),5 (Extreme)'))
  assert.ok(csv.includes('Market Demand Multiplier,1.2'))
})

test('New RFV and CME modules contain zero company-specific hardcoding or baked-in secrets', () => {
  const files = [
    path.join(__dirname, '../src/cass/rfvMath.cjs'),
    path.join(__dirname, '../src/cass/cmeSync.cjs'),
    path.join(__dirname, '../src/cass/rfvExport.js'),
    path.join(__dirname, '../src/cass/rfvPricing.jsx'),
    path.join(__dirname, '../src/cass/cmeClient.jsx'),
    path.join(__dirname, './cmeQuotes.cjs'),
  ]
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8')
    assert.equal(/kraft family dairies/i.test(text), false, `${path.basename(f)} must not hardcode Kraft Family Dairies`)
    assert.equal(/\bkfd\b/i.test(text), false, `${path.basename(f)} must not hardcode KFD`)
  }
})
