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
 *  5. A landowner split is a percent of each payout (net after CCA and fees),
 *     per contract with the grower's setting as the default; the landowner is
 *     rounded to the cent and the grower gets the remainder.
 *  6. A basis alone is never a price. A load on a contract with no CME price
 *     (cleared, $0 or unset) is UNPRICED: no dollars, and out of every total.
 *  7. Delivered tons over 60 on one load were typed in pounds: 1,000 to
 *     120,000 is divided by 2,000 and the pounds are kept on the load.
 *  8. All-in cost is what the pile cost the buyer: price x corrected bushels
 *     at 35.71 bu/ton + moisture premium + PGCIL, after the corn assessment
 *     and the pull-out, feed, and pad docks come off. The assessment is taken
 *     from the grower's check and sent to the Colorado Corn Promotion Council.
 *     It is not the buyer's cost, and the grower does not keep it. Pull-out,
 *     feed, and pad docks are paid by the grower, not by the buyer. A moisture
 *     dock stays inside the moisture premium. Pile before shrink is that
 *     all-in cost before feed shrink; with 0% shrink it equals it to the cent.
 *     What growers are paid (Net after fees) is not touched.
 *  9. Exhibit B docks come out of the grower's pay, always in $/bu on the
 *     corrected bushels: foreign material $0.05 per point over 2%, light corn
 *     $0.02 per lb the corrected bushel weight is under the contract's limit,
 *     heat damage $0.12 over 1%. Part points and part pounds are prorated. The
 *     limit is 54 lb, or 52 lb on a contract signed on the older paper. Heat
 *     over 1% is docked unless the office rejects the load; a rejected load
 *     has no paid bushels and pays $0. Loads settled before these docks keep
 *     the pay they were settled at.
 * 10. The information premium is $0.066/bu on the corrected bushels of every
 *     option only when the grower's Information Premium HMC Form was returned
 *     and signed off on or before April 15 of the contract's season year, with
 *     that date recorded on the contract (infoPremiumReturnedOn). The tick
 *     alone never pays it. priceLock.reconcile puts it on each pricing option
 *     as infoPremium, so a load already paid keeps the pay it had.
 */

'use strict'

/** A moisture or foreign material entry as a fraction. 35 is 35%, 1 is 1%, .8 is 0.8%. */
function hmcRuleEntryFraction(value) {
  const n = Number(value)
  return Number.isFinite(n) && n !== 0 ? n / 100 : 0
}

/** Exhibit A's information premium, in dollars per corrected bushel. */
function hmcRuleInfoPremiumRate() {
  return 0.066
}

/** True when the recorded return/sign-off date is on or before April 15 of the contract's season year. A missing or malformed date never qualifies. */
function hmcRuleInfoPremiumDue(returnedOn, harvestYear) {
  const text = String(returnedOn || '').slice(0, 10)
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return false
  const season = /^\d{4}/.test(String(harvestYear || '')) ? Number(String(harvestYear).slice(0, 4)) : year
  return text <= `${season}-04-15`
}

/** What one pricing option pays per corrected bushel. The information premium is added only to an option that has a price. */
function hmcRuleTranchePrice(tranche) {
  const premium = hmcRuleTranchePriced(tranche) ? Number(tranche.infoPremium) || 0 : 0
  if (tranche && tranche.option === 'opt7_set_offer') return (Number(tranche.setPricePerBu) || 0) + premium
  return (Number(tranche && tranche.cmePrice) || 0) + (Number(tranche && tranche.basis) || 0) + premium
}

/**
 * A pricing option has a price only when its CME price (or, for a set offer,
 * its set price) is above $0. A basis alone is never a price.
 */
function hmcRuleTranchePriced(tranche) {
  if (!tranche) return false
  const setOffer = tranche.option === 'opt7_set_offer'
  return (setOffer ? Number(tranche.setPricePerBu) : Number(tranche.cmePrice)) > 0
}

/**
 * A contract can price a load only when it has pricing options and every option
 * that takes a share of tons has a price. Otherwise its loads are UNPRICED: paid
 * nothing and left out of every payout total. A contract that is not there can
 * not price a load either.
 */
