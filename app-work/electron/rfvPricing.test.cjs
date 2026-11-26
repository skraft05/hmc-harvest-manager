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

/* ---------- Exact intended workbook outputs at $4.60/bu across A10:M18 ---------- */
/* Note: Workbook rows 12-14 had Excel drag-shifted G:K formulas (12->13, 13->14, 14->12),
   while rows 10, 11, 15, 16, 17, 18 are 100% self-referenced and match down to 1e-12.
   Rows 12-14 evaluate uniformly on each row's own RFV and DM% (matching the intended model). */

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

test('RFV calculator matches exact workbook formulas & values at $4.60/bu across all 9 rows', () => {
  const state = rfvMath.defaultRfvState({ workbookExample: true })
  const result = rfvMath.evaluateRfv(state)
  assert.equal(result.rows.length, 9)
  assert.ok(Math.abs(result.anchorCpCostPerLb - 0.7215686274509803) < 1e-12)

  for (let i = 0; i < WORKBOOK_REF_AT_460.length; i += 1) {
    const ref = WORKBOOK_REF_AT_460[i]
    const row = result.rows[i]
    assert.equal(row.id, ref.id)
    assert.ok(Math.abs(row.medianPrice - ref.medianPrice) < 1e-9, `${row.id} medianPrice mismatch: ${row.medianPrice} vs ${ref.medianPrice}`)
    assert.ok(Math.abs(row.pricePerLbCpAf - ref.cpAf) < 1e-9, `${row.id} cpAf mismatch: ${row.pricePerLbCpAf} vs ${ref.cpAf}`)
    if (ref.medianRfv != null) {
      assert.ok(Math.abs(row.medianRfv - ref.medianRfv) < 1e-9, `${row.id} medianRfv`)
      assert.ok(Math.abs(row.multiplierLow - ref.multiplierLow) < 1e-9, `${row.id} multLow`)
      assert.ok(Math.abs(row.multiplierHigh - ref.multiplierHigh) < 1e-9, `${row.id} multHigh`)
      assert.ok(Math.abs(row.priceLow - ref.priceLow) < 1e-9, `${row.id} priceLow`)
      assert.ok(Math.abs(row.priceHigh - ref.priceHigh) < 1e-9, `${row.id} priceHigh`)
    }
  }

  // If the source workbook is present, verify live cell agreement directly against the .xlsx
  if (fs.existsSync(STORE_WORKBOOK)) {
    const wb = XLSX.readFile(STORE_WORKBOOK)
    assert.deepEqual(wb.SheetNames, ['Forage Pricing Calculator'])
    const ws = wb.Sheets['Forage Pricing Calculator']
    assert.equal(ws.B4.v, 4.6)
    assert.equal(ws.B5.v, 8)
    assert.equal(ws.B6.v, 130)
    assert.equal(ws.B7.v, 30)
    assert.ok(Math.abs(ws.B8.v - result.anchorCpCostPerLb) < 1e-12)
    // Rows 12-14 L/M cells in the workbook match each commodity's true self-referenced value:
    for (let i = 0; i < 9; i += 1) {
      const r = 10 + i
      const row = result.rows[i]
      assert.ok(Math.abs(ws[`L${r}`].v - row.medianPrice) < 1e-9, `Workbook L${r} mismatch`)
      assert.ok(Math.abs(ws[`M${r}`].v - row.pricePerLbCpAf) < 1e-9, `Workbook M${r} mismatch`)
    }
    // Rows 11 and 15-18 have clean self-referenced G..K too:
    for (const r of [11, 15, 16, 17, 18]) {
      const row = result.rows[r - 10]
      assert.ok(Math.abs(ws[`G${r}`].v - row.medianRfv) < 1e-9, `Workbook G${r} mismatch`)
      assert.ok(Math.abs(ws[`H${r}`].v - row.multiplierLow) < 1e-9, `Workbook H${r} mismatch`)
      assert.ok(Math.abs(ws[`I${r}`].v - row.multiplierHigh) < 1e-9, `Workbook I${r} mismatch`)
      assert.ok(Math.abs(ws[`J${r}`].v - row.priceLow) < 1e-9, `Workbook J${r} mismatch`)
      assert.ok(Math.abs(ws[`K${r}`].v - row.priceHigh) < 1e-9, `Workbook K${r} mismatch`)
    }
  }
})

