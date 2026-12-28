/**
 * What saved scale loads still need: hauler companies, growers, fields, and
 * trucks the app does not have, and the values the scale does not know. Each
 * distinct thing is asked once, however many loads and commodities it is on.
 * Nothing is created from here; a person adds or matches each one. Haulers and
 * trucks the file names already have profiles by then (scaleHaulers.cjs).
 *
 * A match is kept as `scaleAliases` on the grower, company, truck, or field, so
 * the same spelling is known on every load and in the next file (cassMath.cjs).
 * All of it is worked out from the saved loads, so it can be left and resumed.
 */

'use strict'

const M = require('./cassMath.cjs')
const { COMMODITIES, commodityById, customerWithoutCommodity, plainWords } = require('./commodities.cjs')
const { moistureProblem } = require('./moistureLimits.cjs')

const KINDS = ['haulers', 'growers', 'fields', 'trucks']

const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
const nameKey = (value) => text(value).toLowerCase()
const isSettled = (assigned) => Boolean(assigned?.settled || assigned?.settledAt)
const isBlank = (value) => !(Number(value) > 0)

/** A load in the CASS book as a row to check. */
function rowOf(load, commodity, assigned = {}) {
  return {
    commodity,
    ticketNumber: text(load.ticketNumber),
    arrivedAt: load.arrivedAt || '',
    customer: text(load.customer),
    haulerName: text(load.haulerName),
    truckNumber: text(load.truckNumber),
    fieldName: text(load.fieldName),
    contractId: assigned?.contractId || '',
    pinned: M.chosenContractId(assigned, commodity) !== undefined,
    growerId: '',
    fieldId: assigned?.fieldId || '',
    companyId: assigned?.truckingCompanyId || '',
  }
}

/** A waiting ticket as a row to check. */
function waitingRow(entry, commodity) {
  const load = entry.load || {}
  return {
    ...rowOf({ ...load, ticketNumber: entry.ticketNumber, customer: load.scaleCustomer, arrivedAt: load.createdAt }, commodity),
    growerId: entry.growerId || '',
    fieldId: entry.fieldId || load.scaleFieldId || '',
    companyId: load.truckingCompanyId || '',
  }
}

/** Every load that came from a scale file and is not settled, of one commodity or of all. */
function savedRows(cass, commodity = '') {
  const rows = []
  for (const { id, cass: listed } of COMMODITIES) {
    if (commodity && commodity !== id) continue
    const harvest = cass.harvests?.[id] || {}
    if (listed) {
      for (const load of harvest.loads || []) {
        const assigned = harvest.assign?.[text(load.ticketNumber)]
        if (load.importCommodity && !isSettled(assigned)) rows.push(rowOf(load, id, assigned))
      }
    } else for (const entry of harvest.held || []) if (entry.fromScale) rows.push(waitingRow(entry, id))
  }
  return rows
}

/** The field a name in the file's field column means, by its name or a name matched to it before. */
function fieldNamed(name, fields, growerId = '') {
  if (!text(name)) return null
  const key = M.fieldNameKey(name)
  const hits = (fields || []).filter((field) => field && field.active !== false && (M.fieldNameKey(field.name) === key || M.knownAs(field, name)))
  const mine = growerId ? hits.filter((field) => field.growerId === growerId) : []
  if (mine.length === 1) return mine[0]
  const open = growerId ? hits.filter((field) => !field.growerId) : hits
  return open.length === 1 ? open[0] : null
}

/**
 * Looks each row up in the app. Loads repeat the same few customers, haulers,
 * and trucks, so each answer is worked out once.
 * @param {{ growers, contracts, companies, units, fields, pricing }} ctx
 */