function hmcRuleContractPriced(contract) {
  if (!contract) return false
  const list = Array.isArray(contract.tranches) ? contract.tranches.filter(Boolean) : []
  const shared = list.filter((tranche) => (Number(tranche.percentOfTons) || 0) > 0)
  if (!shared.length) return false
  return shared.every((tranche) => hmcRuleTranchePriced(tranche))
}

/** A load result with its dollars taken out: what an unpriced load shows and totals. */
function hmcRuleUnpriced(result) {
  return Object.assign({}, result, {
    grossPayout: 0,
    netPayout: 0,
    fmDock: 0,
    lightDock: 0,
    heatDock: 0,
    qualityDock: 0,
    premiumPerLoad: 0,
    coloradoCornAssessment: 0,
    blendedPricePerBu: 0,
    tranchePayouts: [],
    payoutLabel: '—',
    unpriced: true,
  })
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
  const rows = []
  for (const tranche of list) {
    const share = Number(tranche.percentOfTons) || 0
    const price = hmcRuleTranchePrice(tranche)
    const rowGross = price * bushels + premium
    const rowNet = rowGross + cca
    gross += share * rowGross
    net += share * rowNet
    weighted += share * price
    rows.push({ option: tranche.option, label: tranche.label, share, price, gross: rowGross, net: rowNet })
  }
  return { price: weighted, gross, net, rows }
}

/** How far a percent as typed is over a limit in percent, or 0. */
function hmcRuleOver(value, limit) {
  const over = Math.round((hmcRuleEntryFraction(value) * 100 - limit) * 1e6) / 1e6
  return over > 0 ? over : 0
}

/** Exhibit B's lowest bushel weight with no dock. A signed contract keeps the limit on its paper; one signed before the change says 52. */
function hmcRuleLightLimit(contract) {
  const lock = contract && contract.priceLock
  if (lock && lock.status === 'signed') return Number(lock.lightLimit) || 52
  return 54
}

/** A load settled before Exhibit B docks were taken. It keeps the pay it was settled at. */
function hmcRuleNoDocks(load) {
  return Boolean(load && (load.settled || load.settledAt) && !load.docksApply)
}

/** Heat damage over 1% that the office turned away. The load is paid nothing. */
function hmcRuleRejected(load) {
  return Boolean(load && load.heatDecision === 'reject' && hmcRuleOver(load.heatDamage, 1) > 0 && !load.noDocks && !hmcRuleNoDocks(load))
}

/** What the load calculator needs, beside the weights and tests, to figure the Exhibit B docks. */
function hmcRuleQuality(load, contract) {
  return {
    heatDamage: load ? load.heatDamage : 0,
    heatDecision: load ? load.heatDecision : '',
    lightLimit: hmcRuleLightLimit(contract),
    // The state assessment depends on whether this load is paid, so the load goes with it.
    assessmentLoad: load,
    noDocks: hmcRuleNoDocks(load),
  }
}

/** Exhibit B docks on one load, as positive dollars. `entry` is the calculator's input: the tests plus hmcRuleQuality. */
function hmcRuleDocks(entry, correctedWeight, bushels) {
  const none = { fmDock: 0, lightDock: 0, heatDock: 0, qualityDock: 0 }
  if (!entry || entry.noDocks || !(bushels > 0)) return none
  const under = Number(entry.testedBushelWeight) > 0 ? Math.round(((Number(entry.lightLimit) || 54) - correctedWeight) * 1e6) / 1e6 : 0
  const fmDock = 0.05 * hmcRuleOver(entry.foreignMaterial, 2) * bushels
  const lightDock = 0.02 * Math.max(0, under) * bushels
  const heatDock = hmcRuleOver(entry.heatDamage, 1) > 0 ? 0.12 * bushels : 0
  return { fmDock, lightDock, heatDock, qualityDock: fmDock + lightDock + heatDock }
}

/** The docks on a saved load, for screens that figure pay without the load calculator. */
function hmcRuleLoadDock(load, contract, moisture, bushels) {
  const slope = contract && contract.correctionSlope != null ? contract.correctionSlope : 0.25
  const weight = hmcRuleCorrectedBushelWeight(load.testedBushelWeight, moisture, slope)
  return hmcRuleDocks(Object.assign({ testedBushelWeight: load.testedBushelWeight, foreignMaterial: load.foreignMaterial }, hmcRuleQuality(load, contract)), weight, bushels).qualityDock
}

