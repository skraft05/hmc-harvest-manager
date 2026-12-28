/**
 * What Dairy Analytics counts: every load in the app, once, for every commodity
 * on the one commodity list, whatever the load is still missing.
 *
 * A load always counts in loads, and in tons when it has them. A figure that
 * needs another value (average moisture, pay tons, bushels, dollars) is worked
 * out from the loads that have it and says how many do not, so a blank is never
 * read as zero.
 *
 * Loads on a waiting list are counted here and nowhere else. They have no
 * dollars until they are finished. Settlements, exports, QuickBooks, and the
 * printed statement read the finished loads only and do not use this file.
 */

'use strict'

const M = require('./cassMath.cjs')
const { COMMODITIES, commodityById } = require('./commodities.cjs')
const { hmcKey, digitsKey } = require('./scaleImport.cjs')
const { hmcRuleContractPriced, hmcRuleEntryFraction, hmcRulePaidContract, hmcRuleRejected } = require('./hmcRules.cjs')

const NOT_ENTERED = 'Not entered'

/** Why a figure leaves a load out, in the words shown on screen. */
const REASONS = {
  tons: 'missing tons',
  moisture: 'missing moisture',
  bushelWeight: 'missing bushel weight',
  payRule: 'missing a pay ton rule for the commodity',
  price: 'missing a contract price',
  miles: 'missing field miles',
  acres: 'missing field acres',
  chopperSplit: 'missing how the choppers share the field',
  waiting: 'still on the waiting list',
}

const COSTS = ['grower', 'chopping', 'trucking', 'pgcil', 'other']

const text = (value) => String(value ?? '').trim()
const positive = (value) => (Number(value) > 0 ? Number(value) : null)
const day = (value) => (/^\d{4}-\d{2}-\d{2}/.test(text(value)) ? text(value).slice(0, 10) : '')
const total = (list, pick) => list.reduce((sum, item) => sum + pick(item), 0)
const same = (needs) => Object.fromEntries(COSTS.map((key) => [key, needs]))

/** Bushels are a grain figure. Silage and haylage have none, so they are not missing there. */
const isGrain = (id) => !commodityById(id)?.cass || M.isDryCorn(id)

/** Who or what a load belongs to in a table. `known` is false when nothing was entered. */
function party(id, name, fallback = '') {
  const label = text(name) || text(fallback)
  return label ? { key: text(name) ? `id:${text(id) || label.toLowerCase()}` : `name:${label.toLowerCase()}`, label, known: true } : { key: '', label: NOT_ENTERED, known: false }
}

const nameOf = (list, id) => (id ? (list || []).find((item) => item.id === id)?.name || '' : '')

function truckOf(number, hauler) {
  const key = M.truckKey(number)
  if (!key) return party('', '')
  return { key: `${key}|${hauler.key}`, label: hauler.known ? `${text(number)} · ${hauler.label}` : text(number), known: true, number: key }
}

/** The dollars of a CASS load that are not known yet, by cost. */
function cassNeeds(line, program, field, waiting) {
  if (waiting) return same(['waiting'])
  const base = [...(line.wetTons > 0 ? [] : ['tons']), ...(line.moisturePct > 0 ? [] : ['moisture'])]
  if (!base.length && line.payTons == null) base.push('payRule')
  const needs = Object.fromEntries(COSTS.map((key) => [key, [...base]]))
  if (!(line.growerPrice > 0)) needs.grower.push('price')
  const noMiles = line.miles == null
  const noAcres = !(Number(line.spreadAcres ?? field?.acres) > 0)
  const byAcre = (service) => service?.basis === 'acre' && service.rate > 0
  const extras = (program.extras || []).filter((row) => row.rate > 0 || row.perMile > 0)
  const { trucking, fuelSurcharge } = program
  const perMile = (trucking.mode.endsWith('_miles') && trucking.perMile > 0) || (fuelSurcharge.basis === 'mile' && fuelSurcharge.rate > 0)
  if (noMiles && perMile) needs.trucking.push('miles')
  const cards = line.chopperParts ? line.chopperParts.map((part) => part.rateCard) : [line.rateCard]
  if (line.chopperHold) {
    needs.chopping.push('chopperSplit')
    if (line.chopperHold.other) needs.other.push('chopperSplit')
  } else if (noAcres && cards.some((card) => byAcre(card?.chopping))) needs.chopping.push('acres')
  if (noMiles && extras.some((row) => /mile/.test(row.method) || (row.method === 'percent_trucking' && perMile))) needs.other.push('miles')
  if (noAcres && (cards.some((card) => byAcre(card?.swathing) || byAcre(card?.merging)) || extras.some((row) => row.method === 'acre'))) needs.other.push('acres')
  return needs
}

