/**
 * Step-by-step math for one load, built from the numbers the app itself
 * figured. CASS loads run through cassMath.presentHarvest with its trace hook;
 * HMC loads run through the main window's calculateLoad. Each step keeps the
 * app's result and a recomputation from the numbers shown, so a step that does
 * not add up is marked instead of hidden.
 */

'use strict'

const M = require('./cassMath.cjs')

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
      note: row.note || '',
    })
    return steps[steps.length - 1]
  }
  return { steps, add }
}

/* ---------------------------------- CASS ---------------------------------- */

function blankRecords() {
  return { grower: [], pgcil: [], acreSpread: [], ownedSpread: [] }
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

function cassInputs(ctx, present, line, raw, rec) {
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
        ['Arrived', text(line.arrivedWall || line.arrivedAt)],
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
      title: 'Lab moisture',
      rows: [
        ['Sample ID', text(line.sampleId)],
        ['Lab #', text(line.labNumber)],
        ['Moisture %', line.moisturePct == null ? 'No sample matched' : pct(line.moisturePct)],
        ['Dry matter %', line.dryMatterPct == null ? '—' : pct(line.dryMatterPct)],
        ['Minutes between load and sample', line.gapMinutes == null ? '—' : fixed(line.gapMinutes, 0)],
      ],
    },
    {
      title: 'Grower, contract, and field',
      rows: [
        ['Grower', text(growerNameFor(ctx, line))],
        ['Contract', contract ? `${text(growerNameFor(ctx, line))} · ${M.commodityLabel(contract.commodity)}${contract.harvestYear ? ` ${contract.harvestYear}` : ''}${line.contractPinned ? ' (picked on the load)' : ' (matched by scale name)'}` : 'No contract'],
        ['Contract $ / pay ton', contract ? usd(contract.pricePerPayTon) : '—'],
        ['Information premium add-on', contract?.infoPremiumAddon ? 'Yes (+$0.50 / pay ton on corn silage)' : 'No'],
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
        ['Chopper', chopper ? `${chopper.name || chopper.id}${chopper.operatorType === 'inhouse' ? ' (in-house)' : ' (custom)'}${line.ownRates ? ' · company rates' : ' · PGCIL program rates'}` : 'None'],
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
      ],
    },
    {
      title: 'PGCIL program used on this load',
      rows: [
        ['Packing $ / pay ton', usd(rates.packingPerTon, 4)],
        ['Cover $ / pay ton', usd(rates.coveringPerTon, 4)],
        ['Inoculant $ / pay ton', usd(rates.inoculantPerTon, 4)],
        ['Labour $ / pay ton', usd(rates.labourPerTon, 4)],
        ['Chopping', pg.ownedChop ? 'Owned equipment, spread over the campaign' : serviceText(pg.chopping)],
        ...(ctx.commodity === 'alfalfa_silage' ? [['Swathing', serviceText(pg.swathing)], ['Merging', serviceText(pg.merging)]] : []),
        ['Support vehicles', `${usd(pg.supportVehicles?.rate)} per load${pg.supportRate ? ` + ${usd(pg.supportRate)} / pay ton in-house` : ''}${pg.customSupport ? ` + ${usd(pg.customSupport)} company rate` : ''}`],
        ['Trucking', truckingText(pg.trucking)],
        ['Fuel surcharge', pg.fuelSurcharge?.basis && pg.fuelSurcharge.basis !== 'none' ? `${pg.fuelSurcharge.basis === 'percent_trucking' ? pct(pg.fuelSurcharge.rate) : usd(pg.fuelSurcharge.rate)} ${BASIS_LABEL[pg.fuelSurcharge.basis] || ''}` : 'None'],
        ...extras.map((row) => [`Other: ${row.name || 'Other'}`, `${row.method === 'percent_trucking' ? pct(row.rate) : usd(row.rate)} ${BASIS_LABEL[row.method] || ''}${row.perMile ? ` + ${usd(row.perMile)} / mile` : ''}`]),
      ],
    },
  ]
  return sections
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
    add({ id: key, group: 'PGCIL and CPHT', title: label, formula: `${label} = Pay tons × rate`, plugged: `${fixed(metrics.adjustedTons, 3)} × ${usd(rate)}`, result: line.pgcil[key], shown: usd(line.pgcil[key]), expected: money(metrics.adjustedTons * rate) })
  }
}

