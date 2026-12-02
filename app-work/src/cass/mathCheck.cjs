/**
 * Logic behind the Math Check page: random sample loads, the step-by-step
 * breakdown with a plain-language reason for each step, the step walk that finds
 * the exact discrepancy, a proposed formula with before/after on the sample
 * loads, the local change log, and the report sent back for a possible app update.
 *
 * It reuses the Audit all step traces (auditTrace.cjs), so the numbers shown are
 * the app's own. Nothing here changes saved loads, and nothing leaves the
 * computer: applying a change only writes this install's own CASS data.
 */

'use strict'

const M = require('./cassMath.cjs')
const T = require('./auditTrace.cjs')
const Fx = require('./mathFormulas.cjs')

const EMAIL_PATTERN = /^[^@\s,;<>]+@[^@\s,;<>]+\.[A-Za-z]{2,}$/
const MIN_EXPLANATION_CHARS = 25
const MIN_EXPLANATION_WORDS = 5
const SAMPLE_PER_COMMODITY = 3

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
  growerAmount: 'The grower is paid the gross less the extra-mile deduct.',
  labourRate: 'Labour is spread over every ton in the period so each ton carries the same share of the crew cost.',
  coverRate: 'Cover cost per ton is the plastic roll cost per ton plus the oxygen barrier cost per ton.',
  inoculantRate: 'Inoculant cost per ton is the product cost per ton plus the water cost per ton.',
  packing: 'Packing the pile is charged per pay ton at the PGCIL rate.',
  cover: 'Covering the pile is charged per pay ton at the PGCIL rate.',
  inoculant: 'Inoculant is charged per pay ton at the PGCIL rate.',
  labour: 'Labour is charged per pay ton at the PGCIL rate.',
  chopping: 'Chopping is charged the way the chopper rate card says: per ton, per acre, or per load.',
  swathing: 'Swathing is charged the way the rate card says.',
  merging: 'Merging is charged the way the rate card says.',
  supportVehicles: 'Support vehicles are a flat charge per load, plus any in-house or company rate that applies.',
  trucking: 'Trucking is charged the way the hauler rate says: per ton, per mile, per load, or a mix.',
  fuelSurcharge: 'The fuel surcharge is added on top of trucking by the basis set in the program.',
  pgcilTotal: 'The total is every PGCIL and CPHT charge on this load added together.',
  allIn: 'All-in is what the load cost: the grower amount plus every PGCIL and CPHT charge.',
  perPayTon: 'All-in per pay ton lets loads of different sizes be compared.',
  moisture: 'Moisture is typed as a percent, so 24.7 means 24.7%. The math uses it as a fraction.',
  foreignMaterial: 'Foreign material is typed as a percent. The load passes at 2% or less.',
  premiumMoisture: 'A load that came in the night before is judged on moisture 2 points lower for the premium.',
  shrink: 'Corn is bought at 15.5% moisture. Each point wetter than that shrinks away, so the factor is 1 minus the moisture over 15.5%.',
  bushelWeight: 'Bushel weight is corrected to 15.5% moisture. It is a quality check and does not change pay.',
  correctedTons: 'Corrected tons are the delivered tons after shrink to 15.5% moisture.',
  correctedBushels: 'A corrected ton of corn is 35.71 bushels, so bushels are the corrected tons times 35.71.',
  unpriced: 'A load with no price on its contract is paid nothing until the contract has a CME price.',
  band: 'The moisture premium or dock comes from the band the moisture falls in.',
  premium: 'The premium or dock is the corrected bushels times the band amount per bushel.',
  cca: 'The Colorado Corn Assessment is a one cent per bushel check-off taken from the grower.',
  gross: 'Gross payout is the price times corrected bushels plus the premium, split across the pricing options by their shares.',
  padDock: 'Pad dock is a fee charged when the load was dumped on the pad.',
  pullOut: 'Pull-out is a fee charged when the load had to be pulled out.',
  dairy: 'Dairy Analytics adds this load into the grower dollars by the same rules.',
  compare: 'The Load audit and Dairy Analytics should agree once fees are taken off.',
}

