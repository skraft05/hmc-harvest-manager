'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const States = require('../src/cass/cornCheckoffStates.cjs')
const Report = require('../src/cass/cornCheckoffReport.cjs')
const DC = require('../src/cass/dryCorn.cjs')

function near(actual, expected, tol = 0.005) {
  assert.ok(Math.abs(actual - expected) <= tol, `expected ${actual} to be within ${tol} of ${expected}`)
}

const SAMPLE_GROWERS = [
  { id: 'g1', name: 'Prairie View Farms', address: '1200 County Rd 42', cityStateZip: 'Greeley, CO 80631' },
  { id: 'g2', name: 'High Plains Ag', address: '880 Hwy 60', cityStateZip: 'Hereford, TX 79045' },
]

const SAMPLE_CONTRACTS = [
  {
    id: 'c1',
    growerId: 'g1',
    name: '2026 HMC',
    active: true,
    contractedBushels: 1000,
    correctionSlope: 0.25,
    tranches: [{ option: 'opt1', setPricePerBu: 5.0, percentOfTons: 1, payoutDueDate: '2026-11-15' }],
  },
  {
    id: 'c2',
    growerId: 'g2',
    name: '2026 HMC',
    active: true,
    contractedBushels: 2000,
    correctionSlope: 0.25,
    tranches: [{ option: 'opt1', setPricePerBu: 4.5, percentOfTons: 1, payoutDueDate: '2026-12-10' }],
  },
]

const SAMPLE_LOADS = [
  { id: 'l1', growerId: 'g1', contractId: 'c1', date: '2026-10-12', testedBushelWeight: 56, testedMoisture: 15.5, foreignMaterial: 0.2, deliveredTons: 28.00336 },
  { id: 'l2', growerId: 'g2', contractId: 'c2', date: '2026-10-14', testedBushelWeight: 56, testedMoisture: 15.5, foreignMaterial: 0.2, deliveredTons: 56.00672 },
]

test('catalog covers all 50 US states + DC + NONE and defaults to Colorado', () => {
  const all = States.listStates()
  assert.equal(all.length, 52, '50 states + DC + NONE')
  assert.equal(all[all.length - 1].code, 'NONE')

  const checkoff = States.listCheckoffStates()
  assert.equal(checkoff.length, 25, '25 statutory corn checkoff states')
  for (const s of checkoff) {
    assert.equal(s.hasAssessment, true, s.code)
    assert.ok(s.rateType === 'per_bushel' || s.rateType === 'percent_of_value', s.code)
    assert.ok(s.rateType === 'per_bushel' ? s.ratePerBu > 0 : s.ratePct > 0, `${s.code} rate > 0`)
    assert.ok(s.councilName.length > 0, `${s.code} councilName`)
    assert.ok(s.remitToName.length > 0, `${s.code} remitToName`)
    assert.ok(s.dueDateDescription.length > 0, `${s.code} dueDateDescription`)
    assert.ok(Array.isArray(s.sources) && s.sources.length > 0, `${s.code} sources`)
  }

  // Backward compatibility: missing, empty, or unknown state defaults to Colorado
  assert.equal(States.getStateConfig(undefined).code, 'CO')
  assert.equal(States.getStateConfig('').code, 'CO')
  assert.equal(States.getStateConfig('ZZ').code, 'CO')
  assert.equal(States.getStateConfig('co').code, 'CO')
})