/** The docks on a load result in words, or ''. */
function hmcRuleDockText(result) {
  if (!result || result.unpriced) return ''
  if (result.rejected) return 'Rejected for heat damage: paid $0.00'
  const parts = []
  if (result.fmDock > 0) parts.push(`foreign material -$${result.fmDock.toFixed(2)}`)
  if (result.lightDock > 0) parts.push(`light corn -$${result.lightDock.toFixed(2)}`)
  if (result.heatDock > 0) parts.push(`heat damage -$${result.heatDock.toFixed(2)}`)
  return parts.length ? `Docks: ${parts.join(', ')}` : ''
}

function hmcRuleMoney(value) {
  return Math.round(Math.max(0, Number(value) || 0) * 100) / 100
}

/**
 * Pad dock on a load that has it applied. A per-load rate wins (the old
 * per-ton field is treated as a per-load amount, as the settings screen always
 * has). Otherwise the per-ton rate times this load's tons. With no rate, the
 * fee saved on the load. A rejected load is charged no fees.
 */
function hmcRulePadDock(load, fees) {
  if (hmcRuleRejected(load)) return 0
  const rates = fees || {}
  const flat = Number(rates.padDockPerLoad) || Number(rates.padDockPerTon) || 0
  if (flat > 0) return hmcRuleMoney(flat)
  const perTon = Number(rates.padDockRatePerTon) || 0
  if (perTon > 0) return hmcRuleMoney(perTon * Math.max(0, Number(load && load.deliveredTons) || 0))
  return Number(load && load.padDockFee) || 0
}