const HMC_WHY = {
  net: 'Net payout is the gross less the Colorado Corn Assessment, split across the pricing options.',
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
  cca: 'The Colorado Corn Assessment is a per-bushel check-off taken from the grower. Pricing Rules sets whether it applies to dry corn and the rate.',
  netPay: 'Net payout is the gross less the Colorado Corn Assessment.',
  lineMatches: 'The load line on CASS and the walkthrough run the same calculator, so they must give the same net payout.',
  growerAmount: 'The grower is paid the net payout less any extra-mile deduct.',
}

function whyFor(step, commodity) {
  const id = String(step.id || '')
  if (commodity === 'dry_corn' && DRY_CORN_WHY[id]) return DRY_CORN_WHY[id]
  if (commodity === 'hmc' && HMC_WHY[id]) return HMC_WHY[id]
  if (WHY[id]) return WHY[id]
  if (id.startsWith('extra-')) return 'Other charges follow the method set on that line of the program: per ton, per acre, per mile, per load, or a percent of trucking.'
  if (id.endsWith('-acres')) return 'Acre charges are figured for the whole field first, then shared between its loads.'
  if (id.endsWith('-share')) return 'Each load carries its share of the field charge by pay tons, and the last load takes what is left so the field adds up to the cent.'
  if (id.endsWith('-owned-cost')) return 'Owned equipment is charged at its cost per hour of life times the hours used in the campaign.'
  if (id.endsWith('-owned-share')) return 'Each load carries its share of the equipment cost by pay tons, and the last load takes what is left.'
  return step.note || 'This is one step of the same arithmetic the app uses for pay and cost.'
}

/* ------------------------------- calculator text ------------------------------- */

/** Turns a printed "plugged in" line ($1,234.50 × 2 ÷ 3) into arithmetic the calculator can run, or '' when it is words. */
function pluggedToExpression(plugged) {
  const text = String(plugged ?? '')
    .replace(/\$/g, '')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/(\d)\s*(?:ac|lb|tons?|mi|bu)\b/gi, '$1')
    .trim()
  if (!text) return ''
  try {
    Fx.evaluate(text, {})
    return text
  } catch {
    return ''
  }
}

function calculate(text) {
  const source = String(text ?? '').trim()
  if (!source) return { ok: false, value: null, message: '' }
  try {
    const cleaned = Fx.normalizeExpression(source).replace(/\$/g, '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    return { ok: true, value: Fx.evaluate(cleaned, {}), message: '' }
  } catch (error) {
    return { ok: false, value: null, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Does the calculator's number agree with the app's number for this step? */
function compareStep(step, value) {
  if (value == null || !Number.isFinite(Number(value)) || step.result == null || !Number.isFinite(Number(step.result))) {
    return { comparable: false, agree: null, difference: null }
  }
  const tolerance = Math.max(step.tolerance ?? 0.0051, step.formulaId ? 0 : Math.abs(Number(step.result)) * 5e-4)
  const difference = Number(value) - Number(step.result)
  return { comparable: true, agree: Math.abs(difference) <= tolerance, difference }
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
        return { correctedBushels: result.correctedBushels }
      default:
        return null
    }
  }
  const { line, pricing, terms } = raw
  if (commodity === 'dry_corn') {
    const calc = M.DC.calculateDryCornLoad({ wetTons: line.wetTons, moisturePct: line.moisturePct, pricePerBu: line.growerPrice, settings: pricing.dryCorn })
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
        return { cornValue: calc.cornValue, premium: calc.premium, assessment: calc.assessment }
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
      return { growerGross: num(line.growerGross), mileageDeduct: num(line.mileageDeduct) }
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
    const row = { ...step, why: whyFor(step, commodity), formulaId: formula && vars ? formula.id : '', vars: vars || null, calc: { expression: pluggedToExpression(step.plugged), value: null } }
    if (formula && vars) {
      const changed = Fx.activeFor(commodity, formula.id)
      const expr = changed ? changed.expr : formula.stock
      row.expression = expr
      row.stock = formula.stock
      row.changed = Boolean(changed)
      try {
        const expected = roundedFor(formula, Fx.evaluate(expr, vars))
        row.calc = { expression: Fx.plugIn(expr, vars), value: null }
        row.expected = expected
        row.checked = true
        row.ok = Math.abs(expected - num(step.result)) <= (step.tolerance ?? 0.0051)
        if (changed) {
          row.formula = `${formula.label} = ${Fx.normalizeExpression(expr)}`
          row.plugged = Fx.plugIn(expr, vars)
          row.note = 'This step uses a formula changed on this computer. It is not the stock formula.'
        }
      } catch {
        row.checked = false
      }
    }
    row.calc.value = calculate(row.calc.expression).value
    return row
  })
}

function headline(commodity, raw) {
  if (commodity === 'hmc') {
    const r = raw.result
    return [
      ['Corrected bushels', r.correctedBushels],
      ['Net payout', r.unpriced ? null : r.netPayout],
    ]
  }
  const line = raw.line
  if (commodity === 'dry_corn') {
    return [
      ['Corrected bushels', line.dryCorn ? line.dryCorn.correctedBushels : null],
      ['Moisture premium / discount', line.dryCorn ? line.dryCorn.premium : null],
      ['Grower amount', line.growerAmount],
    ]
  }
  const allIn = line.growerAmount == null ? null : M.money(line.growerAmount + num(line.pgcil?.total))
  return [
    ['Pay tons', line.payTons],
    ['Grower amount', line.growerAmount],
    ['All-in', allIn],
  ]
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
    headline: headline(commodity, raw),
    mismatches: steps.filter((step) => !step.ok).length,
  }
}