test('withholding calculation works for Colorado default, other per-bushel states, percent-of-value states, and no-assessment states', () => {
  // Colorado default: $0.01/bu
  const co = States.getStateConfig('CO')
  near(States.computeAssessment(co, { correctedBushels: 1000, grossValue: 5000 }), -10.0)
  assert.equal(States.rateHint(co), '−$0.01 / corrected bu')
  assert.equal(States.settlementLineLabel(co), 'Colorado Corn Assessment $0.01/Bushel total')
  assert.equal(co.shortLabel, 'CCA')

  // Texas: $0.02/bu (+ $0.148/ton silage metadata)
  const tx = States.getStateConfig('TX')
  near(States.computeAssessment(tx, { correctedBushels: 1000, grossValue: 5000 }), -20.0)
  assert.equal(tx.silageRatePerTon, 0.148)
  assert.equal(States.rateHint(tx), '−$0.02 / corrected bu')
  assert.equal(tx.councilName, 'Texas Corn Producers Board')

  // Illinois: $0.00875/bu (7/8 cent) + 2% timely-filing retention
  const il = States.getStateConfig('IL')
  near(States.computeAssessment(il, { correctedBushels: 1000, grossValue: 5000 }), -8.75)
  assert.equal(il.timelyFilingRebatePct, 0.02)
  assert.equal(States.rateHint(il), '−$0.00875 / corrected bu')

  // Kentucky: 0.25% of gross marketed price
  const ky = States.getStateConfig('KY')
  near(States.computeAssessment(ky, { correctedBushels: 1000, grossValue: 5000 }), -12.5)
  assert.equal(States.rateHint(ky), '−0.25% of value')

  // Wyoming (no state corn checkoff) & NONE (exempt)
  for (const code of ['WY', 'ID', 'OK', 'CA', 'NONE']) {
    const cfg = States.getStateConfig(code)
    assert.equal(cfg.hasAssessment, false, code)
    assert.equal(States.computeAssessment(cfg, { correctedBushels: 1000, grossValue: 5000 }), 0, code)
    assert.equal(States.rateHint(cfg), 'No state assessment', code)
  }
})

test('remittance reports preserve Colorado CARF, adapt for Texas / Illinois / Kentucky, and omit forms for no-assessment states', () => {
  const purchaser = {
    name: 'Cedar Ridge Grain, LLC',
    mailingAddress: '400 Harvest Lane',
    cityStateZip: 'Harrow Bend, CO 80500',
    phone: '(970) 555-0148',
    preparedBy: 'Alex Morgan',
    email: 'office@cedarridge.example',
  }

  // Colorado: 2 monthly CARF reports (Nov 2026 & Dec 2026), exact official CARF HTML
  const coReports = Report.buildReports(SAMPLE_GROWERS, SAMPLE_CONTRACTS, SAMPLE_LOADS, { stateCode: 'CO' })
  assert.equal(coReports.length, 2)
  assert.equal(coReports[0].monthKey, '2026-11')
  near(coReports[0].totalBushels, 1000, 0.1)
  near(coReports[0].totalAssessment, 10.0, 0.01)
  const coHtml = Report.renderReportHtml(coReports[0], purchaser, { stateCode: 'CO' })
  assert.match(coHtml, /CORN ASSESSMENT REPORTING FORM \(CARF\)/)
  assert.match(coHtml, /Colorado Corn Promotion Council/)
  assert.match(coHtml, /9085 E Mineral Circle/)
  assert.match(coHtml, /1stHandlers@coloradocorn\.com/)
  assert.match(coHtml, /Revised October 2021/)
  assert.equal(Report.exportFolderName('CO'), '04_CARF_Colorado_Corn')

  // Texas: 2 monthly reports at $0.02/bu (double Colorado)
  const txReports = Report.buildReports(SAMPLE_GROWERS, SAMPLE_CONTRACTS, SAMPLE_LOADS, { stateCode: 'TX' })
  assert.equal(txReports.length, 2)
  near(txReports[0].totalAssessment, 20.0, 0.01)
  const txHtml = Report.renderReportHtml(txReports[0], purchaser, { stateCode: 'TX' })
  assert.match(txHtml, /TEXAS CORN PRODUCERS BOARD ASSESSMENT REPORT/)
  assert.match(txHtml, /Lubbock, TX 79490/)
  assert.match(txHtml, /TCPB@TexasCorn\.org/)
  assert.match(txHtml, /\$0\.148\/ton/)
  assert.equal(Report.exportFolderName('TX'), '04_Corn_Assessment_TX_Texas')

  // Illinois: quarterly grouping (Nov & Dec both fall into Q4 2026), $0.00875/bu, 2% timely rebate
  const ilReports = Report.buildReports(SAMPLE_GROWERS, SAMPLE_CONTRACTS, SAMPLE_LOADS, { stateCode: 'IL' })
  assert.equal(ilReports.length, 1)
  assert.equal(ilReports[0].periodKey, '2026-Q4')
  assert.equal(ilReports[0].reportingPeriodLabel, 'Q4 2026 (Oct–Dec)')
  near(ilReports[0].totalBushels, 3000, 0.2)
  near(ilReports[0].totalAssessment, 26.25, 0.02)
  near(ilReports[0].timelyRebate, 0.53, 0.02)
  near(ilReports[0].netRemittance, 25.72, 0.02)
  const ilHtml = Report.renderReportHtml(ilReports[0], purchaser, { stateCode: 'IL' })
  assert.match(ilHtml, /Illinois Corn Marketing Board/)
  assert.match(ilHtml, /Timely-Filing Retention/)

  // Kentucky: percent-of-value (0.25% of gross)
  const kyReports = Report.buildReports(SAMPLE_GROWERS, SAMPLE_CONTRACTS, SAMPLE_LOADS, { stateCode: 'KY' })
  assert.equal(kyReports.length, 2)
  near(kyReports[0].totalAssessment, 12.5, 0.05) // 1000 bu * $5.00 * 0.0025
  const kyHtml = Report.renderReportHtml(kyReports[0], purchaser, { stateCode: 'KY' })
  assert.match(kyHtml, /Kentucky Corn Promotion Council/)
  assert.match(kyHtml, /Gross \/ Net Value/)

  // No-assessment state (Wyoming) & NONE: 0 reports, empty export folder
  assert.deepEqual(Report.buildReports(SAMPLE_GROWERS, SAMPLE_CONTRACTS, SAMPLE_LOADS, { stateCode: 'WY' }), [])
  assert.deepEqual(Report.buildReports(SAMPLE_GROWERS, SAMPLE_CONTRACTS, SAMPLE_LOADS, { stateCode: 'NONE' }), [])
  assert.equal(Report.exportFolderName('WY'), '')
})

