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
 * a person typed. Which load a repeated number is, is decided in loadIdentity.cjs.
 */

'use strict'

const M = require('./cassMath.cjs')
const { COMMODITIES, commodityById, commodityInCustomer, commodityOfPlainName } = require('./commodities.cjs')
const Missing = require('./missingInfo.cjs')
const Identity = require('./loadIdentity.cjs')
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

const { hmcKey, digitsKey } = Identity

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
  if (read.voided) warnings.push(`${count(read.voided, 'VOID ticket')} ${read.voided === 1 ? 'was' : 'were'} skipped.`)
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
 * commodity picked on screen, or to '' to leave it out. A row repeated exactly
 * counts once (`repeats`); a number with something else on it stays, to be asked about.
 */
function routeTickets(tickets, choices = {}) {
  const byCommodity = {}
  const unmatched = new Map()
  const rowFor = new Map()
  const seen = new Map()
  let repeats = 0
  for (const [rowNo, ticket] of (tickets || []).entries()) {
    let commodity = ticket.commodity
    if (!commodity) {
      const name = `${productKey(ticket.product)}|${ticket.customer || ''}`
      if (!rowFor.has(name)) {
        const { stated, suggested } = suggestedCommodity(ticket)
        const key = `${productKey(ticket.product)}|${stated}`
        const chosen = choices[key]
        if (!unmatched.has(key)) unmatched.set(key, { key, product: ticket.product || NO_PRODUCT, stated, count: 0, commodity: chosen === '' || PROGRAM_IDS.includes(chosen) ? chosen : suggested })
        rowFor.set(name, unmatched.get(key))
      }
      const row = rowFor.get(name)
      row.count += 1
      commodity = row.commodity
    }
    if (!commodity) continue
    const ticketNumber = ticketKey(ticket.ticketNumber)
    const number = `${commodity}:${ticketNumber}`
    const marks = seen.get(number) || seen.set(number, []).get(number)
    const mark = `${ticket.location || ''}|${Identity.rowMark(ticket)}`
    if (marks.includes(mark)) {
      repeats += 1
      continue
    }
    marks.push(mark)
    if (!byCommodity[commodity]) byCommodity[commodity] = []
    byCommodity[commodity].push({ ...ticket, ticketNumber, commodity, rowNo, ...(marks.length > 1 ? { copy: marks.length } : {}) })
  }
  return {
    byCommodity: Object.fromEntries(PROGRAM_IDS.filter((id) => byCommodity[id]).map((id) => [id, byCommodity[id]])),
    unmatched: [...unmatched.values()].sort((a, b) => b.count - a.count),
    repeats,
  }
}

/** One saved load, however its ticket was typed. */
const savedKey = (commodity, ticketNumber) => `${commodity}:${hmcKey(ticketNumber)}`

const selectionKey = (ticket) => `${ticket.commodity}:${ticket.ticketNumber}${ticket.copy ? `:${ticket.copy}` : ''}`

/** Apply a person's choice ('weights' or 'typed') to tickets whose weights and typed tons disagree. */
function resolveWeightChoices(byCommodity, weightChoices = {}) {
  return Object.fromEntries(
    Object.entries(byCommodity || {}).map(([id, tickets]) => [
      id,
      tickets.map((ticket) => {
        if (!ticket.weightMismatch) return ticket
        const choice = weightChoices[selectionKey(ticket)]
        if (choice === 'weights') return { ...ticket, tons: ticket.weightTons, weightMismatch: false }
        if (choice === 'typed') return { ...ticket, weightMismatch: false }
        return ticket
      }),
    ]),
  )
}

/** Selected tickets whose weights and typed tons still disagree. */
function weightMismatches(byCommodity, weightChoices = {}) {
  return Object.values(resolveWeightChoices(byCommodity, weightChoices))
    .flat()
    .filter((ticket) => ticket.weightMismatch)
}