/* ------------------------------- finding the step ------------------------------- */

/** The first step (in order) the office person marked as differing, as recorded for the report. */
function discrepancyFrom(check, marks, suspectedId) {
  for (const step of check.steps) {
    const mark = marks[step.id]
    if (mark && mark.verdict === 'differs') {
      const calc = calculate(mark.expression)
      return {
        commodity: check.commodity,
        ticket: check.ticket,
        key: check.key,
        stepId: step.id,
        stepNumber: step.n,
        stepTitle: step.title,
        formula: step.formula,
        plugged: step.plugged,
        appValue: step.result,
        appShown: step.shown,
        expectedValue: calc.ok ? calc.value : null,
        expectedExpression: String(mark.expression || ''),
        formulaId: step.formulaId || '',
        vars: step.vars || null,
        suspectedStepId: suspectedId || '',
        suspectedStepTitle: (check.steps.find((item) => item.id === suspectedId) || {}).title || '',
        suspectedWasRight: suspectedId ? suspectedId === step.id : null,
      }
    }
  }
  return null
}

/* ------------------------------ proposing a formula ------------------------------ */

function explanationProblem(text) {
  const clean = String(text || '').trim()
  if (!clean) return 'Write why your formula moves the way it does. It cannot be saved without that.'
  const words = clean.split(/\s+/).filter(Boolean).length
  if (clean.length < MIN_EXPLANATION_CHARS || words < MIN_EXPLANATION_WORDS) {
    return `Say more: explain in a sentence or two why the numbers move the way your formula says (at least ${MIN_EXPLANATION_WORDS} words).`
  }
  return ''
}

/**
 * Problems with a proposed change; empty list means it can be applied.
 * input: { formulaId, expr, explanation, commodities }
 */
function proposalProblems(input) {
  const problems = []
  const formula = Fx.FORMULAS.find((item) => item.id === input.formulaId)
  if (!formula) return ['That step cannot be changed on this computer. It can still be sent in a report.']
  const expr = String(input.expr || '')
  const bad = Fx.validate(expr, Object.keys(formula.vars))
  if (bad) problems.push(bad)
  else if (Fx.normalizeExpression(expr).replace(/\s+/g, '') === Fx.normalizeExpression(formula.stock).replace(/\s+/g, '')) {
    problems.push('Your formula is the same as the app’s. Change it to what you believe is right.')
  }
  const explain = explanationProblem(input.explanation)
  if (explain) problems.push(explain)
  const chosen = input.commodities || []
  if (!chosen.length) problems.push('Pick at least one commodity to apply it to.')
  if (chosen.some((id) => !formula.commodities.includes(id))) problems.push('One of the commodities picked does not have this step.')
  return problems
}