function lookup(ctx) {
  const seen = new Map()
  const once = (key, find) => {
    if (!seen.has(key)) seen.set(key, find())
    return seen.get(key)
  }
  const { growers = [], contracts = [], companies = [], units = [], fields = [], pricing = {} } = ctx
  const year = (row) => String(row.arrivedAt).slice(0, 4)
  const live = (item) => item && item.active !== false
  const growerId = (row) =>
    once(`g|${row.commodity}|${year(row)}|${row.customer}|${row.growerId}|${row.pinned ? row.contractId : '-'}`, () => {
      if (row.growerId) return growers.some((grower) => grower.id === row.growerId) ? row.growerId : ''
      const match = !row.pinned && M.isCass(row.commodity) ? M.matchContract(row, contracts, growers, row.commodity) : { contract: null, candidates: [] }
      const contract = row.pinned ? contracts.find((item) => item.id === row.contractId) : match.contract
      return contract?.growerId || M.bestGrower(row.customer, growers)?.id || M.sharedGrower(match.candidates)
    })
  const field = (row) =>
    once(`f|${year(row)}|${row.customer}|${row.fieldName}|${row.fieldId}|${growerId(row)}`, () => {
      if (row.fieldId) return fields.find((item) => item.id === row.fieldId && live(item)) || (row.commodity && !M.isCass(row.commodity) ? { id: row.fieldId } : null)
      return fieldNamed(row.fieldName, fields, growerId(row)) || M.lineMiles(row, fields, year(row), {}, []).field || null
    })
  const company = (name) => once(`c|${nameKey(name)}`, () => companies.find((item) => live(item) && M.isNamed(item, name)) || null)
  const companyId = (row) => row.companyId || (row.haulerName ? company(row.haulerName)?.id : field(row)?.truckingCompanyId || pricing[row.commodity]?.defaultTruckingCompanyId) || ''
  const truck = (row) =>
    once(`t|${row.truckNumber}|${companyId(row)}|${row.haulerName ? 1 : 0}`, () => {
      const hits = units.filter((unit) => live(unit) && unit.companyId && M.isTruck(unit, row.truckNumber))
      const owner = companyId(row)
      return owner ? hits.find((unit) => unit.companyId === owner) || null : row.haulerName ? null : hits[0] || null
    })
  return {
    growerId,
    companyId,
    missing: (row) => ({
      hauler: !companyId(row) && (Boolean(row.haulerName) || !(row.truckNumber && truck(row))),
      grower: !growerId(row),
      field: !field(row),
      truck: Boolean(row.truckNumber) && !truck(row),
    }),
  }
}

/** Words that belong to the grower's name when nothing else is left. */
const COMPANY_WORDS = /^(farms?|ranch|bros|brothers|dairy|dairies|cattle|ag|llc|inc|co|&|and)[.,]*$/i

/** What is left of the customer after the grower's name: "Test Farm North 40" is the field "North 40". */
function fieldSuggestion(customer, growerName) {
  const known = new Set(text(growerName).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean))
  const words = customerWithoutCommodity(customer).split(' ')
  const left = words.filter((word) => !known.has(word.toUpperCase().replace(/[^A-Z0-9]+/g, '')))
  const isField = left.some((word) => !COMPANY_WORDS.test(word))
  return isField && (left.length < words.length || !known.size) ? left.join(' ') : ''
}

/**
 * The questions to ask, most loads first. `split` holds the keys of groups the
 * person wants to answer one customer at a time.
 */
