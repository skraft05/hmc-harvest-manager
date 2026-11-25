/**
 * High moisture corn pay rules that more than one screen has to agree on.
 *
 * Every function here is copied, as source text, into the shipped main-window
 * chunk by scripts/patch-main-audit-fixes.mjs. That is how the Load audit,
 * Dairy Analytics, and the Audit all walkthrough run the very same code. So a
 * function here may only use its own arguments, Math, Number, and the other
 * hmcRule functions in this file.
 *
 * The rules (Stratton, Nov 2026):
 *  1. A load is split across every pricing option by the contract's shares.
 *  2. A pad dock per-ton rate charges rate × that load's tons.
 *  3. A fee saved on the load is charged when the current rate is $0.
 *  4. Moisture and foreign material are percents exactly as typed.
 */

'use strict'

/** A moisture or foreign material entry as a fraction. 35 is 35%, 1 is 1%, .8 is 0.8%. */
function hmcRuleEntryFraction(value) {
  const n = Number(value)
  return Number.isFinite(n) && n !== 0 ? n / 100 : 0
}

function hmcRuleTranchePrice(tranche) {
  if (tranche && tranche.option === 'opt7_set_offer') return Number(tranche.setPricePerBu) || 0
  return (Number(tranche && tranche.cmePrice) || 0) + (Number(tranche && tranche.basis) || 0)
}

/**
 * Pay for one load. With pricing options, each option pays its share of the
 * load: share × (price × bushels + premium + CCA). Without any, the single price.
 * `cca` is the Colorado Corn Assessment already figured on the bushels (negative).
 */
function hmcRuleBlend(tranches, singlePrice, bushels, premium, cca) {
  const list = Array.isArray(tranches) ? tranches.filter(Boolean) : []
  if (!list.length) {
    const price = Number(singlePrice) || 0
    const gross = price * bushels + premium
    return { price, gross, net: gross + cca, rows: [] }
  }
  let gross = 0
  let net = 0
  let weighted = 0
  let shares = 0
  const rows = []
  for (const tranche of list) {
    const share = Number(tranche.percentOfTons) || 0
    const price = hmcRuleTranchePrice(tranche)
    const rowGross = price * bushels + premium
    const rowNet = rowGross + cca
    gross += share * rowGross
    net += share * rowNet
    weighted += share * price
    shares += share
    rows.push({ option: tranche.option, label: tranche.label, share, price, gross: rowGross, net: rowNet })
  }
  return { price: shares > 0 ? weighted / shares : 0, gross, net, rows }
}

function hmcRuleMoney(value) {
  return Math.round(Math.max(0, Number(value) || 0) * 100) / 100
}

/**
 * Pad dock on a load that has it applied. A per-load rate wins (the old
 * per-ton field is treated as a per-load amount, as the settings screen always
 * has). Otherwise the per-ton rate times this load's tons. With no rate, the
 * fee saved on the load.
 */
function hmcRulePadDock(load, fees) {
  const rates = fees || {}
  const flat = Number(rates.padDockPerLoad) || Number(rates.padDockPerTon) || 0
  if (flat > 0) return hmcRuleMoney(flat)
  const perTon = Number(rates.padDockRatePerTon) || 0
  if (perTon > 0) return hmcRuleMoney(perTon * Math.max(0, Number(load && load.deliveredTons) || 0))
  return Number(load && load.padDockFee) || 0
}

/** Pull-out on a load that has it applied: the current rate, else the fee saved on the load. */
function hmcRulePullOut(load, fees) {
  const rate = Number(fees && fees.pullOutPerLoad) || 0
  if (rate > 0) return hmcRuleMoney(rate)
  return Number(load && load.pullOutFee) || 0
}

/**
 * A moisture or FM spreadsheet cell as a percent. Excel keeps 24.7% as .247 and
 * shows "24.7%", so a cell that shows a percent sign is scaled. Anything else is as typed.
 */
function hmcRulePercentCell(cell) {
  if (!cell) return 0
  const raw = cell.v
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : 0
  if (typeof cell.w === 'string' && cell.w.indexOf('%') >= 0) return Math.round(n * 100 * 1e6) / 1e6
  return n
}

/**
 * Corrected bushel weight: Tested BW + Slope x (moisture % - 15.5). Moisture is the
 * fraction the app carries (35% = 0.35). A blank moisture leaves the weight as tested.
 * Display and the 54 lb flag only; it is never used in pay.
 */
function hmcRuleCorrectedBushelWeight(testedBushelWeight, moisture, slope) {
  const weight = Number(testedBushelWeight) || 0
  const fraction = Number(moisture)
  if (!Number.isFinite(fraction) || fraction === 0) return weight
  const points = Math.round((fraction * 100 - 15.5) * 1e6) / 1e6
  return weight + (Number.isFinite(Number(slope)) ? Number(slope) : 0) * points
}

const SHARED_FUNCTIONS = [hmcRuleEntryFraction, hmcRuleTranchePrice, hmcRuleBlend, hmcRuleMoney, hmcRulePadDock, hmcRulePullOut, hmcRulePercentCell, hmcRuleCorrectedBushelWeight]

module.exports = {
  hmcRuleEntryFraction,
  hmcRuleTranchePrice,
  hmcRuleBlend,
  hmcRuleMoney,
  hmcRulePadDock,
  hmcRulePullOut,
  hmcRulePercentCell,
  hmcRuleCorrectedBushelWeight,
  SHARED_FUNCTIONS,
}