/** Does the proposed formula give the number the office person worked out by hand? */
function proposalMatchesHandMath(discrepancy, expr) {
  if (!discrepancy || !discrepancy.vars || discrepancy.expectedValue == null) return { ok: false, value: null }
  const formula = Fx.FORMULAS.find((item) => item.id === discrepancy.formulaId)
  if (!formula) return { ok: false, value: null }
  try {
    const value = roundedFor(formula, Fx.evaluate(expr, discrepancy.vars))
    const tolerance = formula.cents ? 0.0051 : Math.max(1e-6, Math.abs(discrepancy.expectedValue) * 1e-6)
    return { ok: Math.abs(value - discrepancy.expectedValue) <= tolerance, value }
  } catch {
    return { ok: false, value: null }
  }
}

function mergedOverrides(current, change) {
  const next = JSON.parse(JSON.stringify(current || {}))
  for (const commodity of change.commodities) {
    next[commodity] = { ...next[commodity], [change.formulaId]: { expr: change.expr } }
  }
  return next
}

/**
 * Before and after on sample loads, run through the app's real math: once as the
 * program is now, once with the proposed formula switched on for the commodities chosen.
 */
function previewChange(sources, change, current, samples) {
  const formula = Fx.FORMULAS.find((item) => item.id === change.formulaId)
  if (!formula) return []
  const pool = loadPool(sources)
  const rows = []
  for (const commodity of change.commodities) {
    const picked = (samples || []).filter((item) => item.commodity === commodity).map((item) => ({ commodity, key: item.key }))
    const others = pickSample(pool.filter((item) => item.commodity === commodity && !picked.some((p) => p.key === item.key)), Math.max(0, SAMPLE_PER_COMMODITY - picked.length), () => 0.5)
    for (const item of picked.concat(others)) {
      const before = Fx.withOverrides(current, () => buildCheck(sources, item.commodity, item.key))
      const after = Fx.withOverrides(mergedOverrides(current, { ...change, commodities: [commodity] }), () => buildCheck(sources, item.commodity, item.key))
      if (!before || !after) continue
      const stepBefore = before.steps.find((step) => step.formulaId === formula.id)
      const stepAfter = after.steps.find((step) => step.formulaId === formula.id)
      rows.push({
        commodity,
        commodityLabel: M.commodityLabel(commodity),
        key: item.key,
        ticket: before.ticket,
        step: formula.label,
        stepBefore: stepBefore ? stepBefore.result : null,
        stepAfter: stepAfter ? stepAfter.result : null,
        headlines: before.headline.map(([label, value], index) => ({ label, before: value, after: after.headline[index][1] })),
        changed: JSON.stringify(before.headline) !== JSON.stringify(after.headline) || (stepBefore && stepAfter ? stepBefore.result !== stepAfter.result : false),
      })
    }
  }
  return rows
}

/* ----------------------------- local change and log ----------------------------- */

let logSeq = 0
function logId(at) {
  logSeq += 1
  return `mlog-${Date.parse(at) || Date.now()}-${logSeq}`
}

function ensureMathState(draft) {
  if (!draft.mathOverrides || typeof draft.mathOverrides !== 'object') draft.mathOverrides = {}
  if (!Array.isArray(draft.mathLog)) draft.mathLog = []
  if (!Array.isArray(draft.mathReports)) draft.mathReports = []
  if (!Array.isArray(draft.mathChecks)) draft.mathChecks = []
}

/**
 * Applies a confirmed formula to this install only, for the commodities chosen.
 * Throws if the change is not allowed (for example, no written explanation).
 */
function applyChange(draft, change, at) {
  const problems = proposalProblems(change)
  if (problems.length) throw new Error(problems[0])
  const formula = Fx.FORMULAS.find((item) => item.id === change.formulaId)
  ensureMathState(draft)
  const expr = Fx.normalizeExpression(change.expr)
  const explanation = String(change.explanation).trim()
  for (const commodity of change.commodities) {
    const before = draft.mathOverrides[commodity]?.[formula.id]
    draft.mathOverrides[commodity] = {
      ...draft.mathOverrides[commodity],
      [formula.id]: { expr, stock: formula.stock, explanation, changedAt: at, reportId: change.reportId || '' },
    }
    draft.mathLog.push({ id: logId(at), at, action: 'apply', commodity, formulaId: formula.id, label: formula.label, from: before ? before.expr : formula.stock, to: expr, stock: formula.stock, explanation, reportId: change.reportId || '' })
  }
}