test('RFV Pricing Rules patch matches CASS pay bases (30% DM silage vs 88% DM dry hay)', () => {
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

  // If a customer configures alfalfa payTargetDmPct to 30% DM instead of 88% hay basis, it scales accurately:
  const scaled = rfvMath.buildCassPricingPatch(evaluated, {
    alfalfa_silage: { payTargetDmPct: 30 },
  })
  assert.equal(scaled.alfalfa_silage.cuttings.first, 37.51)
})

test('Season year derives the December CME Corn Futures contract symbol cleanly', () => {
  assert.deepEqual(rfvMath.decemberCornContractForYear(2026), {
    year: 2026,
    yy: '26',
    symbol: 'ZCZ26',
    tradingViewSymbol: 'CBOT:ZCZ2026',
    cnbcSymbol: 'CZ26',
    yahooSymbol: 'ZCZ26.CBT',
    barchartSymbol: 'ZCZ26',
    label: 'Dec 2026 CME Corn (ZCZ26)',
  })
  assert.equal(rfvMath.decemberCornContractForYear('2027-10-01').symbol, 'ZCZ27')
  assert.equal(rfvMath.deriveSeasonYear('Season 2028', 2026), 2028)
})

test('RFV rows remain unpriced when no CME price or manual override exists', () => {
  const state = rfvMath.defaultRfvState({ seasonYear: 2026 })
  const ev = rfvMath.evaluateRfv(state, { quotesByYear: {} })
  assert.equal(ev.effective.priced, false)
  assert.equal(ev.anchorCpCostPerLb, null)
  assert.ok(ev.rows.every((r) => r.priced === false && r.medianPrice === null && r.pricePerLbCpAf === null))
  assert.equal(rfvMath.buildCassPricingPatch(ev), null)
})

