/**
 * Logic behind the Math Check page: random sample loads, and the step-by-step
 * breakdown with a plain-language reason for each step and the standard formula
 * worked out beside the app's answer.
 *
 * It reuses the Audit all step traces (auditTrace.cjs), so the numbers shown are
 * the app's own. Nothing here changes saved loads or a formula.
 */

'use strict'

const M = require('./cassMath.cjs')
const T = require('./auditTrace.cjs')
const Fx = require('./mathFormulas.cjs')

const { num } = M

/* -------------------------------- plain language -------------------------------- */

const WHY = {
  net: 'The scale only records gross and tare. What the truck hauled is the difference.',
  wetTons: 'Pay and hauling are figured in tons. A ton is 2,000 pounds.',
  moistureNeeded: 'No lab test or in-house reading applies to this load yet, so it is not figured from a guess. Enter a reading for its field or import the lab file.',
  dryMatter: 'Dry matter is what is left once the water is taken out, so it is 100 minus the moisture that was measured (lab import or in-house reading, whichever the load uses).',
  moistureStop: 'A load wetter than the harvest stop is a sign to stop cutting. The load is still paid.',
  payTons: 'Growers are paid for dry feed, not water. Wet tons are restated to the pay target dry matter: a wetter load is worth fewer pay tons, a drier load more.',
  price: 'The price is the grower contract price for this crop, or the Pricing Rules default when the contract does not set one, plus any information premium the contract earns.',
  growerGross: 'What the grower earns before deducts is the pay tons times the price per pay ton.',
  mileageDeduct: 'When the field is farther from home than the included miles, each extra mile costs the grower a set amount per wet ton hauled.',
  growerAmount: 'The grower is paid the gross less the extra-mile deduct and any state assessment on silage.',
  silageAssessment: 'Texas charges corn silage and wheat silage by the ton. It is taken from the grower and sent to the state board.',
  labourRate: 'Labour is spread over every ton in the period so each ton carries the same share of the crew cost.',
  coverRate: 'Cover cost per ton is the plastic roll cost per ton plus the oxygen barrier cost per ton.',
  inoculantRate: 'Inoculant cost per ton is the product cost per ton plus the water cost per ton.',
  packing: 'Packing the pile is charged per pay ton at the PGCIL rate.',
  cover: 'Covering the pile is charged per pay ton at the PGCIL rate.',
  inoculant: 'Inoculant is charged per pay ton at the PGCIL rate.',
  labour: 'Labour is charged per pay ton at the PGCIL rate.',
  haulTons: 'Growers of haylage and small grains are paid at 12% moisture. Truckers are paid at 30% moisture, so the same wet tons are restated to 70% dry matter.',
  chopTons: 'Growers of haylage and small grains are paid at 12% moisture. Choppers are paid at 30% moisture, so the same wet tons are restated to 70% dry matter.',
  chopping: 'Chopping is charged the way the chopper rate card says: per ton, per acre, or per load. When more than one chopper worked a field, each is charged their share of it at their own rate.',
  swathing: 'Swathing is charged the way the rate card says.',
  merging: 'Merging is charged the way the rate card says.',
  supportVehicles: 'Support vehicles are a flat charge per load, plus any in-house or company rate that applies.',
  trucking: 'Trucking is charged the way the hauler rate says: per ton, per mile, per load, or a mix.',
  fuelSurcharge: 'The fuel surcharge is added on top of trucking by the basis set in the program.',
  pgcilTotal: 'The total is every PGCIL and CPHT charge on this load added together.',
  allIn: 'All-in is what the load cost: the grower amount plus every PGCIL and CPHT charge.',
  perPayTon: 'All-in per pay ton lets loads of different sizes be compared.',
  moisture: 'Moisture is typed as a percent, so 24.7 means 24.7%. The math uses it as a fraction.',
  foreignMaterial: 'Foreign material is typed as a percent. The load passes at 2% or less; Exhibit B docks $0.05 a bushel for each point over.',
  premiumMoisture: 'A load that came in the night before is judged on moisture 2 points lower for the premium.',
  shrink: 'Corn is bought at 15.5% moisture. Each point wetter than that shrinks away, so the factor is 1 minus the moisture over 15.5%.',
  bushelWeight: 'Bushel weight is corrected to 15.5% moisture. Under the limit in the contract’s Exhibit B, the light corn dock comes off pay.',
  correctedTons: 'Corrected tons are the delivered tons after shrink to 15.5% moisture.',
  correctedBushels: 'A corrected ton of corn is 35.71 bushels, so bushels are the corrected tons times 35.71.',
  unpriced: 'A load with no price on its contract is paid nothing until the contract has a CME price.',
  band: 'The moisture premium or dock comes from the band the moisture falls in.',
  premium: 'The premium or dock is the corrected bushels times the band amount per bushel.',
  cca: 'The state corn assessment is taken from the grower and sent to the state corn board. The rate is your state’s; a paid load keeps the rate it was paid at.',
  gross: 'Gross payout is the price times corrected bushels plus the premium less the Exhibit B docks, split across the pricing options by their shares.',
  padDock: 'Pad dock is a fee charged when the load was dumped on the pad.',
  pullOut: 'Pull-out is a fee charged when the load had to be pulled out.',
  dairy: 'Dairy Analytics adds this load into the grower dollars by the same rules.',
  compare: 'The Load audit and Dairy Analytics should agree once fees are taken off.',
}