test('verified remittance details are present and unverified states print verification notice without placeholder text', () => {
  const purchaser = {
    name: 'Cedar Ridge Grain, LLC',
    mailingAddress: '400 Harvest Lane',
    cityStateZip: 'Harrow Bend, CO 80500',
    phone: '(970) 555-0148',
    preparedBy: 'Alex Morgan',
    email: 'office@cedarridge.example',
  }

  // No catalog entry may contain placeholder text in remitAddress
  for (const s of States.listCheckoffStates()) {
    for (const line of s.remitAddress || []) {
      assert.doesNotMatch(line, /verify|placeholder|confirm/i, `${s.code} remitAddress must not contain placeholder text`)
    }
  }

  // Verified VA, LA, NE details
  const va = States.getStateConfig('VA')
  assert.equal(va.needsVerification, false)
  assert.deepEqual(va.remitAddress, ['P.O. Box 2185', 'Richmond, VA 23218-2185'])
  assert.equal(va.remitPhone, '(804) 786-2450')

  const la = States.getStateConfig('LA')
  assert.equal(la.needsVerification, false)
  assert.equal(la.reportingFrequency, 'monthly')
  assert.deepEqual(la.remitAddress, ['5825 Florida Blvd, Suite 5000', 'Baton Rouge, LA 70806'])
  assert.equal(la.portalUrl, 'https://www.ldaf.la.gov/business/warehousing-distribution')

  const ne = States.getStateConfig('NE')
  assert.equal(ne.needsVerification, false)
  assert.deepEqual(ne.remitAddress, ['P.O. Box 94947', 'Lincoln, NE 68509-4947'])
  assert.equal(ne.remitPhone, '(402) 471-6819')

  // Every needsVerification state prints the verification message instead of an address
  for (const code of ['IA', 'MD', 'NC', 'TN']) {
    const cfg = States.getStateConfig(code)
    assert.equal(cfg.needsVerification, true, `${code} should be flagged needsVerification`)
    const reports = Report.buildReports(SAMPLE_GROWERS, SAMPLE_CONTRACTS, SAMPLE_LOADS, { stateCode: code })
    assert.ok(reports.length > 0, `${code} builds reports`)
    const html = Report.renderReportHtml(reports[0], purchaser, { stateCode: code })
    assert.match(html, /Verify remittance address with the state before sending/, `${code} prints verify message`)
    assert.doesNotMatch(html, /verify current remittance address/i, `${code} has no placeholder text`)
  }
})