/** The routed tickets without the ones unticked on screen. */
function selectedTickets(byCommodity, skipped) {
  return Object.fromEntries(
    Object.entries(byCommodity)
      .map(([id, tickets]) => [id, tickets.filter((ticket) => !skipped.has(selectionKey(ticket)))])
      .filter(([, tickets]) => tickets.length),
  )
}

/** Where a load was weighed, and the rows of scale files it came from. */
const fromScale = (ticket) => ({
  ...(ticket.scalePlace ? { scalePlace: ticket.scalePlace } : {}),
  ...(ticket.scaleRows ? { scaleRows: ticket.scaleRows } : {}),
})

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
    ...fromScale(ticket),
    ...(ticket.tested && M.HARVEST_DAY_IDS.includes(ticket.commodity) ? ticket.tested.load : {}),
  }
}

const isEmpty = (value) => value == null || value === ''

/** A load a person typed or changed. Its values win over the file's, and only its blanks are filled. */
const isTyped = (load) => load.handEntered === true || !load.importCommodity

/** `corrected`: a person saw both and took the file's values, so they win over typed ones too. */
function overlay(fresh, previous, corrected = false) {
  const next = M.DS.keepDeviceFields(fresh, previous)
  if (!previous) return next
  const typed = isTyped(previous) && !corrected
  for (const key of ['scalePlace', 'scaleRows']) if (isEmpty(next[key]) && previous[key]) next[key] = previous[key]
  const typedWeights = typed && WEIGHT_FIELDS.some((key) => Number(previous[key]) > 0)
  for (const key of SCALE_FIELDS) {
    if (typedWeights && WEIGHT_FIELDS.includes(key)) next[key] = previous[key] ?? null
    else if (!isEmpty(previous[key]) && (isEmpty(next[key]) || (typed && !WEIGHT_FIELDS.includes(key)))) next[key] = previous[key]
  }
  if (isTyped(previous)) next.handEntered = true
  return next
}

/** The places a load was given for the farm it no longer comes from. */
function withoutFarm(assigned) {
  const { contractId: _contract, fieldId: _field, split: _split, auto: _auto, provisional: _provisional, ...rest } = assigned || {}
  return rest
}

/**
 * Put scale loads on one commodity's harvest (a store draft). The same ticket
 * updates its load and keeps its moisture and assignments. A settled load is
 * never changed. A load parked without a grower moves to the list once the
 * scale names its customer. `corrected` holds the tickets a person said are a
 * correction, and whether the farm changed with it.
 */
function mergeLoads(harvest, loads, corrected = new Map()) {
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
    const next = overlay(load, previous || waiting?.row, corrected.has(key))
    if (corrected.get(key)) {
      if (assigned) harvest.assign[key] = withoutFarm(assigned)
      if (waiting) Object.assign(waiting, { growerId: '', contractId: '', fieldId: '', assign: withoutFarm(waiting.assign) })
    }
    if (waiting && !next.customer) {
      waiting.row = next
      out.updated += 1
      continue
    }
    if (waiting) {
      const kept = Object.fromEntries(Object.entries(waiting.assign || {}).filter(([, value]) => value))
      harvest.assign[key] = { ...kept, ...harvest.assign[key] }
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
    const result = mergeLoads(draft.harvests[id], tickets.map((ticket) => loadFromTicket(ticket, whenText)), new Map(tickets.filter((ticket) => ticket.corrects).map((ticket) => [ticketKey(ticket.ticketNumber), ticket.newFarm])))
    linkFields(draft, id, result.loads, growers)
    draft.harvests[id].fileNote = `Scale import${fileName ? ` of ${fileName}` : ''}: ${resultText(id, result)}`
    results[id] = result
  }
  return results
}