const HMC_WHY = {
  docks: 'Exhibit B docks foreign material over 2%, light corn, and heat damage over 1%, each in dollars per corrected bushel. A load the office rejects is paid nothing.',
  net: 'Net payout is the gross less the state corn assessment, split across the pricing options.',
  price: 'The contract price per bushel is the CME price plus the basis (or the set offer price) of each pricing option, blended by their shares.',
  dryMatter: 'Dry matter is what is left once the water is taken out: 1 minus the moisture.',
}

const DRY_CORN_WHY = {
  moisture: 'Dry corn is paid at the base moisture. Only the points of moisture over the base cost the grower tons.',
  shrink: 'Each point of moisture over the base shrinks the load by the company shrink percent, so the factor is 1 minus that percent times the points.',
  correctedTons: 'Corrected tons are the delivered tons after shrink to the base moisture.',
  correctedBushels: 'A corrected ton of corn is 35.71 bushels, so bushels are the corrected tons times 35.71.',
  band: 'The moisture premium or discount comes from the range in Pricing Rules that the moisture falls in. A range includes its From value and stops before its Up to value.',
  price: 'The price is the dry corn contract $ per bushel, or the Pricing Rules default when the contract has none.',
  cornValue: 'The corn is worth the price per bushel times the corrected bushels.',
  premium: 'The premium or discount is the corrected bushels times the range amount per bushel.',
  gross: 'Gross payout is the corn value plus the moisture premium or discount.',
  cca: 'The state corn assessment is taken from the grower and sent to the state corn board. It follows your state unless a rate was typed in Pricing Rules; a paid load keeps the rate it was paid at.',
  netPay: 'Net payout is the gross less the state corn assessment.',
  lineMatches: 'The load line on CASS and the walkthrough run the same calculator, so they must give the same net payout.',
  growerAmount: 'The grower is paid the net payout less any extra-mile deduct.',
}

function whyFor(step, commodity) {
  const id = String(step.id || '')
  if (commodity === 'dry_corn' && DRY_CORN_WHY[id]) return DRY_CORN_WHY[id]
  if (commodity === 'hmc' && HMC_WHY[id]) return HMC_WHY[id]
  if (WHY[id]) return WHY[id]
  if (id.startsWith('extra-')) return 'Other charges follow the method set on that line of the program: an actual cost or hours for the whole harvest shared by pay tons, per ton, per acre, per mile, per load, or a percent of trucking.'
  if (id.endsWith('-acres')) return 'Acre charges are figured for the whole field first, then shared between its loads.'
  if (id.endsWith('-share')) return 'Each load carries its share of the field charge by pay tons, and the last load takes what is left so the field adds up to the cent.'
  if (id.endsWith('-owned-cost')) return 'Owned equipment is charged at its cost per hour of life times the hours used in the campaign.'
  if (id.endsWith('-owned-share')) return 'Each load carries its share of the equipment cost by pay tons, and the last load takes what is left.'
  return step.note || 'This is one step of the same arithmetic the app uses for pay and cost.'
}