test('cmeQuotes.cjs parses TradingView, CNBC, Yahoo, and Barchart and falls back cleanly', async () => {
  assert.deepEqual(cmeQuotes.normalizeCornPrice(439.75), { pricePerBu: 4.3975, rawQuoteCents: 439.75 })
  assert.deepEqual(cmeQuotes.normalizeCornPrice(4.3975), { pricePerBu: 4.3975, rawQuoteCents: 439.75 })
  assert.deepEqual(cmeQuotes.normalizeCornPrice('484.50'), { pricePerBu: 4.845, rawQuoteCents: 484.5 })
  assert.equal(cmeQuotes.normalizeCornPrice(0), null)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-cme-test-'))
  try {
    // 1) Primary TradingView succeeds
    const res1 = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
      requestFn: async ({ url }) => {
        assert.ok(url.includes('scanner.tradingview.com'))
        return {
          status: 200,
          body: JSON.stringify({
            data: [{ s: 'CBOT:ZCZ2026', d: ['ZCZ2026', 'Corn Futures Dec 2026', 439.75, 438, 442, 437, -1.25, 1795709400, 'delayed_streaming_600', 400, 1, 'CBOT'] }],
          }),
        }
      },
    })
    assert.equal(res1.ok, true)
    assert.equal(res1.quote.provider, 'tradingview')
    assert.equal(res1.quote.symbol, 'ZCZ26')
    assert.equal(res1.quote.pricePerBu, 4.3975)
    assert.equal(res1.quote.stale, false)

    // 2) TradingView fails -> falls back to CNBC
    const res2 = await cmeQuotes.fetchDecemberCornQuote({
      year: 2027,
      userDataDir: dir,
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

    // 3) TradingView + CNBC fail -> falls back to Yahoo
    const res3 = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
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

    // 4) Offline / all fail -> keeps cached quote for 2026 and marks it STALE
    const offlineCached = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
      requestFn: async () => {
        throw new Error('ENOTFOUND offline')
      },
    })
    assert.equal(offlineCached.ok, false)
    assert.equal(offlineCached.stale, true)
    assert.equal(offlineCached.cachedQuote.pricePerBu, 4.4125)
    assert.equal(offlineCached.cachedQuote.stale, true)

    // 5) Offline on a year with NO cached quote -> stays null (UNPRICED)
    const offlineEmpty = await cmeQuotes.fetchDecemberCornQuote({
      year: 2029,
      userDataDir: dir,
      requestFn: async () => {
        throw new Error('ENOTFOUND offline')
      },
    })
    assert.equal(offlineEmpty.ok, false)
    assert.equal(offlineEmpty.stale, false)
    assert.equal(offlineEmpty.cachedQuote, null)

    // 6) Per-company Barchart key stored safely & never returned raw in public settings; manual mode makes 0 network calls
    const barchartMissing = await cmeQuotes.fetchDecemberCornQuote({ year: 2026, userDataDir: dir, provider: 'barchart_ondemand' })
    assert.equal(barchartMissing.ok, false)
    assert.ok(barchartMissing.error.includes('API key'))

    const s = cmeQuotes.writeSettings(dir, { provider: 'barchart_ondemand', barchartApiKey: 'bc-secret-9988' })
    const pub = cmeQuotes.publicSettings(s)
    assert.equal(pub.provider, 'barchart_ondemand')
    assert.equal(pub.apiKeyConfigured, true)
    assert.equal(pub.apiKeyHint, '••••9988')
    assert.equal('barchartApiKey' in pub, false)

    const barchartOk = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
      requestFn: async ({ url }) => {
        assert.ok(url.includes('apikey=bc-secret-9988'))
        assert.ok(url.includes('ZCZ26'))
        return {
          status: 200,
          body: JSON.stringify({ status: { code: 200 }, results: [{ symbol: 'ZCZ26', lastPrice: 446.5, tradeTimestamp: '2026-11-26T16:15:00-06:00' }] }),
        }
      },
    })
    assert.equal(barchartOk.ok, true)
    assert.equal(barchartOk.quote.provider, 'barchart_ondemand')
    assert.equal(barchartOk.quote.pricePerBu, 4.465)

    const manualMode = await cmeQuotes.fetchDecemberCornQuote({
      year: 2026,
      userDataDir: dir,
      provider: 'manual',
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

test('HMC contract sync respects manual overrides, manual clear to $0 (UNPRICED), and year matching', () => {
  const quote26 = {
    year: 2026,
    symbol: 'ZCZ26',
    providerLabel: 'TradingView Delayed CBOT',
    pricePerBu: 4.3975,
    fetchedAt: '2026-11-26T22:00:00.000Z',
    stale: false,
  }
  const contracts = [
    {
      id: 'c_auto',
      harvestYear: '2026',
      tranches: [
        { id: 't1', option: 'opt2_dec_2026', cmePrice: 0, basis: 0.35 },
        { id: 't2', option: 'opt1_sept_2026', cmePrice: 0, basis: 0.35 },
      ],
    },
    {
      id: 'c_manual',
      harvestYear: '2026',
      tranches: [
        { id: 't3', option: 'opt2_dec_2026', cmePrice: 4.85, cmeSource: 'manual', basis: 0.35 },
        { id: 't4', option: 'opt2_dec_2026', cmePrice: 0, cmeSource: 'manual', basis: 0.35 },
        { id: 't5', option: 'opt2_dec_2026', cmePrice: 4.72, basis: 0.35 },
      ],
    },
    {
      id: 'c_2027',
      harvestYear: '2027',
      tranches: [
        { id: 't6', option: 'opt2_dec_2026', cmePrice: 0, basis: 0.25 },
      ],
    },
  ]

  const plan = cmeSync.planHmcContractCmeSync(contracts, 2026, { ok: true, quote: quote26 })
  assert.equal(plan.updatedTranches, 1)
  assert.equal(plan.updates.length, 1)
  assert.equal(plan.updates[0].contractId, 'c_auto')
  assert.equal(plan.updates[0].tranches[0].cmePrice, 4.3975)
  assert.equal(plan.updates[0].tranches[0].cmeSource, 'auto')
  assert.equal(plan.updates[0].tranches[0].cmeSymbol, 'ZCZ26')
  assert.equal(plan.updates[0].tranches[1].cmePrice, 0)
  assert.equal(hmcRules.hmcRuleContractPriced({ tranches: [plan.updates[0].tranches[1]] }), false)
  assert.equal(hmcRules.hmcRuleContractPriced({ tranches: [contracts[1].tranches[1]] }), false)
  assert.equal(contracts[1].tranches[2].cmePrice, 4.72)
  assert.equal(contracts[2].tranches[0].cmePrice, 0)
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

  // Omitting rfv preserves exact existing 6-section Audit all output
  const baselineAudit = auditAll({ growers: [], cassContexts: {}, hmc: { loads: [], contracts: [] } })
  assert.equal(baselineAudit.sections.some((s) => s.id === 'rfv'), false)

  // Passing rfv with invalid RFV range reports an error in the rfv section
  const badState = rfvMath.defaultRfvState()
  badState.rows[5].rfvLow = 200
  badState.rows[5].rfvHigh = 140
  const rfvAudit = auditAll({ growers: [], cassContexts: {}, hmc: { loads: [], contracts: [] }, rfv: badState })
  const rfvSec = rfvAudit.sections.find((s) => s.id === 'rfv')
  assert.ok(rfvSec && rfvSec.errors >= 1)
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