/** One commodity kept in the CASS book, with its parked loads. */
function cassLoads(id, { cass, growers, truckUnits, truckingCompanies, programFor }) {
  const harvest = cass.harvests?.[id] || {}
  const saved = new Set((harvest.loads || []).map((load) => text(load.ticketNumber)).filter(Boolean))
  const held = new Map((harvest.held || []).filter((entry) => entry.row && !saved.has(text(entry.ticketNumber))).map((entry) => [text(entry.ticketNumber), entry]))
  const present = (part) =>
    M.presentHarvest({
      commodity: id,
      harvest: part,
      program: programFor(id),
      pricing: cass.pricing?.[id],
      contracts: cass.contracts,
      growers,
      fields: cass.fields,
      truckUnits,
      truckingCompanies,
      choppers: cass.choppers,
      pileScales: cass.pileScales,
      homeLocation: cass.homeLocation,
    })
  // Parked loads are figured apart, so they never share in the finished loads' costs.
  const parked = {
    ...harvest,
    loads: [...held.values()].map((entry) => ({ ...entry.row, ticketNumber: text(entry.ticketNumber) })),
    assign: Object.fromEntries([...held].map(([ticket, entry]) => [ticket, { ...entry.assign, fieldId: entry.fieldId || '', ...(entry.contractId ? { contractId: entry.contractId } : {}) }])),
  }
  const read = ({ lines, program }, loads, waiting) => {
    const fieldNames = new Map(loads.map((load) => [text(load.ticketNumber), load.fieldName]))
    const testWeights = new Map(loads.map((load) => [text(load.ticketNumber), load.testWeightLbsBu]))
    return lines.map((line) => {
      const ticket = text(line.ticketNumber)
      const tons = positive(line.wetTons)
      const moisturePct = positive(line.moisturePct)
      const growerId = (waiting && held.get(ticket)?.growerId) || line.growerId
      const hauler = party(line.truckingCompanyId, nameOf(truckingCompanies, line.truckingCompanyId), line.haulerName)
      const field = (cass.fields || []).find((item) => item.id === line.fieldId)
      return {
        commodity: id,
        waiting,
        source: line,
        ticketNumber: ticket,
        day: day(line.arrivedAt),
        tons,
        moisturePct,
        bushelWeight: isGrain(id) ? positive(testWeights.get(ticket)) : null,
        payTons: tons && moisturePct ? positive(line.payTons) : null,
        weight: tons || 0,
        bushels: tons && moisturePct ? positive(line.dryCorn?.correctedBushels) : null,
        overCap: Boolean(line.overCap),
        grower: party(growerId, nameOf(growers, growerId), line.customer),
        field: party(line.fieldId, line.fieldName, fieldNames.get(ticket)),
        hauler,
        truck: truckOf(line.truckNumber, hauler),
        needs: cassNeeds(line, program, field, waiting),
      }
    })
  }
  return [...read(present(harvest), harvest.loads || [], false), ...(held.size ? read(present(parked), parked.loads, true) : [])]
}