/** Puts one step back to the stock formula and logs it. */
function revertChange(draft, commodity, formulaId, at) {
  ensureMathState(draft)
  const row = draft.mathOverrides[commodity]?.[formulaId]
  if (!row) return false
  const formula = Fx.FORMULAS.find((item) => item.id === formulaId)
  delete draft.mathOverrides[commodity][formulaId]
  if (!Object.keys(draft.mathOverrides[commodity]).length) delete draft.mathOverrides[commodity]
  draft.mathLog.push({ id: logId(at), at, action: 'revert', commodity, formulaId, label: formula ? formula.label : formulaId, from: row.expr, to: formula ? formula.stock : row.stock, stock: formula ? formula.stock : row.stock, explanation: 'Put back to the stock formula.', reportId: '' })
  return true
}

function activeChanges(overrides) {
  const rows = []
  for (const commodity of Object.keys(overrides || {})) {
    for (const formulaId of Object.keys(overrides[commodity] || {})) {
      const formula = Fx.formulaFor(commodity, formulaId)
      if (!formula) continue
      rows.push({ commodity, commodityLabel: M.commodityLabel(commodity), formulaId, label: formula.label, stock: formula.stock, ...overrides[commodity][formulaId] })
    }
  }
  return rows
}

/** Reads saved local changes, dropping any that no longer make sense, so bad saved data cannot break the app. */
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
  return { mathOverrides: overrides, mathLog: list(src.mathLog, 500), mathReports: list(src.mathReports, 50), mathChecks: list(src.mathChecks, 200), mathReportTo: validAddress(src.mathReportTo) ? String(src.mathReportTo).trim() : '' }
}

/* ----------------------------------- report ----------------------------------- */

function money2(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
}

function reportDate(iso) {
  return String(iso || '').slice(0, 10)
}

/**
 * The report sent back for a possible app update.
 * input: { id, createdAt, appVersion, verdicts[], discrepancy, proposal }
 * No grower, customer or driver names go in: loads are named by commodity and ticket number.
 */
function buildReport(input) {
  const d = input.discrepancy || null
  const p = input.proposal || null
  const lines = []
  lines.push('Simple Harvest — Math Check report')
  lines.push(`Report: ${input.id}`)
  lines.push(`Created: ${input.createdAt}`)
  lines.push(`App version: ${input.appVersion || 'unknown'}`)
  lines.push('')
  lines.push('WHAT WAS CHECKED')
  for (const verdict of input.verdicts || []) {
    lines.push(`- ${verdict.commodityLabel} ticket ${verdict.ticket || '(none)'}: ${verdict.verdict === 'fails' ? 'Fails my math' : verdict.verdict === 'passes' ? 'Passes' : 'Not marked'}`)
  }
  lines.push('')
  if (d) {
    lines.push('WHERE THE MATH DIFFERS')
    lines.push(`Commodity: ${M.commodityLabel(d.commodity)}`)
    lines.push(`Load: ticket ${d.ticket || '(none)'}`)
    lines.push(`Step ${d.stepNumber}: ${d.stepTitle}`)
    if (d.suspectedStepTitle) lines.push(`Step the checker first suspected: ${d.suspectedStepTitle}${d.suspectedWasRight ? ' (confirmed)' : ' (the difference was found at a different step)'}`)
    lines.push(`App formula: ${d.formula}`)
    lines.push(`Numbers plugged in: ${d.plugged}`)
    lines.push(`App's value: ${d.appShown != null ? d.appShown : money2(d.appValue)}`)
    lines.push(`Expected value (worked on the app calculator): ${d.expectedValue == null ? 'not entered' : money2(d.expectedValue)}${d.expectedExpression ? `   [${d.expectedExpression}]` : ''}`)
    lines.push('')
  } else {
    lines.push('WHERE THE MATH DIFFERS')
    const failed = (input.verdicts || []).some((item) => item.verdict === 'fails')
    lines.push(failed ? 'No step differed when each step was walked on the app calculator.' : 'Every load checked was marked as passing. No step differs.')
    lines.push('')
  }
  if (p) {
    lines.push('PROPOSED FORMULA')
    lines.push(`Step: ${p.label}`)
    lines.push(`Original (stock) formula: ${p.stock}`)
    lines.push(`Proposed formula: ${p.expr}`)
    lines.push(`Numbers allowed in the formula: ${Object.entries(p.vars || {}).map(([name, meaning]) => `${name} (${meaning})`).join('; ')}`)
    lines.push('')
    lines.push('WHY THE FORMULA MOVES THE WAY IT DOES')
    lines.push(p.explanation)
    lines.push('')
    lines.push('COMMODITIES AFFECTED')
    lines.push(p.commodities.map((id) => M.commodityLabel(id)).join(', ') || 'None')
    lines.push(p.applied ? `Applied on this computer only on ${reportDate(p.appliedAt)}. Other installs are unchanged until an app update is sent.` : 'Not applied on this computer. This is a suggestion only.')
    lines.push('')
    lines.push('SAMPLE LOADS: BEFORE → AFTER')
    for (const row of p.preview || []) {
      const heads = row.headlines.map((item) => `${item.label} ${money2(item.before)} → ${money2(item.after)}`).join('; ')
      lines.push(`- ${row.commodityLabel} ticket ${row.ticket || '(none)'}: ${row.step} ${money2(row.stepBefore)} → ${money2(row.stepAfter)}${heads ? `; ${heads}` : ''}`)
    }
    if (!(p.preview || []).length) lines.push('- No sample loads were available.')
    lines.push('')
  }
  if (input.notes) {
    lines.push('NOTES')
    lines.push(String(input.notes))
    lines.push('')
  }
  lines.push('This report names loads by ticket number only. No grower, customer or driver names are included.')
  const text = lines.join('\n')
  const subject = `[Simple Harvest Math Check] ${d ? `${M.commodityLabel(d.commodity)}: ${d.stepTitle}` : 'Report'}`
  return {
    id: input.id,
    createdAt: input.createdAt,
    subject,
    text,
    filename: `Simple_Harvest_Math_Check_${input.id}`.replace(/[^\w.-]+/g, '_'),
    json: JSON.stringify({ id: input.id, createdAt: input.createdAt, appVersion: input.appVersion || '', verdicts: input.verdicts || [], discrepancy: d, proposal: p, notes: input.notes || '' }, null, 2),
  }
}