function missingInfo(rows, ctx, split = new Set()) {
  const dismissed = new Set(ctx.dismissed || [])
  const find = lookup(ctx)
  const lists = { haulers: new Map(), growers: new Map(), fields: new Map(), trucks: new Map() }
  const add = (kind, key, row, start) => {
    if (dismissed.has(key)) return
    const list = lists[kind]
    if (!list.has(key)) list.set(key, { key, kind, name: '', count: 0, commodities: {}, customers: [], ...start })
    const item = list.get(key)
    item.count += 1
    item.commodities[row.commodity] = (item.commodities[row.commodity] || 0) + 1
    if (row.customer && !item.customers.includes(row.customer)) item.customers.push(row.customer)
  }

  const checked = (rows || []).map((row) => ({ row, missing: find.missing(row) }))
  const short = new Map()
  for (const { row, missing } of checked) if (missing.grower && row.customer) short.set(row.customer, customerWithoutCommodity(row.customer))
  const groupOf = new Map()
  for (const found of M.proposeGrowers([...short.values()], ctx.growers, ctx.fields)) {
    // The proposed name has no punctuation; a customer on its own keeps the scale's spelling.
    const group = found.customers.length === 1 && plainWords(found.customers[0]) === plainWords(found.name) ? { ...found, name: found.customers[0] } : found
    for (const customer of group.customers) groupOf.set(customer, group.customers.length > 1 && split.has(`grower:${nameKey(group.name)}`) ? { name: customer, from: group.name } : group)
  }

  for (const { row, missing } of checked) {
    if (missing.hauler) {
      const each = split.has('hauler:') && row.customer
      if (row.haulerName) add('haulers', `hauler:${nameKey(row.haulerName)}`, row, { name: row.haulerName })
      else add('haulers', each ? `hauler:|${nameKey(row.customer)}` : 'hauler:', row, { unnamed: true, canSplit: !each, from: each ? 'hauler:' : '' })
    }
    if (missing.grower && row.customer) {
      const known = M.bestGrower(short.get(row.customer), ctx.growers)
      const group = groupOf.get(short.get(row.customer)) || { name: known?.name || short.get(row.customer) }
      add('growers', `grower:${nameKey(group.name)}`, row, { name: group.name, suggestId: known?.id || '', canSplit: (group.customers || []).length > 1 })
    }
    if (missing.field) {
      const growerId = find.growerId(row)
      const grower = (ctx.growers || []).find((item) => item.id === growerId)
      const base = row.fieldName || customerWithoutCommodity(row.customer)
      add('fields', `field:${nameKey(base)}|${row.fieldName ? growerId : ''}`, row, { name: row.fieldName || fieldSuggestion(row.customer, grower?.name), onTicket: base, growerId, fieldName: row.fieldName })
    }
    if (missing.truck) {
      const companyId = find.companyId(row)
      add('trucks', `truck:${M.truckKey(row.truckNumber)}|${companyId || nameKey(row.haulerName)}`, row, { name: row.truckNumber, haulerName: row.haulerName, companyId })
    }
  }
  const sorted = (map) => [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'en', { numeric: true }))
  const out = Object.fromEntries(KINDS.map((kind) => [kind, sorted(lists[kind])]))
  return { ...out, total: KINDS.reduce((sum, kind) => sum + out[kind].length, 0) }
}

/** The item's names with these added, for the ones it is not known by already. */
function withAliases(item, names) {
  const list = Array.isArray(item?.scaleAliases) ? item.scaleAliases : []
  return names.map(text).filter(Boolean).reduce((all, name) => (M.isNamed({ name: item?.name, scaleAliases: all }, name) ? all : [...all, name]), list)
}

/** Customers the app would not match to this grower by name alone. `growers` includes the grower. */
function growerAliases(grower, customers, growers) {
  return withAliases(grower, customers.filter((customer) => M.bestGrower(customer, growers)?.id !== grower.id))
}

/** Every waiting ticket and every CASS load an answer is for (a store draft). */
function eachLoad(draft, item, { waiting, listed }) {
  const customers = new Set(item.customers.map(nameKey))
  for (const { id, cass } of COMMODITIES) {
    const harvest = draft.harvests[id]
    if (!harvest) continue
    if (!cass) {
      for (const entry of harvest.held || []) if (entry.fromScale && customers.has(nameKey(entry.load?.scaleCustomer))) waiting(entry)
      continue
    }
    if (!listed) continue
    for (const load of harvest.loads || []) {
      const ticket = text(load.ticketNumber)
      if (!load.importCommodity || !customers.has(nameKey(load.customer)) || isSettled(harvest.assign?.[ticket])) continue
      listed(load, (patch) => {
        if (!harvest.assign) harvest.assign = {}
        harvest.assign[ticket] = { ...harvest.assign[ticket], ...patch }
      }, harvest.assign?.[ticket] || {})
    }
  }
}

/** CASS loads find their grower by name; a waiting ticket keeps the grower itself. */
function setGrower(draft, item, grower) {
  eachLoad(draft, item, {
    waiting: (entry) => {
      if (entry.growerId) return
      entry.growerId = grower.id
      entry.load = { ...entry.load, growerId: grower.id }
    },
  })
}

function setHauler(draft, item, company) {
  const sameName = (name) => nameKey(name) === nameKey(item.name)
  eachLoad(draft, item, {
    waiting: (entry) => {
      if (entry.load.truckingCompanyId || !sameName(entry.load.haulerName)) return
      entry.load = { ...entry.load, truckingCompanyId: company.id, truckingCompanyName: company.name }
    },
    listed: (load, assign, assigned) => {
      if (item.unnamed && !text(load.haulerName) && !assigned.truckingCompanyId) assign({ truckingCompanyId: company.id })
    },
  })
}