/** High Moisture Corn: the finished loads in the main store, and the Harvest Day waiting list. */
function mainLoads(id, { cass, hmcLoads, hmcContracts, growers, truckingCompanies }) {
  // The office turned a rejected load away, so it is not in the pile.
  const all = hmcLoads || []
  const loads = all.filter((load) => !hmcRuleRejected(load))
  const seen = new Set(all.map((load) => hmcKey(load.ticketNumber)))
  const seenDigits = new Set(all.map((load) => digitsKey(load.ticketNumber)).filter(Boolean))
  const waiting = []
  for (const entry of cass.harvests?.[id]?.held || []) {
    const key = hmcKey(entry.ticketNumber)
    // Only a ticket waiting without its letters can be a lettered load already saved.
    if (seen.has(key) || (key === digitsKey(entry.ticketNumber) && seenDigits.has(key))) continue
    seen.add(key)
    waiting.push({ ...entry.load, ticketNumber: entry.ticketNumber, growerId: entry.growerId || entry.load?.growerId || '', contractId: entry.contractId || '', fieldId: entry.fieldId || entry.load?.scaleFieldId || '' })
  }
  const matched = new Map()
  const growerIdOf = (load) => {
    if (load.growerId || !load.scaleCustomer) return load.growerId || ''
    if (!matched.has(load.scaleCustomer)) matched.set(load.scaleCustomer, M.bestGrower(load.scaleCustomer, growers)?.id || '')
    return matched.get(load.scaleCustomer)
  }
  const read = (load, isWaiting) => {
    const tons = positive(load.deliveredTons)
    const fraction = hmcRuleEntryFraction(load.testedMoisture ?? load.moisturePct)
    const moisture = fraction > 0 ? fraction : null
    const correctedTons = tons && moisture ? tons * (1 - (moisture - 0.155)) : null
    const growerId = growerIdOf(load)
    const contract = hmcRulePaidContract((hmcContracts || []).find((item) => item.id && item.id === load.contractId && item.growerId === load.growerId), load)
    const needs = isWaiting ? ['waiting'] : [...(tons ? [] : ['tons']), ...(moisture ? [] : ['moisture']), ...(contract && hmcRuleContractPriced(contract) ? [] : ['price'])]
    const hauler = party(load.truckingCompanyId, nameOf(truckingCompanies, load.truckingCompanyId), load.truckingCompanyName || load.haulerName)
    const fieldName = nameOf(contract?.fields, load.fieldId) || nameOf(cass.fields, load.fieldId)
    return {
      commodity: id,
      waiting: isWaiting,
      source: load,
      ticketNumber: text(load.ticketNumber),
      day: day(load.date || load.receivedAt || load.createdAt),
      tons,
      moisturePct: moisture == null ? null : moisture * 100,
      bushelWeight: positive(load.testedBushelWeight),
      payTons: correctedTons,
      weight: correctedTons || 0,
      bushels: correctedTons == null ? null : correctedTons * 35.71,
      overCap: false,
      grower: party(growerId, nameOf(growers, growerId), load.scaleCustomer),
      field: party(load.fieldId, fieldName, load.scaleFieldName || load.fieldName),
      hauler,
      truck: truckOf(load.truckNumber, hauler),
      // The HMC harvest has no chopping, trucking, or other cost of its own.
      needs: { grower: needs, chopping: null, trucking: null, pgcil: needs, other: null },
    }
  }
  return [...loads.map((load) => read(load, false)), ...waiting.map((load) => read(load, true))]
}

/** Every load of one commodity, finished or waiting, each once. */
function loadsOf(id, input) {
  return commodityById(id)?.cass ? cassLoads(id, input) : mainLoads(id, input)
}

/** { commodity: loads } for the whole commodity list. */
function everyLoad(input) {
  return Object.fromEntries(COMMODITIES.map(({ id }) => [id, loadsOf(id, input)]))
}

/** How many of `loads` a figure leaves out, and what they are missing. */
function leftOut(loads, needsOf) {
  const reasons = {}
  let count = 0
  for (const load of loads) {
    const needs = needsOf(load)
    if (!needs?.length) continue
    count += 1
    for (const need of needs) reasons[need] = (reasons[need] || 0) + 1
  }
  return { of: loads.length, missing: count, reasons }
}

/** "3 of 10 loads missing moisture", or '' when every load is in the figure. */
function missingText(figure) {
  if (!figure?.missing) return ''
  const count = (n) => n.toLocaleString('en-US')
  const start = `${count(figure.missing)} of ${count(figure.of)} load${figure.of === 1 ? '' : 's'}`
  const reasons = Object.entries(figure.reasons)
  if (reasons.length === 1) return `${start} ${REASONS[reasons[0][0]]}`
  return `${start} left out: ${reasons.map(([key, n]) => `${count(n)} ${REASONS[key]}`).join(', ')}`
}

