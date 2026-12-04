/**
 * Median $/ton plus the commodity's PGCIL and CPHT per ton, for the RFV pricing table.
 *
 * Reads the saved PGCIL program, pricing rules and CPHT companies. It never changes them
 * and adds nothing to any pay figure; it only restates existing rates as dollars per ton.
 *
 *   PGCIL per ton = packing + cover + inoculant + labour. These are the per-ton rates the PGCIL
 *                   Mathematics screen computes and CASS charges per pay ton on silage loads.
 *   CPHT per ton  = the chopper company's chopping, swathing (alfalfa), merging (alfalfa) and
 *                   support rates, trucking and fuel rates, other charges, and private packer
 *                   rates, each only when it is already priced per ton.
 *
 * Rates charged per acre, per mile, per hour, per load or from owned-equipment depreciation need
 * loads, acres or hours to turn into a per-ton figure, so they are listed as skipped, never guessed.
 */
'use strict'

const M = require('./cassMath.cjs')

const F = M.F
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)

function perTonService(label, service, skipped, parts) {
  const row = service || {}
  if (row.costMode === 'owned') {
    skipped.push(`${label} (owned equipment cost, per hour)`)
    return
  }
  const basis = row.basis || 'adjusted_ton'
  if (basis === 'acre') {
    if (num(row.rate) > 0) skipped.push(`${label} (per acre)`)
    return
  }
  if (num(row.rate) > 0) parts.push({ label, perTon: num(row.rate) })
}

function chopperRates(program, chopper, commodity, skipped, parts) {
  const card = M.rateCardFor(program, chopper, commodity)
  const inhouse = chopper?.operatorType === 'inhouse'
  const who = chopper?.name ? `${chopper.name} ` : ''
  perTonService(`${who}chopping`, card.chopping, skipped, parts)
  if (commodity === 'alfalfa_silage') {
    perTonService(`${who}swathing`, card.swathing, skipped, parts)
    perTonService(`${who}merging`, card.merging, skipped, parts)
  }
  const support = card.own ? card.support : inhouse ? program.supportVehiclesInhouse : null
  if (inhouse && support) {
    perTonService(`${who}support vehicles`, support, skipped, parts)
  } else {
    const flat = card.own ? num(card.support?.rate) : num(program.supportVehicles?.rate)
    if (flat > 0) skipped.push(`${who}support vehicles (flat per load)`)
  }
}

function truckingPerTon(program) {
  const trucking = program.trucking || {}
  if (trucking.mode === 'adjusted_ton_miles') return num(trucking.adjustedTonRate)
  if (trucking.mode === 'straight_ton_miles') return num(trucking.straightTonRate)
  return 0
}

function truckingRates(program, skipped, parts) {
  const trucking = program.trucking || {}
  const perTon = truckingPerTon(program)
  if (perTon > 0) parts.push({ label: 'Trucking', perTon })
  if (trucking.mode === 'flat_load' && num(trucking.flatPerLoad) > 0) skipped.push('Trucking (flat per load)')
  if ((trucking.mode === 'adjusted_ton_miles' || trucking.mode === 'straight_ton_miles') && num(trucking.perMile) > 0) {
    skipped.push('Trucking (per mile)')
  }
  const fuel = program.fuelSurcharge || {}
  const rate = num(fuel.rate)
  if (rate > 0) {
    if (fuel.basis === 'adjusted_ton' || fuel.basis === 'straight_ton') parts.push({ label: 'Fuel surcharge', perTon: rate })
    else if (fuel.basis === 'percent_trucking') {
      if (perTon > 0) parts.push({ label: 'Fuel surcharge', perTon: (perTon * rate) / 100 })
    } else if (fuel.basis === 'mile' || fuel.basis === 'flat') skipped.push(`Fuel surcharge (${fuel.basis === 'mile' ? 'per mile' : 'flat'})`)
  }
  for (const extra of program.extras || []) {
    const name = extra.name || 'Other charge'
    const rateValue = num(extra.rate)
    if (extra.method === 'adjusted_ton' || extra.method === 'straight_ton') {
      if (rateValue > 0) parts.push({ label: name, perTon: rateValue })
    } else if (extra.method === 'adjusted_ton_miles' || extra.method === 'straight_ton_miles') {
      if (rateValue > 0) parts.push({ label: name, perTon: rateValue })
      if (num(extra.perMile) > 0) skipped.push(`${name} (per mile)`)
    } else if (extra.method === 'percent_trucking') {
      if (rateValue > 0 && perTon > 0) parts.push({ label: name, perTon: (perTon * rateValue) / 100 })
    } else if (rateValue > 0) {
      skipped.push(`${name} (${extra.method === 'acre' ? 'per acre' : extra.method === 'mile' ? 'per mile' : 'flat per load'})`)
    }
  }
}