test('Dry Corn calculates state-driven per-bushel, percent-of-value, and no-assessment withholding', () => {
  const base = DC.defaultSettings()

  // Colorado default: $0.01/bu
  const coCalc = DC.calculateDryCornLoad({ wetTons: 25, moisturePct: 15.5, pricePerBu: 5, settings: { ...base, assessment: States.dryCornAssessmentDefaults('CO') } })
  near(coCalc.assessment, -coCalc.correctedBushels * 0.01, 0.005)

  // Texas: $0.02/bu
  const txCalc = DC.calculateDryCornLoad({ wetTons: 25, moisturePct: 15.5, pricePerBu: 5, settings: { ...base, assessment: States.dryCornAssessmentDefaults('TX') } })
  near(txCalc.assessment, -txCalc.correctedBushels * 0.02, 0.005)

  // Kentucky: 0.25% of gross
  const kyCalc = DC.calculateDryCornLoad({ wetTons: 25, moisturePct: 15.5, pricePerBu: 5, settings: { ...base, assessment: States.dryCornAssessmentDefaults('KY') } })
  near(kyCalc.assessment, -kyCalc.grossPay * 0.0025, 0.01)

  // Wyoming: disabled ($0)
  const wyCalc = DC.calculateDryCornLoad({ wetTons: 25, moisturePct: 15.5, pricePerBu: 5, settings: { ...base, assessment: States.dryCornAssessmentDefaults('WY') } })
  assert.equal(wyCalc.assessment, 0)
  assert.equal(wyCalc.netPay, Math.round(wyCalc.grossPay * 100) / 100)
})

test('patched main bundle & shared chunk wire CompanyStateSelector and state-driven HMC calculateLoad', () => {
  const dist = path.join(__dirname, '..', 'dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const mainName = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)?.[1]
  assert.ok(mainName, 'index.html loads main bundle')
  const main = fs.readFileSync(path.join(dist, 'assets', mainName), 'utf8')
  const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
  assert.ok(chunkName, 'main imports shared chunk')
  const chunk = fs.readFileSync(path.join(dist, 'assets', chunkName), 'utf8')

  assert.ok(main.includes('window.HmcCass.CompanyStateSelector'), 'Company & Access mounts CompanyStateSelector')
  assert.ok(main.includes('window.HmcCass?.checkoff?.buildReports'), 'CARF builder delegates to HmcCass.checkoff')
  assert.ok(main.includes('window.HmcCass?.checkoff?.renderReportHtml'), 'CARF renderer delegates to HmcCass.checkoff')
  assert.ok(chunk.includes('cityStateZip:`Harrow Bend, CO 80500`,state:`CO`'), 'default companyProfile has state CO')
  assert.ok(chunk.includes('function hmcStateAssessment('), 'shared chunk defines hmcStateAssessment')

  // Execute hmcStateAssessment directly inside a minimal VM context with HmcCass.checkoff
  const start = chunk.indexOf('function hmcCheckoffCfg()')
  const end = chunk.indexOf('function hmcFormulaFx(', start)
  assert.ok(start > 0 && end > start, 'extract hmcStateAssessment helper')
  const snippet = chunk.slice(start, end)
  const sandbox = {
    ne: -0.01,
    hmcRuleBlend: (tranches, singlePrice, bu, premium) => ({ gross: (Number(singlePrice) || 0) * bu + (Number(premium) || 0) }),
    globalThis: { HmcCass: { checkoff: States } },
  }
  vm.runInNewContext(`${snippet}\nthis.hmcStateAssessment = hmcStateAssessment; this.hmcCheckoffSettlementLabel = hmcCheckoffSettlementLabel;`, sandbox)

  try {
    States.setActiveState('CO')
    near(sandbox.hmcStateAssessment(1000, [], 5, 0), -10.0)
    assert.equal(sandbox.hmcCheckoffSettlementLabel(), 'Colorado Corn Assessment $0.01/Bushel total')

    States.setActiveState('TX')
    near(sandbox.hmcStateAssessment(1000, [], 5, 0), -20.0)
    assert.equal(sandbox.hmcCheckoffSettlementLabel(), 'Texas Corn Assessment $0.02/Bushel total')

    States.setActiveState('KY')
    near(sandbox.hmcStateAssessment(1000, [], 5, 0), -12.5)

    States.setActiveState('WY')
    assert.equal(sandbox.hmcStateAssessment(1000, [], 5, 0), 0)
    assert.equal(sandbox.hmcCheckoffSettlementLabel(), 'State Corn Assessment (None)')
  } finally {
    States.setActiveState('CO')
  }
})