/** Pull-out on a load that has it applied: the current rate, else the fee saved on the load. */
function hmcRulePullOut(load, fees) {
  if (hmcRuleRejected(load)) return 0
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
 * What stops a contract from finalizing loads. An empty list means it is ready:
 * it has pricing options, each has a share, a price and a payout date, and the
 * shares add up to exactly 100%. Shares are fractions of tons (0.6 = 60%).
 */
function hmcRuleContractProblems(contract) {
  if (!contract) return [{ code: 'missing', option: null, message: 'no contract is picked' }]
  const list = Array.isArray(contract.tranches) ? contract.tranches.filter(Boolean) : []
  if (!list.length) return [{ code: 'no-options', option: null, message: 'it has no pricing options' }]
  const problems = []
  let total = 0
  list.forEach((tranche, index) => {
    const number = index + 1
    const share = Number(tranche.percentOfTons) || 0
    total += share
    if (!(share > 0)) problems.push({ code: 'share', option: number, message: `pricing option ${number} has no share of tons` })
    const setOffer = tranche.option === 'opt7_set_offer'
    if (!((setOffer ? Number(tranche.setPricePerBu) : Number(tranche.cmePrice)) > 0)) {
      problems.push({ code: 'price', option: number, message: `pricing option ${number} has no ${setOffer ? 'set price' : 'CME price'}` })
    }
    if (!String(tranche.payoutDueDate || '').trim()) problems.push({ code: 'due', option: number, message: `pricing option ${number} has no payout date` })
  })
  if (Math.round(total * 1e6) / 1e6 !== 1) {
    problems.push({ code: 'total', option: null, message: `the pricing options add up to ${Math.round(total * 10000) / 100}%, not 100%` })
  }
  return problems
}

/** The message that blocks saving a load on its contract, or '' when the load can be saved. */
function hmcRuleLoadBlock(contracts, load) {
  const list = Array.isArray(contracts) ? contracts : []
  const contract = list.find((item) => item && item.id && item.id === load.contractId && item.growerId === load.growerId) || null
  const ticket = String(load.ticketNumber || '').trim()
  const who = ticket ? `Ticket ${ticket}` : 'This load'
  if (!contract) return `${who} cannot be saved: pick one of the grower's contracts first. A load with no contract is unpriced.`
  // A signed contract waiting for its paper price still takes loads: they are saved UNPRICED until it is entered.
  const signed = Boolean(contract.priceLock && contract.priceLock.status === 'signed')
  const problems = hmcRuleContractProblems(contract).filter((problem) => !(signed && problem.code === 'price'))
  if (!problems.length) return ''
  return `${who} cannot be saved: ${contract.name || 'the contract'} is not ready to price loads: ${problems.map((problem) => problem.message).join('; ')}. Finish the contract under Growers, then save the load.`
}

/**
 * Corrected bushel weight: Tested BW + Slope x (moisture % - 15.5). Moisture is the
 * fraction the app carries (35% = 0.35). A blank moisture leaves the weight as tested.
 * Pay uses it only for the light corn dock.
 */
function hmcRuleCorrectedBushelWeight(testedBushelWeight, moisture, slope) {
  const weight = Number(testedBushelWeight) || 0
  const fraction = Number(moisture)
  if (!Number.isFinite(fraction) || fraction === 0) return weight
  const points = Math.round((fraction * 100 - 15.5) * 1e6) / 1e6
  return weight + (Number.isFinite(Number(slope)) ? Number(slope) : 0) * points
}

/** Round to the cent. Keeps the sign, so a negative net stays negative. */
function hmcRuleCents(value) {
  const cents = Math.round((Number(value) || 0) * 100) / 100
  return cents === 0 ? 0 : cents
}

/**
 * The landowner split that applies to a contract. The contract decides when it
 * says so; otherwise the grower's setting is the default, including the
 * grower's percent. One landowner payee per contract: the contract's payee, else
 * the grower's, else the first field that names a landowner.
 */
function hmcRuleLandowner(contract, grower) {
  const c = contract || {}
  const g = grower || {}
  const flag = c.landownerSplit === true || c.landownerSplit === false ? c.landownerSplit : null
  const on = flag === null ? Boolean(g.landownerSplit) : flag
  const own = c.landownerSplitPercent
  const hasOwn = own !== null && own !== undefined && own !== '' && Number.isFinite(Number(own))
  const raw = hasOwn ? Number(own) : Number(g.landownerSplitPercent) || 0
  const percent = Math.min(100, Math.max(0, raw))
  const fields = Array.isArray(c.fields) ? c.fields : []
  const pick = (key) => {
    const fromField = fields.find((field) => field && String(field[key] || '').trim())
    return String(c[key] || g[key] || (fromField && fromField[key]) || '').trim()
  }
  return {
    on,
    percent,
    percentMissing: on && !(percent > 0),
    outOfRange: on && (raw < 0 || raw > 100),
    percentInherited: !hasOwn,
    flagInherited: flag === null,
    name: pick('landownerName') || 'Landowner',
    hasName: Boolean(pick('landownerName')),
    phone: pick('landownerPhone'),
    address: pick('landownerAddress'),
  }
}

/**
 * Split one payout. The landowner is the percent of the amount, to the cent, and
 * the grower is the remainder, so the two checks equal the payout exactly. With
 * no split, or no percent, the grower is paid all of it.
 */
function hmcRuleSplit(amount, owner) {
  const total = hmcRuleCents(amount)
  const percent = owner && owner.on ? Number(owner.percent) || 0 : 0
  const landowner = hmcRuleCents((total * percent) / 100)
  return { amount: total, landowner, grower: hmcRuleCents(total - landowner), percent, percentMissing: Boolean(owner && owner.on && !(percent > 0)) }
}

/**
 * Round each payout to the cent and let the last one take the remainder, so the
 * rows add up to the cent-rounded total of the unrounded rows.
 */
function hmcRuleReconcile(amounts) {
  const list = Array.isArray(amounts) ? amounts : []
  const rounded = list.map((value) => hmcRuleCents(value))
  if (rounded.length > 1) {
    const total = hmcRuleCents(list.reduce((sum, value) => sum + (Number(value) || 0), 0))
    const before = rounded.slice(0, -1).reduce((sum, value) => sum + value, 0)
    rounded[rounded.length - 1] = hmcRuleCents(total - before)
  }
  return rounded
}

/**
 * One grower's loads over the contracted bushels. Loads are walked in the order
 * they are saved, the way the Settlements screen does: once the corrected
 * bushels reach the grower's total contracted bushels, the loads after that are
 * held off the check.
 */
function hmcRuleOverContract(contracts, loads, bushelsOf) {
  const total = (contracts || []).reduce((sum, contract) => sum + (Number(contract.contractedBushels) || 0), 0)
  const held = new Set()
  if (!(total > 0)) return held
  let filled = 0
  for (const load of loads || []) {
    const bushels = typeof bushelsOf === 'function' ? Number(bushelsOf(load)) || 0 : 0
    if ((filled > 0 && filled + bushels > total) || filled >= total) held.add(load)
    else filled += bushels
  }
  return held
}

/**
 * Delivered tons on one load, as typed or imported. No truck on the road
 * carries more than 60 tons (120,000 lb) of corn, so anything over 60 was
 * typed in pounds. 1,000 to 120,000 is read as pounds and divided by 2,000.
 * Between 60 and 1,000, or over 120,000, it is neither tons nor pounds of one
 * load (a missed decimal point, two loads, kilograms) and is left for a person.
 */
function hmcRuleTons(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 60) return { tons: n, fromLb: 0, bad: false }
  if (n >= 1000 && n <= 120000) return { tons: Math.round((n / 2000) * 1000) / 1000, fromLb: n, bad: false }
  return { tons: n, fromLb: 0, bad: true }
}