/** A figure from the loads that have every value it needs, null when none do. */
function figure(loads, needsOf, valueOf) {
  const used = loads.filter((load) => !needsOf(load).length)
  return { value: used.length ? valueOf(used) : null, used: used.length, ...leftOut(loads, needsOf) }
}

const need = (load, ...keys) => keys.filter((key) => load[{ tons: 'tons', moisture: 'moisturePct', bushelWeight: 'bushelWeight' }[key]] == null)

function needsPayTons(load) {
  const needs = need(load, 'tons', 'moisture')
  return needs.length || load.payTons != null ? needs : ['payRule']
}

/** The statement of some finished loads of one commodity, by the same math as the printed one. */
function statementOf(id, loads, { hmcContracts, growers, dairySettings, statementOptions }) {
  const rows = loads.map((load) => load.source)
  return commodityById(id)?.cass
    ? M.commodityStatement(rows, statementOptions)
    : M.hmcCommodityStatement({ loads: rows, contracts: hmcContracts, growers, settings: dairySettings, asOf: statementOptions?.asOf })
}

const rate = (value, over) => (value != null && over > 0 ? value / over : null)

/** Everything missing before a load's full cost is known. */
const allNeeds = (load) => [...new Set(COSTS.flatMap((key) => load.needs[key] || []))]

function costFigure(value, used, out) {
  const payTons = total(used, (load) => load.payTons || 0)
  const tons = total(used, (load) => load.tons || 0)
  const dmPounds = total(used, (load) => (load.tons || 0) * (1 - (load.moisturePct || 0) / 100) * 2000)
  return { value, used: used.length, ...out, payTons, tons, dmPounds, perPayTon: rate(value, payTons), perWetTon: rate(value, tons), perDmPound: rate(value, dmPounds) }
}

/**
 * The dollars of one commodity's loads. Each cost uses the loads it is known
 * for. Shrink, interest, and all-in use only the loads with every cost known,
 * so an all-in $ / ton never has tons without their dollars in it.
 */
function costsOf(id, loads, input) {
  const out = {}
  for (const key of COSTS) {
    const tracked = loads.filter((load) => load.needs[key])
    const used = tracked.filter((load) => !load.needs[key].length)
    out[key] = costFigure(used.length ? statementOf(id, used, input)[key].total : null, used, leftOut(tracked, (load) => load.needs[key]))
  }
  const complete = loads.filter((load) => !allNeeds(load).length)
  const statement = complete.length ? statementOf(id, complete, input) : null
  for (const key of ['shrink', 'interest', 'allIn']) out[key] = costFigure(statement ? statement[key].total : null, complete, leftOut(loads, allNeeds))
  return out
}

const COST_LINES = [
  ['Grower', 'growerTotal', 'grower'],
  ['Chopping', 'chopping', 'chopping'],
  ['Swathing', 'swathing', 'other'],
  ['Merging', 'merging', 'other'],
  ['Support vehicles', 'supportVehicles', 'other'],
  ['Other', 'other', 'other'],
  ['Trucking', 'trucking', 'trucking'],
  ['Fuel surcharge', 'fuelSurcharge', 'trucking'],
  ['Packing', 'packing', 'pgcil'],
  ['Cover', 'cover', 'pgcil'],
  ['Inoculant', 'inoculant', 'pgcil'],
  ['Labour', 'labour', 'pgcil'],
]

/** Each cost of a CASS commodity on its own line. Share is of the loads with every cost known. */
function costLines(loads) {
  const known = (list) => M.summarize(list.map((load) => load.source))
  const all = loads.filter((load) => !allNeeds(load).length)
  const complete = known(all)
  const lines = COST_LINES.map(([label, name, cost]) => {
    const needsOf = (load) => load.needs[cost]
    const used = loads.filter((load) => !needsOf(load).length)
    const value = used.length ? known(used)[name] : null
    return { label, optional: cost === 'other', ...costFigure(value, used, leftOut(loads, needsOf)), share: complete.allIn > 0 ? (complete[name] / complete.allIn) * 100 : null }
  })
  return { lines, allIn: costFigure(all.length ? complete.allIn : null, all, leftOut(loads, allNeeds)) }
}