/* ---------------------------------- the loads ---------------------------------- */

/**
 * sources: {
 *   cassContext(commodity) -> the presentHarvest context,
 *   hmc: { loads, contracts, growers, settings },
 *   calculateLoad, tranchePrice, asOf
 * }
 */
function loadPool(sources) {
  const pool = []
  for (const id of M.CASS_IDS) {
    const ctx = sources.cassContext(id)
    const lines = M.presentHarvest(ctx).lines
    for (const line of lines) {
      if (!line.ticketNumber) continue
      const complete = line.matched && line.contractId && num(line.growerPrice) > 0 && (line.fieldId || M.isDryCorn(id))
      const usable = line.matched && line.payTons != null
      pool.push({ commodity: id, key: line.ticketNumber, rank: complete ? 2 : usable ? 1 : 0 })
    }
  }
  const hmc = sources.hmc || {}
  if (typeof sources.calculateLoad === 'function') {
    for (const load of hmc.loads || []) {
      const key = load.id || String(load.ticketNumber || '')
      if (!key || !(num(load.deliveredTons) > 0) || !(T.asFraction(load.testedMoisture) > 0)) continue
      const contract = (hmc.contracts || []).find((item) => item.id && item.id === load.contractId && item.growerId === load.growerId)
      pool.push({ commodity: 'hmc', key, rank: contract && (contract.tranches || []).length ? 2 : 1 })
    }
  }
  return pool
}

/**
 * Random loads, spread across the commodities that have data, best-filled loads first.
 * Pass a seeded rng in tests.
 */
function pickSample(pool, count, rng = Math.random) {
  const byCommodity = new Map()
  for (const item of pool) {
    if (!byCommodity.has(item.commodity)) byCommodity.set(item.commodity, [])
    byCommodity.get(item.commodity).push(item)
  }
  const shuffled = (list) => {
    const copy = [...list]
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1))
      ;[copy[i], copy[j]] = [copy[j], copy[i]]
    }
    return copy
  }
  const queues = shuffled([...byCommodity.keys()]).map((commodity) => {
    const list = byCommodity.get(commodity)
    const best = Math.max(...list.map((item) => item.rank))
    return shuffled(list.filter((item) => item.rank === best)).concat(shuffled(list.filter((item) => item.rank !== best)))
  })
  const picked = []
  while (picked.length < count && queues.some((queue) => queue.length)) {
    for (const queue of queues) {
      if (picked.length >= count) break
      const next = queue.shift()
      if (next) picked.push({ commodity: next.commodity, key: next.key })
    }
  }
  return picked
}

/* ------------------------------- one load's check ------------------------------- */

