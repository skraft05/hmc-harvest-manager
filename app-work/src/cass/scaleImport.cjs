/**
 * Scale Import for every commodity in the program.
 *
 * Each ticket goes to the commodity its product names. An HMC ticket fills tons on
 * the Harvest Day load with the same number. Without one it waits on Harvest Day,
 * flagged for the moisture and bushel weight the scale does not know, and stays
 * out of the real loads until they are entered. Every other commodity keeps the
 * ticket as a load on its own list. A product that names no commodity is listed so a
 * person can choose where it goes; plain "Silage" starts on Corn Silage, or on the
 * commodity its customer names.
 *
 * Reading the same file again never adds a ticket twice and never replaces a value
 * a person typed.
 */

'use strict'

const M = require('./cassMath.cjs')
const { COMMODITIES, commodityById, commodityInCustomer, commodityOfPlainName } = require('./commodities.cjs')
const Missing = require('./missingInfo.cjs')
const { readSheets } = require('../../electron/scaleRows.cjs')
const { readSheetFile } = require('../../electron/sheetFile.cjs')
const { resolveHarvestProfile } = require('../../electron/harvestProfiles.cjs')

const PROGRAM_IDS = COMMODITIES.map((item) => item.id)
const NO_PRODUCT = '(no product)'

/** Fields a scale file can leave blank without erasing what the load already has. */
const SCALE_FIELDS = ['customer', 'arrivedAt', 'arrivedWall', 'wetTons', 'truckNumber', 'haulerName', 'driverName', 'grossLb', 'tareLb', 'netLb', 'product', 'fieldName']

/** Weights belong together, so a typed one keeps the whole set. */
const WEIGHT_FIELDS = ['wetTons', 'grossLb', 'tareLb', 'netLb']

const ticketKey = (value) => String(value ?? '').trim()
const productKey = (product) => String(product || '').trim().toLowerCase()

/** HMC loads are saved by the digits of the ticket. */
const hmcTicket = (ticket) => ticketKey(ticket).replace(/\D/g, '') || ticketKey(ticket)

/** The same ticket however it was typed: "T-50001" and "50001". The main window's own rule. */
function hmcKey(ticket) {
  const plain = ticketKey(ticket).replace(/\s+/g, '')
  const digits = plain.replace(/\D/g, '')
  return digits.length >= 3 && digits.length >= plain.length - 2 ? digits : plain.toLowerCase()
}

/** The program commodity a product names, or '' when it does not say. */
function commodityOf(product) {
  const id = resolveHarvestProfile({ commodity: product })?.id || ''
  return PROGRAM_IDS.includes(id) ? id : ''
}

/** Read a CSV, XLS, or XLSX file's bytes with the SheetJS copy the main window already has. */
function readScaleFile(XLSX, bytes) {
  return readScaleSheets(readSheetFile(XLSX, bytes))
}