function addCosts(list) {
  const out = {}
  for (const key of [...COSTS, 'shrink', 'interest', 'allIn']) {
    const parts = list.map((costs) => costs[key])
    const known = parts.filter((part) => part.value != null)
    const add = (name) => total(parts, (part) => part[name])
    const value = known.length ? M.money(total(known, (part) => part.value)) : null
    const reasons = {}
    for (const part of parts) for (const [name, n] of Object.entries(part.reasons)) reasons[name] = (reasons[name] || 0) + n
    out[key] = { value, used: add('used'), of: add('of'), missing: add('missing'), reasons, payTons: add('payTons'), tons: add('tons'), dmPounds: add('dmPounds'), perPayTon: rate(value, add('payTons')), perWetTon: rate(value, add('tons')), perDmPound: rate(value, add('dmPounds')) }
  }
  return out
}

/** Loads, tons, and averages. Counts every load; each average says how many it leaves out. */
function countsOf(loads) {
  const grain = loads.filter((load) => isGrain(load.commodity))
  const distinct = (list) => new Set(list.filter(Boolean)).size
  const weighted = (used, pick) => total(used, (load) => pick(load) * load.weight) / total(used, (load) => load.weight)
  const avgMoisture = figure(loads, (load) => need(load, 'tons', 'moisture'), (used) => weighted(used, (load) => load.moisturePct))
  return {
    loads: loads.length,
    waiting: loads.filter((load) => load.waiting).length,
    tons: figure(loads, (load) => need(load, 'tons'), (used) => total(used, (load) => load.tons)),
    payTons: figure(loads, needsPayTons, (used) => total(used, (load) => load.payTons)),
    avgMoisture,
    avgDryMatter: { ...avgMoisture, value: avgMoisture.value == null ? null : 100 - avgMoisture.value },
    bushels: figure(grain, (load) => need(load, 'tons', 'moisture'), (used) => total(used, (load) => load.bushels || 0)),
    avgBushelWeight: figure(grain, (load) => need(load, 'tons', 'bushelWeight'), (used) => total(used, (load) => load.bushelWeight * load.tons) / total(used, (load) => load.tons)),
    grain: grain.length > 0,
    overCap: loads.filter((load) => load.overCap).length,
    days: distinct(loads.map((load) => load.day)),
    growers: distinct(loads.map((load) => load.grower.key)),
    trucks: distinct(loads.map((load) => load.truck.number)),
    notEntered: Object.fromEntries(['grower', 'field', 'hauler', 'truck'].map((key) => [key, loads.filter((load) => !load[key].known).length])),
  }
}

/**
 * Loads grouped by grower, field, hauler, truck, or day. Loads with nothing
 * entered are one "Not entered" row, always last.
 */
function groupLoads(id, loads, by, input) {
  const groups = new Map()
  for (const load of loads) {
    const at = by === 'day' ? { key: load.day, label: load.day || NOT_ENTERED, known: Boolean(load.day) } : load[by]
    if (!groups.has(at.key)) groups.set(at.key, { ...at, loads: [] })
    groups.get(at.key).loads.push(load)
  }
  return [...groups.values()]
    .map((group) => ({ key: group.key, label: group.label, known: group.known, counts: countsOf(group.loads), costs: costsOf(id, group.loads, input) }))
    .sort((a, b) => Number(b.known) - Number(a.known) || (by === 'day' ? a.label.localeCompare(b.label) : (b.counts.tons.value || 0) - (a.counts.tons.value || 0) || a.label.localeCompare(b.label)))
}

/** Every commodity on the list, and one total. A commodity with no loads keeps its row. */
function analyze(input) {
  const byCommodity = everyLoad(input)
  const rows = COMMODITIES.map(({ id }) => ({ id, loads: byCommodity[id], counts: countsOf(byCommodity[id]), costs: costsOf(id, byCommodity[id], input) }))
  return { rows, total: { counts: countsOf(rows.flatMap((row) => row.loads)), costs: addCosts(rows.map((row) => row.costs)) } }
}

module.exports = { NOT_ENTERED, REASONS, loadsOf, everyLoad, countsOf, costsOf, costLines, groupLoads, analyze, missingText, isGrain }
