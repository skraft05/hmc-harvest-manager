/**
 * Audit all: every CASS, HMC harvest, and Load audit record checked for
 * missing pieces, records that point at nothing, and math that does not
 * reconcile. The math checks reuse the walkthrough steps in auditTrace.cjs,
 * so a failed check and the walkthrough always show the same numbers.
 */

'use strict'

const M = require('./cassMath.cjs')
const T = require('./auditTrace.cjs')
const R = require('./hmcRules.cjs')
const PriceLock = require('./priceLock.cjs')
const Rfv = require('./rfvMath.cjs')

const { num, money } = M
const { fixed, usd, pct } = T.format

const SEVERITY_ORDER = { error: 0, warn: 1, info: 2 }

function findingList() {
  const findings = []
  let seq = 0
  function add(section, severity, title, message, extra = {}) {
    seq += 1
    findings.push({ id: `f${seq}`, section, severity, title, message, ...extra })
  }
  return { findings, add }
}

function ticketLabel(ticket) {
  return ticket ? `Ticket ${ticket}` : 'A load with no ticket number'
}

function byId(list, id) {
  return (list || []).find((item) => item && item.id === id) || null
}

function sameText(a, b) {
  return String(a || '').trim().toLowerCase().replace(/\s+/g, ' ') === String(b || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function duplicates(values) {
  const counts = new Map()
  for (const value of values) {
    const key = String(value ?? '').trim()
    if (!key) continue
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  return [...counts.entries()].filter(([, count]) => count > 1)
}

function mathFindings(add, section, trace, link) {
  for (const step of trace.steps) {
    if (step.ok) continue
    add(section, 'error', 'Math does not reconcile', `${ticketLabel(trace.ticket)} · ${step.title}: the app shows ${step.shown}, but ${step.plugged} gives ${fixed(step.expected, 4)}.`, { link, traceable: true })
  }
}

/* ---------------------------------- CASS ---------------------------------- */

function auditCassCommodity(add, ctx, shared, statementOptions) {
  const commodity = ctx.commodity
  const section = `cass:${commodity}`
  const label = M.commodityLabel(commodity)
  const { present, records } = T.collectCass(ctx)
  const lines = present.lines
  const pricing = present.pricing
  const program = present.program
  const rawLoads = ctx.harvest?.loads || []
  const growers = ctx.growers || []
  const dry = M.isDryCorn(commodity)
  const unit = dry ? 'bu' : 'pay ton'
  let steps = 0
  if (M.isDryCorn(commodity)) {
    const check = M.DC.validateSettings(ctx.pricing && ctx.pricing.dryCorn ? { ...M.DC.defaultSettings(), ...ctx.pricing.dryCorn } : present.pricing.dryCorn)
    steps += 1
    for (const message of check.errors) add(section, 'error', 'Dry Corn moisture settings', `${message} (Pricing rules, Harvest Day, Dry Corn).`, { link: { kind: 'screen', screen: 'pricing', commodity: 'dry_corn' } })
    for (const message of check.warnings) add(section, 'warn', 'Dry Corn moisture settings', `${message} (Pricing rules, Harvest Day, Dry Corn).`, { link: { kind: 'screen', screen: 'pricing', commodity: 'dry_corn' } })
  }
  const link = (line) => ({ kind: 'cass-load', commodity, ticket: line.ticketNumber })

  for (const reading of present.moisture?.readings || []) {
    const field = reading.fieldLabel || 'a field'
    const name = reading.scope === 'truck' ? `In-house reading for ticket ${reading.ticketNumber}` : `In-house reading for ${field}`
    const readingLink = { kind: 'screen', screen: 'cass', commodity }
    if (reading.status === 'blocked') add(section, 'warn', 'In-house reading not applied', `${name} (${pct(reading.moisturePct)}): ${reading.statusNote}`, { link: readingLink })
    else if (reading.status === 'unused') add(section, 'info', 'In-house reading covers no loads', `${name} (${pct(reading.moisturePct)}): ${reading.statusNote}`, { link: readingLink })
    if (Number.isFinite(reading.moisturePct) && (reading.moisturePct < 20 || reading.moisturePct > 90)) {
      add(section, 'warn', 'Moisture looks wrong', `${name} reads ${pct(reading.moisturePct)} moisture. Check the entry.`, { link: readingLink })
    }
  }
  for (const [ticket, count] of duplicates(lines.map((line) => line.ticketNumber))) {
    add(section, 'error', 'Duplicate ticket number', `Ticket ${ticket} is on ${count} ${label} load${count === 1 ? '' : 's'}. Each scale ticket should be entered once.`, { link: { kind: 'cass-load', commodity, ticket } })
  }
  const usesMiles = !dry && (num(program.trucking?.perMile) > 0 || num(pricing.extraMileDeductPerTon) > 0 || ['mile'].includes(program.fuelSurcharge?.basis))

  lines.forEach((line, index) => {
    const raw = rawLoads[index] && String(rawLoads[index].ticketNumber || '') === line.ticketNumber ? rawLoads[index] : rawLoads.find((load) => String(load.ticketNumber || '') === line.ticketNumber) || {}
    const where = ticketLabel(line.ticketNumber)
    const to = link(line)
    if (!line.ticketNumber) add(section, 'error', 'Missing ticket number', `A ${label} load from ${line.customer || 'an unknown customer'} (${line.arrivedWall || M.F.localWhen(line.arrivedAt) || 'no time'}) has no ticket number.`, { link: to })
    if (!(num(line.wetTons) > 0)) add(section, 'error', 'Missing or zero tons', `${where} has no wet tons.`, { link: to })
    if (line.grossLb != null && line.tareLb != null && line.netLb != null && num(line.grossLb) > num(line.tareLb) && Math.abs(num(line.grossLb) - num(line.tareLb) - num(line.netLb)) > 1) {
      add(section, 'warn', 'Scale weights do not add up', `${where}: gross ${fixed(line.grossLb, 0)} − tare ${fixed(line.tareLb, 0)} = ${fixed(num(line.grossLb) - num(line.tareLb), 0)} lb, but net is ${fixed(line.netLb, 0)} lb.`, { link: to })
    }
    if (num(line.netLb) > 0 && Math.abs(num(line.netLb) / 2000 - num(line.wetTons)) > 0.0051) {
      add(section, 'warn', 'Tons do not match net pounds', `${where}: ${fixed(line.netLb, 0)} lb ÷ 2,000 = ${fixed(num(line.netLb) / 2000, 3)} tons, but the load has ${fixed(line.wetTons, 3)} wet tons.`, { link: to, traceable: true })
    }
    if (!line.matched && dry) {
      add(section, 'warn', 'No lab moisture', `${where} has no moisture matched, so pay tons and grower pay are not figured yet.`, { link: to })
    } else if (!line.matched) {
      add(section, 'warn', 'Moisture needed', `${where} (${line.moistureFieldLabel || line.customer || 'no field'}) has no moisture, so pay tons and grower pay are not figured yet. ${line.moistureNote || ''}`.trim(), { link: to })
    } else {
      if (Math.abs(num(line.moisturePct) + num(line.dryMatterPct) - 100) > 0.05) {
        add(section, 'error', 'Moisture and dry matter disagree', `${where}: moisture ${pct(line.moisturePct)} + dry matter ${pct(line.dryMatterPct)} should be 100%.`, { link: to, traceable: true })
      }
      if (M.isDryCorn(commodity) ? num(line.moisturePct) > 40 : num(line.moisturePct) < 20 || num(line.moisturePct) > 90) {
        add(section, 'warn', 'Moisture looks wrong', `${where} reads ${pct(line.moisturePct)} moisture. ${M.isDryCorn(commodity) ? 'Check the moisture typed on the load.' : 'Check the lab file or the in-house reading.'}`, { link: to })
      }
      if (line.moistureConflict) {
        const alt = line.moistureAlternatives || {}
        const others = [alt.lab, alt.truck, alt.range].filter(Boolean).map((item) => `${item.label} ${pct(item.moisturePct)}`).join(', ')
        add(section, 'info', 'Moisture sources disagree', `${where} uses ${line.moistureSourceLabel} (${pct(line.moisturePct)}). Available: ${others}.`, { link: to })
      }
      if (line.overCap) add(section, 'info', 'Harvest stop (over the moisture cap)', `${where} is ${pct(line.moisturePct)} moisture, over the ${pct(pricing.maxMoisturePct, 0)} cap. The load is still paid.`, { link: to })
    }
    const contract = !dry && line.contractId ? byId(ctx.contracts, line.contractId) : null
    if (contract?.harvestYear && line.arrivedAt && String(contract.harvestYear).trim() !== M.yearOf(line)) {
      add(section, 'warn', 'Contract is for another year', `${where} was delivered in ${M.yearOf(line)} and is set to ${contract.name || 'a contract'}, a ${contract.harvestYear} contract.`, { link: to })
    }
    if (line.contractProblem) {
      add(section, 'error', { year: 'No contract for this year', price: 'Contract has no price' }[line.contractProblem] || 'Choose a contract', `${where} (${line.customer || 'no customer'}) is not paid yet. ${M.contractProblemText(line)}${line.contractProblem === 'year' ? ' for this grower. Add one, or set the load to No contract' : line.contractProblem === 'choose' ? ` on the load list${line.contractWhy ? `: ${line.contractWhy}` : ''}` : ''}.`, { link: to })
    } else if (!line.contractId) {
      if (line.growerPrice > 0) add(section, 'warn', 'No grower contract', `${where} (${line.customer || 'no customer'}) has no contract, so it is paid at the Pricing Rules default of ${usd(line.growerPrice)} / ${unit}.`, { link: to })
      else add(section, 'error', 'No grower contract or price', `${where} (${line.customer || 'no customer'}) has no contract and no default price, so the grower is not paid.`, { link: to })
    } else if (!(line.growerPrice > 0)) {
      add(section, 'error', 'Contract has no price', `${where} is on a contract with no $ / ${unit}, and Pricing Rules has no default.`, { link: to })
    }
    if (!line.growerId) {
      add(section, 'warn', 'No grower', `${where} (${line.customer || 'no customer'}) is not on a grower profile.`, { link: to })
    } else {
      const grower = byId(growers, line.growerId)
      if (!grower) add(section, 'error', 'Grower not found', `${where} points at a grower that is no longer on file.`, { link: to })
      else if (grower.active === false) add(section, 'warn', 'Inactive grower has loads', `${where} belongs to ${grower.name}, who is marked inactive.`, { link: { kind: 'grower', growerId: grower.id, commodity } })
    }
    if (commodity === 'alfalfa_silage' && line.contractId && !line.cutting) {
      add(section, 'warn', 'No cutting picked', `${where} is alfalfa with no cutting picked (its contract lists none, or more than one). Pick the cutting so the right price and acres are used.`, { link: to })
    }
    if (line.miles == null && usesMiles) {
      add(section, 'warn', 'No miles', `${where} has no field miles${line.fieldName ? ` (${line.fieldName})` : ' (no field matched)'}, so mileage is figured as 0.`, { link: to })
    }
    if (line.chopperParts || line.chopperHold) {
      // The field's own check below says what is missing.
    } else if (!line.chopperId && !dry) {
      add(section, 'warn', 'No chopper', `${where} has no chopper, so it is left off every chopper settlement.`, { link: to })
    } else if (!dry && !byId(ctx.choppers, line.chopperId)) {
      add(section, 'error', 'Chopper not found', `${where} points at a chopper that is no longer on CPHT.`, { link: to })
    }
    if (dry) {
      // Dry corn is paid by the bushel, so there is no hauling settlement to leave a load off.
    } else if (!line.truckingCompanyId) {
      add(section, 'warn', 'No trucking company', `${where} (truck ${line.truckNumber || 'blank'}) has no trucking company, so it is left off every hauling settlement.`, { link: to })
    } else {
      const company = byId(ctx.truckingCompanies, line.truckingCompanyId)
      if (!company) add(section, 'error', 'Trucking company not found', `${where} points at a trucking company that is no longer on CPHT.`, { link: to })
      else if (company.active === false) add(section, 'warn', 'Inactive trucking company', `${where} is hauled by ${company.name}, which is marked inactive.`, { link: to })
    }
    if (line.holdGrower) add(section, 'info', 'Held from the grower check', `${where} is held${line.growerAmount != null ? ` (${usd(line.growerAmount)})` : ''}.`, { link: to })
    const trace = T.buildCassTrace(ctx, present, line, records.get(line.ticketNumber) || T.blankRecords(), raw)
    steps += trace.steps.filter((step) => step.checked).length
    mathFindings(add, section, trace, to)
  })

  if (commodity === 'corn_silage' && num(pricing.extraMileDeductPerTon) > 0) {
    const home = ctx.homeLocation || {}
    const homeSet = home.lat != null && home.lng != null && Number.isFinite(Number(home.lat)) && Number.isFinite(Number(home.lng))
    steps += 1
    if (!homeSet) {
      add(section, 'warn', 'Home location not set', `The extra-mile deduct applies only to fields more than ${fixed(pricing.includedMiles, 0)} miles from the company's home location, but no home location is set (CASS, Fields). Until it is set, the deduct is figured on delivery miles alone.`, { link: { kind: 'screen', screen: 'cass' } })
    }
    const missing = new Map()
    for (const line of lines) {
      if (!line.fieldId || line.homeMiles != null) continue
      const entry = missing.get(line.fieldId) || { name: line.fieldName || line.fieldId, count: 0 }
      entry.count += 1
      missing.set(line.fieldId, entry)
    }
    for (const entry of missing.values()) {
      add(section, 'warn', 'Field has no distance from home', `${entry.name} has no distance from the home location (${entry.count} load${entry.count === 1 ? '' : 's'}). Its extra-mile deduct is figured on delivery miles. Use Home route on the field, or type the distance.`, { link: { kind: 'screen', screen: 'cass' } })
    }
  }

  const groups = new Map()
  for (const [ticket, rec] of records) {
    for (const row of rec.acreSpread) {
      const key = ['acre', row.key, row.extraId || '', row.acres, row.rate, row.target, row.groupLoads, row.groupPayTons].join('|')
      if (!groups.has(key)) groups.set(key, { row, amounts: [], tickets: [] })
      groups.get(key).amounts.push(row.amount)
      groups.get(key).tickets.push(ticket)
    }
    for (const row of rec.campaignSpread) {
      const key = ['campaign', row.extraId, row.target].join('|')
      if (!groups.has(key)) groups.set(key, { row, amounts: [], tickets: [] })
      groups.get(key).amounts.push(row.amount)
      groups.get(key).tickets.push(ticket)
    }
    for (const row of rec.ownedSpread) {
      const key = ['owned', row.field, row.cost, row.groupLoads, row.groupPayTons].join('|')
      if (!groups.has(key)) groups.set(key, { row: { ...row, target: row.cost }, amounts: [], tickets: [] })
      groups.get(key).amounts.push(row.amount)
      groups.get(key).tickets.push(ticket)
    }
    for (const row of rec.chopperPart) {
      const key = ['part', row.key, row.basis, row.chopperId, row.quantity, row.rate, row.target, row.groupLoads, row.groupPayTons].join('|')
      if (!groups.has(key)) groups.set(key, { row, amounts: [], tickets: [] })
      groups.get(key).amounts.push(row.amount)
      groups.get(key).tickets.push(ticket)
    }
  }
  for (const group of groups.values()) {
    const total = money(group.amounts.reduce((sum, value) => sum + num(value), 0))
    steps += 1
    if (Math.abs(total - num(group.row.target)) > 0.005) {
      add(section, 'error', 'Spread charge does not add up', `${group.row.name || group.row.key || group.row.field}: the loads carry ${usd(total)} but the total to spread is ${usd(group.row.target)} (tickets ${group.tickets.join(', ')}).`)
    }
  }

  if (lines.length) {
    const totals = M.summarize(lines)
    const growerSum = money(lines.reduce((sum, line) => sum + (line.growerAmount == null ? 0 : line.growerAmount), 0))
    const pgcilSum = money(lines.reduce((sum, line) => sum + num(line.pgcil.total), 0))
    steps += 3
    if (Math.abs(money(totals.growerTotal) - growerSum) > 0.011) {
      add(section, 'error', 'Totals do not reconcile', `${label} grower total is ${usd(totals.growerTotal)} but the loads add up to ${usd(growerSum)}.`)
    }
    if (Math.abs(money(totals.pgcil) - pgcilSum) > 0.011) {
      add(section, 'error', 'Totals do not reconcile', `${label} PGCIL total is ${usd(totals.pgcil)} but the loads add up to ${usd(pgcilSum)}.`)
    }
    const statement = M.commodityStatement(lines, statementOptions)
    const parts = ['grower', 'chopping', 'trucking', 'pgcil', 'other', 'shrink', 'interest'].reduce((sum, key) => sum + num(statement[key]?.total), 0)
    if (Math.abs(money(parts) - statement.allIn.total) > 0.011) {
      add(section, 'error', 'Totals do not reconcile', `${label} commodity statement all-in is ${usd(statement.allIn.total)} but its rows add up to ${usd(parts)}.`)
    }
    if (Math.abs(statement.grower.total - money(totals.growerTotal)) > 0.011) {
      add(section, 'error', 'Totals do not reconcile', `${label} commodity statement grower $ (${usd(statement.grower.total)}) differs from the CASS grower total (${usd(totals.growerTotal)}).`)
    }
    const rates = present.rates || {}
    const perTon = num(rates.packingPerTon) + num(rates.coveringPerTon) + num(rates.inoculantPerTon) + num(rates.labourPerTon)
    if (!(perTon > 0)) {
      add('pgcil', 'warn', 'PGCIL rates are $0', `${label} has ${lines.length} loads but packing, cover, inoculant, and labour are all $0 / ton. Fill in PGCIL math for ${label}.`, { link: { kind: 'screen', screen: 'pgcil', commodity } })
    }
    const truck = program.trucking || {}
    if (!(num(truck.flatPerLoad) || num(truck.adjustedTonRate) || num(truck.straightTonRate) || num(truck.perMile)) && lines.some((line) => line.truckingCompanyId)) {
      add('cpht', 'warn', 'Trucking rate is $0', `${label} loads have trucking companies, but the trucking rate is $0, so hauling settlements are $0.`, { link: { kind: 'screen', screen: 'pgcil', commodity } })
    }
    for (const hold of M.chopperHolds(lines)) {
      add('cpht', 'error', 'Choppers not payable', `${label}, ${hold.label}: ${hold.message}`, { link: { kind: 'screen', screen: 'settlements', commodity } })
    }
    if (commodity === 'alfalfa_silage') {
      for (const [key, service] of [['swathing', 'Swathing'], ['merging', 'Merging']]) {
        const byTon = new Map()
        for (const line of lines.flatMap((item) => item.chopperParts || [item])) {
          const rate = line.rateCard?.[key]
          if (M.F.needsAcreRate(rate)) byTon.set(line.chopperId || '', rate)
        }
        for (const [chopperId, rate] of byTon) {
          const who = byId(ctx.choppers, chopperId)?.name || 'Loads with no chopper'
          add('cpht', 'warn', `${service} is still per ton`, `${label}, ${who}: ${service.toLowerCase()} is saved at ${usd(rate.rate)} per ${rate.basis === 'straight_ton' ? 'straight' : 'adjusted'} ton, and loads are still figured that way. It is paid by the acre, so enter the $ / acre rate on CPHT.`, { link: { kind: 'screen', screen: 'haulers' } })
        }
      }
    }
    const unpaidChop = lines.filter((line) => line.chopperId && !line.chopperHold && !(num(line.pgcil.chopping) > 0) && line.payTons != null)
    if (unpaidChop.length) {
      add('cpht', 'warn', 'Chopping is $0', `${unpaidChop.length} ${label} load${unpaidChop.length === 1 ? ' has' : 's have'} a chopper but $0 chopping. Check the chopper's rates on CPHT or the PGCIL chopping rate.`, { link: { kind: 'screen', screen: 'haulers' } })
    }
  }
  shared.loads += lines.length
  shared.steps += steps
}

/* ----------------------------------- HMC ---------------------------------- */

function auditHmc(add, input, shared) {
  const loads = input.loads || []
  const contracts = input.contracts || []
  const growers = input.growers || []
  const settings = input.settings || {}
  if (!loads.length && !contracts.length) return
  let steps = 0
  const link = (load) => ({ kind: 'hmc-load', loadId: load.id || '', ticket: String(load.ticketNumber || '') })

  for (const [ticket, count] of duplicates(loads.map((load) => load.ticketNumber))) {
    add('hmc', 'error', 'Duplicate ticket number', `HMC ticket ${ticket} is on ${count} loads.`, { link: { kind: 'hmc-load', ticket } })
  }
  for (const contract of contracts) {
    const name = contract.name || 'An HMC contract'
    const grower = byId(growers, contract.growerId)
    if (!grower) add('growers', 'error', 'Contract grower not found', `${name} points at a grower that is no longer on file.`, { link: { kind: 'screen', screen: 'growers' } })
    const signed = PriceLock.isSigned(contract)
    const onIt = loads.filter((load) => load.contractId === contract.id)
    const unpaid = onIt.filter((load) => load.settledAs !== 'paid').length
    const inactive = contract.active === false
    if (inactive && !unpaid) continue
    const who = `${name}${grower ? ` (${grower.name})` : ''}`
    const open = grower ? { kind: 'grower', growerId: grower.id, commodity: 'hmc' } : null
    const missing = PriceLock.missingKeys(contract)
    if (missing.length) {
      add('hmc', 'error', 'Signed contract needs its paper price', `${who}: enter the price on the signed paper for ${missing.map((key) => PriceLock.describeKey(contract, key)).join(', ')}. ${unpaid ? `${unpaid} unpaid load${unpaid === 1 ? ' is' : 's are'} held until it is entered.` : 'No unpaid loads are waiting on it.'} Loads already paid are not changed.`, { link: open })
    }
    if (inactive) continue
    if (contract.priceLock && !signed && onIt.length) {
      add('hmc', 'warn', 'Contract with loads is not marked signed', `${who} has ${onIt.length} load${onIt.length === 1 ? '' : 's'} but is not marked signed, so its board prices are not locked and still move. Mark it signed under Growers.`, { link: open })
    }
    const problems = R.hmcRuleContractProblems(contract).filter((problem) => !(signed && problem.code === 'price' && missing.length))
    if (!problems.length) continue
    const mineLoads = loads.filter((load) => load.contractId === contract.id)
    const saved = mineLoads.length
      ? ` ${mineLoads.length} saved load${mineLoads.length === 1 ? ' is' : 's are'} on it (ticket${mineLoads.length === 1 ? '' : 's'} ${mineLoads.slice(0, 8).map((load) => load.ticketNumber || '?').join(', ')}${mineLoads.length > 8 ? ', …' : ''}); they were not changed or unfinalized.${R.hmcRuleContractPriced(contract) ? '' : ' Loads on a contract with no CME price are shown as UNPRICED and left out of the payout totals.'}`
      : ''
    const to = grower ? { kind: 'grower', growerId: grower.id, commodity: 'hmc' } : null
    const where = `${name}${grower ? ` (${grower.name})` : ''}`
    const total = problems.find((problem) => problem.code === 'total')
    if (total) {
      add('hmc', 'error', 'Pricing options do not add up to 100%', `${where}: ${total.message}. A load cannot be finalized on a contract until they add up to exactly 100%.${saved}`, { link: to })
    }
    const none = problems.find((problem) => problem.code === 'no-options')
    if (none) add('hmc', 'error', 'Contract has no pricing options', `${where} ${none.message}, so loads cannot be finalized on it and its saved loads are UNPRICED.${saved}`, { link: to })
    for (const problem of problems.filter((item) => ['price', 'share', 'due'].includes(item.code))) {
      const title = problem.code === 'price' ? 'Pricing option has no price' : problem.code === 'share' ? 'Pricing option has no share' : 'Pricing option has no payout date'
      add('hmc', 'error', title, `${where}: ${problem.message}. A load cannot be finalized on this contract until it is filled in.${saved}`, { link: to })
    }
  }

  const splitting = []
  for (const contract of contracts) {
    if (contract.active === false) continue
    const grower = byId(growers, contract.growerId)
    if (!grower) continue
    const owner = R.hmcRuleLandowner(contract, grower)
    if (!owner.on) continue
    const where = `${contract.name || 'An HMC contract'} (${grower.name})`
    const to = { kind: 'grower', growerId: grower.id, commodity: 'hmc' }
    if (owner.outOfRange) {
      add('hmc', 'error', 'Landowner percent is outside 0 to 100', `${where}: the landowner percent must be between 0 and 100. It is used as ${owner.percent}%.`, { link: to })
    }
    if (owner.percentMissing) {
      add('hmc', 'warn', 'Landowner split has no percent', `${where} has the landowner split on but no percent, so Settlements, the sheets, the portal and the payout calendar show "percent not set" and pay the grower 100%. Set the percent on the contract, or on the grower to cover all of the grower's contracts.`, { link: to })
    } else if (!owner.hasName) {
      add('hmc', 'warn', 'Landowner split has no landowner name', `${where} splits ${owner.percent}% to a landowner check but no landowner name is on the contract, the grower, or a field. The sheets print "Landowner".`, { link: to })
    }
    if (!owner.percentMissing) {
      const mine = loads.filter((load) => load.contractId === contract.id).length
      splitting.push(`${where}: ${owner.percent}% to ${owner.name} (percent from the ${owner.percentInherited ? 'grower' : 'contract'}${owner.flagInherited ? '' : ', split set on the contract'}), ${mine} saved load${mine === 1 ? '' : 's'}`)
    }
  }
  if (splitting.length) {
    add(
      'hmc',
      'info',
      'Landowner checks are calculated',
      `${splitting.length} contract${splitting.length === 1 ? '' : 's'} now show${splitting.length === 1 ? 's' : ''} a separate landowner check on Settlements, the settlement sheet, the progress sheet, the portal and the payout calendar. Fees come off before the split. Saved loads are not changed. ${splitting.join('; ')}.`,
    )
  }

  const canFigure = typeof input.calculateLoad === 'function'
  if (!canFigure && loads.length) {
    add('hmc', 'info', 'HMC math not checked', 'The HMC load math was not handed to Audit all, so only the entered fields were checked.')
  }
  const fees = T.hmcFees(settings)
  for (const load of loads) {
    const where = `HMC ${ticketLabel(load.ticketNumber).toLowerCase().replace(/^ticket/, 'ticket')}`
    const to = link(load)
    if (!String(load.ticketNumber ?? '').trim()) add('hmc', 'error', 'Missing ticket number', `An HMC load from ${load.date || 'an unknown date'} has no ticket number.`, { link: to })
    if (!String(load.date || '').trim()) add('hmc', 'warn', 'Missing date', `${where} has no date, so it is left out of interest and daily totals.`, { link: to })
    if (!load.growerId) add('hmc', 'error', 'No grower', `${where} has no grower.`, { link: to })
    else {
      const grower = byId(growers, load.growerId)
      if (!grower) add('hmc', 'error', 'Grower not found', `${where} points at a grower that is no longer on file.`, { link: to })
      else if (grower.active === false) add('hmc', 'warn', 'Inactive grower has loads', `${where} belongs to ${grower.name}, who is marked inactive.`, { link: to })
    }
    if (!(num(load.deliveredTons) > 0)) add('hmc', 'error', 'Missing or zero tons', `${where} has no delivered tons.`, { link: to })
    else if (num(load.tonsConvertedFromLb) > 0) {
      add('hmc', 'warn', 'Delivered tons converted from pounds', `${where}: ${R.hmcRuleTonsNote(load.tonsConvertedFromLb)} Check it against the scale ticket.`, { link: to })
    } else if (num(load.deliveredTons) > 60) {
      const tons = R.hmcRuleTons(load.deliveredTons)
      const entered = fixed(load.deliveredTons, 0)
      if (tons.fromLb) {
        add('hmc', 'error', 'Delivered tons look like pounds', `${where} has ${entered} delivered tons, more than one truck can carry. As pounds that is ${tons.tons} tons. The load still counts it as tons, so its pay is far too high.`, {
          link: to,
          fix: { loadId: load.id || '', field: 'deliveredTons', value: Number(load.deliveredTons), label: `Convert to ${tons.tons} tons` },
        })
      } else add('hmc', 'error', 'Delivered tons over one truck load', `${where}: ${R.hmcRuleTonsNote(load.deliveredTons)}`, { link: to })
    }
    const moisture = T.asFraction(load.testedMoisture)
    const moistureEntry = Number(load.testedMoisture)
    if (!(moisture > 0)) add('hmc', 'error', 'No moisture', `${where} has no tested moisture, so corrected tons and the premium are wrong.`, { link: to })
    else if (moistureEntry > 0 && moistureEntry <= 1) {
      const fixable = moistureEntry < 1
      const asPercent = Math.round(moistureEntry * 100 * 1e6) / 1e6
      add('hmc', 'error', 'Moisture entry is under 1%', `${where}: moisture ${load.testedMoisture} is read as ${pct(moistureEntry, 2)} now that entries are always percents. Before this update it was read as ${pct(moistureEntry * 100, 1)}.${fixable ? ` If ${asPercent}% is what was tested, convert it.` : ' Correct the moisture on the load.'}`, { link: to, fix: fixable ? { loadId: load.id || '', field: 'testedMoisture', value: asPercent, label: `Change to ${asPercent}` } : null })
    } else if (moisture < 0.12 || moisture > 0.45) add('hmc', 'warn', 'Moisture looks wrong', `${where} reads ${pct(moisture * 100)} moisture.`, { link: to })
    const fmEntry = Number(load.foreignMaterial)
    const fm = T.asFraction(load.foreignMaterial)
    if (fmEntry > 0 && fmEntry < 0.1) {
      const asPercent = Math.round(fmEntry * 100 * 1e6) / 1e6
      add('hmc', 'warn', 'Foreign material may be a fraction', `${where}: foreign material ${load.foreignMaterial} is read as ${pct(fmEntry, 3)} now that entries are always percents. Before this update it was read as ${pct(fmEntry * 100, 1)}. If ${asPercent}% was meant, convert it. Foreign material over 2% is docked from pay.`, { link: to, fix: { loadId: load.id || '', field: 'foreignMaterial', value: asPercent, label: `Change to ${asPercent}` } })
    } else if (fm > 0.02) {
      add('hmc', 'info', 'Foreign material over 2%', `${where} has ${pct(fm * 100)} foreign material. Exhibit B docks $0.05 a bushel for each point over 2%.`, { link: to })
    }
    if (R.hmcRuleOver(load.heatDamage, 1) > 0 && !['dock', 'reject'].includes(load.heatDecision) && !R.hmcRuleNoDocks(load)) {
      add('hmc', 'warn', 'Heat damage over 1%: dock or reject', `${where} has ${load.heatDamage}% heat damage. The office picks dock or reject on the load in the Load audit; it is docked $0.12 a bushel until then.`, { link: to })
    }
    if (!(num(load.testedBushelWeight) > 0)) add('hmc', 'warn', 'No bushel weight', `${where} has no tested bushel weight.`, { link: to })
    const mine = contracts.filter((contract) => contract.growerId === load.growerId)
    const picked = load.contractId ? byId(contracts, load.contractId) : null
    const onlyOne = mine.length === 1 ? mine[0] : null
    const pickIt = onlyOne ? { loadId: load.id, field: 'contractId', value: onlyOne.id, label: `Pick ${onlyOne.name || 'the grower’s contract'}` } : undefined
    if (load.contractId && !picked) {
      add('loadAudit', 'error', 'Picked contract not found', `${where} points at a contract that is gone, so it is unpriced: the Load audit and Dairy Analytics both leave it out of the dollars.`, { link: to, fix: pickIt })
    } else if (picked && load.growerId && picked.growerId !== load.growerId) {
      add('hmc', 'error', 'Contract belongs to another grower', `${where} is on ${picked.name || 'a contract'} for a different grower, so it is unpriced.`, { link: to, fix: pickIt })
    } else if (!load.contractId && load.growerId) {
      add('loadAudit', 'error', 'No contract picked on the load', `${where} has no contract picked${mine.length ? '' : ' and the grower has no HMC contract'}, so it is unpriced: the Load audit and Dairy Analytics both leave it out of the dollars.`, { link: to, fix: pickIt })
    }
    for (const key of ['padDock', 'pullOut']) {
      if (!T.feeOn(load, key)) continue
      const label = key === 'padDock' ? 'Pad dock' : 'Pull-out'
      const hasRate = key === 'padDock' ? fees.padDockPerLoad > 0 || fees.padDockRatePerTon > 0 : fees.pullOutPerLoad > 0
      if (hasRate) continue
      if (num(load[`${key}Fee`]) > 0) {
        add('loadAudit', 'info', `${label} uses the fee saved on the load`, `${where}: ${label.toLowerCase()} is on and no ${label.toLowerCase()} rate is set in Pricing Rules, so both the Load audit and Dairy Analytics charge the ${usd(load[`${key}Fee`])} saved on the load.`, { link: to })
      } else {
        add('loadAudit', 'warn', `${label} rate is $0`, `${where}: ${label.toLowerCase()} is on, but no rate is set in Pricing Rules and no fee is saved on the load.`, { link: to })
      }
    }
    if (canFigure) {
      const trace = T.traceHmcLoad({ ...input, load })
      steps += trace.steps.filter((step) => step.checked).length
      mathFindings(add, 'hmc', trace, to)
      if (trace.result && num(load.testedBushelWeight) > 0 && num(load.testedMoisture) > 0 && !trace.result.bushelWeightPass) {
        add('hmc', 'info', `Bushel weight under ${trace.result.lightLimit} lb`, `${where}: corrected bushel weight is ${fixed(trace.result.correctedBushelWeight, 2)} lb.`, { link: to })
      }
    }
  }

  if (canFigure && loads.length) {
    const [paidOn, asPaid] = R.hmcRulePaidView(contracts, loads)
    const rows = asPaid.map((load) => ({ load, ...T.hmcLoadResult(load, { ...input, contracts: paidOn }) }))
    const sumTons = rows.reduce((sum, row) => sum + (row.result.rejected ? 0 : num(row.load.deliveredTons)), 0)
    const sumCorrected = rows.reduce((sum, row) => sum + row.result.correctedTons, 0)
    const statement = M.hmcCommodityStatement({ loads: asPaid, contracts: paidOn, growers, settings, asOf: input.asOf })
    steps += 2
    if (Math.abs(statement.payTons - sumCorrected) > 0.01 || Math.abs(statement.wetTons - sumTons) > 0.01) {
      add('loadAudit', 'error', 'Load audit and Dairy Analytics tons differ', `Load audit: ${fixed(sumTons, 3)} delivered / ${fixed(sumCorrected, 3)} corrected tons. Dairy Analytics: ${fixed(statement.wetTons, 3)} / ${fixed(statement.payTons, 3)}. Dairy Analytics counts each pricing option's share of tons, so options that do not add up to 100% (or loads with no contract) change its tons.`, { link: { kind: 'screen', screen: 'audit' } })
    }
    const byContract = new Map()
    for (const row of rows) {
      const picked = row.contract && row.load.contractId && row.contract.id === row.load.contractId && row.contract.growerId === row.load.growerId
      if (!picked) continue
      if (!byContract.has(row.contract.id)) byContract.set(row.contract.id, { contract: row.contract, rows: [] })
      byContract.get(row.contract.id).rows.push(row)
    }
    for (const { contract, rows: mine } of byContract.values()) {
      const loadAudit = mine.reduce((sum, row) => {
        if (row.unpriced) return sum
        const charged = T.hmcLoadFees(row.load, settings)
        return sum + row.result.netPayout - charged.padDock - charged.pullOut
      }, 0)
      const dairy = M.hmcCommodityStatement({ loads: mine.map((row) => row.load), contracts: paidOn, growers, settings, asOf: input.asOf }).grower.total
      steps += 1
      if (Math.abs(dairy - loadAudit) > 1) {
        const grower = byId(growers, contract.growerId)
        add('loadAudit', 'error', 'Load audit and Dairy Analytics dollars differ', `${contract.name || 'HMC contract'}${grower ? ` (${grower.name})` : ''}: the Load audit has ${usd(loadAudit)} after fees for ${mine.length} load${mine.length === 1 ? '' : 's'}; Dairy Analytics has ${usd(dairy)} (${usd(dairy - loadAudit)} difference). Check that the pricing options add up to 100%.`, { link: { kind: 'hmc-load', loadId: mine[0].load.id || '', ticket: String(mine[0].load.ticketNumber || '') }, traceable: true })
      }
    }
  }
  shared.loads += loads.length
  shared.steps += steps
}

/* --------------------------- growers, CPHT, fields -------------------------- */

function auditShared(add, input) {
  const growers = input.growers || []
  for (const [name, count] of duplicates(growers.filter((grower) => grower && grower.active !== false).map((grower) => String(grower.name || '').trim().toLowerCase().replace(/\s+/g, ' ')))) {
    add('growers', 'warn', 'Duplicate grower name', `${count} active growers are named "${growers.find((grower) => sameText(grower.name, name))?.name || name}". Loads can match the wrong one.`, { link: { kind: 'screen', screen: 'growers' } })
  }
  for (const contract of input.cassContracts || []) {
    if (!contract || contract.active === false) continue
    if (!byId(growers, contract.growerId)) {
      add('growers', 'error', 'Contract grower not found', `A ${M.commodityLabel(contract.commodity)} contract${contract.harvestYear ? ` for ${contract.harvestYear}` : ''} points at a grower that is no longer on file.`, { link: { kind: 'screen', screen: 'growers' } })
    }
    if (contract.lastImport && contract.lastImport.at) {
      const grower = byId(growers, contract.growerId)
      const when = M.F.localDay(contract.lastImport.at)
      const changed = Array.isArray(contract.lastImport.changed) ? contract.lastImport.changed.join(', ') : ''
      add('growers', 'info', 'Contract changed by an import', `${grower ? grower.name : 'A grower'}'s ${M.commodityLabel(contract.commodity)} contract was changed by a contract import on ${when}${changed ? `: ${changed}` : ''}. Check it against the signed paper.`, { link: grower ? { kind: 'grower', growerId: grower.id, commodity: contract.commodity } : null })
    }
    if (M.isDryCorn(contract.commodity)) {
      if (!(num(contract.pricePerBu) > 0)) {
        const grower = byId(growers, contract.growerId)
        const fallback = num(input.cassPricing?.dry_corn?.dryCorn?.defaultPricePerBu)
        add('growers', fallback > 0 ? 'info' : 'warn', 'Contract has no price', `${grower ? grower.name : 'A grower'}'s ${M.commodityLabel(contract.commodity)} contract has no $ / bu${fallback > 0 ? `, so loads use the Pricing Rules default of ${usd(fallback, 4)}` : ' and Pricing Rules has no default'}.`, { link: grower ? { kind: 'grower', growerId: grower.id, commodity: contract.commodity } : null })
      }
      continue
    }
    if (!(num(contract.pricePerPayTon) > 0) && !(contract.commodity === 'alfalfa_silage' && contract.cuttings && Object.values(contract.cuttings).some((row) => num(row?.price) > 0))) {
      const grower = byId(growers, contract.growerId)
      const fallback = num(input.cassPricing?.[contract.commodity]?.growerPerPayTon)
      add('growers', fallback > 0 ? 'info' : 'warn', 'Contract has no price', `${grower ? grower.name : 'A grower'}'s ${M.commodityLabel(contract.commodity)} contract has no $ / pay ton${fallback > 0 ? `, so loads use the Pricing Rules default of ${usd(fallback)}` : ' and Pricing Rules has no default'}.`, { link: grower ? { kind: 'grower', growerId: grower.id, commodity: contract.commodity } : null })
    }
  }
  const report = M.fieldGroundReport({ silageContracts: input.cassContracts, hmcContracts: input.hmcContracts, growers })
  const seen = new Set()
  const reasons = {
    'same-crop': 'is contracted twice for the same crop',
    'duplicate-name': 'has the same field name twice for this grower and crop',
    'too-many': 'has more than four crops on the same ground',
    'needs-split': 'is shared by more than one crop but is not marked as a split field',
    acres: 'has more split acres than the legal piece',
  }
  for (const row of report.findings) {
    if (row.level !== 'block') continue
    const pair = [`${row.claim.contractId}|${row.claim.fieldId}`, `${row.other?.contractId}|${row.other?.fieldId}`].sort().join('~')
    const key = `${row.reason}|${pair}`
    if (seen.has(key)) continue
    seen.add(key)
    add('growers', 'warn', 'Field ground conflict', `${row.claim.name || 'A field'} (${row.claim.growerName}, ${M.commodityLabel(row.claim.commodity)}) ${reasons[row.reason] || row.reason}${row.other && row.other !== row.claim ? ` — also on ${row.other.growerName}'s ${M.commodityLabel(row.other.commodity)} contract` : ''}.`, { link: { kind: 'grower', growerId: row.claim.growerId, commodity: row.claim.commodity } })
  }
  const companies = input.truckingCompanies || []
  for (const unit of input.truckUnits || []) {
    if (!unit || unit.active === false || !unit.companyId) continue
    if (!byId(companies, unit.companyId)) add('cpht', 'error', 'Truck has no company', `Truck ${unit.truckNumber || '(no number)'} points at a trucking company that is no longer on file.`, { link: { kind: 'screen', screen: 'haulers' } })
  }
  const hmcPgcil = input.hmcSettings?.pgcil || {}
  const hmcRate = ['packingPerTon', 'grindingPerTon', 'coveringPerTon', 'inoculantPerTon', 'labourPerTon', 'electricityPerTon'].reduce((sum, key) => sum + num(hmcPgcil[key]), 0)
  if ((input.hmcLoads || []).length && !(hmcRate > 0)) {
    add('pgcil', 'info', 'HMC PGCIL is $0', 'HMC has loads but every Dairy Analytics PGCIL $ / ton is $0, so the HMC statement carries no PGCIL cost.', { link: { kind: 'screen', screen: 'dairy' } })
  }
}

const SECTION_LABEL = {
  hmc: 'HMC harvest',
  loadAudit: 'Load audit',
  growers: 'Growers and contracts',
  cpht: 'CPHT',
  pgcil: 'PGCIL',
  rfv: 'RFV pricing & CME',
}

function auditRfv(add, input, shared) {
  if (!input.rfv) return false
  const evaluated = Rfv.evaluateRfv(input.rfv, input.cmeMarket)
  const issues = Rfv.validateRfvState(evaluated)
  const link = { kind: 'screen', screen: 'rfv' }
  shared.steps += evaluated.rows.length
  for (const issue of issues) {
    const severity = issue.title === 'No CME corn price fetched for RFV pricing' ? 'info' : issue.severity
    add('rfv', severity, issue.title, issue.message, { link })
  }
  const eff = evaluated.effective
  if (eff.priced && !eff.stale && eff.mode === 'auto') {
    add(
      'rfv',
      'info',
      'CME December corn quote loaded',
      `${eff.contract.symbol} is $${Number(eff.cornPricePerBu).toFixed(4)}/bu from ${eff.sourceLabel}${eff.updatedAt ? ` (${eff.updatedAt})` : ''}.`,
      { link },
    )
  }
  return true
}

function sectionLabel(id) {
  if (id.startsWith('cass:')) return `CASS · ${M.commodityLabel(id.slice(5))}`
  return SECTION_LABEL[id] || id
}

/**
 * @param {object} input
 * @param {Object<string, object>} input.cassContexts  presentHarvest context per CASS commodity
 * @param {object} input.hmc  { loads, contracts, growers, settings (dairySettings) }
 * @param {object[]} input.growers
 * @param {object[]} [input.truckUnits]
 * @param {object[]} [input.truckingCompanies]
 * @param {Function} [input.calculateLoad]  the main window's HMC load math
 * @param {Function} [input.tranchePrice]
 * @param {string} [input.asOf]
 */
function auditAll(input = {}) {
  const { findings, add } = findingList()
  const shared = { loads: 0, steps: 0 }
  const settings = input.hmc?.settings || {}
  const statementOptions = {
    shrinkPercent: settings.feedShrinkPercent,
    annualInterestPercent: settings.interest?.annualRatePercent,
    dayCountBasis: settings.interest?.dayCountBasis,
    asOf: input.asOf,
  }
  const sections = []
  const contexts = input.cassContexts || {}
  for (const commodity of M.CASS_IDS) {
    const ctx = contexts[commodity]
    if (!ctx || !(ctx.harvest?.loads || []).length) continue
    sections.push(`cass:${commodity}`)
    auditCassCommodity(add, { ...ctx, commodity }, shared, statementOptions)
  }
  const parked = input.heldLoads || {}
  for (const [commodity, tickets] of Object.entries(parked)) {
    if (!tickets || !tickets.length) continue
    const name = commodity === 'hmc' ? 'High Moisture Corn' : M.commodityLabel(commodity)
    add(
      'growers',
      'info',
      'Loads waiting for a grower / field',
      `${tickets.length} ${name} load${tickets.length === 1 ? '' : 's'} (ticket${tickets.length === 1 ? '' : 's'} ${tickets.slice(0, 8).join(', ')}${tickets.length > 8 ? ', …' : ''}) ${tickets.length === 1 ? 'is' : 'are'} flagged Needs grower / field${commodity === 'hmc' ? ' or needs moisture and bushel weight' : ''}. They are left out of this audit until ${commodity === 'hmc' ? 'they are finished and' : 'a grower is'} assigned on Harvest Day.`,
    )
  }
  const hmc = input.hmc || {}
  if ((hmc.loads || []).length || (hmc.contracts || []).length) sections.push('hmc', 'loadAudit')
  auditHmc(add, { ...hmc, growers: input.growers || hmc.growers, calculateLoad: input.calculateLoad, tranchePrice: input.tranchePrice, asOf: input.asOf }, shared)
  const cassContracts = Object.values(contexts)[0]?.contracts || []
  const cassPricing = Object.fromEntries(Object.entries(contexts).map(([id, ctx]) => [id, M.normalizePricing(id, ctx.pricing)]))
  auditShared(add, {
    growers: input.growers,
    cassContracts,
    cassPricing,
    hmcContracts: hmc.contracts,
    hmcLoads: hmc.loads,
    hmcSettings: settings,
    truckUnits: input.truckUnits,
    truckingCompanies: input.truckingCompanies,
  })
  for (const id of ['growers', 'cpht', 'pgcil']) sections.push(id)
  if (auditRfv(add, input, shared)) sections.push('rfv')
  for (const finding of findings) if (!sections.includes(finding.section)) sections.push(finding.section)
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  const count = (severity, list = findings) => list.filter((row) => row.severity === severity).length
  const grouped = sections.map((id) => {
    const mine = findings.filter((row) => row.section === id)
    const byTitle = new Map()
    for (const row of mine) {
      if (!byTitle.has(row.title)) byTitle.set(row.title, { title: row.title, severity: row.severity, findings: [] })
      byTitle.get(row.title).findings.push(row)
    }
    return {
      id,
      label: sectionLabel(id),
      errors: count('error', mine),
      warnings: count('warn', mine),
      notes: count('info', mine),
      groups: [...byTitle.values()].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.title.localeCompare(b.title)),
    }
  })
  const errors = count('error')
  const warnings = count('warn')
  return {
    status: errors ? 'fail' : warnings ? 'warn' : 'pass',
    errors,
    warnings,
    notes: count('info'),
    loadsChecked: shared.loads,
    stepsChecked: shared.steps,
    sections: grouped,
    findings,
  }
}

module.exports = { auditAll, sectionLabel }