function setTruck(draft, item, unit) {
  eachLoad(draft, item, {
    waiting: (entry) => {
      if (!entry.load.truckUnitId && M.truckKey(entry.load.truckNumber) === M.truckKey(item.name)) entry.load = { ...entry.load, truckUnitId: unit.id }
    },
  })
}

/** A waiting HMC ticket keeps the field's name: HMC fields are on the contract, which is chosen later. */
function setField(draft, item, field) {
  const sameField = (load) => nameKey(load.fieldName) === nameKey(item.fieldName)
  eachLoad(draft, item, {
    waiting: (entry) => {
      if (entry.fieldId || entry.load.scaleFieldId || !sameField(entry.load)) return
      entry.load = { ...entry.load, scaleFieldId: field.id, scaleFieldName: field.name }
    },
    listed: (load, assign, assigned) => {
      if (!assigned.fieldId && sameField(load)) assign({ fieldId: field.id })
    },
  })
  const saved = (draft.fields || []).find((row) => row.id === field.id)
  if (saved && item.fieldName) saved.scaleAliases = withAliases(saved, [item.fieldName])
}

/** Loads that still need a value typed, by commodity, oldest first. */
function missingValues(cass) {
  const out = []
  for (const { id, cass: listed, asks } of COMMODITIES) {
    if (!asks?.length) continue
    const harvest = cass.harvests?.[id] || {}
    const loads = listed
      ? (harvest.loads || []).filter((load) => load.importCommodity && !isSettled(harvest.assign?.[text(load.ticketNumber)]))
      : (harvest.held || []).filter((entry) => entry.fromScale).map((entry) => ({ ...entry.load, ticketNumber: entry.ticketNumber, customer: entry.load.scaleCustomer, arrivedAt: entry.load.createdAt }))
    const rows = loads
      .filter((load) => asks.some((ask) => isBlank(load[ask.key])))
      .map((load) => ({ commodity: id, ticketNumber: text(load.ticketNumber), customer: load.customer || '', arrivedAt: load.arrivedAt || '', values: Object.fromEntries(asks.map((ask) => [ask.key, load[ask.key] ?? null])) }))
      .sort((a, b) => a.arrivedAt.localeCompare(b.arrivedAt) || a.ticketNumber.localeCompare(b.ticketNumber, 'en', { numeric: true }))
    if (rows.length) out.push({ commodity: id, asks, rows })
  }
  return out
}

/** Why a typed value cannot be right, or ''. Blank is fine. */
function valueProblem(ask, value) {
  const typed = text(value)
  if (typed === '') return ''
  if (ask.moistureOf) return moistureProblem(typed, ask.moistureOf)
  const number = Number(typed)
  return Number.isFinite(number) && number > 0 && number <= ask.max ? '' : `${ask.label} must be more than 0 and no more than ${ask.max}${ask.unit === '%' ? '%' : ` ${ask.unit}`}.`
}

/** Save one typed value on one load (a store draft). */
function setValue(draft, commodity, ticketNumber, ask, value) {
  if (valueProblem(ask, value)) return false
  const harvest = draft.harvests[commodity]
  const typed = text(value) === '' ? null : Number(value)
  if (!commodityById(commodity)?.cass) {
    const entry = (harvest.held || []).find((item) => text(item.ticketNumber) === text(ticketNumber))
    if (!entry) return false
    entry.load = { ...entry.load, [ask.key]: typed }
    return true
  }
  harvest.loads = (harvest.loads || []).map((load) => {
    if (text(load.ticketNumber) !== text(ticketNumber)) return load
    return ask.key === 'moisturePct' ? M.DS.typeMoisture(load, typed ?? '') : { ...load, [ask.key]: typed }
  })
  return true
}

module.exports = { KINDS, rowOf, savedRows, fieldNamed, lookup, fieldSuggestion, missingInfo, withAliases, growerAliases, setGrower, setHauler, setTruck, setField, missingValues, valueProblem, setValue }