/** Take a load out of the commodity it was saved under by mistake. Its test goes with it, its contract does not. */
function takeOut(draft, load, out) {
  const harvest = draft.harvests[load.commodity]
  const ticket = load.label
  const pinned = (harvest.samples || []).find((sample) => sample.ticketNumber && ticketKey(sample.ticketNumber) === ticket)
  const row = load.kind === 'main'
    ? out.hmcLoads.find((item) => item.id === load.id)
    : load.kind === 'load' ? (harvest.loads || []).find((item) => ticketKey(item.ticketNumber) === ticket) : (harvest.held || []).find((item) => item.id === load.id)
  const saved = row?.row || row?.load || row || {}
  const moisture = Number(pinned?.moisturePct) || Number(saved.moisturePct) || Number(saved.testedMoisture) || null
  const weight = Number(saved.testWeightLbsBu) || Number(saved.testedBushelWeight) || null
  if (load.kind === 'main') out.remove.push(load.id)
  else if (load.kind === 'held') harvest.held = harvest.held.filter((item) => item !== row)
  else {
    harvest.loads = harvest.loads.filter((item) => item !== row)
    forgetTicket(harvest, ticket)
  }
  if (!moisture && !weight) return null
  const source = Object.fromEntries(M.DS.DEVICE_FIELDS.filter((key) => !isEmpty(saved[key])).map((key) => [key, saved[key]]))
  return {
    moisture,
    weight,
    sample: pinned,
    load: { moistureSource: 'typed', ...source, ...(moisture ? { moisturePct: moisture } : {}), ...(weight ? { testWeightLbsBu: weight } : {}) },
  }
}

/** Drop everything saved for a ticket, so another load given the number later does not inherit it. */
function forgetTicket(harvest, ticket) {
  for (const key of ['assign', 'holds', 'moistureChoice']) if (harvest[key]) delete harvest[key][ticket]
  if (harvest.samples) harvest.samples = harvest.samples.filter((sample) => !sample.ticketNumber || ticketKey(sample.ticketNumber) !== ticket)
}

/** A moisture that came with a load moved from another commodity, for the ones that keep it as a lab sample. */
function pinTested(harvest, ticket) {
  const { moisture, sample } = ticket.tested || {}
  if (!moisture) return
  const ticketNumber = ticketKey(ticket.ticketNumber)
  harvest.samples = [...(harvest.samples || []), { id: `kept|${ticketNumber}`, sampleId: ticketNumber, labNumber: '', moisturePct: moisture, dryMatterPct: Math.round((100 - moisture) * 100) / 100, sampledAt: ticket.arrivedAt, ...sample, ticketNumber }]
}

/** Remember that a settled load was left as it is, so the same row does not ask again. */
function leaveSettled(draft, { load, mark }) {
  const harvest = draft.harvests[load.commodity]
  const left = [...new Set([...load.leftAsSettled, mark])]
  if (load.kind === 'main') {
    if (!harvest.assign) harvest.assign = {}
    harvest.assign[hmcKey(load.label)] = { ...harvest.assign[hmcKey(load.label)], loadId: load.id || '', scaleLeft: left }
  } else harvest.loads = harvest.loads.map((item) => (ticketKey(item.ticketNumber) === load.label ? { ...item, scaleLeft: left } : item))
}

/**
 * The one save: every selected ticket of every commodity, each onto its own
 * list (a store draft). `place` is the file's location and `answers` what a
 * person said about repeated numbers (loadIdentity.cjs); a ticket still in
 * question is not saved and comes back in `conflicts`.
 *
 * For the main store: `fill` is what applyScaleTons takes, `patches` the
 * corrections of its loads by id, and `remove` the ids of loads that left it.
 * `saved` says which loads are the file's, as savedKey.
 */