/** A mail draft to the app owner. The body is short; the full text goes in the saved file or the clipboard. */
function validAddress(to) {
  return EMAIL_PATTERN.test(String(to || '').trim())
}

function reportMailto(report, to) {
  if (!validAddress(to)) return ''
  const body = `${report.text.slice(0, 1400)}${report.text.length > 1400 ? '\n\n…(the full report is saved as a file and copied to the clipboard; paste or attach it here)' : ''}`
  return `mailto:${encodeURIComponent(String(to).trim())}?subject=${encodeURIComponent(report.subject)}&body=${encodeURIComponent(body)}`
}

/**
 * The suggested "Send reports to" address. A typed address is never replaced and
 * never looked up again. With the field empty, the desktop app is asked for the
 * address the Simple Harvest site hands out; offline, with no desktop bridge, or on
 * any failure, the answer is 'unavailable' and the field stays a typed field.
 * Resolves { status: 'kept' | 'suggested' | 'unavailable', address }.
 */
async function reportAddressSuggestion({ current, online, fetcher, timeoutMs = 3000 }) {
  if (String(current || '').trim()) return { status: 'kept', address: String(current).trim() }
  if (online === false || typeof fetcher !== 'function') return { status: 'unavailable', address: '' }
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs)
  })
  try {
    const result = await Promise.race([Promise.resolve().then(fetcher), timeout])
    const address = result && result.ok === true && typeof result.address === 'string' ? result.address.trim() : ''
    return validAddress(address) ? { status: 'suggested', address } : { status: 'unavailable', address: '' }
  } catch {
    return { status: 'unavailable', address: '' }
  } finally {
    clearTimeout(timer)
  }
}

module.exports = {
  reportAddressSuggestion,
  validAddress,
  SAMPLE_PER_COMMODITY,
  whyFor,
  pluggedToExpression,
  calculate,
  compareStep,
  loadPool,
  pickSample,
  buildCheck,
  discrepancyFrom,
  explanationProblem,
  proposalProblems,
  proposalMatchesHandMath,
  previewChange,
  mergedOverrides,
  ensureMathState,
  applyChange,
  revertChange,
  activeChanges,
  normalizeMathState,
  buildReport,
  reportMailto,
}