/** What happened to a delivered tons entry, in words, or '' when it was taken as tons. */
function hmcRuleTonsNote(value) {
  const t = hmcRuleTons(value)
  const n = (x) => Number(x).toLocaleString('en-US', { maximumFractionDigits: 3 })
  if (t.fromLb) return `${n(t.fromLb)} is more than one truck can carry in tons, so it was read as pounds: ${n(t.fromLb)} lb ÷ 2,000 = ${n(t.tons)} tons.`
  if (t.bad) return `${n(value)} tons is more than one truck load (60 tons)${Number(value) > 120000 ? ' even as pounds' : ' and too small to be pounds'}. Check the number.`
  return ''
}

/**
 * A load, or a change to a load, with its delivered tons converted from pounds
 * when needed. tonsConvertedFromLb keeps what was entered; it is dropped when
 * the tons are later changed to a different number.
 */
function hmcRuleTonsPatch(current, patch) {
  if (!patch || !('deliveredTons' in patch)) return patch
  const t = hmcRuleTons(patch.deliveredTons)
  if (t.fromLb) return { ...patch, deliveredTons: t.tons, tonsConvertedFromLb: t.fromLb }
  if (current && current.tonsConvertedFromLb && !('tonsConvertedFromLb' in patch) && Number(current.deliveredTons) !== Number(patch.deliveredTons)) {
    return { ...patch, tonsConvertedFromLb: undefined }
  }
  return patch
}

/**
 * All-in cost of one Dairy Analytics row: what growers are paid (net after the
 * assessment and the docks) plus PGCIL $. The assessment is withheld for the
 * Colorado Corn Promotion Council. Pull-out, feed, and pad docks are paid by
 * the grower. None of those are the buyer's cost, so cca, padDockFees, and
 * pullOutFees are accepted and ignored. A row with no price is out of every
 * total, so it has no cost either.
 */
function hmcRuleAllInCost(netAfterExtraFees, cca, padDockFees, pullOutFees, pgcilCost, priced) {
  if (!priced) return 0
  void cca
  void padDockFees
  void pullOutFees
  return (Number(netAfterExtraFees) || 0) + (Number(pgcilCost) || 0)
}

/**
 * The all-in cost build-up as whole cents that add up. totals is a Dairy
 * Analytics totals row (grossCorn, moisturePremium, cca (signed), padDockFees,
 * pullOutFees, qualityDock, pgcilCost, netPayout, allInCost).
 *   corn + premium = gross
 *   net paid to growers + CCA + Exhibit B docks + pad dock + pull-out = gross (what came off the grower check)
 *   net + PGCIL = all-in cost
 * The corn line takes any cent of rounding in the first group (PGCIL and the
 * premium are shown as they are everywhere else), and the pull-out line takes it
 * in the second, so the lines foot.
 */
