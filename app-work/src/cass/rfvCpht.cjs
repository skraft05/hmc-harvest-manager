/**
 * Median $/ton plus the commodity's PGCIL and CPHT per ton, for the RFV pricing table.
 * A ballpark estimate: Median $/ton is the baseline, and this column adds what the company
 * expects PGCIL and CPHT to cost per ton on top of it.
 *
 * Reads the saved PGCIL program, pricing rules and CPHT companies, or the loads in the latest
 * archived season. It never changes them and adds nothing to any pay figure; it only restates
 * existing rates and results as dollars per ton.
 *
 * Source per row (stored on the CASS state as `rfvSource[rowId]`):
 *   auto     saved rates until a full season is archived for the commodity, then that season
 *   saved    the saved PGCIL program and CPHT rates
 *   archive  PGCIL and CPHT cost per pay ton from the latest archived season's loads
 *   custom   one combined all-in $/ton figure typed on the row (labeled "Est. all-in")
 *
 * A full archived season for a commodity is a Season Archive (kind "season", made by Archive and
 * start new season, so not an auto-backup) that includes CASS and holds at least one load of that
 * commodity with pay tons and a PGCIL or CPHT cost.
 *
 *   PGCIL per ton = packing + cover + inoculant + labour. These are the per-ton rates the PGCIL
 *                   Mathematics screen computes and CASS charges per pay ton on silage loads.
 *   CPHT per ton  = the chopper company's chopping, swathing (alfalfa), merging (alfalfa) and
 *                   support rates, trucking and fuel rates, other charges, and private packer
 *                   rates. Per-acre, per-loaded-mile and flat-per-load charges are converted with
 *                   perTon.cjs (tons per acre, miles per load, tons per load), so the saved-rates
 *                   figure is comparable to the archived-season actuals.
 *
 * Still skipped, and listed: hourly packer pay, whole-harvest other charges and owned-equipment (depreciation per hour) costs,
 * which need campaign hours and tons, and any charge whose conversion input is missing.
 */
'use strict'

const M = require('./cassMath.cjs')
const PerTon = require('./perTon.cjs')
const PaidHauling = require('./paidHauling.cjs')

const F = M.F
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)

/** Add one charge to the per-ton parts, converting per-acre, per-mile and flat-load rates; a missing input skips it with the reason. */
function addCharge(label, kind, rate, inputs, skipped, parts) {
  if (!(num(rate) > 0)) return 0
  if (kind === 'ton') {
    parts.push({ label, perTon: num(rate), via: 'priced per ton' })
    return num(rate)
  }
  const out = PerTon.toPerTon(kind, rate, inputs)
  if (out.perTon == null) {
    skipped.push(`${label} (per ${kind === 'acre' ? 'acre' : kind === 'mile' ? 'loaded mile' : 'load'}: ${out.reason})`)
    return 0
  }
  parts.push({ label, perTon: out.perTon, via: out.formula })
  return out.perTon
}

/** A trucker's or chopper's rate per ton at their moisture, as money per grower pay ton. */
function workRate(rate, workTons) {
  return num(rate) * workTons
}

function perTonService(label, service, inputs, skipped, parts, workTons) {
  const row = service || {}
  if (row.costMode === 'owned') {
    if (!(num(row.purchasePrice) > 0)) return
    skipped.push(`${label} (owned equipment cost, per hour)`)
    return
  }
  const basis = row.basis || 'adjusted_ton'
  addCharge(label, basis === 'acre' ? 'acre' : 'ton', basis === 'adjusted_ton' ? workRate(row.rate, workTons) : row.rate, inputs, skipped, parts)
}

function chopperRates(program, chopper, commodity, inputs, skipped, parts, workTons) {
  const card = M.rateCardFor(program, chopper, commodity)
  const inhouse = chopper?.operatorType === 'inhouse'
  const who = chopper?.name ? `${chopper.name} ` : ''
  perTonService(`${who}chopping`, card.chopping, inputs, skipped, parts, workTons)
  if (commodity === 'alfalfa_silage') {
    perTonService(`${who}swathing`, card.swathing, inputs, skipped, parts, workTons)
    perTonService(`${who}merging`, card.merging, inputs, skipped, parts, workTons)
  }
  const support = card.own ? card.support : inhouse ? program.supportVehiclesInhouse : null
  if (inhouse && support) {
    perTonService(`${who}support vehicles`, support, inputs, skipped, parts, workTons)
  } else {
    const flat = card.own ? card.support?.rate : program.supportVehicles?.rate
    addCharge(`${who}support vehicles`, 'load', flat, inputs, skipped, parts)
  }
}