function stepVars(commodity, formula, raw) {
  if (commodity === 'hmc') {
    const { load, result } = raw
    switch (formula.id) {
      case 'shrinkFactor':
        return { moisture: result.moisture }
      case 'correctedTons':
        return { deliveredTons: num(load.deliveredTons), shrinkFactor: result.bushelWeightAdjFactor }
      case 'correctedBushels':
        return { correctedTons: result.correctedTons }
      case 'coloradoCornAssessment':
        return { correctedBushels: result.correctedBushels, assessmentPerBu: result.correctedBushels > 0 ? -result.coloradoCornAssessment / result.correctedBushels : 0 }
      default:
        return null
    }
  }
  const { line, pricing, terms } = raw
  if (commodity === 'dry_corn') {
    const calc = M.dryCornCalcForLine(line, pricing)
    switch (formula.id) {
      case 'dryShrinkFactor':
        return { shrinkPctPerPoint: calc.settings.shrinkPctPerPoint, shrinkPoints: calc.shrinkPoints }
      case 'dryCorrectedTons':
        return { wetTons: calc.wetTons, shrinkFactor: calc.factor }
      case 'dryCorrectedBushels':
        return { correctedTons: calc.correctedTons }
      case 'dryCornValue':
        return { pricePerBu: calc.pricePerBu, correctedBushels: calc.correctedBushels }
      case 'dryMoisturePremium':
        return { correctedBushels: calc.correctedBushels, moisturePerBu: calc.moisturePerBu }
      case 'dryAssessment':
        return { correctedBushels: calc.correctedBushels, assessmentPerBu: calc.settings.assessment.enabled ? calc.settings.assessment.perBu : 0 }
      case 'dryNetPay':
        return { cornValue: calc.cornValue, premium: calc.premium, fmDock: calc.fmDock, assessment: calc.assessment }
      default:
        return null
    }
  }
  switch (formula.id) {
    case 'payTons':
      return { wetTons: num(line.wetTons), dryMatterPct: num(line.dryMatterPct), payTargetDmPct: num(terms.payTargetDmPct) }
    case 'growerGross':
      return { payTons: num(line.payTons), growerPrice: num(line.growerPrice) }
    case 'mileageDeduct':
      return { extraMiles: Math.max(0, num(line.miles) - num(pricing.includedMiles)), ratePerWetTonMile: num(pricing.extraMileDeductPerTon), wetTons: num(line.wetTons) }
    case 'growerAmount':
      return { growerGross: num(line.growerGross), mileageDeduct: num(line.mileageDeduct), stateAssessment: num(line.silageAssessment) }
    default:
      return null
  }
}

function roundedFor(formula, value) {
  return formula.cents ? M.money(value) : value
}

function enrichSteps(commodity, trace, raw) {
  return trace.steps.map((step) => {
    const formula = Fx.formulaForTrace(commodity, step.id)
    const vars = formula && step.result != null ? stepVars(commodity, formula, raw) : null
    const row = { ...step, why: whyFor(step, commodity), formulaId: formula && vars ? formula.id : '' }
    if (!row.formulaId) return row
    // The corn assessment depends on the company state, which the step's own check already follows.
    if (step.id === 'cca' && step.checked) return row
    try {
      row.expected = roundedFor(formula, Fx.evaluate(formula.stock, vars))
      row.checked = true
      row.ok = Math.abs(row.expected - num(step.result)) <= (step.tolerance ?? 0.0051)
    } catch {
      row.checked = false
    }
    return row
  })
}

/** The full breakdown for one load, or null when the load or its math is not available. */
function buildCheck(sources, commodity, key) {
  if (commodity === 'hmc') {
    const hmc = sources.hmc || {}
    const load = (hmc.loads || []).find((item) => (item.id || String(item.ticketNumber)) === key)
    if (!load || typeof sources.calculateLoad !== 'function') return null
    const trace = T.traceHmcLoad({ load, contracts: hmc.contracts, growers: hmc.growers, settings: hmc.settings, calculateLoad: sources.calculateLoad, tranchePrice: sources.tranchePrice, asOf: sources.asOf })
    if (!trace) return null
    const raw = { load, result: trace.result }
    return finishCheck(commodity, key, trace, raw)
  }
  const ctx = sources.cassContext(commodity)
  const trace = T.traceCassLoad(ctx, key)
  if (!trace) return null
  const pricing = M.normalizePricing(commodity, ctx.pricing)
  const contract = (ctx.contracts || []).find((item) => item.id === trace.line.contractId) || null
  const raw = { line: trace.line, pricing, terms: M.contractTerms(pricing, contract) }
  return finishCheck(commodity, key, trace, raw)
}

function finishCheck(commodity, key, trace, raw) {
  const steps = enrichSteps(commodity, trace, raw)
  return {
    id: `${commodity}:${key}`,
    commodity,
    commodityLabel: M.commodityLabel(commodity),
    key,
    ticket: trace.ticket,
    title: trace.title,
    subtitle: trace.subtitle,
    inputs: trace.inputs,
    results: trace.results,
    steps,
  }
}

module.exports = {
  whyFor,
  loadPool,
  pickSample,
  buildCheck,
}