function hmcRuleAllInLines(totals) {
  const t = totals || {}
  const [pgcil, premium, corn] = hmcRuleReconcile([t.pgcilCost, t.moisturePremium, (Number(t.grossCorn) || 0) + (Number(t.qualityDock) || 0)])
  const gross = hmcRuleCents(corn + premium)
  const net = hmcRuleCents(t.netPayout)
  const cca = hmcRuleCents(-(Number(t.cca) || 0))
  const padDock = hmcRuleCents(t.padDockFees)
  const quality = hmcRuleCents(t.qualityDock)
  const pullOut = hmcRuleCents(gross - net - cca - padDock - quality)
  return { corn, premium, gross, net, cca, quality, padDock, pullOut, pgcil, total: hmcRuleCents(net + pgcil) }
}

/**
 * The contract a load is paid on. A load marked paid keeps the pricing it was
 * paid at (paidPricing), so a price entered or changed on the contract later does
 * not rewrite it. When the two differ, the load is on a stand-in contract with
 * that pricing and no contracted amounts, so contract totals are not counted twice.
 */
function hmcRulePaidContract(contract, load) {
  const paid = load && load.settledAs === 'paid' && Array.isArray(load.paidPricing) ? load.paidPricing : []
  if (!contract || !paid.length) return contract
  const key = (list) => JSON.stringify((list || []).map((t) => [t.option, Number(t.cmePrice) || 0, Number(t.basis) || 0, Number(t.setPricePerBu) || 0, Number(t.percentOfTons) || 0, t.payoutDueDate || '', Number(t.infoPremium) || 0]))
  if (key(paid) === key(contract.tranches)) return contract
  return Object.assign({}, contract, {
    id: `${contract.id}|paid|${key(paid)}`,
    paidFrom: contract.id,
    name: `${contract.name || 'Contract'} (paid loads)`,
    tranches: paid,
    contractedTons: 0,
    contractedBushels: 0,
    acres: 0,
  })
}

/** [contracts, loads] with each paid load on the contract it was paid on. The same arrays when nothing differs. */
function hmcRulePaidView(contracts, loads) {
  const byId = new Map((contracts || []).filter(Boolean).map((contract) => [contract.id, contract]))
  const extra = new Map()
  const moved = (loads || []).map((load) => {
    const contract = load ? byId.get(load.contractId) : null
    const paidOn = hmcRulePaidContract(contract, load)
    if (!paidOn || paidOn === contract) return load
    if (!extra.has(paidOn.id)) extra.set(paidOn.id, paidOn)
    return Object.assign({}, load, { contractId: paidOn.id })
  })
  return extra.size ? [[...contracts, ...extra.values()], moved] : [contracts, loads]
}

/**
 * Why a grower or contract cannot be deleted, or ''. `loads` are the loads the
 * delete would take with it. A settled load is the record of a payment.
 */
function hmcRuleDeleteBlock(what, loads) {
  const settled = (loads || []).filter((load) => load && (load.settled || load.settledAt))
  if (!settled.length) return ''
  const list = (rows) => {
    const names = rows.slice(0, 8).map((load) => `${load.ticketNumber || '?'}${load.settledAs === 'paid' && load.paidDate ? ` (paid ${load.paidDate})` : ''}`)
    return `${rows.length === 1 ? 'ticket' : 'tickets'} ${names.join(', ')}${rows.length > 8 ? ` and ${rows.length - 8} more` : ''}`
  }
  const paid = settled.filter((load) => load.settledAs === 'paid')
  const finalized = settled.filter((load) => load.settledAs !== 'paid')
  const why = []
  if (paid.length) why.push(`${list(paid)} ${paid.length === 1 ? 'is a load' : 'are loads'} already marked PAID`)
  if (finalized.length) why.push(`${list(finalized)} ${finalized.length === 1 ? 'is' : 'are'} finalized`)
  return `${what} cannot be deleted: ${why.join(', and ')}. Deleting would remove the payment record. Nothing was deleted. Click Deactivate to put it away and keep its loads.`
}