function saveTickets(draft, byCommodity, { hmcLoads = [], growers = [], newId, now = new Date(), whenText, fileName = '', place = '', answers = {}, weightChoices = {} }) {
  const resolved = resolveWeightChoices(byCommodity, weightChoices)
  const mismatched = Object.values(resolved).flat().filter((ticket) => ticket.weightMismatch)
  const ready = mismatched.length
    ? Object.fromEntries(Object.entries(resolved).map(([id, tickets]) => [id, tickets.filter((ticket) => !ticket.weightMismatch)]).filter(([, tickets]) => tickets.length))
    : resolved
  const plan = Identity.planTickets(draft, ready, { hmcLoads, growers, place, answers })
  const main = { hmcLoads, remove: [], patches: {} }
  const own = {}
  for (const row of plan.rows) {
    if (row.corrects && row.corrects.commodity !== row.commodity) {
      row.tested = takeOut(draft, row.corrects, main)
      delete row.corrects
    }
    own[row.commodity] = [...(own[row.commodity] || []), row]
  }
  for (const item of plan.older) if (item.settled) leaveSettled(draft, item)
  const listed = importCass(draft, own, { whenText, fileName, growers })
  const results = {}
  let fill = []
  for (const { id, cass } of COMMODITIES) {
    if (!byCommodity[id]) continue
    let result = listed[id]
    if (!cass) {
      result = importHmc(draft, own[id] || [], { hmcLoads, growers, newId, now, main })
      fill = result.fill
    } else if (!M.HARVEST_DAY_IDS.includes(id)) for (const row of own[id] || []) pinTested(draft.harvests[id], row)
    const kept = plan.elsewhere.filter((item) => item.ticket.commodity === id).map((item) => item.commodity)
    const older = plan.older.filter((item) => item.ticket.commodity === id)
    results[id] = { added: 0, updated: 0, ...result, settled: (result?.settled || 0) + older.filter((item) => item.settled).length, elsewhere: kept.length, elsewhereIn: [...new Set(kept)] }
    const more = {
      older: older.filter((item) => !item.settled).length,
      renamed: (own[id] || []).filter((row) => row.ownNumber).map((row) => row.ticketNumber),
      stopped: plan.conflicts.filter((item) => item.ticket.commodity === id).reduce((sum, item) => sum + 1 + item.waiting.more, 0),
    }
    if (more.older) results[id].older = more.older
    if (more.renamed.length) results[id].renamed = more.renamed
    if (more.stopped) results[id].stopped = more.stopped
    const unweighed = mismatched.filter((ticket) => ticket.commodity === id).map((ticket) => ticketKey(ticket.ticketNumber))
    if (unweighed.length) results[id].mismatched = unweighed
  }
  const saved = new Set([...plan.rows.map((row) => savedKey(row.commodity, row.ticketNumber)), ...plan.elsewhere.map((item) => savedKey(item.commodity, item.label))])
  return { results, fill, saved, patches: main.patches, remove: main.remove, hmcTickets: own.hmc || [], conflicts: plan.conflicts, weightMismatches: mismatched }
}

/** The main store's loads after a save: corrections on them, and loads that left it gone. */
function correctedLoads(loads, { patches = {}, remove = [] }) {
  if (!remove.length && !Object.keys(patches).length) return loads
  return loads.filter((load) => !remove.includes(load.id)).map((load) => (patches[load.id] ? { ...load, ...patches[load.id] } : load))
}