function truckingRates(program, inputs, skipped, parts, workTons) {
  const trucking = program.trucking || {}
  let truckingPerTon = 0
  if (trucking.mode === 'flat_load') {
    truckingPerTon += addCharge('Trucking', 'load', trucking.flatPerLoad, inputs, skipped, parts)
  } else {
    const perTon = trucking.mode === 'straight_ton_miles' ? trucking.straightTonRate : workRate(trucking.adjustedTonRate, workTons)
    truckingPerTon += addCharge('Trucking', 'ton', perTon, inputs, skipped, parts)
    truckingPerTon += addCharge('Trucking miles', 'mile', trucking.perMile, inputs, skipped, parts)
  }
  const fuel = program.fuelSurcharge || {}
  const rate = num(fuel.rate)
  if (rate > 0) {
    if (fuel.basis === 'adjusted_ton' || fuel.basis === 'straight_ton') addCharge('Fuel surcharge', 'ton', fuel.basis === 'adjusted_ton' ? workRate(rate, workTons) : rate, inputs, skipped, parts)
    else if (fuel.basis === 'mile') addCharge('Fuel surcharge', 'mile', rate, inputs, skipped, parts)
    else if (fuel.basis === 'flat') addCharge('Fuel surcharge', 'load', rate, inputs, skipped, parts)
    else if (fuel.basis === 'percent_trucking' && truckingPerTon > 0) {
      parts.push({ label: 'Fuel surcharge', perTon: (truckingPerTon * rate) / 100, via: `${rate}% of trucking` })
    }
  }
  for (const extra of program.extras || []) {
    const name = extra.name || 'Other charge'
    const method = extra.method
    if (F.extraCampaignCost(extra) != null) {
      if (F.extraCampaignCost(extra) > 0) skipped.push(`${name} (one cost for the whole harvest)`)
      continue
    }
    if (method === 'adjusted_ton' || method === 'straight_ton') addCharge(name, 'ton', extra.rate, inputs, skipped, parts)
    else if (method === 'adjusted_ton_miles' || method === 'straight_ton_miles') {
      addCharge(name, 'ton', extra.rate, inputs, skipped, parts)
      addCharge(`${name} miles`, 'mile', extra.perMile, inputs, skipped, parts)
    } else if (method === 'acre') addCharge(name, 'acre', extra.rate, inputs, skipped, parts)
    else if (method === 'flat_load') addCharge(name, 'load', extra.rate, inputs, skipped, parts)
    else if (method === 'mile') addCharge(name, 'mile', extra.rate, inputs, skipped, parts)
    else if (method === 'percent_trucking' && num(extra.rate) > 0 && truckingPerTon > 0) {
      parts.push({ label: name, perTon: (truckingPerTon * num(extra.rate)) / 100, via: `${num(extra.rate)}% of trucking` })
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
      parts.push({ label, perTon: num(service.rate), via: 'priced per ton' })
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
  const inputs = PerTon.resolveInputs(commodity, state)
  const workTons = F.haulTonsPerPayTon(commodity, pricing.payTargetDmPct)
  chopperRates(program, chopper, commodity, inputs, skipped, cphtParts, workTons)
  truckingRates(program, inputs, skipped, cphtParts, workTons)
  if (pricing.privatePacker) packerRates(state.packers, commodity, skipped, cphtParts)
  const cpht = cphtParts.reduce((sum, part) => sum + part.perTon, 0)

  return { commodity, pgcil, cpht, total: pgcil + cpht, pgcilParts, cphtParts, skipped, inputs }
}

const PGCIL_KEYS = ['packing', 'cover', 'inoculant', 'labour']
const CPHT_KEYS = ['chopping', 'swathing', 'merging', 'supportVehicles', 'trucking', 'fuelSurcharge', 'other']
const SOURCE_LABELS = { saved: 'Saved rates', archive: 'Last archived season', custom: 'Est. all-in' }
const MODES = ['auto', 'saved', 'archive', 'custom']

function usd(value) {
  return `$${Number(value).toFixed(2)}`
}

function labelOf(commodity) {
  return M.commodityLabel(commodity)
}

/** True when the archive is a season archive that includes CASS. Auto-backups are safety copies, not seasons. */
function isSeasonArchive(manifest) {
  return Boolean(manifest) && manifest.kind === 'season' && Array.isArray(manifest.modules) && manifest.modules.includes('cass')
}

/**
 * PGCIL and CPHT cost per pay ton from one archived season's loads for one commodity,
 * figured with the program, pricing, contracts and companies stored in that same archive.
 * Returns null when the archive is not a season archive or has no costed pay tons.
 */
function actualPerTonFromArchive(commodity, archive) {
  const manifest = archive && archive.manifest
  const cass = archive && archive.data && archive.data.cass
  if (!isSeasonArchive(manifest) || !cass || !M.isCass(commodity)) return null
  const harvest = PaidHauling.withPaidHauling((cass.harvests || {})[commodity], cass.quickbooksOnline, commodity)
  if (!harvest || !Array.isArray(harvest.loads) || !harvest.loads.length) return null
  const hmc = (archive.data && archive.data.hmc) || {}
  const program = F.normalizeProgram((cass.programs || {})[commodity] || F.defaultSilageProgram())
  const out = M.presentHarvest({
    commodity,
    harvest,
    program,
    pricing: M.normalizePricing(commodity, (cass.pricing || {})[commodity]),
    contracts: cass.contracts || [],
    growers: hmc.growers || [],
    fields: cass.fields || [],
    truckUnits: hmc.truckUnits || [],
    truckingCompanies: hmc.truckingCompanies || [],
    choppers: cass.choppers || [],
    pileScales: cass.pileScales || [],
    homeLocation: cass.homeLocation,
  })
  const counted = out.lines.filter((line) => num(line.payTons) > 0 && !line.chopperHold)
  const payTons = counted.reduce((sum, line) => sum + num(line.payTons), 0)
  if (!(payTons > 0)) return null
  const total = (keys) => counted.reduce((sum, line) => sum + keys.reduce((inner, key) => inner + num(line.pgcil && line.pgcil[key]), 0), 0)
  const pgcil = total(PGCIL_KEYS) / payTons
  const cpht = total(CPHT_KEYS) / payTons
  if (!(pgcil + cpht > 0)) return null
  return {
    commodity,
    archiveId: manifest.id || '',
    archiveLabel: manifest.label || 'Season archive',
    archivedAt: manifest.createdAt || '',
    loads: counted.length,
    payTons,
    pgcil,
    cpht,
    total: pgcil + cpht,
  }
}

/**
 * The latest full archived season for each CASS commodity.
 * @param {{manifest: object, data: object}[]} archives  readable archives, any order
 * @returns {Object<string, object>} commodity id -> actual per-ton figures
 */
function latestArchivedActuals(archives) {
  const ordered = (archives || [])
    .filter((item) => item && isSeasonArchive(item.manifest))
    .slice()
    .sort((a, b) => String(b.manifest.createdAt || '').localeCompare(String(a.manifest.createdAt || '')))
  const found = {}
  for (const commodity of M.CASS_IDS) {
    for (const archive of ordered) {
      const actual = actualPerTonFromArchive(commodity, archive)
      if (actual) {
        found[commodity] = actual
        break
      }
    }
  }
  return found
}

function savedFigures(commodity, cass) {
  const rates = perTonRatesFor(commodity, cass)
  if (!rates) return { rates: null, reason: `${labelOf(commodity)} has no PGCIL program or CPHT rates to read.`, caption: 'No saved rates' }
  if (rates.total > 0) return { rates }
  const hasProgram = Boolean(cass && cass.programs && cass.programs[commodity])
  return hasProgram
    ? {
        rates,
        reason: `The ${labelOf(commodity)} PGCIL program is saved but its PGCIL and CPHT rates are all $0.00 per ton. Enter rates on PGCIL Mathematics and on the chopper, packer and trucking companies under CPHT.`,
        caption: 'Saved rates are all $0.00',
      }
    : {
        rates,
        reason: `No ${labelOf(commodity)} PGCIL program saved and no CPHT rates saved. Enter them on PGCIL Mathematics and on the chopper, packer and trucking companies under CPHT.`,
        caption: `No ${labelOf(commodity)} PGCIL program or CPHT rates saved`,
      }
}

function sourceChoice(row, cass) {
  const saved = cass && cass.rfvSource && cass.rfvSource[row.id]
  const mode = saved && MODES.includes(saved.mode) ? saved.mode : 'auto'
  const custom = saved && Number.isFinite(Number(saved.customPerTon)) && saved.customPerTon !== '' && saved.customPerTon !== null ? Math.max(0, Number(saved.customPerTon)) : null
  return { mode, custom }
}

function dash(reason, caption, extra) {
  return { value: null, median: null, pgcil: null, cpht: null, source: '', sourceLabel: '', reason, caption, skipped: [], ...extra }
}

/**
 * The extra RFV table column for one evaluated row: Median $/ton + PGCIL + CPHT, per ton.
 * `value` is null (a dash) when the row is not a ton-priced CASS commodity, has no median,
 * or the chosen source has no data; `reason` then says why.
 * @param {object} row     evaluated RFV row
 * @param {object} cass    saved CASS state (programs, pricing, choppers, packers, rfvSource)
 * @param {object} [actuals]  latestArchivedActuals() result
 */
function loadedPriceForRow(row, cass, actuals) {
  const choice = sourceChoice(row || {}, cass)
  const base = { mode: choice.mode, custom: choice.custom }
  if (!row) return dash('No row.', 'No row', base)
  if (row.priceUnit !== 'ton') return dash('Priced per bushel. PGCIL and CPHT are per ton, so Dry Corn has no figure here.', 'Priced per bushel', base)
  if (!row.cassCommodity) return dash('This custom row is not linked to a CASS commodity, so it has no PGCIL program or CPHT rates. Choose Est. all-in to type one.', 'Not linked to a CASS commodity', base)
  const median = row.priced && Number.isFinite(Number(row.medianPrice)) ? Number(row.medianPrice) : null
  if (median == null) return dash('No Median price yet. Enter or fetch a CME corn price.', 'No Median price yet', base)
  const commodity = row.cassCommodity
  const label = labelOf(commodity)
  const archived = actuals && actuals[commodity] ? actuals[commodity] : null
  const saved = savedFigures(commodity, cass)
  const skipped = saved.rates ? saved.rates.skipped : []

  const fromSaved = () => ({
    source: 'saved',
    sourceLabel: SOURCE_LABELS.saved,
    detail: 'Saved PGCIL program, pricing rules and CPHT companies',
    pgcil: saved.rates.pgcil,
    cpht: saved.rates.cpht,
    pgcilParts: saved.rates.pgcilParts,
    cphtParts: saved.rates.cphtParts,
    skipped,
  })
  const fromArchive = () => ({
    source: 'archive',
    sourceLabel: SOURCE_LABELS.archive,
    detail: `${archived.archiveLabel}: ${archived.loads} ${label} loads, ${archived.payTons.toFixed(1)} pay tons`,
    pgcil: archived.pgcil,
    cpht: archived.cpht,
    skipped: [],
  })

  let picked = null
  let reason = ''
  let caption = ''
  if (choice.mode === 'custom') {
    if (choice.custom == null) {
      reason = `No est. all-in $/ton entered for ${row.name}.`
      caption = 'No est. all-in $/ton entered'
    }
    else picked = { source: 'custom', sourceLabel: SOURCE_LABELS.custom, detail: 'Combined PGCIL + CPHT $/ton typed on this row', pgcil: null, cpht: null, customTotal: choice.custom, skipped: [] }
  } else if (choice.mode === 'archive') {
    if (archived) picked = fromArchive()
    else {
      reason = `No archived season has ${label} loads with pay tons and PGCIL or CPHT cost. Archive a season, or choose Saved rates or Est. all-in.`
      caption = `No archived season with ${label} loads`
    }
  } else if (choice.mode === 'saved') {
    if (saved.rates && saved.rates.total > 0) picked = fromSaved()
    else {
      reason = saved.reason
      caption = saved.caption
    }
  } else if (archived) {
    picked = fromArchive()
  } else if (saved.rates && saved.rates.total > 0) {
    picked = fromSaved()
  } else {
    reason = `${saved.reason} No archived season has ${label} loads either.`
    caption = saved.caption
  }
  if (!picked) return dash(reason, caption, base)

  const addOn = picked.customTotal != null ? picked.customTotal : picked.pgcil + picked.cpht
  if (!(addOn > 0) && picked.source !== 'custom') return dash(`${label} PGCIL and CPHT come to $0.00 per ton from ${picked.sourceLabel.toLowerCase()}.`, 'PGCIL and CPHT are $0.00', base)
  return {
    ...base,
    ...picked,
    value: median + addOn,
    median,
    reason: '',
    caption: '',
    hover: loadedHover(picked, median, addOn),
  }
}

function loadedHover(picked, median, addOn) {
  const lines = [`Source: ${picked.sourceLabel}. ${picked.detail}.`]
  if (picked.source === 'custom') lines.push(`Median ${usd(median)} + est. all-in PGCIL and CPHT ${usd(addOn)} per ton.`)
  else lines.push(`Median ${usd(median)} + PGCIL ${usd(picked.pgcil)} + CPHT ${usd(picked.cpht)} per ton.`)
  for (const part of picked.pgcilParts || []) if (part.perTon > 0) lines.push(`PGCIL ${part.label}: ${usd(part.perTon)}`)
  for (const part of picked.cphtParts || []) lines.push(`CPHT ${part.label}: ${usd(part.perTon)}${part.via && part.via !== 'priced per ton' ? ` = ${part.via}` : ''}`)
  if (picked.skipped && picked.skipped.length) lines.push(`Not in the per-ton figure: ${picked.skipped.join('; ')}.`)
  lines.push('Ballpark only: Median $/ton is the baseline for grower contract prices.')
  return lines.join('\n')
}

module.exports = {
  perTonRatesFor,
  loadedPriceForRow,
  latestArchivedActuals,
  actualPerTonFromArchive,
  isSeasonArchive,
  SOURCE_LABELS,
  MODES,
}
