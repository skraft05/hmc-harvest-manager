/**
 * Formulas an older version let one computer change. They are kept in the saved
 * data (mathOverrides, with their log in mathLog) as a record only. No pay or
 * cost figure reads them, whether the data was saved here, imported, synced or
 * restored.
 *
 * The one use left is the notice: which formulas were changed, and what grower
 * pay came to with them against the standard formulas. The saved-formula side is
 * worked out here, after the app's own math has run, and is only ever shown.
 */

'use strict'

const M = require('./cassMath.cjs')
const DC = require('./dryCorn.cjs')
const T = require('./auditTrace.cjs')
const Fx = require('./mathFormulas.cjs')

const { num, money } = M

/** Reads the saved math records, dropping changed formulas that never worked, so bad saved data cannot break the app. */
function normalizeMathState(saved) {
  const src = saved || {}
  const overrides = {}
  for (const commodity of Object.keys(src.mathOverrides || {})) {
    for (const formulaId of Object.keys(src.mathOverrides[commodity] || {})) {
      const row = src.mathOverrides[commodity][formulaId]
      const formula = Fx.formulaFor(commodity, formulaId)
      if (!formula || !row || typeof row.expr !== 'string') continue
      if (Fx.validate(row.expr, Object.keys(formula.vars))) continue
      overrides[commodity] = { ...overrides[commodity], [formulaId]: { expr: Fx.normalizeExpression(row.expr), stock: String(row.stock || formula.stock), explanation: String(row.explanation || ''), changedAt: String(row.changedAt || ''), reportId: String(row.reportId || '') } }
    }
  }
  const list = (value, cap) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object').slice(-cap) : [])
  return {
    mathOverrides: overrides,
    mathLog: list(src.mathLog, 500),
    mathReports: list(src.mathReports, 50),
    mathChecks: list(src.mathChecks, 200),
    mathReportTo: typeof src.mathReportTo === 'string' ? src.mathReportTo.trim() : '',
  }
}

/** One row per changed formula in the saved data. */
function savedFormulas(overrides) {
  const rows = []
  for (const commodity of Object.keys(overrides || {})) {
    for (const formulaId of Object.keys(overrides[commodity] || {})) {
      const formula = Fx.formulaFor(commodity, formulaId)
      const saved = overrides[commodity][formulaId]
      if (!formula || !saved || typeof saved.expr !== 'string') continue
      rows.push({ commodity, commodityLabel: M.commodityLabel(commodity), formulaId, label: formula.label, saved: saved.expr, standard: formula.stock, changedAt: saved.changedAt || '' })
    }
  }
  return rows
}

/** The step's number with the saved formula, or `standard` when that step was not changed or its formula gives no number. */
function stepper(changes) {
  return (id, vars, standard) => {
    if (!changes[id]) return standard
    try {
      return Fx.evaluate(changes[id].expr, vars)
    } catch {
      return standard
    }
  }
}

function silagePay(line, pricing, terms, step) {
  const payTons = step('payTons', { wetTons: num(line.wetTons), dryMatterPct: num(line.dryMatterPct), payTargetDmPct: num(terms.payTargetDmPct) }, line.payTons)
  const growerPrice = num(line.growerPrice)
  const growerGross = money(step('growerGross', { payTons, growerPrice }, payTons * growerPrice))
  const mileageDeduct = line.mileageDeduct > 0
    ? money(step('mileageDeduct', { extraMiles: Math.max(0, num(line.miles) - num(pricing.includedMiles)), ratePerWetTonMile: num(pricing.extraMileDeductPerTon), wetTons: num(line.wetTons) }, line.mileageDeduct))
    : 0
  const stateAssessment = num(line.silageAssessment)
  return money(step('growerAmount', { growerGross, mileageDeduct, stateAssessment }, growerGross - mileageDeduct - stateAssessment))
}