function packerRates(packers, commodity, skipped, parts) {
  for (const company of packers || []) {
    if (!company || company.active === false || company.operatorType === 'inhouse' || company.privatePacker === false) continue
    const service = (company.service && company.service[commodity]) || {}
    const label = `${company.name || 'Packer'} packer`
    if (service.payBasis === 'hour') {
      if (num(service.rate) > 0) skipped.push(`${label} (per hour)`)
    } else if (num(service.rate) > 0) {
      parts.push({ label, perTon: num(service.rate) })
    }
  }
}

/**
 * PGCIL and CPHT per ton for one CASS commodity from the saved setup.
 * @param {string} commodity  CASS commodity id, e.g. 'corn_silage'
 * @param {object} cass       saved CASS state (programs, pricing, choppers, packers)
 */
function perTonRatesFor(commodity, cass) {
  if (!commodity || commodity === 'hmc' || !cass) return null
  const state = cass || {}
  const program = F.normalizeProgram((state.programs || {})[commodity] || F.defaultSilageProgram())
  const pricing = M.normalizePricing(commodity, (state.pricing || {})[commodity])
  const rates = F.calculateHmcPgcil(program)
  const pgcilParts = [
    { label: 'Packing', perTon: num(rates.packingPerTon) },
    { label: 'Cover', perTon: num(rates.coveringPerTon) },
    { label: 'Inoculant', perTon: num(rates.inoculantPerTon) },
    { label: 'Labour', perTon: num(rates.labourPerTon) },
  ]
  const pgcil = pgcilParts.reduce((sum, part) => sum + part.perTon, 0)

  const skipped = []
  const cphtParts = []
  const chopper = (state.choppers || []).find((item) => item.id === pricing.defaultChopperId) || null
  chopperRates(program, chopper, commodity, skipped, cphtParts)
  truckingRates(program, skipped, cphtParts)
  if (pricing.privatePacker) packerRates(state.packers, commodity, skipped, cphtParts)
  const cpht = cphtParts.reduce((sum, part) => sum + part.perTon, 0)

  return { commodity, pgcil, cpht, total: pgcil + cpht, pgcilParts, cphtParts, skipped }
}

/**
 * The extra RFV table column for one evaluated row: Median $/ton + PGCIL + CPHT, per ton.
 * `value` is null (a dash) when the row is not a ton-priced CASS commodity, has no median, or
 * its commodity has no PGCIL or CPHT rate saved yet.
 */
function loadedPriceForRow(row, cass) {
  const empty = { value: null, median: null, pgcil: null, cpht: null, skipped: [] }
  if (!row || row.priceUnit !== 'ton' || !row.cassCommodity) return empty
  const median = row.priced && Number.isFinite(Number(row.medianPrice)) ? Number(row.medianPrice) : null
  const rates = perTonRatesFor(row.cassCommodity, cass)
  if (median == null || !rates || !(rates.total > 0)) return { ...empty, skipped: rates ? rates.skipped : [] }
  return {
    value: median + rates.total,
    median,
    pgcil: rates.pgcil,
    cpht: rates.cpht,
    pgcilParts: rates.pgcilParts,
    cphtParts: rates.cphtParts,
    skipped: rates.skipped,
  }
}

module.exports = { perTonRatesFor, loadedPriceForRow }