function readScaleSheets(sheets) {
  const read = readSheets(sheets)
  const warnings = [...read.warnings]
  const usable = read.tickets.filter((ticket) => ticket.tons)
  const noWeight = read.tickets.length - usable.length
  const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`
  if (read.noProductColumn && usable.length) warnings.push('This file has no product column, so its tickets were read as High Moisture Corn.')
  if (noWeight) warnings.push(`${count(noWeight, 'ticket')} had no weight or tons and ${noWeight === 1 ? 'was' : 'were'} left out.`)
  if (read.noTicket) warnings.push(`${count(read.noTicket, 'row')} had a weight but no ticket number and ${read.noTicket === 1 ? 'was' : 'were'} left out.`)
  const converted = usable.filter((ticket) => ticket.tonsConvertedFromLb).length
  if (converted) warnings.push(`${count(converted, 'ton value')} ${converted === 1 ? 'was' : 'were'} over 60, so read as pounds and divided by 2,000 (marked below).`)
  const check = usable.filter((ticket) => ticket.checkTons)
  if (check.length) warnings.push(`More than one truck can carry on ticket ${check.slice(0, 6).map((ticket) => ticket.ticketNumber).join(', ')}${check.length > 6 ? ` and ${check.length - 6} more` : ''}. Check the tons.`)
  return {
    tickets: usable.map((ticket) => ({ ...ticket, commodity: read.noProductColumn ? 'hmc' : commodityOf(ticket.product) })),
    totalRows: read.tickets.length,
    warnings,
  }
}

/** Where a ticket whose product names no commodity goes unless a person says otherwise. */
function suggestedCommodity(ticket) {
  const plain = commodityOfPlainName(ticket.product)
  const stated = plain || !productKey(ticket.product) ? commodityInCustomer(ticket.customer) : ''
  return { stated, suggested: stated || plain }
}

/**
 * Sort tickets by commodity. A product that names none is a row in `unmatched`,
 * one for each commodity its customers name; `choices` maps the row's key to the
 * commodity picked on screen, or to '' to leave it out. A ticket listed twice
 * counts once, and the last row wins.
 */
function routeTickets(tickets, choices = {}) {
  const byCommodity = {}
  const unmatched = new Map()
  const rowFor = new Map()
  for (const ticket of tickets || []) {
    let commodity = ticket.commodity
    if (!commodity) {
      const seen = `${productKey(ticket.product)}|${ticket.customer || ''}`
      if (!rowFor.has(seen)) {
        const { stated, suggested } = suggestedCommodity(ticket)
        const key = `${productKey(ticket.product)}|${stated}`
        const chosen = choices[key]
        if (!unmatched.has(key)) unmatched.set(key, { key, product: ticket.product || NO_PRODUCT, stated, count: 0, commodity: chosen === '' || PROGRAM_IDS.includes(chosen) ? chosen : suggested })
        rowFor.set(seen, unmatched.get(key))
      }
      const row = rowFor.get(seen)
      row.count += 1
      commodity = row.commodity
    }
    if (!commodity) continue
    const ticketNumber = commodityById(commodity).cass ? ticketKey(ticket.ticketNumber) : hmcTicket(ticket.ticketNumber)
    if (!byCommodity[commodity]) byCommodity[commodity] = new Map()
    byCommodity[commodity].set(ticketNumber, { ...ticket, ticketNumber, commodity })
  }
  return {
    byCommodity: Object.fromEntries(PROGRAM_IDS.filter((id) => byCommodity[id]).map((id) => [id, [...byCommodity[id].values()]])),
    unmatched: [...unmatched.values()].sort((a, b) => b.count - a.count),
  }
}

const selectionKey = (ticket) => `${ticket.commodity}:${ticket.ticketNumber}`

/** The routed tickets without the ones unticked on screen. */
function selectedTickets(byCommodity, skipped) {
  return Object.fromEntries(
    Object.entries(byCommodity)
      .map(([id, tickets]) => [id, tickets.filter((ticket) => !skipped.has(selectionKey(ticket)))])
      .filter(([, tickets]) => tickets.length),
  )
}

/** The load a CASS list keeps for a scale ticket. */
function loadFromTicket(ticket, whenText) {
  return {
    ticketNumber: ticketKey(ticket.ticketNumber),
    customer: ticket.customer || '',
    arrivedAt: ticket.arrivedAt || '',
    arrivedWall: ticket.arrivedAt ? whenText(ticket.arrivedAt) : '',
    wetTons: ticket.tons,
    truckNumber: ticket.truckNumber || '',
    haulerName: ticket.haulerName || '',
    driverName: ticket.driverName || '',
    grossLb: ticket.grossLb ?? null,
    tareLb: ticket.tareLb ?? null,
    netLb: ticket.netLb ?? ticket.tonsConvertedFromLb ?? null,
    product: ticket.product || '',
    ...(ticket.fieldName ? { fieldName: ticket.fieldName } : {}),
    importCommodity: ticket.commodity || '',
  }
}

const isEmpty = (value) => value == null || value === ''

/** A load a person typed or changed. Its values win over the file's, and only its blanks are filled. */
const isTyped = (load) => load.handEntered === true || !load.importCommodity

function overlay(fresh, previous) {
  const next = M.DS.keepDeviceFields(fresh, previous)
  if (!previous) return next
  const typed = isTyped(previous)
  const typedWeights = typed && WEIGHT_FIELDS.some((key) => Number(previous[key]) > 0)
  for (const key of SCALE_FIELDS) {
    if (typedWeights && WEIGHT_FIELDS.includes(key)) next[key] = previous[key] ?? null
    else if (!isEmpty(previous[key]) && (isEmpty(next[key]) || (typed && !WEIGHT_FIELDS.includes(key)))) next[key] = previous[key]
  }
  if (typed) next.handEntered = true
  return next
}

/**
 * Put scale loads on one commodity's harvest (a store draft). The same ticket
 * updates its load and keeps its moisture and assignments. A settled load is
 * never changed. A load parked without a grower moves to the list once the
 * scale names its customer.
 */
function mergeLoads(harvest, loads) {
  const out = { added: 0, updated: 0, settled: 0, loads: [] }
  const list = new Map((harvest.loads || []).map((load, index) => [ticketKey(load.ticketNumber) || `blank:${index}`, load]))
  if (!harvest.assign) harvest.assign = {}
  const parked = new Map((harvest.held || []).filter((entry) => entry.row).map((entry) => [ticketKey(entry.ticketNumber), entry]))
  for (const load of loads || []) {
    const key = ticketKey(load.ticketNumber)
    if (!key) continue
    const assigned = harvest.assign[key]
    if (assigned && (assigned.settled || assigned.settledAt)) {
      out.settled += 1
      continue
    }
    const previous = list.get(key)
    const waiting = previous ? null : parked.get(key)
    const next = overlay(load, previous || waiting?.row)
    if (waiting && !next.customer) {
      waiting.row = next
      out.updated += 1
      continue
    }
    if (waiting) {
      const kept = Object.fromEntries(Object.entries(waiting.assign || {}).filter(([, value]) => value))
      harvest.assign[key] = { ...kept, ...assigned }
      harvest.held = harvest.held.filter((entry) => entry !== waiting)
    }
    list.set(key, next)
    out.loads.push(next)
    if (previous || waiting) out.updated += 1
    else out.added += 1
  }
  harvest.loads = [...list.values()]
  return out
}

/** A field column names the load's field when the app has it. A field already chosen stays. */
function linkFields(draft, id, loads, growers) {
  const harvest = draft.harvests[id]
  if (!(loads || []).some((load) => load.fieldName)) return
  const find = Missing.lookup({ growers, contracts: draft.contracts, fields: draft.fields })
  for (const load of loads) {
    const ticket = ticketKey(load.ticketNumber)
    if (!load.fieldName || harvest.assign?.[ticket]?.fieldId) continue
    const field = Missing.fieldNamed(load.fieldName, draft.fields, find.growerId(Missing.rowOf(load, id, harvest.assign?.[ticket])))
    if (field) harvest.assign[ticket] = { ...harvest.assign[ticket], fieldId: field.id }
  }
}

/** Every commodity but HMC, onto its own load list in the CASS book. */
function importCass(draft, byCommodity, { whenText, fileName = '', growers = [] }) {
  const results = {}
  for (const [id, tickets] of Object.entries(byCommodity)) {
    if (!M.isCass(id)) continue
    const result = mergeLoads(draft.harvests[id], tickets.map((ticket) => loadFromTicket(ticket, whenText)))
    linkFields(draft, id, result.loads, growers)
    draft.harvests[id].fileNote = `Scale import${fileName ? ` of ${fileName}` : ''}: ${resultText(id, result)}`
    results[id] = result
  }
  return results
}

/**
 * The commodity that already has each of these tickets from an earlier import,
 * when it is not the one the ticket goes to now. Two scales can reuse a number,
 * so the ticket time has to be the same too.
 */
function savedElsewhere(cass, byCommodity) {
  const where = new Map()
  const put = (ticket, when, id) => {
    const key = `${hmcKey(ticket)}|${when}`
    if (when) where.set(key, [...(where.get(key) || []), id])
  }
  for (const { id, cass: listed } of COMMODITIES) {
    const harvest = cass.harvests?.[id] || {}
    if (listed) {
      for (const load of harvest.loads || []) if (load.importCommodity) put(load.ticketNumber, load.arrivedAt, id)
    } else {
      for (const entry of harvest.held || []) if (entry.fromScale) put(entry.ticketNumber, entry.load?.createdAt, id)
    }
  }
  const out = new Map()
  for (const [id, tickets] of Object.entries(byCommodity)) {
    for (const ticket of tickets) {
      const found = where.get(`${hmcKey(ticket.ticketNumber)}|${ticket.arrivedAt}`)
      if (found && !found.includes(id)) out.set(selectionKey(ticket), found[0])
    }
  }
  return out
}

/**
 * Create hauler company and truck profiles for names/numbers present in the
 * imported tickets that do not already match an active profile. Deduplicates
 * across rows and on re-import, and associates each truck with its hauler
 * company when both are present on the row.
 */
function ensureScaleHaulers(tickets, { companies = [], units = [], addCompany, addUnit, updateUnit } = {}) {
  const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
  const live = (item) => item && item.active !== false
  const knownCompanies = [...(companies || [])]
  const knownUnits = [...(units || [])]
  const createdCompanies = []
  const createdUnits = []

  const findCompany = (name) => knownCompanies.find((item) => live(item) && M.isNamed(item, name)) || null

  for (const ticket of tickets || []) {
    const name = clean(ticket?.haulerName)
    if (!name || findCompany(name)) continue
    const created = typeof addCompany === 'function' ? addCompany({ name }) : null
    if (created) {
      knownCompanies.push(created)
      createdCompanies.push(created)
    }
  }

  const withHauler = []
  const withoutHauler = []
  for (const ticket of tickets || []) {
    const truckNumber = clean(ticket?.truckNumber)
    if (!truckNumber) continue
    const haulerName = clean(ticket?.haulerName)
    if (haulerName) withHauler.push({ truckNumber, haulerName })
    else withoutHauler.push({ truckNumber, haulerName: '' })
  }

  for (const { truckNumber, haulerName } of [...withHauler, ...withoutHauler]) {
    const company = haulerName ? findCompany(haulerName) : null
    const companyId = company?.id || ''
    if (companyId) {
      if (knownUnits.some((unit) => live(unit) && unit.companyId === companyId && M.isTruck(unit, truckNumber))) continue
      const unassigned = knownUnits.find((unit) => live(unit) && !unit.companyId && M.isTruck(unit, truckNumber))
      if (unassigned) {
        if (typeof updateUnit === 'function') updateUnit(unassigned.id, { companyId })
        unassigned.companyId = companyId
        continue
      }
      const created = typeof addUnit === 'function' ? addUnit({ companyId, truckNumber }) : null
      if (created) {
        knownUnits.push(created)
        createdUnits.push(created)
      }
      continue
    }
    if (knownUnits.some((unit) => live(unit) && M.isTruck(unit, truckNumber))) continue
    const created = typeof addUnit === 'function' ? addUnit({ companyId: '', truckNumber }) : null
    if (created) {
      knownUnits.push(created)
      createdUnits.push(created)
    }
  }

  return { companies: createdCompanies, units: createdUnits }
}

/**
 * The one save: every selected ticket of every commodity, each onto its own
 * list (a store draft). `fill` is what the main store's applyScaleTons takes.
 */
function saveTickets(draft, byCommodity, { hmcLoads = [], growers = [], companies = [], units = [], newId, now = new Date(), whenText, fileName = '' }) {
  const elsewhere = savedElsewhere(draft, byCommodity)
  const own = selectedTickets(byCommodity, elsewhere)
  const listed = importCass(draft, own, { whenText, fileName, growers })
  const results = {}
  let fill = []
  for (const { id, cass } of COMMODITIES) {
    if (!byCommodity[id]) continue
    let result = listed[id]
    if (!cass) {
      result = importHmc(draft, own[id] || [], { hmcLoads, growers, companies, units, newId, now })
      fill = result.fill
    }
    const kept = byCommodity[id].map((ticket) => elsewhere.get(selectionKey(ticket))).filter(Boolean)
    results[id] = { added: 0, updated: 0, settled: 0, ...result, elsewhere: kept.length, elsewhereIn: [...new Set(kept)] }
  }
  return { results, fill }
}

function resultText(id, result) {
  const parts = [`${result.added} added`, `${result.updated} updated`]
  if (result.settled) parts.push(`${result.settled} settled and not changed`)
  return `${M.commodityLabel(id)}: ${parts.join(', ')}.`
}

const two = (n) => String(n).padStart(2, '0')

/** The part of an HMC load the scale knows. Moisture and bushel weight stay empty. */
function hmcScaleFields(ticket, now) {
  const when = ticket.arrivedAt ? new Date(ticket.arrivedAt) : now
  const fields = {
    date: `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`,
    timeArrived: `${two(when.getHours())}:${two(when.getMinutes())}`,
    createdAt: when.toISOString(),
    deliveredTons: ticket.tons,
    tonsFromScale: true,
    tonsConvertedFromLb: ticket.tonsConvertedFromLb,
    scaleCustomer: ticket.customer,
    haulerName: ticket.haulerName,
    truckingCompanyName: ticket.haulerName,
    truckNumber: ticket.truckNumber,
    driverName: ticket.driverName,
    fieldName: ticket.fieldName,
    product: ticket.product,
    grossLb: ticket.grossLb,
    tareLb: ticket.tareLb,
    netLb: ticket.netLb,
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null && value !== ''))
}

/**
 * HMC tickets (a store draft of the CASS book). `fill` is what the main store's
 * applyScaleTons takes, for tickets that already are Harvest Day loads. The rest
 * wait in the HMC list; the same ticket again updates the one that is waiting.
 * The tons each import filled are remembered, so tons a person corrected after
 * it are told apart and kept.
 */
function importHmc(draft, tickets, { hmcLoads = [], growers = [], companies = [], units = [], newId, now = new Date() }) {
  const harvest = draft.harvests.hmc
  if (!harvest.assign) harvest.assign = {}
  const live = (item) => item && item.active !== false
  const linkHauler = (ticket) => {
    const company = ticket.haulerName ? (companies || []).find((item) => live(item) && M.isNamed(item, ticket.haulerName)) : null
    const unit = ticket.truckNumber
      ? (units || []).find((item) => live(item) && M.isTruck(item, ticket.truckNumber) && (!company || item.companyId === company.id)) ||
        (units || []).find((item) => live(item) && M.isTruck(item, ticket.truckNumber))
      : null
    return {
      ...(company ? { truckingCompanyId: company.id, truckingCompanyName: company.name } : {}),
      ...(unit ? { truckUnitId: unit.id } : {}),
    }
  }
  const saved = new Map(hmcLoads.map((load) => [hmcKey(load.ticketNumber), load]))
  const waiting = new Map((harvest.held || []).map((entry) => [hmcKey(entry.ticketNumber), entry]))
  const out = { fill: [], filled: 0, kept: 0, settled: 0, added: 0, updated: 0 }
  for (const ticket of tickets || []) {
    const key = hmcKey(ticket.ticketNumber)
    const load = saved.get(key)
    const entry = waiting.get(key)
    if (load) {
      if (entry) harvest.held = harvest.held.filter((item) => item !== entry)
      const have = Number(load.deliveredTons) || 0
      if (load.settled || load.settledAt) out.settled += 1
      else if (have && have !== ticket.tons && have !== harvest.assign[key]?.scaleTons) out.kept += 1
      else {
        out.fill.push({ ticketNumber: load.ticketNumber, deliveredTons: ticket.tons, tonsConvertedFromLb: ticket.tonsConvertedFromLb })
        out.filled += 1
        harvest.assign[key] = { ...harvest.assign[key], scaleTons: ticket.tons }
      }
      continue
    }
    const fields = { ...hmcScaleFields(ticket, now), ...linkHauler(ticket) }
    if (entry) {
      const { date, timeArrived, createdAt, ...rest } = fields
      const scale = { ...(ticket.arrivedAt ? { date, timeArrived, createdAt } : {}), ...rest }
      const typed = entry.typed || !entry.fromScale
      entry.load = typed ? M.Held.withScale({ load: scale }, entry.load) : { ...entry.load, ...scale }
      if (typed) entry.typed = true
      entry.fromScale = true
      out.updated += 1
      continue
    }
    const growerId = M.bestGrower(ticket.customer, growers)?.id || ''
    if (!Array.isArray(harvest.held)) harvest.held = []
    harvest.held.push({
      id: newId('held'),
      ticketNumber: ticketKey(ticket.ticketNumber),
      growerId,
      contractId: '',
      fieldId: '',
      fromScale: true,
      savedAt: now.toISOString(),
      load: { id: newId('l'), growerId, contractId: '', fieldId: '', ticketNumber: ticketKey(ticket.ticketNumber), testedBushelWeight: null, testedMoisture: null, foreignMaterial: 0, nightBefore: false, ...fields },
    })
    waiting.set(key, harvest.held[harvest.held.length - 1])
    out.added += 1
  }
  return out
}

function hmcText({ filled = 0, kept = 0, settled = 0, added = 0, updated = 0 }) {
  const parts = []
  if (filled) parts.push(`tons filled on ${filled} Harvest Day load${filled === 1 ? '' : 's'}`)
  if (added || updated) parts.push(`${added} added and ${updated} updated on the Harvest Day waiting list, needing moisture and bushel weight`)
  if (kept) parts.push(`${kept} already had different tons and ${kept === 1 ? 'was' : 'were'} kept`)
  if (settled) parts.push(`${settled} settled and not changed`)
  return `${M.commodityLabel('hmc')}: ${parts.join('; ') || 'nothing to import'}.`
}

module.exports = {
  NO_PRODUCT,
  commodityOf,
  readScaleFile,
  readScaleSheets,
  routeTickets,
  selectionKey,
  selectedTickets,
  loadFromTicket,
  mergeLoads,
  importCass,
  linkFields,
  resultText,
  hmcKey,
  importHmc,
  hmcText,
  ensureScaleHaulers,
  saveTickets,
}