function dryCornNet(line, pricing, share, pricePerBu, step) {
  const calc = DC.calculateDryCornLoad({ wetTons: line.wetTons * share, moisturePct: line.moisturePct, foreignMaterialPct: line.foreignMaterial, overnight: line.nightBefore, settings: M.dryCornLineSettings(line, pricing), pricePerBu })
  const { assessment: rule, shrinkPctPerPoint } = calc.settings
  const shrinkFactor = step('dryShrinkFactor', { shrinkPctPerPoint, shrinkPoints: calc.shrinkPoints }, calc.factor)
  const correctedTons = step('dryCorrectedTons', { wetTons: calc.wetTons, shrinkFactor }, calc.wetTons * shrinkFactor)
  const correctedBushels = step('dryCorrectedBushels', { correctedTons }, correctedTons * DC.BUSHELS_PER_TON)
  const cornValue = step('dryCornValue', { pricePerBu: calc.pricePerBu, correctedBushels }, calc.pricePerBu * correctedBushels)
  const premium = step('dryMoisturePremium', { correctedBushels, moisturePerBu: calc.moisturePerBu }, correctedBushels * calc.moisturePerBu)
  const fmDock = calc.correctedBushels > 0 ? (calc.fmDock / calc.correctedBushels) * correctedBushels : 0
  const gross = cornValue + premium + fmDock
  const percent = rule.enabled && rule.rateType === 'percent_of_value' && num(rule.ratePct) > 0
  const assessmentPerBu = rule.enabled ? num(rule.perBu) : 0
  const assessment = percent ? -Math.max(0, gross) * num(rule.ratePct) : step('dryAssessment', { correctedBushels, assessmentPerBu }, -correctedBushels * assessmentPerBu)
  return money(step('dryNetPay', { cornValue, premium, fmDock, assessment }, gross + assessment))
}

function dryCornPay(line, pricing, step) {
  const parts = (line.portions || []).length > 1 ? line.portions : [{ share: 1, pricePerBu: line.growerPrice }]
  const net = parts.reduce((sum, part) => sum + dryCornNet(line, pricing, part.share, part.pricePerBu, step), 0)
  return money(money(net) - num(line.mileageDeduct))
}

function hmcPay(load, contract, r, step) {
  const shrinkFactor = step('shrinkFactor', { moisture: r.moisture }, r.bushelWeightAdjFactor)
  const correctedTons = step('correctedTons', { deliveredTons: num(load.deliveredTons), shrinkFactor }, num(load.deliveredTons) * shrinkFactor)
  const correctedBushels = step('correctedBushels', { correctedTons }, correctedTons * DC.BUSHELS_PER_TON)
  // Price, premium and the state assessment are all per bushel (or a percent of dollars per bushel).
  const scale = r.correctedBushels > 0 ? correctedBushels / r.correctedBushels : 0
  const assessment = step('coloradoCornAssessment', { correctedBushels, assessmentPerBu: r.correctedBushels > 0 ? -r.coloradoCornAssessment / r.correctedBushels : 0 }, r.coloradoCornAssessment * scale)
  const shares = (contract.tranches || []).reduce((sum, tranche) => sum + num(tranche && tranche.percentOfTons), 0)
  return r.grossPayout * scale + shares * assessment
}

/**
 * Grower pay for one commodity, before holds and fees: with its saved formulas,
 * and with the standard ones (the app's own number). `sources` is the same
 * object Math Check uses. Null when no load has grower pay yet.
 */
function growerPay(sources, commodity, changes) {
  const step = stepper(changes)
  let loads = 0
  let saved = 0
  let standard = 0
  if (commodity === 'hmc') {
    const hmc = sources.hmc || {}
    if (typeof sources.calculateLoad !== 'function') return null
    for (const load of hmc.loads || []) {
      if (!(num(load.deliveredTons) > 0) || !(T.asFraction(load.testedMoisture) > 0)) continue
      const { contract, unpriced, result } = T.hmcLoadResult(load, { contracts: hmc.contracts, settings: hmc.settings, calculateLoad: sources.calculateLoad })
      if (unpriced || result.rejected) continue
      loads += 1
      saved += hmcPay(load, contract, result, step)
      standard += result.netPayout
    }
  } else {
    const ctx = sources.cassContext(commodity)
    const pricing = M.normalizePricing(commodity, ctx.pricing)
    for (const line of M.presentHarvest(ctx).lines) {
      if (!line.growerId || line.growerAmount == null) continue
      const contract = (ctx.contracts || []).find((item) => item.id === line.contractId) || null
      loads += 1
      saved += M.isDryCorn(commodity) ? dryCornPay(line, pricing, step) : silagePay(line, pricing, M.contractTerms(pricing, contract), step)
      standard += line.growerAmount
    }
  }
  return loads ? { commodity, commodityLabel: M.commodityLabel(commodity), loads, saved: money(saved), standard: money(standard) } : null
}

/** What the notice shows, or null when no changed formula is saved. */
function formulaNotice(sources, overrides) {
  const formulas = savedFormulas(overrides)
  if (!formulas.length) return null
  const commodities = [...new Set(formulas.map((row) => row.commodity))]
  return { formulas, pay: commodities.map((id) => growerPay(sources, id, overrides[id])).filter(Boolean) }
}

/** Identifies a set of changed formulas, so a dismissed notice comes back when a different one arrives. */
function noticeKey(formulas) {
  return JSON.stringify(formulas.map((row) => [row.commodity, row.formulaId, row.saved, row.changedAt]).sort())
}

module.exports = { normalizeMathState, savedFormulas, growerPay, formulaNotice, noticeKey }
