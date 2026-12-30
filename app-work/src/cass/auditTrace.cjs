/**
 * Step-by-step math for one load, built from the numbers the app itself
 * figured. CASS loads run through cassMath.presentHarvest with its trace hook;
 * HMC loads run through the main window's calculateLoad. Each step keeps the
 * app's result and a recomputation from the numbers shown, so a step that does
 * not add up is marked instead of hidden.
 */

'use strict'

const M = require('./cassMath.cjs')
const R = require('./hmcRules.cjs')
const Checkoff = require('./cornCheckoffStates.cjs')
const Rules = require('./assessmentRules.cjs')

const { num, money } = M

function fixed(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function usd(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  const n = Number(value)
  return `${n < 0 ? '−' : ''}$${fixed(Math.abs(n), digits)}`
}

function pct(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return `${fixed(value, digits)}%`
}

function yesNo(value) {
  return value ? 'Yes' : 'No'
}

function text(value) {
  const out = String(value ?? '').trim()
  return out || '—'
}

const SOURCE_LABEL = {
  contract_cutting: 'contract price for this cutting',
  pricing_cutting: 'Pricing Rules price for this cutting',
  contract: 'contract $ / pay ton',
  pricing: 'Pricing Rules default $ / pay ton',
  paid: 'price this load was already paid at',
}

const MILE_SOURCE = {
  manual: 'typed on the field',
  route: 'road miles from the field map',
  destination: 'road miles to the delivery location',
  unmapped: 'no field matched',
  unset: 'field has no miles yet',
}

const BASIS_LABEL = {
  adjusted_ton: 'per pay (adjusted) ton',
  straight_ton: 'per wet (straight) ton',
  acre: 'per acre',
  flat_load: 'per load',
  mile: 'per mile',
  percent_trucking: '% of trucking',
  adjusted_ton_miles: 'per pay ton + per mile',
  straight_ton_miles: 'per wet ton + per mile',
  none: 'none',
  flat: 'flat per load',
  campaign_total: 'for the whole harvest',
  campaign_hours: 'per hour',
}

/** Collects numbered steps. `expected` is recomputed from the plugged-in numbers. */
function stepList() {
  const steps = []
  function add(row) {
    const tolerance = row.tolerance ?? 0.0051
    const hasCheck = row.expected != null && row.result != null && Number.isFinite(Number(row.expected)) && Number.isFinite(Number(row.result))
    const ok = hasCheck ? Math.abs(Number(row.expected) - Number(row.result)) <= tolerance : true
    steps.push({
      n: steps.length + 1,
      id: row.id,
      group: row.group || '',
      title: row.title,
      formula: row.formula || '',
      plugged: row.plugged || '',
      result: row.result ?? null,
      shown: row.shown ?? (row.result == null ? '—' : String(row.result)),
      expected: hasCheck ? Number(row.expected) : null,
      checked: hasCheck,
      ok,
      tolerance,
      note: row.note || '',
    })
    return steps[steps.length - 1]
  }
  return { steps, add }
}

/* ---------------------------------- CASS ---------------------------------- */

function blankRecords() {
  return { grower: [], pgcil: [], acreSpread: [], campaignSpread: [], ownedSpread: [], chopperPart: [] }
}

/** One presentHarvest run with every load's recorded steps. */
function collectCass(ctx) {
  const records = new Map()
  const present = M.presentHarvest({
    ...ctx,
    trace(ticket, key, data) {
      if (!records.has(ticket)) records.set(ticket, blankRecords())
      const bucket = records.get(ticket)
      if (bucket[key]) bucket[key].push(data)
    },
  })
  return { present, records }
}

function growerNameFor(ctx, line) {
  const grower = (ctx.growers || []).find((item) => item.id === line.growerId)
  return grower ? grower.name : ''
}

function nameById(list, id) {
  const hit = (list || []).find((item) => item && item.id === id)
  return hit ? hit.name || hit.label || id : ''
}

function serviceText(service) {
  if (!service) return '—'
  if (service.costMode === 'owned') return 'Owned equipment, spread over the campaign'
  return `${usd(service.rate)} ${BASIS_LABEL[service.basis] || BASIS_LABEL.adjusted_ton}`
}

function truckingText(trucking) {
  const t = trucking || {}
  if (t.mode === 'adjusted_ton_miles') return `${usd(t.adjustedTonRate)} / pay ton + ${usd(t.perMile)} / mile`
  if (t.mode === 'straight_ton_miles') return `${usd(t.straightTonRate)} / wet ton + ${usd(t.perMile)} / mile`
  return `${usd(t.flatPerLoad)} per load`
}

function moistureSourceText(line) {
  const label = line.moistureSourceLabel || (line.moistureNeeded ? 'Moisture needed' : 'Lab import')
  return line.moistureOverridden ? `${label} (chosen on the load)` : label
}

function altText(alt) {
  return alt ? `${pct(alt.moisturePct)} (${alt.label})` : '—'
}

function inhouseTestText(present, line) {
  const reading = (present.moisture?.readings || []).find((item) => item.id === line.moistureReadingId)
  if (!reading) return '—'
  return [`${pct(reading.moisturePct)} at ${reading.testedAt}`, reading.testedBy ? `by ${reading.testedBy}` : '', reading.note].filter(Boolean).join(' · ')
}

function dryCornInputs(ctx, present, line, raw) {
  const dc = present.pricing.dryCorn
  const contract = (ctx.contracts || []).find((item) => item.id === line.contractId) || null
  return [
    {
      title: 'Scale ticket',
      rows: [
        ['Ticket #', text(line.ticketNumber)],
        ['Scale customer name', text(line.customer)],
        ['Arrived', text(line.arrivedWall || M.F.localWhen(line.arrivedAt))],
        ['Truck #', text(line.truckNumber)],
        ['Gross (lb)', line.grossLb == null ? '—' : fixed(line.grossLb, 0)],
        ['Tare (lb)', line.tareLb == null ? '—' : fixed(line.tareLb, 0)],
        ['Net (lb)', line.netLb == null ? '—' : fixed(line.netLb, 0)],
        ['Wet tons on the load', fixed(line.wetTons, 3)],
        ['Entered by hand', yesNo(raw?.handEntered)],
      ],
    },
    { title: 'Moisture', rows: [['Moisture % (typed on the load)', line.moisturePct == null ? 'Not entered' : pct(line.moisturePct)]] },
    {
      title: 'Grower and contract',
      rows: [
        ['Grower', text(growerNameFor(ctx, line))],
        ['Contract', contract ? `${text(growerNameFor(ctx, line))} · ${M.commodityLabel(contract.commodity)}${contract.harvestYear ? ` ${contract.harvestYear}` : ''}` : 'No contract'],
        ['Contract $ / bu', contract && contract.pricePerBu > 0 ? usd(contract.pricePerBu, 4) : 'None (Pricing Rules default is used)'],
        ['Held from the grower check', yesNo(line.holdGrower)],
      ],
    },
    {
      title: 'Pricing Rules (Dry Corn)',
      rows: [
        ['Base moisture %', pct(dc.baseMoisturePct)],
        ['Shrink % per point', pct(dc.shrinkPctPerPoint)],
        ['Credit corn drier than base', yesNo(dc.creditBelowBase)],
        ['Default grower $ / bu', usd(dc.defaultPricePerBu, 4)],
        [Checkoff.getActiveConfig().assessmentName, dc.assessment.enabled ? (dc.assessment.rateType === 'percent_of_value' ? Checkoff.formatPct(dc.assessment.ratePct) : `${usd(dc.assessment.perBu, 4)} / bu`) : 'Off'],
        ...dc.bands.map((band) => [`Moisture range ${M.DC.bandText(band)}`, M.DC.perBuLabel(band.perBu)]),
      ],
    },
  ]
}

function cassInputs(ctx, present, line, raw, rec) {
  if (M.isDryCorn(ctx.commodity)) return dryCornInputs(ctx, present, line, raw)
  const pricing = present.pricing
  const contract = (ctx.contracts || []).find((item) => item.id === line.contractId) || null
  const grower = rec.grower[0] || {}
  const pg = rec.pgcil[0] || {}
  const field = (ctx.fields || []).find((item) => item.id === line.fieldId) || null
  const chopper = (ctx.choppers || []).find((item) => item.id === line.chopperId) || null
  const rates = line.pgcil.rates || {}
  const extras = (pg.extras || []).filter((row) => row.name || row.rate || row.perMile)
  const sections = [
    {
      title: 'Scale ticket',
      rows: [
        ['Ticket #', text(line.ticketNumber)],
        ['Scale customer name', text(line.customer)],
        ['Arrived', text(line.arrivedWall || M.F.localWhen(line.arrivedAt))],
        ['Truck #', text(line.truckNumber)],
        ['Hauler on the scale file', text(line.haulerName)],
        ['Driver', text(raw?.driverName)],
        ['Gross (lb)', line.grossLb == null ? '—' : fixed(line.grossLb, 0)],
        ['Tare (lb)', line.tareLb == null ? '—' : fixed(line.tareLb, 0)],
        ['Net (lb)', line.netLb == null ? '—' : fixed(line.netLb, 0)],
        ['Wet tons on the load', fixed(line.wetTons, 3)],
        ['Entered by hand', yesNo(raw?.handEntered)],
      ],
    },
    {
      title: 'Moisture',
      rows: [
        ['Moisture source', moistureSourceText(line)],
        ['Moisture field', text(line.moistureFieldLabel)],
        ['Sample ID', text(line.sampleId)],
        ['Lab #', text(line.labNumber)],
        ['In-house test', inhouseTestText(present, line)],
        ['Moisture %', line.moisturePct == null ? 'Moisture needed' : pct(line.moisturePct)],
        ['Dry matter %', line.dryMatterPct == null ? '—' : pct(line.dryMatterPct)],
        ['Minutes between load and sample', line.gapMinutes == null ? '—' : fixed(line.gapMinutes, 0)],
        ['Lab import value', altText(line.moistureAlternatives?.lab)],
        ['In-house value', altText(line.moistureAlternatives?.truck || line.moistureAlternatives?.range)],
      ],
    },
    {
      title: 'Grower, contract, and field',
      rows: [
        ['Grower', text(growerNameFor(ctx, line))],
        ['Contract', contract ? `${text(growerNameFor(ctx, line))} · ${M.commodityLabel(contract.commodity)}${contract.harvestYear ? ` ${contract.harvestYear}` : ''}${line.contractPinned ? ' (picked on the load)' : line.contractField ? ` (matched by field ${line.contractField})` : ' (matched by scale name)'}` : 'No contract'],
        ['Contract $ / pay ton', contract ? usd(contract.pricePerPayTon) : '—'],
        ['Information premium add-on', contract?.infoPremiumAddon ? `Yes (+${usd(pricing.infoPremiumPerPayTon)} / pay ton on corn silage)` : 'No'],
        ...(ctx.commodity === 'alfalfa_silage' ? [['Cutting', text(grower.cutting || line.cutting)]] : []),
        ['Field', text(line.fieldName)],
        ['Field acres', field ? fixed(field.acres, 2) : '—'],
        ['Miles', line.miles == null ? '—' : `${fixed(line.miles, 2)} (${MILE_SOURCE[line.mileSource] || line.mileSource || ''})`],
        ['Delivery location', text(line.destinationName)],
        ['Held from the grower check', yesNo(line.holdGrower)],
      ],
    },
    {
      title: 'CPHT (chopper and hauler)',
      rows: [
        ['Chopper', line.chopperParts ? line.chopperParts.map((part) => `${nameById(ctx.choppers, part.chopperId)} ${fixed(part.chopperShare.percent, 2)}%`).join(', ') : chopper ? `${chopper.name || chopper.id}${chopper.operatorType === 'inhouse' ? ' (in-house)' : ' (custom)'}${line.ownRates ? ' · company rates' : ' · PGCIL program rates'}` : 'None'],
        ['Trucking company', text(nameById(ctx.truckingCompanies, line.truckingCompanyId))],
      ],
    },
    {
      title: 'Pricing Rules',
      rows: [
        ['Pay target dry matter %', pct(pricing.payTargetDmPct, 0)],
        ['Harvest stop over moisture %', pct(pricing.maxMoisturePct, 0)],
        ['Default grower $ / pay ton', usd(pricing.growerPerPayTon)],
        ['Included miles', fixed(pricing.includedMiles, 0)],
        ['Extra-mile deduct ($ / wet ton / mile)', usd(pricing.extraMileDeductPerTon, 3)],
        ['Field distance from home (miles)', line.homeMiles == null ? 'Not set' : `${fixed(line.homeMiles, 2)} (${line.homeMilesSource})`],
      ],
    },
    {
      title: 'PGCIL program used on this load',
      rows: [
        ['Packing $ / pay ton', usd(rates.packingPerTon, 4)],
        ['Cover $ / pay ton', usd(rates.coveringPerTon, 4)],
        ['Inoculant $ / pay ton', usd(rates.inoculantPerTon, 4)],
        ['Labour $ / pay ton', usd(rates.labourPerTon, 4)],
        ['Chopping', line.chopperParts ? 'Split by percentage, each chopper at their own rate' : pg.ownedChop ? 'Owned equipment, spread over the campaign' : serviceText(pg.chopping)],
        ...(ctx.commodity === 'alfalfa_silage' ? [['Swathing', serviceText(pg.swathing)], ['Merging', serviceText(pg.merging)]] : []),
        ['Support vehicles', `${usd(pg.supportVehicles?.rate)} per load${pg.supportRate ? ` + ${usd(pg.supportRate)} / pay ton in-house` : ''}${pg.customSupport ? ` + ${usd(pg.customSupport)} company rate` : ''}`],
        ['Trucking', truckingText(pg.trucking)],
        ['Fuel surcharge', pg.fuelSurcharge?.basis && pg.fuelSurcharge.basis !== 'none' ? `${pg.fuelSurcharge.basis === 'percent_trucking' ? pct(pg.fuelSurcharge.rate) : usd(pg.fuelSurcharge.rate)} ${BASIS_LABEL[pg.fuelSurcharge.basis] || ''}` : 'None'],
        ...extras.map((row) => [`Other: ${row.name || 'Other'}`, `${row.method === 'percent_trucking' ? pct(row.rate) : usd(row.rate)} ${BASIS_LABEL[row.method] || ''}${row.method === 'campaign_hours' ? ` × ${fixed(row.hours, 1)} hours` : row.perMile ? ` + ${usd(row.perMile)} / mile` : ''}`]),
      ],
    },
  ]
  return sections
}

/** The tons a load's trucker or chopper is paid on, and their name in a formula. */
function workTonsOf(line, metrics, key) {
  const chop = key === 'chopTons'
  if (metrics[key] === undefined) return { tons: num(metrics.adjustedTons), name: 'Pay tons' }
  const paid = chop ? line.chopOnGrowerTons : line.haulOnGrowerTons
  return { tons: num(metrics[key]), name: `${chop ? 'Chopping' : 'Hauling'} tons`, paid }
}

/** Haylage and small grains: the step from wet tons to the tons the trucker and the chopper are paid on. */
function workTonsSteps(add, line, metrics, commodity) {
  const dm = M.F.contractRule(commodity)?.haulTargetDmPct
  if (line.payTons == null || !dm) return
  for (const [key, who] of [['haulTons', 'trucker'], ['chopTons', 'chopper']]) {
    const { tons, name, paid } = workTonsOf(line, metrics, key)
    if (key === 'chopTons' && line.chopperParts) continue
    add({
      id: key,
      group: 'PGCIL and CPHT',
      title: name,
      formula: paid ? `${name} = Pay tons at 12% moisture` : `${name} = Wet tons × (Dry matter % ÷ ${dm}% DM, which is 30% moisture)`,
      plugged: paid ? fixed(line.payTons, 3) : `${fixed(line.wetTons, 3)} × (${fixed(line.dryMatterPct, 2)} ÷ ${fixed(dm, 2)})`,
      result: tons,
      shown: `${fixed(tons, 3)} tons`,
      expected: paid ? line.payTons : num(line.wetTons) * (num(line.dryMatterPct) / dm),
      tolerance: 0.0005,
      note: paid ? `The ${who} was already paid for this load on these tons, so they are kept.` : '',
    })
  }
}

function serviceStep(add, label, key, service, metrics, base, line, spreads) {
  const spread = spreads.find((row) => row.key === key)
  if (spread) {
    addSpreadStep(add, label, key, spread, line)
    return
  }
  const basis = service?.basis || 'adjusted_ton'
  const rate = num(service?.rate)
  if (!(rate > 0) && !(num(base) > 0)) return
  if (basis === 'straight_ton') {
    add({ id: key, group: 'PGCIL and CPHT', title: label, formula: `${label} = Wet tons × rate`, plugged: `${fixed(metrics.straightTons, 3)} × ${usd(rate)}`, result: line.pgcil[key], shown: usd(line.pgcil[key]), expected: money(metrics.straightTons * rate) })
  } else if (basis === 'acre') {
    add({ id: key, group: 'PGCIL and CPHT', title: label, formula: `${label} = Acre share × rate`, plugged: `${fixed(metrics.acres, 4)} ac × ${usd(rate)}`, result: line.pgcil[key], shown: usd(line.pgcil[key]), expected: money(metrics.acres * rate), note: 'No field acres were found for this load, so the acre charge uses its share of the matched field.' })
  } else {
    const work = workTonsOf(line, metrics, 'chopTons')
    add({ id: key, group: 'PGCIL and CPHT', title: label, formula: `${label} = ${work.name} × rate`, plugged: `${fixed(work.tons, 3)} × ${usd(rate)}`, result: line.pgcil[key], shown: usd(line.pgcil[key]), expected: money(work.tons * rate) })
  }
}

function addSpreadStep(add, label, key, spread, line, value) {
  const amount = value ?? spread.amount
  const share = spread.groupPayTons > 0 ? spread.target * (num(line.payTons) / spread.groupPayTons) : spread.groupLoads ? spread.target / spread.groupLoads : 0
  const cut = spread.share
  if (cut) {
    add({
      id: `${key}-chopper-acres`,
      group: 'PGCIL and CPHT',
      title: `${label}: this chopper's acres`,
      formula: "Acres = Field acres × (this chopper's delivered tons ÷ field delivered tons)",
      plugged: `${fixed(cut.fieldAcres, 2)} × (${fixed(cut.tons, 3)} ÷ ${fixed(cut.fieldTons, 3)})`,
      result: spread.acres,
      shown: `${fixed(spread.acres, 4)} ac`,
      expected: cut.fieldAcres * (cut.tons / cut.fieldTons),
      tolerance: 0.00011,
      note: 'More than one chopper cut this field. Their acres add up to the field.',
    })
  }
  add({
    id: `${key}-acres`,
    group: 'PGCIL and CPHT',
    title: cut ? `${label}: this chopper's total` : `${label}: field total`,
    formula: `${label} for the ${cut ? 'chopper' : 'field'} = Acres × $ / acre (rounded to the cent)`,
    plugged: `${fixed(spread.acres, cut ? 4 : 2)} ac × ${usd(spread.rate)}`,
    result: spread.target,
    shown: usd(spread.target),
    expected: money(spread.acres * spread.rate),
    ...(cut ? { tolerance: 0.0101, note: 'A cent can move between choppers so the field total comes out even.' } : {}),
  })
  add({
    id: `${key}-share`,
    group: 'PGCIL and CPHT',
    title: `${label}: this load's share`,
    formula: spread.last
      ? `Last load on the field = Field total − what the other ${spread.groupLoads - 1} load(s) already carry`
      : `Share = Field total × (this load's pay tons ÷ field pay tons)`,
    plugged: spread.last
      ? `${usd(spread.target)} − ${usd(spread.running)}`
      : `${usd(spread.target)} × (${fixed(num(line.payTons), 3)} ÷ ${fixed(spread.groupPayTons, 3)})`,
    result: amount,
    shown: usd(amount),
    expected: spread.last ? money(spread.target - spread.running) : money(share),
    note: spread.last ? 'The last load takes the remainder so the field adds up to the cent.' : '',
  })
}

/** An "Other" piece with one cost for the harvest: the cost, then this load's share of it. */
function campaignExtraSteps(add, id, spread, line) {
  const hourly = spread.method === 'campaign_hours'
  const share = spread.groupPayTons > 0 ? spread.target * (num(line.payTons) / spread.groupPayTons) : spread.target / spread.groupLoads
  add({
    id: `${id}-campaign-cost`,
    group: 'PGCIL and CPHT',
    title: `${spread.name}: harvest total`,
    formula: hourly ? `${spread.name} for the harvest = Hours × $ / hour` : `${spread.name} for the harvest = Actual cost entered`,
    plugged: hourly ? `${fixed(spread.hours, 2)} × ${usd(spread.rate)}` : usd(spread.rate),
    result: spread.target,
    shown: usd(spread.target),
    expected: money(hourly ? num(spread.hours) * num(spread.rate) : num(spread.rate)),
  })
  add({
    id: `${id}-campaign-share`,
    group: 'PGCIL and CPHT',
    title: `${spread.name}: this load's share`,
    formula: spread.last ? `Last load = Harvest total − what the other ${spread.groupLoads - 1} load(s) already carry` : "Share = Harvest total × (this load's pay tons ÷ harvest pay tons)",
    plugged: spread.last ? `${usd(spread.target)} − ${usd(spread.running)}` : `${usd(spread.target)} × (${fixed(num(line.payTons), 3)} ÷ ${fixed(spread.groupPayTons, 3)})`,
    result: spread.amount,
    shown: usd(spread.amount),
    expected: spread.last ? money(spread.target - spread.running) : money(share),
    note: spread.last ? 'The last load takes the remainder so the harvest adds up to the cent.' : '',
  })
}

function ownedSteps(add, label, rows, line) {
  for (const row of rows) {
    const c = row.config || {}
    const lifeHours = num(c.expectedLifeYears) * num(c.annualHoursOfUse)
    const perHour = lifeHours > 0 ? Math.max(0, num(c.purchasePrice) - num(c.salvageValue)) / lifeHours : 0
    add({
      id: `${row.field}-owned-cost`,
      group: 'PGCIL and CPHT',
      title: `${label}: owned equipment campaign cost`,
      formula: 'Campaign cost = (Purchase − Salvage) ÷ (Life years × Hours a year) × Units × Campaign hours',
      plugged: `(${usd(c.purchasePrice)} − ${usd(c.salvageValue)}) ÷ (${fixed(c.expectedLifeYears, 1)} × ${fixed(c.annualHoursOfUse, 0)}) × ${fixed(c.unitCount, 0)} × ${fixed(c.hours, 1)}`,
      result: row.cost,
      shown: usd(row.cost),
      expected: money(perHour * num(c.unitCount) * num(c.hours)),
    })
    const tons = num(row.payTons ?? line.payTons)
    const share = row.groupPayTons > 0 ? row.cost * (tons / row.groupPayTons) : row.cost / row.groupLoads
    add({
      id: `${row.field}-owned-share`,
      group: 'PGCIL and CPHT',
      title: `${label}: this load's share`,
      formula: row.last ? `Last load = Campaign cost − what the other ${row.groupLoads - 1} load(s) already carry` : "Share = Campaign cost × (this load's pay tons ÷ in-house pay tons)",
      plugged: row.last ? `${usd(row.cost)} − ${usd(row.running)}` : `${usd(row.cost)} × (${fixed(tons, 3)} ÷ ${fixed(row.groupPayTons, 3)})`,
      result: row.amount,
      shown: usd(row.amount),
      expected: row.last ? money(row.cost - row.running) : money(share),
    })
  }
}

const PART_LABEL = { chopping: 'Chopping', swathing: 'Swathing', merging: 'Merging', supportVehicles: 'Support vehicles' }
const PART_UNIT = { acre: 'ac', straight_ton: 'wet tons', adjusted_ton: 'pay tons', flat_load: 'loads' }

/** A load on a field split by percentage: each chopper's percent of the field at their rate, then this load's share of it. */
function chopperPartSteps(add, line, rec) {
  const group = 'PGCIL and CPHT'
  const amounts = {}
  const carry = (key, name, amount) => {
    if (!amounts[key]) amounts[key] = []
    amounts[key].push([name, amount])
  }
  rec.chopperPart.forEach((row, index) => {
    const label = `${PART_LABEL[row.key]}, ${row.name}`
    add({
      id: `${row.key}-part-${index}`,
      group,
      title: `${label}: ${fixed(row.percent, 2)}% of the field`,
      formula: `Field ${row.basis === 'adjusted_ton' ? row.tonsUnit : PART_UNIT[row.basis]} × percent × rate`,
      plugged: `${fixed(row.field, 3)} × ${fixed(row.percent, 4)} ÷ 100 × ${usd(row.rate)}`,
      result: row.target,
      shown: usd(row.target),
      expected: money((row.field * row.percent * row.rate) / 100),
      tolerance: 0.0101,
      note: 'A cent can move between choppers so the field total comes out even.',
    })
    const share = row.groupPayTons > 0 ? row.target * (row.payTons / row.groupPayTons) : row.target / row.groupLoads
    add({
      id: `${row.key}-part-share-${index}`,
      group,
      title: `${label}: this load's share`,
      formula: row.last ? 'Last load on the field = Field amount − what the other loads already carry' : "Share = Field amount × (this load's tons ÷ field tons)",
      plugged: row.last ? `${usd(row.target)} − ${usd(row.running)}` : `${usd(row.target)} × (${fixed(row.payTons, 3)} ÷ ${fixed(row.groupPayTons, 3)})`,
      result: row.amount,
      shown: usd(row.amount),
      expected: row.last ? money(row.target - row.running) : money(share),
    })
    carry(row.key, row.name, row.amount)
  })
  for (const row of rec.ownedSpread) {
    const key = row.field === 'chopping' ? 'chopping' : 'supportVehicles'
    ownedSteps(add, PART_LABEL[key], [row], line)
    carry(key, 'Owned equipment', row.amount)
  }
  for (const [key, rows] of Object.entries(amounts)) {
    add({ id: key, group, title: PART_LABEL[key], formula: `${PART_LABEL[key]} = ${rows.map(([name]) => name).join(' + ')}`, plugged: rows.map(([, amount]) => usd(amount)).join(' + '), result: line.pgcil[key], shown: usd(line.pgcil[key]), expected: money(rows.reduce((sum, [, amount]) => sum + amount, 0)) })
  }
}

/**
 * Dry corn walkthrough. The corn math comes from the same calculator the load
 * was paid with, so a step that does not match shows up as a failed check.
 */
function dryCornSteps(add, line, steps, pricing) {
  if (!line.matched) {
    add({ id: 'moisture', group: 'Moisture', title: 'Moisture', formula: 'A moisture is needed to figure corrected bushels', plugged: 'No moisture on this load', result: null, shown: 'Not figured', note: 'Type the moisture on the load (CASS, Dry Corn) and the load is figured.' })
    return
  }
  const calc = M.dryCornCalcForLine(line, pricing)
  if ((line.portions || []).length > 1) {
    add({ id: 'split', group: 'Contract', title: 'Split across contracts', formula: 'A load that crosses a contract amount is figured once per contract on its share of the tons, at that contract’s price', plugged: line.portions.map((part) => `${pct(part.share * 100, 2)} at ${usd(part.pricePerBu, 4)} / bu`).join(' + '), result: null, shown: `${line.portions.length} contracts`, note: 'The load line is the sum of the parts. The full step list is not repeated per part.' })
  }
  for (const step of calc.steps) add(step)
  const figures = line.dryCorn
  if (figures) {
    add({ id: 'lineMatches', group: 'Totals', title: 'Load line matches the calculator', formula: 'The net payout on the load = the walkthrough net payout', plugged: `${usd(figures.netPay)} vs ${usd(calc.netPay)}`, result: figures.netPay, shown: usd(figures.netPay), expected: calc.netPay, tolerance: 0.005 })
  }
  if (line.growerGross != null) {
    add({ id: 'growerAmount', group: 'Totals', title: 'Grower amount', formula: 'Grower amount = Net payout − Extra-mile deduct', plugged: `${usd(line.growerGross)} − ${usd(line.mileageDeduct)}`, result: line.growerAmount, shown: `${usd(line.growerAmount)}${line.holdGrower ? ' (held)' : ' on the grower check'}`, expected: money(line.growerGross - line.mileageDeduct) })
  }
}

function cassSteps(ctx, present, line, rec) {
  const { steps, add } = stepList()
  const pricing = present.pricing
  const commodity = ctx.commodity
  const grower = rec.grower[0] || {}
  const pg = rec.pgcil[0] || null
  const net = line.grossLb != null && line.tareLb != null && num(line.grossLb) > num(line.tareLb) ? num(line.grossLb) - num(line.tareLb) : null

  if (net != null) {
    add({ id: 'net', group: 'Scale weights', title: 'Net pounds', formula: 'Net (lb) = Gross − Tare', plugged: `${fixed(line.grossLb, 0)} − ${fixed(line.tareLb, 0)}`, result: line.netLb ?? net, shown: `${fixed(line.netLb ?? net, 0)} lb`, expected: net, tolerance: 1 })
  }
  if (line.netLb != null && num(line.netLb) > 0) {
    add({ id: 'wetTons', group: 'Scale weights', title: 'Wet tons', formula: 'Wet tons = Net (lb) ÷ 2,000', plugged: `${fixed(line.netLb, 0)} ÷ 2,000`, result: line.wetTons, shown: `${fixed(line.wetTons, 3)} tons`, expected: num(line.netLb) / 2000, tolerance: 0.0051 })
  }
  if (M.isDryCorn(commodity)) {
    dryCornSteps(add, line, steps, pricing)
    return steps
  }
  if (!line.matched) {
    add({ id: 'moistureNeeded', group: 'Moisture', title: 'Moisture needed', formula: 'A lab test or an in-house reading for this load\'s field is needed for pay tons', plugged: 'No moisture for this load', result: null, shown: 'Not figured', note: `${line.moistureNote ? `${line.moistureNote} ` : ''}Pay tons, grower pay, and per-ton PGCIL stay blank until a moisture is matched.` })
  } else {
    add({ id: 'dryMatter', group: 'Moisture', title: 'Dry matter', formula: 'Dry matter % = 100 − Moisture %', plugged: `100 − ${fixed(line.moisturePct, 2)}`, result: line.dryMatterPct, shown: pct(line.dryMatterPct), expected: 100 - num(line.moisturePct), tolerance: 0.051, note: `Moisture source: ${moistureSourceText(line)}${line.moistureFieldLabel ? ` · ${line.moistureFieldLabel}` : ''}.${line.moistureConflict ? ' Another source reads more than 2 points different; both are listed under Moisture.' : ''}` })
    add({
      id: 'moistureStop',
      group: 'Moisture',
      title: 'Harvest stop check',
      formula: 'Stop when Moisture % > Harvest stop %',
      plugged: `${pct(line.moisturePct)} ${line.overCap ? '>' : '≤'} ${pct(pricing.maxMoisturePct, 0)}`,
      result: null,
      shown: line.overCap ? 'Over the cap (harvest stop — the load is still paid)' : 'Accepted',
    })
    add({
      id: 'payTons',
      group: 'Grower pay',
      title: 'Pay tons',
      formula: `Pay tons = Wet tons × (Dry matter % ÷ ${pricing.payTargetDmPct === 88 ? 'hay at 88% DM' : 'pay target DM %'})`,
      plugged: `${fixed(line.wetTons, 3)} × (${fixed(line.dryMatterPct, 2)} ÷ ${fixed(pricing.payTargetDmPct, 2)})`,
      result: line.payTons,
      shown: `${fixed(line.payTons, 3)} pay tons`,
      expected: num(line.wetTons) * (num(line.dryMatterPct) / num(pricing.payTargetDmPct)),
      tolerance: 0.0005,
    })
  }

  const basePrice = grower.basePrice ?? line.growerPrice
  add({
    id: 'price',
    group: 'Grower pay',
    title: 'Grower price',
    formula: grower.infoPremium ? `Price = Base $ / pay ton + ${usd(grower.infoPremium)} information premium (Pricing Rules)` : `Price = ${SOURCE_LABEL[grower.priceSource] || 'grower $ / pay ton'}`,
    plugged: grower.infoPremium ? `${usd(basePrice)} + ${usd(grower.infoPremium)}` : usd(basePrice),
    result: line.growerPrice,
    shown: `${usd(line.growerPrice)} / pay ton`,
    expected: num(basePrice) + num(grower.infoPremium),
    note: grower.priceSource ? `Price comes from the ${SOURCE_LABEL[grower.priceSource]}.` : '',
  })
  if (line.payTons != null) {
    if (!(line.growerPrice > 0)) {
      add({ id: 'growerGross', group: 'Grower pay', title: 'Grower gross', formula: 'Grower gross = Pay tons × Price', plugged: `${fixed(line.payTons, 3)} × $0.00`, result: null, shown: 'Not figured — no price', note: line.contractProblem ? `${M.contractProblemText(line)}.` : 'Set a contract price or a Pricing Rules default.' })
    } else {
      add({ id: 'growerGross', group: 'Grower pay', title: 'Grower gross', formula: 'Grower gross = Pay tons × Price (rounded to the cent)', plugged: `${fixed(line.payTons, 3)} × ${usd(line.growerPrice)}`, result: line.growerGross, shown: usd(line.growerGross), expected: money(line.payTons * line.growerPrice) })
    }
    const extra = Math.max(0, num(line.miles) - num(pricing.includedMiles))
    if (num(pricing.extraMileDeductPerTon) > 0) {
      const homeKnown = line.homeMiles != null
      const underHome = homeKnown && num(line.homeMiles) <= num(pricing.includedMiles)
      add({
        id: 'mileageDeduct',
        group: 'Grower pay',
        title: 'Extra-mile deduct',
        formula: 'Deduct = 0 unless the field is more than the included miles from home; then max(0, Miles − Included miles) × $ / wet ton / mile × Wet tons',
        plugged: underHome
          ? `Field is ${fixed(line.homeMiles, 2)} miles from home, ${fixed(pricing.includedMiles, 0)} or under: no deduct`
          : `${homeKnown ? `Field is ${fixed(line.homeMiles, 2)} miles from home, over ${fixed(pricing.includedMiles, 0)}. ` : 'No distance from home on the field. '}max(0, ${fixed(line.miles, 2)} − ${fixed(pricing.includedMiles, 0)}) × ${usd(pricing.extraMileDeductPerTon, 3)} × ${fixed(line.wetTons, 3)}`,
        result: line.mileageDeduct,
        shown: usd(line.mileageDeduct),
        expected: underHome ? 0 : money(extra * num(pricing.extraMileDeductPerTon) * num(line.wetTons)),
        note: line.miles == null ? 'No miles on this load, so nothing is deducted.' : homeKnown ? '' : 'The field has no distance from home, so the deduct is figured on the delivery miles. Set the home location and the field distance.',
      })
    }
    if (line.growerGross != null) {
      const held = num(line.silageAssessment)
      if (held > 0) {
        const { rate, state, charge } = line.assessmentRule
        const name = Checkoff.getStateConfig(state).silage?.find((item) => item.commodity === charge)?.assessmentName || 'State silage assessment'
        add({ id: 'silageAssessment', group: 'Grower pay', title: name, formula: 'Assessment = Delivered (scale) tons × $ / ton', plugged: `${fixed(line.wetTons, 3)} × ${usd(rate, 3)}`, result: held, shown: usd(held), expected: money(num(line.wetTons) * rate) })
      }
      add({ id: 'growerAmount', group: 'Grower pay', title: 'Grower amount', formula: `Grower amount = Grower gross − Extra-mile deduct${held > 0 ? ' − State assessment' : ''}`, plugged: `${usd(line.growerGross)} − ${usd(line.mileageDeduct)}${held > 0 ? ` − ${usd(held)}` : ''}`, result: line.growerAmount, shown: `${usd(line.growerAmount)}${line.holdGrower ? ' (held)' : ' on the grower check'}`, expected: money(line.growerGross - line.mileageDeduct - held) })
    }
  }

  if (pg) {
    const rates = line.pgcil.rates || {}
    const m = pg.metrics
    const base = pg.costs || {}
    const spreads = rec.acreSpread
    const labour = rates.labour || {}
    if (num(rates.labourPerTon) > 0 && num(labour.periodTons) > 0 && num(labour.totalLabourCost) > 0) {
      add({ id: 'labourRate', group: 'PGCIL rates', title: 'Labour $ / ton', formula: 'Labour $ / ton = Crew cost for the period ÷ Period tons', plugged: `${usd(labour.totalLabourCost)} ÷ ${fixed(labour.periodTons, 1)}`, result: rates.labourPerTon, shown: usd(rates.labourPerTon, 4), expected: labour.totalLabourCost / labour.periodTons, tolerance: 0.00005 })
    }
    const plastic = rates.plastic || {}
    if (num(plastic.totalPerTon) > 0) {
      add({ id: 'coverRate', group: 'PGCIL rates', title: 'Cover $ / ton', formula: 'Cover $ / ton = Cover roll $ / ton + Oxygen barrier $ / ton', plugged: `${usd(plastic.coverPerTon, 4)} + ${usd(plastic.barrierPerTon, 4)}`, result: rates.coveringPerTon, shown: usd(rates.coveringPerTon, 4), expected: num(plastic.coverPerTon) + num(plastic.barrierPerTon), tolerance: 0.00005 })
    }
    const inoc = rates.inoculant || {}
    if (num(inoc.totalPerTon) > 0) {
      add({ id: 'inoculantRate', group: 'PGCIL rates', title: 'Inoculant $ / ton', formula: 'Inoculant $ / ton = Product $ / ton + Water $ / ton', plugged: `${usd(inoc.productPerTon, 4)} + ${usd(inoc.waterPerTon, 4)}`, result: rates.inoculantPerTon, shown: usd(rates.inoculantPerTon, 4), expected: num(inoc.productPerTon) + num(inoc.waterPerTon), tolerance: 0.00005 })
    }
    workTonsSteps(add, line, m, commodity)
    for (const [key, label, rate] of [
      ['packing', 'Packing', rates.packingPerTon],
      ['cover', 'Cover', rates.coveringPerTon],
      ['inoculant', 'Inoculant', rates.inoculantPerTon],
      ['labour', 'Labour', rates.labourPerTon],
    ]) {
      if (!(num(rate) > 0) && !(num(line.pgcil[key]) > 0)) continue
      add({ id: key, group: 'PGCIL and CPHT', title: label, formula: `${label} = Pay tons × ${label} $ / ton (rounded to the cent)`, plugged: `${fixed(m.adjustedTons, 3)} × ${usd(rate, 4)}`, result: line.pgcil[key], shown: usd(line.pgcil[key]), expected: money(m.adjustedTons * num(rate)) })
    }
    if (line.chopperHold) {
      add({ id: 'chopping', group: 'PGCIL and CPHT', title: 'Chopping', formula: 'Not figured until the choppers on this field have their shares', plugged: line.chopperHold.label, result: null, shown: 'Not payable yet', note: line.chopperHold.message })
    } else if (line.chopperParts) {
      chopperPartSteps(add, line, rec)
    } else if (pg.ownedChop) {
      ownedSteps(add, 'Chopping', rec.ownedSpread.filter((row) => row.field === 'chopping'), line)
    } else {
      serviceStep(add, 'Chopping', 'chopping', pg.chopping, m, base.chopping, line, spreads)
    }
    const whole = !line.chopperHold && !line.chopperParts
    if (whole && commodity === 'alfalfa_silage') {
      serviceStep(add, 'Swathing', 'swathing', pg.swathing, m, base.swathing, line, spreads)
      serviceStep(add, 'Merging', 'merging', pg.merging, m, base.merging, line, spreads)
    }
    const flat = money(pg.supportVehicles?.rate)
    const owned = rec.ownedSpread.filter((row) => row.field === 'supportVehiclesInhouse')
    if (whole && (flat > 0 || pg.supportInhouse || pg.customSupport || owned.length)) {
      const parts = []
      const values = []
      if (flat > 0) {
        parts.push('Flat $ per load')
        values.push(usd(flat))
      }
      if (pg.supportInhouse) {
        const work = workTonsOf(line, m, 'chopTons')
        parts.push(`${work.name} × in-house $ / ton`)
        values.push(`(${fixed(work.tons, 3)} × ${usd(pg.supportRate)})`)
      }
      if (pg.customSupport) {
        parts.push('Company support rate per load')
        values.push(usd(pg.customSupport))
      }
      ownedSteps(add, 'Support vehicles', owned, line)
      if (owned.length) {
        parts.push('Owned equipment share')
        values.push(usd(owned.reduce((sum, row) => sum + row.amount, 0)))
      }
      const expected = money(flat + num(pg.supportInhouse) + num(pg.customSupport) + owned.reduce((sum, row) => sum + row.amount, 0))
      add({ id: 'supportVehicles', group: 'PGCIL and CPHT', title: 'Support vehicles', formula: `Support vehicles = ${parts.join(' + ')}`, plugged: values.join(' + '), result: line.pgcil.supportVehicles, shown: usd(line.pgcil.supportVehicles), expected })
    }
    const t = pg.trucking || {}
    const haul = workTonsOf(line, m, 'haulTons')
    if (num(line.pgcil.trucking) > 0 || num(t.flatPerLoad) || num(t.adjustedTonRate) || num(t.straightTonRate) || num(t.perMile)) {
      if (t.mode === 'adjusted_ton_miles') {
        add({ id: 'trucking', group: 'PGCIL and CPHT', title: 'Trucking', formula: `Trucking = ${haul.name} × $ / ton + Miles × $ / mile`, plugged: `${fixed(haul.tons, 3)} × ${usd(t.adjustedTonRate)} + ${fixed(m.miles, 2)} × ${usd(t.perMile)}`, result: line.pgcil.trucking, shown: usd(line.pgcil.trucking), expected: money(haul.tons * num(t.adjustedTonRate) + m.miles * num(t.perMile)) })
      } else if (t.mode === 'straight_ton_miles') {
        add({ id: 'trucking', group: 'PGCIL and CPHT', title: 'Trucking', formula: 'Trucking = Wet tons × $ / wet ton + Miles × $ / mile', plugged: `${fixed(m.straightTons, 3)} × ${usd(t.straightTonRate)} + ${fixed(m.miles, 2)} × ${usd(t.perMile)}`, result: line.pgcil.trucking, shown: usd(line.pgcil.trucking), expected: money(m.straightTons * num(t.straightTonRate) + m.miles * num(t.perMile)) })
      } else {
        add({ id: 'trucking', group: 'PGCIL and CPHT', title: 'Trucking', formula: 'Trucking = Flat $ per load', plugged: usd(t.flatPerLoad), result: line.pgcil.trucking, shown: usd(line.pgcil.trucking), expected: money(t.flatPerLoad) })
      }
    }
    const fuel = pg.fuelSurcharge || {}
    if (fuel.basis && fuel.basis !== 'none') {
      const rate = num(fuel.rate)
      const spec = {
        percent_trucking: ['Fuel surcharge = Trucking × % ÷ 100', `${usd(line.pgcil.trucking)} × ${fixed(rate, 2)} ÷ 100`, money((num(line.pgcil.trucking) * rate) / 100)],
        adjusted_ton: [`Fuel surcharge = ${haul.name} × rate`, `${fixed(haul.tons, 3)} × ${usd(rate)}`, money(haul.tons * rate)],
        straight_ton: ['Fuel surcharge = Wet tons × rate', `${fixed(m.straightTons, 3)} × ${usd(rate)}`, money(m.straightTons * rate)],
        mile: ['Fuel surcharge = Miles × rate', `${fixed(m.miles, 2)} × ${usd(rate)}`, money(m.miles * rate)],
        flat: ['Fuel surcharge = Flat $ per load', usd(rate), money(rate)],
      }[fuel.basis]
      if (spec) add({ id: 'fuelSurcharge', group: 'PGCIL and CPHT', title: 'Fuel surcharge', formula: spec[0], plugged: spec[1], result: line.pgcil.fuelSurcharge, shown: usd(line.pgcil.fuelSurcharge), expected: spec[2] })
    }
    for (const row of line.pgcil.extras || []) {
      const cfg = (pg.extras || []).find((item) => item.id === row.id) || {}
      const spread = spreads.find((item) => item.key === 'extra' && item.extraId === row.id)
      if (spread) {
        addSpreadStep(add, row.name || 'Other', `extra-${row.id}`, spread, line, row.amount)
        continue
      }
      const campaign = rec.campaignSpread.find((item) => item.extraId === row.id)
      if (campaign) {
        campaignExtraSteps(add, `extra-${row.id}`, campaign, line)
        continue
      }
      if (M.F.extraCampaignCost(cfg) != null) continue
      if (!num(cfg.rate) && !num(cfg.perMile) && !num(row.amount)) continue
      const rate = num(cfg.rate)
      const spec = {
        straight_ton: ['Wet tons × rate', `${fixed(m.straightTons, 3)} × ${usd(rate)}`, money(m.straightTons * rate)],
        acre: ['Acre share × rate', `${fixed(m.acres, 4)} × ${usd(rate)}`, money(m.acres * rate)],
        flat_load: ['Flat $ per load', usd(rate), money(rate)],
        mile: ['Miles × rate', `${fixed(m.miles, 2)} × ${usd(rate)}`, money(m.miles * rate)],
        percent_trucking: ['Trucking × % ÷ 100', `${usd(base.trucking)} × ${fixed(rate, 2)} ÷ 100`, money((num(base.trucking) * rate) / 100)],
        adjusted_ton_miles: ['Pay tons × rate + Miles × $ / mile', `${fixed(m.adjustedTons, 3)} × ${usd(rate)} + ${fixed(m.miles, 2)} × ${usd(cfg.perMile)}`, money(m.adjustedTons * rate + m.miles * num(cfg.perMile))],
        straight_ton_miles: ['Wet tons × rate + Miles × $ / mile', `${fixed(m.straightTons, 3)} × ${usd(rate)} + ${fixed(m.miles, 2)} × ${usd(cfg.perMile)}`, money(m.straightTons * rate + m.miles * num(cfg.perMile))],
      }[cfg.method] || ['Pay tons × rate', `${fixed(m.adjustedTons, 3)} × ${usd(rate)}`, money(m.adjustedTons * rate)]
      add({ id: `extra-${row.id}`, group: 'PGCIL and CPHT', title: `Other: ${row.name || 'Other'}`, formula: `${row.name || 'Other'} = ${spec[0]}`, plugged: spec[1], result: row.amount, shown: usd(row.amount), expected: spec[2] })
    }
    const parts = [
      ['Packing', line.pgcil.packing],
      ['Chopping', line.pgcil.chopping],
      ['Swathing', line.pgcil.swathing],
      ['Merging', line.pgcil.merging],
      ['Support', line.pgcil.supportVehicles],
      ['Trucking', line.pgcil.trucking],
      ['Fuel', line.pgcil.fuelSurcharge],
      ['Cover', line.pgcil.cover],
      ['Inoculant', line.pgcil.inoculant],
      ['Labour', line.pgcil.labour],
      ['Other', line.pgcil.other],
    ].filter(([, value]) => num(value) !== 0)
    add({
      id: 'pgcilTotal',
      group: 'Totals',
      title: 'PGCIL and CPHT total',
      formula: `Total = ${parts.length ? parts.map(([label]) => label).join(' + ') : 'nothing charged'}`,
      plugged: parts.length ? parts.map(([, value]) => usd(value)).join(' + ') : '$0.00',
      result: line.pgcil.total,
      shown: usd(line.pgcil.total),
      expected: money(parts.reduce((sum, [, value]) => sum + num(value), 0)),
      tolerance: 0.011,
    })
  }
  const growerDollars = line.growerAmount == null ? 0 : line.growerAmount
  const toState = num(line.silageAssessment)
  const allIn = money(growerDollars + toState + num(line.pgcil.total))
  add({ id: 'allIn', group: 'Totals', title: 'All-in cost of this load', formula: `All-in = Grower amount + ${toState ? 'State assessment + ' : ''}PGCIL and CPHT total`, plugged: `${usd(growerDollars)} + ${toState ? `${usd(toState)} + ` : ''}${usd(line.pgcil.total)}`, result: allIn, shown: usd(allIn), expected: money(growerDollars + toState + num(line.pgcil.total)) })
  if (num(line.payTons) > 0) {
    add({ id: 'perPayTon', group: 'Totals', title: 'All-in per pay ton', formula: 'All-in $ / pay ton = All-in ÷ Pay tons', plugged: `${usd(allIn)} ÷ ${fixed(line.payTons, 3)}`, result: allIn / line.payTons, shown: usd(allIn / line.payTons), expected: allIn / line.payTons })
  }
  return steps
}

function cassResults(line) {
  if (line.dryCorn) {
    return [
      ['Delivered tons', fixed(line.wetTons, 3)],
      ['Moisture', pct(line.moisturePct)],
      ['Corrected tons', fixed(line.dryCorn.correctedTons, 3)],
      ['Corrected bushels', fixed(line.dryCorn.correctedBushels, 2)],
      ['Moisture range', `${line.dryCorn.bandRange || 'none'} (${M.DC.perBuLabel(line.dryCorn.moisturePerBu)})`],
      ['Moisture premium / discount', usd(line.dryCorn.premium)],
      ...(line.dryCorn.fmDock ? [['Foreign material dock', usd(line.dryCorn.fmDock)]] : []),
      [Checkoff.getActiveConfig().assessmentName, usd(line.dryCorn.assessment)],
      ['Grower amount', line.growerAmount == null ? '—' : `${usd(line.growerAmount)}${line.holdGrower ? ' (held)' : ''}`],
    ]
  }
  const allIn = money((line.growerAmount == null ? 0 : line.growerAmount) + num(line.silageAssessment) + num(line.pgcil.total))
  return [
    ['Wet tons', fixed(line.wetTons, 3)],
    ['Pay tons', line.payTons == null ? '—' : fixed(line.payTons, 3)],
    ...(line.haulTons == null ? [] : [['Hauling tons', fixed(line.haulTons, 3)]]),
    ...(line.chopTons == null || line.chopperParts ? [] : [['Chopping tons', fixed(line.chopTons, 3)]]),
    ['Grower price', `${usd(line.growerPrice)} / pay ton`],
    ['Grower amount', line.growerAmount == null ? '—' : `${usd(line.growerAmount)}${line.holdGrower ? ' (held)' : ''}`],
    ['PGCIL and CPHT', usd(line.pgcil.total)],
    ['All-in', usd(allIn)],
    ['All-in per pay ton', num(line.payTons) > 0 ? usd(allIn / line.payTons) : '—'],
  ]
}

function buildCassTrace(ctx, present, line, rec, raw) {
  const steps = cassSteps(ctx, present, line, rec)
  const failed = steps.filter((step) => !step.ok)
  return {
    kind: 'cass',
    commodity: ctx.commodity,
    commodityLabel: M.commodityLabel(ctx.commodity),
    ticket: line.ticketNumber,
    title: `${M.commodityLabel(ctx.commodity)} · ticket ${line.ticketNumber || '(no ticket)'}`,
    subtitle: [growerNameFor(ctx, line) || line.customer, line.arrivedWall || M.F.localWhen(line.arrivedAt)].filter(Boolean).join(' · '),
    inputs: cassInputs(ctx, present, line, raw, rec),
    steps,
    results: cassResults(line),
    ok: failed.length === 0,
    failed: failed.length,
    line,
  }
}

/**
 * Walkthrough for one CASS load.
 * @param {object} ctx  the presentHarvest context (commodity, harvest, program, pricing, contracts, growers, fields, ...)
 * @param {string} ticketNumber
 */
function traceCassLoad(ctx, ticketNumber) {
  const want = String(ticketNumber ?? '')
  const { present, records } = collectCass(ctx)
  const line = present.lines.find((item) => item.ticketNumber === want)
  if (!line) return null
  const raw = (ctx.harvest?.loads || []).find((load) => String(load.ticketNumber || '') === want) || null
  return buildCassTrace(ctx, present, line, records.get(want) || blankRecords(), raw)
}

/* ----------------------------------- HMC ---------------------------------- */

function asFraction(value) {
  return R.hmcRuleEntryFraction(value)
}

/** The contract the Load audit uses: the one picked on the load, for that grower. No picked contract, one that is missing, or one with no CME price means the load is unpriced. */
function hmcLoadContract(load, contracts) {
  const list = contracts || []
  return { contract: list.find((item) => item.id && item.id === load.contractId && item.growerId === load.growerId) ?? null }
}

/** The same call the Load audit makes for one row. Every pricing option pays its share of the load; an unpriced load pays nothing. */
function hmcLoadResult(load, input) {
  const { contract } = hmcLoadContract(load, input.contracts)
  const result = input.calculateLoad({
    testedBushelWeight: load.testedBushelWeight,
    testedMoisture: load.testedMoisture,
    foreignMaterial: load.foreignMaterial,
    deliveredTons: load.deliveredTons,
    nightBefore: load.nightBefore,
    ...R.hmcRuleQuality(load, contract),
    correctionSlope: contract?.correctionSlope ?? 0.25,
    tranches: contract?.tranches,
    moistureBands: input.settings?.moistureBands,
  })
  if (!contract || !R.hmcRuleContractPriced(contract)) {
    return { contract, unpriced: true, result: R.hmcRuleUnpriced(result) }
  }
  return { contract, unpriced: false, result }
}

/** Pricing Rules fees. A per-load pad dock rate wins; the per-ton rate is used when there is no per-load rate. */
function hmcFees(settings) {
  const fees = settings?.fees || {}
  const padDockPerLoad = Number(fees.padDockPerLoad) || Number(fees.padDockPerTon) || 0
  const padDockRatePerTon = Number(fees.padDockRatePerTon) || 0
  return {
    padDockPerLoad,
    padDockRatePerTon,
    pullOutPerLoad: Number(fees.pullOutPerLoad) || 0,
    padDockMode: padDockPerLoad > 0 ? 'load' : padDockRatePerTon > 0 ? 'ton' : 'saved',
  }
}

function feeOn(load, key) {
  const applied = load[`${key}Applied`]
  return Boolean(applied ?? num(load[`${key}Fee`]) > 0)
}

/** Pad dock and pull-out charged on one load, by the rule every screen shares. */
function hmcLoadFees(load, settings) {
  const fees = settings?.fees || {}
  return {
    padDock: feeOn(load, 'padDock') ? R.hmcRulePadDock(load, fees) : 0,
    pullOut: feeOn(load, 'pullOut') ? R.hmcRulePullOut(load, fees) : 0,
  }
}

function tranchePriceOf(input, tranche) {
  return typeof input.tranchePrice === 'function' ? num(input.tranchePrice(tranche)) : R.hmcRuleTranchePrice(tranche)
}

function trancheLabel(tranche, price) {
  const how = tranche?.option === 'opt7_set_offer' ? `set price ${usd(tranche.setPricePerBu, 4)}` : `CME ${usd(tranche?.cmePrice, 4)} + basis ${usd(tranche?.basis, 4)}`
  const premium = num(tranche?.infoPremium) > 0 ? ` + information premium ${usd(tranche.infoPremium, 4)}` : ''
  return `${text(tranche?.option)} · ${how}${premium} = ${usd(price, 4)} / bu · ${pct(num(tranche?.percentOfTons) * 100, 0)} of tons · due ${text(tranche?.payoutDueDate)}`
}

function padDockFormula(fees) {
  if (fees.padDockMode === 'load') return { text: 'Pad dock = Pad dock $ / load', how: (load, amount) => usd(amount) }
  if (fees.padDockMode === 'ton') return { text: 'Pad dock = Pad dock $ / ton × This load’s delivered tons', how: (load, amount) => `${usd(fees.padDockRatePerTon, 4)} × ${fixed(load.deliveredTons, 3)}` }
  return { text: 'Pad dock = the fee saved on this load (no rate is set in Pricing Rules)', how: (load, amount) => usd(amount) }
}

function hmcInputs(load, input, contract) {
  const grower = (input.growers || []).find((item) => item.id === load.growerId) || null
  const fees = hmcFees(input.settings)
  const field = contract?.fields?.find((item) => item.id === load.fieldId)
  const bands = input.settings?.moistureBands
  return [
    {
      title: 'Load',
      rows: [
        ['Ticket #', text(load.ticketNumber)],
        ['Date', text(load.date)],
        ['Time arrived', text(load.timeArrived)],
        ['Grower', grower ? grower.name : load.growerId ? `Unknown grower (${load.growerId})` : '—'],
        ['Field', field ? field.name : text(load.fieldId)],
        ['Delivered tons', fixed(load.deliveredTons, 3)],
        ['Tons from the scale file', yesNo(load.tonsFromScale)],
        ['Tested moisture (% as entered)', text(load.testedMoisture)],
        ['Tested bushel weight', text(load.testedBushelWeight)],
        ['Foreign material (% as entered)', text(load.foreignMaterial)],
        ['Heat damage (% as entered)', text(load.heatDamage)],
        ...(R.hmcRuleOver(load.heatDamage, 1) > 0 ? [['Heat over 1%: office decision', load.heatDecision === 'reject' ? 'Reject (pays $0)' : load.heatDecision === 'dock' ? 'Dock' : 'Not picked yet (docked until then)']] : []),
        ['Night-before load', yesNo(load.nightBefore)],
        ['Trucking company / truck / driver', [load.truckingCompanyName, load.truckNumber, load.driverName].filter(Boolean).join(' / ') || '—'],
        ['Pad dock applied', feeOn(load, 'padDock') ? `Yes (saved fee ${usd(load.padDockFee)})` : 'No'],
        ['Pull-out applied', feeOn(load, 'pullOut') ? `Yes (saved fee ${usd(load.pullOutFee)})` : 'No'],
        ['Notes', text(load.notes)],
      ],
    },
    {
      title: 'Contract',
      rows: [
        ['Contract', contract ? text(contract.name) : load.contractId ? `Missing contract (${load.contractId}) — the load is unpriced` : 'No contract picked — the load is unpriced'],
        ['Ready to finalize loads', contract ? (R.hmcRuleContractProblems(contract).length ? `No: ${R.hmcRuleContractProblems(contract).map((problem) => problem.message).join('; ')}` : 'Yes: every option has a share, a price and a payout date, and the shares add up to 100%') : 'No'],
        ['Exhibit B light corn limit', `${R.hmcRuleLightLimit(contract)} lb/bu`],
        ['Bushel weight correction slope', fixed(contract?.correctionSlope ?? 0.25, 2)],
        ...((contract?.tranches || []).map((tranche, index) => [`Pricing option ${index + 1}`, trancheLabel(tranche, tranchePriceOf(input, tranche))])),
      ],
    },
    {
      title: 'Pricing Rules',
      rows: [
        ['Pad dock $ / load', usd(fees.padDockPerLoad)],
        ['Pad dock $ / ton (used only with no per-load rate)', usd(fees.padDockRatePerTon, 4)],
        ['Pull-out $ / load', usd(fees.pullOutPerLoad)],
        ['Moisture bands', bands && bands.length ? 'Custom bands from Pricing Rules' : 'Standard HMC bands'],
      ],
    },
  ]
}

function hmcSteps(load, input, contract, r) {
  const { steps, add } = stepList()
  const entered = Number(load.testedMoisture)
  const fm = Number(load.foreignMaterial)
  add({ id: 'moisture', group: 'Moisture', title: 'Moisture as a fraction', formula: 'Moisture = Entry ÷ 100 (the entry is always a percent)', plugged: `${text(load.testedMoisture)} ÷ 100`, result: r.moisture, shown: pct(r.moisture * 100), expected: asFraction(entered), tolerance: 1e-9, note: entered > 0 && entered < 5 ? `An entry of ${entered} is ${entered}% moisture. If you meant ${entered * 100}%, correct the load.` : '' })
  add({ id: 'foreignMaterial', group: 'Moisture', title: 'Foreign material check', formula: 'FM = Entry ÷ 100 (the entry is always a percent); passes at 2% or less', plugged: `${text(load.foreignMaterial)} ÷ 100 = ${pct(asFraction(fm) * 100)}`, result: null, shown: r.foreignMaterialPass ? 'Pass' : 'Fail' })
  if (load.nightBefore) {
    add({ id: 'premiumMoisture', group: 'Moisture', title: 'Night-before moisture for the premium', formula: 'Moisture for premium = max(0, Moisture − 2 points)', plugged: `max(0, ${pct(r.moisture * 100)} − 2.00%)`, result: r.moistureForPremium, shown: pct(r.moistureForPremium * 100), expected: Math.max(0, r.moisture - 0.02), tolerance: 1e-9 })
  }
  add({ id: 'dryMatter', group: 'Moisture', title: 'Dry matter', formula: 'Dry matter = 1 − Moisture', plugged: `1 − ${fixed(r.moisture, 4)}`, result: r.dryMatter, shown: pct(r.dryMatter * 100), expected: 1 - r.moisture, tolerance: 1e-9 })
  add({ id: 'shrink', group: 'Corrected tons', title: 'Shrink factor to 15.5% moisture', formula: 'Factor = 1 − (Moisture − 0.155)', plugged: `1 − (${fixed(r.moisture, 4)} − 0.155)`, result: r.bushelWeightAdjFactor, shown: fixed(r.bushelWeightAdjFactor, 4), expected: 1 - (r.moisture - 0.155), tolerance: 1e-9 })
  const slope = contract?.correctionSlope ?? 0.25
  add({ id: 'bushelWeight', group: 'Corrected tons', title: 'Corrected bushel weight', formula: 'Corrected BW = Tested BW + Slope × (Moisture % − 15.5); passes at the contract’s Exhibit B limit or more', plugged: `${text(load.testedBushelWeight)} + ${fixed(slope, 2)} × (${fixed(r.moisture * 100, 2)} − 15.5)`, result: r.correctedBushelWeight, shown: `${fixed(r.correctedBushelWeight, 2)} lb (${r.bushelWeightPass ? 'pass' : 'fail'} at ${r.lightLimit} lb)`, expected: R.hmcRuleCorrectedBushelWeight(load.testedBushelWeight, r.moisture, slope), tolerance: 1e-6, note: 'It changes pay only through the light corn dock.' })
  add({ id: 'correctedTons', group: 'Corrected tons', title: 'Corrected tons', formula: r.rejected ? 'The office rejected this load for heat damage, so none of it is paid' : 'Corrected tons = Delivered tons × Factor', plugged: r.rejected ? 'Rejected' : `${fixed(load.deliveredTons, 3)} × ${fixed(r.bushelWeightAdjFactor, 4)}`, result: r.correctedTons, shown: `${fixed(r.correctedTons, 3)} tons`, expected: r.rejected ? 0 : num(load.deliveredTons) * r.bushelWeightAdjFactor, tolerance: 1e-6 })
  add({ id: 'correctedBushels', group: 'Corrected tons', title: 'Corrected bushels', formula: 'Corrected bushels = Corrected tons × 35.71', plugged: `${fixed(r.correctedTons, 3)} × 35.71`, result: r.correctedBushels, shown: `${fixed(r.correctedBushels, 2)} bu`, expected: r.correctedTons * 35.71, tolerance: 1e-6 })
  if (!contract || !R.hmcRuleContractPriced(contract)) {
    const noPrice = Boolean(contract)
    add({ id: 'unpriced', group: 'Grower pay', title: noPrice ? 'No CME price on the contract' : 'No pricing contract', formula: noPrice ? 'A basis alone is never a price. A load on a contract whose pricing options have no CME price (or set price) is unpriced: it is paid nothing and left out of the totals in the Load audit, Settlements and Dairy Analytics' : 'A load whose picked contract is missing is unpriced: it is paid nothing and left out of the totals in the Load audit and in Dairy Analytics', plugged: noPrice ? `${text(contract.name)} has no CME price on a pricing option that takes a share of tons` : load.contractId ? `Contract ${text(load.contractId)} was not found for this grower` : 'No contract is picked on this load', result: r.netPayout, shown: 'UNPRICED', expected: 0, tolerance: 0.005, note: noPrice ? 'The saved load is not changed or unfinalized. It stays UNPRICED until the contract has a CME price.' : '' })
    const unpricedStatement = M.hmcCommodityStatement({ loads: [load], contracts: input.contracts, growers: input.growers, settings: input.settings, asOf: input.asOf })
    add({ id: 'dairy', group: 'Dairy Analytics', title: 'Grower dollars in Dairy Analytics', formula: noPrice ? 'Dairy Analytics leaves a load on a contract with no CME price unpriced' : 'Dairy Analytics leaves a load with no contract unpriced', plugged: 'No pricing option to pay', result: unpricedStatement.grower.total, shown: usd(unpricedStatement.grower.total), expected: 0, tolerance: 0.005 })
    return steps
  }
  const dairyBand = M.hmcBandPayout(r.moistureForPremium, input.settings?.moistureBands)
  add({ id: 'band', group: 'Grower pay', title: 'Moisture premium band', formula: 'Find the band holding the moisture (rounded to 4 places)', plugged: `${fixed(r.moistureForPremium, 4)} → ${text(r.statusLabel)}`, result: r.moisturePayoutPerBu, shown: `${r.payoutLabel} / bu`, expected: dairyBand, tolerance: 1e-9, note: 'Checked against the band table Dairy Analytics uses.' })
  add({ id: 'premium', group: 'Grower pay', title: 'Moisture premium / dock', formula: 'Premium = Corrected bushels × Band $ / bu', plugged: `${fixed(r.correctedBushels, 2)} × ${usd(r.moisturePayoutPerBu)}`, result: r.premiumPerLoad, shown: usd(r.premiumPerLoad), expected: r.correctedBushels * r.moisturePayoutPerBu, tolerance: 0.0001 })
  const dock = R.hmcRuleLoadDock(load, contract, r.moisture, r.correctedBushels)
  if (r.rejected || r.qualityDock > 0 || dock > 0) {
    const how = [
      r.fmDock > 0 ? `foreign material ${fixed(R.hmcRuleOver(load.foreignMaterial, 2), 2)} points × $0.05` : '',
      r.lightDock > 0 ? `light corn ${fixed(r.lightLimit - r.correctedBushelWeight, 2)} lb × $0.02` : '',
      r.heatDock > 0 ? 'heat damage $0.12' : '',
    ].filter(Boolean)
    add({ id: 'docks', group: 'Grower pay', title: 'Exhibit B docks', formula: 'Docks = Corrected bushels × ($0.05 × FM points over 2% + $0.02 × lb under the limit + $0.12 if heat damage is over 1%)', plugged: r.rejected ? 'Rejected: no bushels are paid' : `${fixed(r.correctedBushels, 2)} × (${how.join(' + ')})`, result: r.qualityDock, shown: usd(-r.qualityDock), expected: dock, tolerance: 0.0001 })
  }
  const stateCfg = Checkoff.getActiveConfig()
  const rule = Rules.hmcRule(load)
  const share = rule.share ?? 1
  const rate = rule.per === 'pct' ? Checkoff.formatPct(rule.rate) : Checkoff.formatPerBu(rule.rate)
  const chargedOn = rule.per === 'pct' ? usd(r.grossPayout * share) : fixed(r.correctedBushels * share, 2)
  add({
    id: 'cca',
    group: 'Grower pay',
    title: stateCfg.assessmentName,
    formula: rule.per === 'none'
      ? rule.use === 'feeds' ? 'Not held: corn fed to your own livestock' : 'No state corn assessment for selected company state'
      : `${stateCfg.shortLabel} = ${rule.per === 'pct' ? 'Gross' : share < 1 ? 'Corrected bushels over the yearly own-feed amount' : 'Corrected bushels'} × −${rate}`,
    plugged: rule.per === 'none' ? 'None ($0.00)' : `${chargedOn} × −${rate}`,
    result: r.coloradoCornAssessment,
    shown: usd(r.coloradoCornAssessment),
    expected: -Rules.amountFor(rule, { bushels: r.correctedBushels, gross: r.grossPayout }) || 0,
    tolerance: 0.0001,
  })

  const options = contract?.tranches?.length ? contract.tranches : [{ option: 'none', cmePrice: 0, basis: 0, percentOfTons: 1 }]
  const priced = options.map((tranche) => ({ tranche, share: num(tranche.percentOfTons), price: tranchePriceOf(input, tranche) }))
  const shareTotal = priced.reduce((sum, row) => sum + row.share, 0)
  const blended = priced.reduce((sum, row) => sum + row.share * row.price, 0)
  const rowGross = (row) => row.price * r.correctedBushels + r.premiumPerLoad - r.qualityDock
  const rowNet = (row) => rowGross(row) + r.coloradoCornAssessment
  const optionNote = priced.length > 1 ? `This load is split across ${priced.length} pricing options by the contract’s shares, the same way Dairy Analytics splits it.` : ''
  add({ id: 'price', group: 'Grower pay', title: 'Contract $ / bu', formula: 'Each option’s price = CME + basis (or the set offer price), plus the information premium when the form was returned. Blended = Σ Share × Price', plugged: contract?.tranches?.length ? priced.map((row, index) => `option ${index + 1}: ${pct(row.share * 100, 0)} × ${usd(row.price, 4)}`).join(' + ') : 'No contract pricing', result: r.blendedPricePerBu ?? null, shown: `${usd(blended, 4)} / bu${priced.length > 1 ? ' blended' : ''}`, expected: r.blendedPricePerBu == null ? null : blended, tolerance: 1e-9, note: optionNote })
  add({ id: 'gross', group: 'Grower pay', title: 'Gross payout', formula: 'Gross = Σ over pricing options: Share × (Price × Corrected bushels + Premium − Docks)', plugged: priced.map((row) => `${pct(row.share * 100, 0)} × (${usd(row.price, 4)} × ${fixed(r.correctedBushels, 2)} + ${usd(r.premiumPerLoad)} − ${usd(r.qualityDock)})`).join(' + '), result: r.grossPayout, shown: usd(r.grossPayout), expected: priced.reduce((sum, row) => sum + row.share * rowGross(row), 0), tolerance: 0.0001 })
  add({ id: 'net', group: 'Grower pay', title: 'Net payout (Load audit)', formula: 'Net = Σ over pricing options: Share × (Price × Corrected bushels + Premium − Docks + Assessment)', plugged: priced.map((row) => `${pct(row.share * 100, 0)} × (${usd(row.price, 4)} × ${fixed(r.correctedBushels, 2)} + ${usd(r.premiumPerLoad)} − ${usd(r.qualityDock)} + ${usd(r.coloradoCornAssessment)})`).join(' + '), result: r.netPayout, shown: usd(r.netPayout), expected: priced.reduce((sum, row) => sum + row.share * rowNet(row), 0), tolerance: 0.0001 })

  const settingsFees = hmcFees(input.settings)
  const charged = hmcLoadFees(load, input.settings)
  if (feeOn(load, 'padDock')) {
    const rule = padDockFormula(settingsFees)
    const expected = r.rejected ? 0 : settingsFees.padDockMode === 'load' ? money(settingsFees.padDockPerLoad) : settingsFees.padDockMode === 'ton' ? money(settingsFees.padDockRatePerTon * num(load.deliveredTons)) : num(load.padDockFee)
    add({ id: 'padDock', group: 'Fees', title: 'Pad dock', formula: rule.text, plugged: rule.how(load, charged.padDock), result: charged.padDock, shown: usd(charged.padDock), expected, tolerance: 0.0051, note: 'The Load audit lists fees beside the net payout; Dairy Analytics takes them off the grower dollars.' })
  }
  if (feeOn(load, 'pullOut')) {
    const saved = !(settingsFees.pullOutPerLoad > 0)
    add({ id: 'pullOut', group: 'Fees', title: 'Pull-out', formula: saved ? 'Pull-out = the fee saved on this load (no rate is set in Pricing Rules)' : 'Pull-out = Pull-out $ / load', plugged: usd(charged.pullOut), result: charged.pullOut, shown: usd(charged.pullOut), expected: r.rejected ? 0 : saved ? num(load.pullOutFee) : money(settingsFees.pullOutPerLoad), tolerance: 0.0051 })
  }

  const statement = M.hmcCommodityStatement({ loads: [load], contracts: input.contracts, growers: input.growers, settings: input.settings, asOf: input.asOf })
  const feeShare = charged.padDock + charged.pullOut
  const expected = priced.reduce((sum, row) => sum + row.share * (rowNet(row) - feeShare), 0)
  const pricedHere = Boolean(contract)
  add({
    id: 'dairy',
    group: 'Dairy Analytics',
    title: 'Grower dollars in Dairy Analytics',
    formula: 'Σ over pricing options: Share × (Price × Corrected bu + Premium − Docks + Assessment − Pad dock − Pull-out)',
    plugged: priced.map((row) => `${pct(row.share * 100, 0)} × (${usd(row.price, 4)} × ${fixed(r.correctedBushels, 2)} + ${usd(r.premiumPerLoad)} − ${usd(r.qualityDock)} + ${usd(r.coloradoCornAssessment)} − ${usd(feeShare)})`).join(' + '),
    result: statement.grower.total,
    shown: usd(statement.grower.total),
    expected: pricedHere ? money(expected) : null,
    tolerance: 0.011,
    note: pricedHere ? '' : 'Dairy Analytics leaves this load unpriced because its picked contract was not found for this grower.',
  })
  const loadAuditNet = money(r.netPayout - feeShare)
  const gap = statement.grower.total - loadAuditNet
  add({ id: 'compare', group: 'Dairy Analytics', title: 'Load audit vs Dairy Analytics', formula: 'Difference = Dairy Analytics grower $ − (Load audit net − fees)', plugged: `${usd(statement.grower.total)} − (${usd(r.netPayout)} − ${usd(feeShare)})`, result: money(gap), shown: usd(gap), note: Math.abs(gap) <= 0.01 ? 'Both screens agree.' : pricedHere && Math.abs(shareTotal - 1) > 0.001 ? `The pricing options add up to ${pct(shareTotal * 100, 1)}, not 100%, so this contract cannot finalize loads.` : pricedHere ? 'These differ.' : 'These differ because Dairy Analytics leaves this load unpriced.' })
  return steps
}

/**
 * Walkthrough for one HMC load.
 * @param {object} input { load, contracts, growers, settings (dairySettings), calculateLoad, tranchePrice, asOf }
 */
function traceHmcLoad(given) {
  if (!given.load || typeof given.calculateLoad !== 'function') return null
  const [contracts, [load]] = R.hmcRulePaidView(given.contracts || [], [given.load])
  const input = { ...given, contracts, load }
  const { contract, result } = hmcLoadResult(load, input)
  const steps = hmcSteps(load, input, contract, result)
  const failed = steps.filter((step) => !step.ok)
  const grower = (input.growers || []).find((item) => item.id === load.growerId)
  const charged = hmcLoadFees(load, input.settings)
  return {
    kind: 'hmc',
    commodity: 'hmc',
    commodityLabel: M.commodityLabel('hmc'),
    ticket: String(load.ticketNumber || ''),
    loadId: load.id || '',
    title: `High Moisture Corn · ticket ${load.ticketNumber || '(no ticket)'}`,
    subtitle: [grower?.name, load.date].filter(Boolean).join(' · '),
    inputs: hmcInputs(load, input, contract),
    steps,
    results: [
      ['Delivered tons', fixed(load.deliveredTons, 3)],
      ['Corrected tons', fixed(result.correctedTons, 3)],
      ['Corrected bushels', fixed(result.correctedBushels, 2)],
      ['Moisture band', `${result.statusLabel} (${result.payoutLabel} / bu)`],
      ['Net payout (Load audit)', usd(result.netPayout)],
      ['Pad dock + pull-out', usd(charged.padDock + charged.pullOut)],
    ],
    ok: failed.length === 0,
    failed: failed.length,
    result,
  }
}

/* ------------------------------ picking a load ----------------------------- */

/** The load closest to the median pay tons among loads with every input present. */
function representativeLine(lines) {
  const list = lines || []
  const complete = list.filter((line) => line.matched && line.contractId && line.growerPrice > 0 && line.fieldId)
  const pool = complete.length ? complete : list.filter((line) => line.matched).length ? list.filter((line) => line.matched) : list
  if (!pool.length) return null
  const sorted = [...pool].sort((a, b) => num(a.payTons ?? a.wetTons) - num(b.payTons ?? b.wetTons))
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

function representativeHmcLoad(loads) {
  const list = loads || []
  const complete = list.filter((load) => load.growerId && num(load.deliveredTons) > 0 && asFraction(load.testedMoisture) > 0)
  const pool = complete.length ? complete : list
  if (!pool.length) return null
  const sorted = [...pool].sort((a, b) => num(a.deliveredTons) - num(b.deliveredTons))
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

module.exports = {
  collectCass,
  buildCassTrace,
  traceCassLoad,
  traceHmcLoad,
  hmcLoadResult,
  hmcLoadContract,
  hmcFees,
  hmcLoadFees,
  feeOn,
  representativeLine,
  representativeHmcLoad,
  asFraction,
  blankRecords,
  format: { fixed, usd, pct },
}