function addSpreadStep(add, label, key, spread, line, value) {
  const amount = value ?? spread.amount
  const share = spread.groupPayTons > 0 ? spread.target * (num(line.payTons) / spread.groupPayTons) : spread.groupLoads ? spread.target / spread.groupLoads : 0
  add({
    id: `${key}-acres`,
    group: 'PGCIL and CPHT',
    title: `${label}: field total`,
    formula: `${label} for the field = Acres × $ / acre (rounded to the cent)`,
    plugged: `${fixed(spread.acres, 2)} ac × ${usd(spread.rate)}`,
    result: spread.target,
    shown: usd(spread.target),
    expected: money(spread.acres * spread.rate),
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
    const share = row.groupPayTons > 0 ? row.cost * (num(line.payTons) / row.groupPayTons) : row.cost / row.groupLoads
    add({
      id: `${row.field}-owned-share`,
      group: 'PGCIL and CPHT',
      title: `${label}: this load's share`,
      formula: row.last ? `Last load = Campaign cost − what the other ${row.groupLoads - 1} load(s) already carry` : "Share = Campaign cost × (this load's pay tons ÷ in-house pay tons)",
      plugged: row.last ? `${usd(row.cost)} − ${usd(row.running)}` : `${usd(row.cost)} × (${fixed(line.payTons, 3)} ÷ ${fixed(row.groupPayTons, 3)})`,
      result: row.amount,
      shown: usd(row.amount),
      expected: row.last ? money(row.cost - row.running) : money(share),
    })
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
  if (!line.matched) {
    add({ id: 'moisture', group: 'Moisture', title: 'Lab moisture', formula: 'A lab sample (or moisture on the load) is needed for pay tons', plugged: 'No sample matched this load', result: null, shown: 'Not figured', note: 'Pay tons, grower pay, and per-ton PGCIL stay blank until a moisture is matched.' })
  } else {
    add({ id: 'dryMatter', group: 'Moisture', title: 'Dry matter', formula: 'Dry matter % = 100 − Moisture %', plugged: `100 − ${fixed(line.moisturePct, 2)}`, result: line.dryMatterPct, shown: pct(line.dryMatterPct), expected: 100 - num(line.moisturePct), tolerance: 0.051 })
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
    formula: grower.infoPremium ? 'Price = Base $ / pay ton + $0.50 information premium' : `Price = ${SOURCE_LABEL[grower.priceSource] || 'grower $ / pay ton'}`,
    plugged: grower.infoPremium ? `${usd(basePrice)} + ${usd(grower.infoPremium)}` : usd(basePrice),
    result: line.growerPrice,
    shown: `${usd(line.growerPrice)} / pay ton`,
    expected: num(basePrice) + num(grower.infoPremium),
    note: grower.priceSource ? `Price comes from the ${SOURCE_LABEL[grower.priceSource]}.` : '',
  })
  if (line.payTons != null) {
    if (!(line.growerPrice > 0)) {
      add({ id: 'growerGross', group: 'Grower pay', title: 'Grower gross', formula: 'Grower gross = Pay tons × Price', plugged: `${fixed(line.payTons, 3)} × $0.00`, result: null, shown: 'Not figured — no price', note: 'Set a contract price or a Pricing Rules default.' })
    } else {
      add({ id: 'growerGross', group: 'Grower pay', title: 'Grower gross', formula: 'Grower gross = Pay tons × Price (rounded to the cent)', plugged: `${fixed(line.payTons, 3)} × ${usd(line.growerPrice)}`, result: line.growerGross, shown: usd(line.growerGross), expected: money(line.payTons * line.growerPrice) })
    }
    const extra = Math.max(0, num(line.miles) - num(pricing.includedMiles))
    if (num(pricing.extraMileDeductPerTon) > 0) {
      add({
        id: 'mileageDeduct',
        group: 'Grower pay',
        title: 'Extra-mile deduct',
        formula: 'Deduct = max(0, Miles − Included miles) × $ / wet ton / mile × Wet tons',
        plugged: `max(0, ${fixed(line.miles, 2)} − ${fixed(pricing.includedMiles, 0)}) × ${usd(pricing.extraMileDeductPerTon, 3)} × ${fixed(line.wetTons, 3)}`,
        result: line.mileageDeduct,
        shown: usd(line.mileageDeduct),
        expected: money(extra * num(pricing.extraMileDeductPerTon) * num(line.wetTons)),
        note: line.miles == null ? 'No miles on this load, so nothing is deducted.' : '',
      })
    }
    if (line.growerGross != null) {
      add({ id: 'growerAmount', group: 'Grower pay', title: 'Grower amount', formula: 'Grower amount = Grower gross − Extra-mile deduct', plugged: `${usd(line.growerGross)} − ${usd(line.mileageDeduct)}`, result: line.growerAmount, shown: `${usd(line.growerAmount)}${line.holdGrower ? ' (held)' : ' on the grower check'}`, expected: money(line.growerGross - line.mileageDeduct) })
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
    for (const [key, label, rate] of [
      ['packing', 'Packing', rates.packingPerTon],
      ['cover', 'Cover', rates.coveringPerTon],
      ['inoculant', 'Inoculant', rates.inoculantPerTon],
      ['labour', 'Labour', rates.labourPerTon],
    ]) {
      if (!(num(rate) > 0) && !(num(line.pgcil[key]) > 0)) continue
      add({ id: key, group: 'PGCIL and CPHT', title: label, formula: `${label} = Pay tons × ${label} $ / ton (rounded to the cent)`, plugged: `${fixed(m.adjustedTons, 3)} × ${usd(rate, 4)}`, result: line.pgcil[key], shown: usd(line.pgcil[key]), expected: money(m.adjustedTons * num(rate)) })
    }
    if (pg.ownedChop) {
      ownedSteps(add, 'Chopping', rec.ownedSpread.filter((row) => row.field === 'chopping'), line)
    } else {
      serviceStep(add, 'Chopping', 'chopping', pg.chopping, m, base.chopping, line, spreads)
    }
    if (commodity === 'alfalfa_silage') {
      serviceStep(add, 'Swathing', 'swathing', pg.swathing, m, base.swathing, line, spreads)
      serviceStep(add, 'Merging', 'merging', pg.merging, m, base.merging, line, spreads)
    }
    const flat = money(pg.supportVehicles?.rate)
    const owned = rec.ownedSpread.filter((row) => row.field === 'supportVehiclesInhouse')
    if (flat > 0 || pg.supportInhouse || pg.customSupport || owned.length) {
      const parts = []
      const values = []
      if (flat > 0) {
        parts.push('Flat $ per load')
        values.push(usd(flat))
      }
      if (pg.supportInhouse) {
        parts.push('Pay tons × in-house $ / ton')
        values.push(`(${fixed(line.payTons, 3)} × ${usd(pg.supportRate)})`)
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
    if (num(line.pgcil.trucking) > 0 || num(t.flatPerLoad) || num(t.adjustedTonRate) || num(t.straightTonRate) || num(t.perMile)) {
      if (t.mode === 'adjusted_ton_miles') {
        add({ id: 'trucking', group: 'PGCIL and CPHT', title: 'Trucking', formula: 'Trucking = Pay tons × $ / pay ton + Miles × $ / mile', plugged: `${fixed(m.adjustedTons, 3)} × ${usd(t.adjustedTonRate)} + ${fixed(m.miles, 2)} × ${usd(t.perMile)}`, result: line.pgcil.trucking, shown: usd(line.pgcil.trucking), expected: money(m.adjustedTons * num(t.adjustedTonRate) + m.miles * num(t.perMile)) })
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
        adjusted_ton: ['Fuel surcharge = Pay tons × rate', `${fixed(m.adjustedTons, 3)} × ${usd(rate)}`, money(m.adjustedTons * rate)],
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
  const allIn = money(growerDollars + num(line.pgcil.total))
  add({ id: 'allIn', group: 'Totals', title: 'All-in cost of this load', formula: 'All-in = Grower amount + PGCIL and CPHT total', plugged: `${usd(growerDollars)} + ${usd(line.pgcil.total)}`, result: allIn, shown: usd(allIn), expected: money(growerDollars + num(line.pgcil.total)) })
  if (num(line.payTons) > 0) {
    add({ id: 'perPayTon', group: 'Totals', title: 'All-in per pay ton', formula: 'All-in $ / pay ton = All-in ÷ Pay tons', plugged: `${usd(allIn)} ÷ ${fixed(line.payTons, 3)}`, result: allIn / line.payTons, shown: usd(allIn / line.payTons), expected: allIn / line.payTons })
  }
  return steps
}

function cassResults(line) {
  const allIn = money((line.growerAmount == null ? 0 : line.growerAmount) + num(line.pgcil.total))
  return [
    ['Wet tons', fixed(line.wetTons, 3)],
    ['Pay tons', line.payTons == null ? '—' : fixed(line.payTons, 3)],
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
    subtitle: [growerNameFor(ctx, line) || line.customer, line.arrivedWall || line.arrivedAt].filter(Boolean).join(' · '),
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
  const n = Number(value)
  if (!Number.isFinite(n) || n === 0) return 0
  return n > 1 ? n / 100 : n
}

/** The contract and $ / bu the Load audit uses: the load's contract, else the grower's first, priced on its first tranche. */
function hmcLoadContract(load, contracts, tranchePrice) {
  const list = contracts || []
  const contract = list.find((item) => item.id === load.contractId) ?? list.find((item) => item.growerId === load.growerId) ?? null
  const first = contract?.tranches?.[0]
  const price = first && typeof tranchePrice === 'function' ? num(tranchePrice(first)) : 0
  return { contract, price }
}

/** The same call the Load audit makes for one row. */
function hmcLoadResult(load, input) {
  const { contract, price } = hmcLoadContract(load, input.contracts, input.tranchePrice)
  const result = input.calculateLoad({
    testedBushelWeight: load.testedBushelWeight,
    testedMoisture: load.testedMoisture,
    foreignMaterial: load.foreignMaterial,
    deliveredTons: load.deliveredTons,
    nightBefore: load.nightBefore,
    correctionSlope: contract?.correctionSlope ?? 0.25,
    contractPricePerBu: price || undefined,
    moistureBands: input.settings?.moistureBands,
  })
  return { contract, price, result }
}

function hmcFees(settings) {
  const fees = settings?.fees || {}
  return {
    padDockPerLoad: Number(fees.padDockPerLoad) || Number(fees.padDockPerTon) || 0,
    pullOutPerLoad: Number(fees.pullOutPerLoad) || 0,
    perTonFallback: !(Number(fees.padDockPerLoad) > 0) && Number(fees.padDockPerTon) > 0,
  }
}

function feeOn(load, key) {
  const applied = load[`${key}Applied`]
  return Boolean(applied ?? num(load[`${key}Fee`]) > 0)
}

function centsNonNegative(value) {
  return Math.round(Math.max(0, Number(value) || 0) * 100) / 100
}

/** Dairy Analytics uses the current rate when one is set, else the fee saved on the load. */
function dairyFee(load, key, rate) {
  if (!feeOn(load, key)) return 0
  return num(rate) > 0 ? centsNonNegative(rate) : num(load[`${key}Fee`])
}

function trancheLabel(tranche, tranchePrice) {
  const price = typeof tranchePrice === 'function' ? num(tranchePrice(tranche)) : 0
  const how = tranche?.option === 'opt7_set_offer' ? `set price ${usd(tranche.setPricePerBu, 4)}` : `CME ${usd(tranche?.cmePrice, 4)} + basis ${usd(tranche?.basis, 4)}`
  return `${text(tranche?.option)} · ${how} = ${usd(price, 4)} / bu · ${pct(num(tranche?.percentOfTons) * 100, 0)} of tons · due ${text(tranche?.payoutDueDate)}`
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
        ['Tested moisture (as entered)', text(load.testedMoisture)],
        ['Tested bushel weight', text(load.testedBushelWeight)],
        ['Foreign material (as entered)', text(load.foreignMaterial)],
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
        ['Contract', contract ? `${text(contract.name)}${contract.id === load.contractId ? '' : ' (grower’s first contract — none picked on the load)'}` : 'No contract'],
        ['Bushel weight correction slope', fixed(contract?.correctionSlope ?? 0.25, 2)],
        ...((contract?.tranches || []).map((tranche, index) => [`Pricing option ${index + 1}`, trancheLabel(tranche, input.tranchePrice)])),
      ],
    },
    {
      title: 'Pricing Rules',
      rows: [
        ['Pad dock $ / load', `${usd(fees.padDockPerLoad)}${fees.perTonFallback ? ' (from the per-ton field)' : ''}`],
        ['Pull-out $ / load', usd(fees.pullOutPerLoad)],
        ['Moisture bands', bands && bands.length ? 'Custom bands from Pricing Rules' : 'Standard HMC bands'],
      ],
    },
  ]
}

function hmcSteps(load, input, contract, price, r) {
  const { steps, add } = stepList()
  const entered = Number(load.testedMoisture)
  const fm = Number(load.foreignMaterial)
  add({ id: 'moisture', group: 'Moisture', title: 'Moisture as a fraction', formula: 'If the entry is over 1 it is a percent: Moisture = Entry ÷ 100', plugged: Number.isFinite(entered) && entered > 1 ? `${fixed(entered, 2)} ÷ 100` : `${text(load.testedMoisture)} (already a fraction)`, result: r.moisture, shown: pct(r.moisture * 100), expected: asFraction(entered), tolerance: 1e-9, note: entered === 1 ? 'An entry of exactly 1 is read as 100% moisture. Enter 1% as 0.01.' : '' })
  add({ id: 'foreignMaterial', group: 'Moisture', title: 'Foreign material check', formula: 'FM fraction (entries over 1 ÷ 100); passes at 2% or less', plugged: Number.isFinite(fm) && fm > 1 ? `${fixed(fm, 2)} ÷ 100 = ${pct(fm, 2)}` : `${text(load.foreignMaterial)} = ${pct(asFraction(fm) * 100)}`, result: null, shown: r.foreignMaterialPass ? 'Pass' : 'Fail', note: fm > 0 && fm <= 1 && asFraction(fm) > 0.02 ? `An entry of ${fm} is read as ${pct(asFraction(fm) * 100, 0)}. If you meant ${fm}%, enter ${fm / 100}.` : '' })
  if (load.nightBefore) {
    add({ id: 'premiumMoisture', group: 'Moisture', title: 'Night-before moisture for the premium', formula: 'Moisture for premium = max(0, Moisture − 2 points)', plugged: `max(0, ${pct(r.moisture * 100)} − 2.00%)`, result: r.moistureForPremium, shown: pct(r.moistureForPremium * 100), expected: Math.max(0, r.moisture - 0.02), tolerance: 1e-9 })
  }
  add({ id: 'dryMatter', group: 'Moisture', title: 'Dry matter', formula: 'Dry matter = 1 − Moisture', plugged: `1 − ${fixed(r.moisture, 4)}`, result: r.dryMatter, shown: pct(r.dryMatter * 100), expected: 1 - r.moisture, tolerance: 1e-9 })
  add({ id: 'shrink', group: 'Corrected tons', title: 'Shrink factor to 15.5% moisture', formula: 'Factor = 1 − (Moisture − 0.155)', plugged: `1 − (${fixed(r.moisture, 4)} − 0.155)`, result: r.bushelWeightAdjFactor, shown: fixed(r.bushelWeightAdjFactor, 4), expected: 1 - (r.moisture - 0.155), tolerance: 1e-9 })
  const bwGap = r.moisture - 0.155
  const slope = contract?.correctionSlope ?? 0.25
  add({ id: 'bushelWeight', group: 'Corrected tons', title: 'Corrected bushel weight', formula: 'Corrected BW = Tested BW + Slope ÷ (Moisture − 0.155); passes at 54 lb or more', plugged: `${text(load.testedBushelWeight)} + ${fixed(slope, 2)} ÷ (${fixed(r.moisture, 4)} − 0.155)`, result: r.correctedBushelWeight, shown: `${fixed(r.correctedBushelWeight, 2)} lb (${r.bushelWeightPass ? 'pass' : 'fail'})`, expected: bwGap === 0 ? num(load.testedBushelWeight) : num(load.testedBushelWeight) + slope / bwGap, tolerance: 1e-6, note: 'Shown on the Load audit only; it does not change pay.' })
  add({ id: 'correctedTons', group: 'Corrected tons', title: 'Corrected tons', formula: 'Corrected tons = Delivered tons × Factor', plugged: `${fixed(load.deliveredTons, 3)} × ${fixed(r.bushelWeightAdjFactor, 4)}`, result: r.correctedTons, shown: `${fixed(r.correctedTons, 3)} tons`, expected: num(load.deliveredTons) * r.bushelWeightAdjFactor, tolerance: 1e-6 })
  add({ id: 'correctedBushels', group: 'Corrected tons', title: 'Corrected bushels', formula: 'Corrected bushels = Corrected tons × 35.71', plugged: `${fixed(r.correctedTons, 3)} × 35.71`, result: r.correctedBushels, shown: `${fixed(r.correctedBushels, 2)} bu`, expected: r.correctedTons * 35.71, tolerance: 1e-6 })
  const dairyBand = M.hmcBandPayout(r.moistureForPremium, input.settings?.moistureBands)
  add({ id: 'band', group: 'Grower pay', title: 'Moisture premium band', formula: 'Find the band holding the moisture (rounded to 4 places)', plugged: `${fixed(r.moistureForPremium, 4)} → ${text(r.statusLabel)}`, result: r.moisturePayoutPerBu, shown: `${r.payoutLabel} / bu`, expected: dairyBand, tolerance: 1e-9, note: 'Checked against the band table Dairy Analytics uses.' })
  add({ id: 'premium', group: 'Grower pay', title: 'Moisture premium / dock', formula: 'Premium = Corrected bushels × Band $ / bu', plugged: `${fixed(r.correctedBushels, 2)} × ${usd(r.moisturePayoutPerBu)}`, result: r.premiumPerLoad, shown: usd(r.premiumPerLoad), expected: r.correctedBushels * r.moisturePayoutPerBu, tolerance: 0.0001 })
  add({ id: 'price', group: 'Grower pay', title: 'Contract $ / bu', formula: 'Price = first pricing option: CME + basis (or the set offer price)', plugged: contract?.tranches?.[0] ? trancheLabel(contract.tranches[0], input.tranchePrice) : 'No contract pricing', result: price, shown: `${usd(price, 4)} / bu`, note: (contract?.tranches || []).length > 1 ? 'The Load audit prices the whole load on the first option. Dairy Analytics splits it by each option’s share (below).' : '' })
  add({ id: 'gross', group: 'Grower pay', title: 'Gross payout', formula: 'Gross = Price × Corrected bushels + Premium', plugged: `${usd(price, 4)} × ${fixed(r.correctedBushels, 2)} + ${usd(r.premiumPerLoad)}`, result: r.grossPayout, shown: usd(r.grossPayout), expected: price * r.correctedBushels + r.premiumPerLoad, tolerance: 0.0001 })
  add({ id: 'cca', group: 'Grower pay', title: 'Colorado Corn Assessment', formula: 'CCA = Corrected bushels × −$0.01', plugged: `${fixed(r.correctedBushels, 2)} × −$0.01`, result: r.coloradoCornAssessment, shown: usd(r.coloradoCornAssessment), expected: r.correctedBushels * -0.01, tolerance: 0.0001 })
  add({ id: 'net', group: 'Grower pay', title: 'Net payout (Load audit)', formula: 'Net = Gross + CCA', plugged: `${usd(r.grossPayout)} + ${usd(r.coloradoCornAssessment)}`, result: r.netPayout, shown: usd(r.netPayout), expected: r.grossPayout + r.coloradoCornAssessment, tolerance: 0.0001 })
  const fees = hmcFees(input.settings)
  const pad = feeOn(load, 'padDock') ? centsNonNegative(fees.padDockPerLoad) : 0
  const pull = feeOn(load, 'pullOut') ? centsNonNegative(fees.pullOutPerLoad) : 0
  if (pad || pull || feeOn(load, 'padDock') || feeOn(load, 'pullOut')) {
    add({ id: 'fees', group: 'Grower pay', title: 'Pad dock and pull-out', formula: 'Fees = Pad dock $ / load (if on) + Pull-out $ / load (if on)', plugged: `${usd(pad)} + ${usd(pull)}`, result: money(pad + pull), shown: usd(pad + pull), expected: pad + pull, note: fees.perTonFallback ? 'Pad dock uses the per-ton field as a per-load fee because no per-load rate is set.' : 'The Load audit lists these beside the net payout; Dairy Analytics takes them off the grower dollars.' })
  }
  const statement = M.hmcCommodityStatement({ loads: [load], contracts: input.contracts, growers: input.growers, settings: input.settings, asOf: input.asOf })
  const tranches = contract?.tranches?.length ? contract.tranches : contract ? [{ option: 'none', cmePrice: 0, basis: 0, percentOfTons: 1 }] : []
  if (tranches.length) {
    const dairyPad = dairyFee(load, 'padDock', fees.padDockPerLoad)
    const dairyPull = dairyFee(load, 'pullOut', fees.pullOutPerLoad)
    let expected = 0
    const parts = []
    for (const tranche of tranches) {
      const share = num(tranche.percentOfTons)
      const p = typeof input.tranchePrice === 'function' ? num(input.tranchePrice(tranche)) : 0
      const bu = r.correctedBushels * share
      const premium = r.correctedBushels * M.hmcBandPayout(r.moistureForPremium, input.settings?.moistureBands) * share
      expected += p * bu + premium + bu * -0.01 - dairyPad * share - dairyPull * share
      parts.push(`${pct(share * 100, 0)} × (${usd(p, 4)} × ${fixed(r.correctedBushels, 2)} + ${usd(r.premiumPerLoad)} − ${usd(r.correctedBushels * 0.01)} − ${usd(dairyPad + dairyPull)})`)
    }
    const pricedHere = Boolean(contract && contract.growerId === load.growerId && (load.contractId ? contract.id === load.contractId : true))
    add({
      id: 'dairy',
      group: 'Dairy Analytics',
      title: 'Grower dollars in Dairy Analytics',
      formula: 'Σ over pricing options: Share × (Price × Corrected bu + Premium − $0.01 × bu − Pad dock − Pull-out)',
      plugged: parts.join(' + '),
      result: statement.grower.total,
      shown: usd(statement.grower.total),
      expected: pricedHere ? money(expected) : null,
      tolerance: 0.011,
      note: pricedHere ? '' : 'Dairy Analytics leaves this load unpriced because its picked contract was not found for this grower.',
    })
    const loadAuditNet = money(r.netPayout - pad - pull)
    add({ id: 'compare', group: 'Dairy Analytics', title: 'Load audit vs Dairy Analytics', formula: 'Difference = Dairy Analytics grower $ − (Load audit net − fees)', plugged: `${usd(statement.grower.total)} − (${usd(r.netPayout)} − ${usd(pad + pull)})`, result: money(statement.grower.total - loadAuditNet), shown: usd(statement.grower.total - loadAuditNet), note: Math.abs(statement.grower.total - loadAuditNet) > 0.01 ? 'These differ. See the pricing option note above.' : 'Both screens agree.' })
  }
  return steps
}

/**
 * Walkthrough for one HMC load.
 * @param {object} input { load, contracts, growers, settings (dairySettings), calculateLoad, tranchePrice, asOf }
 */
function traceHmcLoad(input) {
  const load = input.load
  if (!load || typeof input.calculateLoad !== 'function') return null
  const { contract, price, result } = hmcLoadResult(load, input)
  const steps = hmcSteps(load, input, contract, price, result)
  const failed = steps.filter((step) => !step.ok)
  const grower = (input.growers || []).find((item) => item.id === load.growerId)
  const fees = hmcFees(input.settings)
  const pad = feeOn(load, 'padDock') ? centsNonNegative(fees.padDockPerLoad) : 0
  const pull = feeOn(load, 'pullOut') ? centsNonNegative(fees.pullOutPerLoad) : 0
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
      ['Pad dock + pull-out', usd(pad + pull)],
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
  feeOn,
  representativeLine,
  representativeHmcLoad,
  asFraction,
  blankRecords,
  format: { fixed, usd, pct },
}