/**
 * What picking a pricing option does to the options already on a contract.
 * Options 6 and 7 do not combine with the others (Exhibit A). `rowId` is the
 * row being switched, or empty when an option is added.
 *   removed  rows that would have to go
 *   share    what is left of 100% for the option
 *   ask      the question to put to the person when rows would go
 *   full     why the option cannot be added yet, or ''
 */
function hmcRuleOptionPlan(rows, option, name, rowId) {
  const alone = (id) => id === 'opt6_average' || id === 'opt7_set_offer'
  const others = (rows || []).filter((row) => row && row.id !== rowId)
  const removed = others.filter((row) => (alone(option) ? row.option !== option : alone(row.option)))
  const kept = others.filter((row) => !removed.includes(row))
  const share = Math.max(0, Math.round((1 - kept.reduce((sum, row) => sum + (Number(row.percentOfTons) || 0), 0)) * 1e6) / 1e6)
  const percent = (value) => `${Math.round((Number(value) || 0) * 10000) / 100}%`
  const gone = removed.map((row) => `${row.label || row.option} (${percent(row.percentOfTons)} of tons)`).join(', ')
  return {
    removed,
    share,
    ask: removed.length
      ? `${alone(option) ? name : 'Option 6 or Option 7'} cannot be combined with other options.\n\nPicking ${name} removes ${gone} and gives ${name} ${percent(share)} of the tons. Loads on this contract that are not paid yet are then paid at the ${name} price.\n\nClick OK to replace, or Cancel to keep the options as they are.`
      : '',
    full: !rowId && !removed.length && !(share > 0) ? `The options on this contract already add up to 100% of the tons, so ${name} was not added. Lower the Payout % of tons on another option first; ${name} then takes what is left.` : '',
  }
}

const SHARED_FUNCTIONS = [hmcRuleInfoPremiumRate, hmcRuleInfoPremiumDue, hmcRuleDeleteBlock, hmcRuleOptionPlan, hmcRuleOver, hmcRuleLightLimit, hmcRuleNoDocks, hmcRuleRejected, hmcRuleQuality, hmcRuleDocks, hmcRuleLoadDock, hmcRuleDockText, hmcRulePaidContract, hmcRulePaidView, hmcRuleOverContract, hmcRuleAllInCost, hmcRuleAllInLines, hmcRuleTons, hmcRuleTonsNote, hmcRuleTonsPatch, hmcRuleEntryFraction, hmcRuleTranchePrice, hmcRuleTranchePriced, hmcRuleContractPriced, hmcRuleUnpriced, hmcRuleBlend, hmcRuleMoney, hmcRulePadDock, hmcRulePullOut, hmcRulePercentCell, hmcRuleCorrectedBushelWeight, hmcRuleContractProblems, hmcRuleLoadBlock, hmcRuleCents, hmcRuleLandowner, hmcRuleSplit, hmcRuleReconcile]

module.exports = {
  hmcRuleInfoPremiumRate,
  hmcRuleInfoPremiumDue,
  hmcRuleDeleteBlock,
  hmcRuleOptionPlan,
  hmcRuleOver,
  hmcRuleLightLimit,
  hmcRuleNoDocks,
  hmcRuleRejected,
  hmcRuleQuality,
  hmcRuleDocks,
  hmcRuleLoadDock,
  hmcRuleDockText,
  hmcRulePaidContract,
  hmcRulePaidView,
  hmcRuleAllInCost,
  hmcRuleAllInLines,
  hmcRuleTons,
  hmcRuleTonsNote,
  hmcRuleTonsPatch,
  hmcRuleEntryFraction,
  hmcRuleTranchePrice,
  hmcRuleTranchePriced,
  hmcRuleContractPriced,
  hmcRuleUnpriced,
  hmcRuleBlend,
  hmcRuleOverContract,
  hmcRuleMoney,
  hmcRulePadDock,
  hmcRulePullOut,
  hmcRulePercentCell,
  hmcRuleCorrectedBushelWeight,
  hmcRuleContractProblems,
  hmcRuleLoadBlock,
  hmcRuleCents,
  hmcRuleLandowner,
  hmcRuleSplit,
  hmcRuleReconcile,
  SHARED_FUNCTIONS,
}