/** The tickets a save left out because their typed tons and weights disagree, or ''. */
function mismatchText(results) {
  const tickets = Object.values(results || {}).flatMap((result) => result.mismatched || [])
  if (!tickets.length) return ''
  const more = tickets.length > 6 ? ` and ${tickets.length - 6} more` : ''
  return `Not saved, because the typed tons do not match the weights: ticket ${tickets.slice(0, 6).join(', ')}${more}. Open this file in Scale Import to see both and choose.`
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
function importHmc(draft, tickets, { hmcLoads = [], growers = [], newId, now = new Date(), main = { patches: {}, remove: [] } }) {
  const harvest = draft.harvests.hmc
  if (!harvest.assign) harvest.assign = {}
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
      const remember = () => { harvest.assign[key] = { ...harvest.assign[key], ...fromScale(ticket), scaleTons: ticket.tons, ...(load.id ? { loadId: load.id } : {}) } }
      if (load.settled || load.settledAt) out.settled += 1
      else if (ticket.corrects && ticket.newFarm) {
        // Its grower and contract were the other farm's, so it waits for the right ones.
        const growerId = M.bestGrower(ticket.customer, growers)?.id || ''
        const { truckingCompanyId: _company, truckUnitId: _unit, driverId: _driver, ...tested } = load
        harvest.held = [...(harvest.held || []), {
          id: newId('held'), ticketNumber: load.ticketNumber, growerId, contractId: '', fieldId: '', fromScale: true, savedAt: now.toISOString(),
          load: { ...tested, ...hmcScaleFields(ticket, now), ...fromScale(ticket), growerId, contractId: '', fieldId: '' },
        }]
        main.remove.push(load.id)
        delete harvest.assign[key]
        out.updated += 1
      } else if (!ticket.corrects && have && have !== ticket.tons && have !== harvest.assign[key]?.scaleTons) out.kept += 1
      else {
        out.fill.push({ ticketNumber: load.ticketNumber, deliveredTons: ticket.tons, tonsConvertedFromLb: ticket.tonsConvertedFromLb })
        out.filled += 1
        remember()
        if (ticket.corrects) {
          const scale = hmcScaleFields(ticket, now)
          const take = [
            ...(ticket.arrivedAt ? ['date', 'timeArrived', 'createdAt'] : []),
            ...(load.truckingCompanyId || load.truckUnitId ? [] : ['haulerName', 'truckingCompanyName', 'truckNumber', 'driverName']),
            'scaleCustomer', 'fieldName', 'product', 'grossLb', 'tareLb', 'netLb',
          ]
          main.patches[load.id] = Object.fromEntries(take.filter((name) => scale[name] != null).map((name) => [name, scale[name]]))
        }
      }
      continue
    }
    const fields = hmcScaleFields(ticket, now)
    if (entry) {
      const { date, timeArrived, createdAt, ...rest } = fields
      if (entry.load?.truckingCompanyId) delete rest.truckingCompanyName
      const scale = { ...(ticket.arrivedAt ? { date, timeArrived, createdAt } : {}), ...rest }
      const typed = (entry.typed || !entry.fromScale) && !ticket.corrects
      entry.load = typed ? M.Held.withScale({ load: scale }, entry.load) : { ...entry.load, ...scale }
      Object.assign(entry.load, fromScale(ticket))
      if (typed) entry.typed = true
      if (ticket.newFarm) {
        const growerId = M.bestGrower(ticket.customer, growers)?.id || ''
        Object.assign(entry, { growerId, contractId: '', fieldId: '' })
        Object.assign(entry.load, { growerId, contractId: '', fieldId: '' })
      }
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
      load: { id: newId('l'), growerId, contractId: '', fieldId: '', ticketNumber: ticketKey(ticket.ticketNumber), testedBushelWeight: ticket.tested?.weight || null, testedMoisture: ticket.tested?.moisture || null, foreignMaterial: 0, nightBefore: false, ...fields, ...fromScale(ticket) },
    })
    waiting.set(key, harvest.held[harvest.held.length - 1])
    out.added += 1
  }
  return out
}

function hmcText({ filled = 0, kept = 0, settled = 0, added = 0, updated = 0, stopped = 0 }) {
  const parts = []
  if (filled) parts.push(`tons filled on ${filled} Harvest Day load${filled === 1 ? '' : 's'}`)
  if (added || updated) parts.push(`${added} added and ${updated} updated on the Harvest Day waiting list, needing moisture and bushel weight`)
  if (kept) parts.push(`${kept} already had different tons and ${kept === 1 ? 'was' : 'were'} kept`)
  if (settled) parts.push(`${settled} settled and not changed`)
  if (stopped) parts.push(`${stopped} not saved, because another load has the ticket number`)
  return `${M.commodityLabel('hmc')}: ${parts.join('; ') || 'nothing to import'}.`
}

module.exports = {
  NO_PRODUCT,
  commodityOf,
  readScaleFile,
  readScaleSheets,
  routeTickets,
  savedKey,
  selectionKey,
  selectedTickets,
  resolveWeightChoices,
  weightMismatches,
  loadFromTicket,
  mergeLoads,
  importCass,
  linkFields,
  resultText,
  mismatchText,
  hmcKey,
  digitsKey,
  importHmc,
  hmcText,
  saveTickets,
  correctedLoads,
  forgetTicket,
}
