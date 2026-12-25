/**
 * Hauler company and truck profiles from a scale file.
 *
 * A company or truck the file names and the app does not have gets a profile.
 * Names that differ only in case, spacing, or punctuation are one company; the
 * other spellings are kept as `scaleAliases`, so every screen knows them. Names
 * that are merely close are never merged here: they are offered as possible
 * duplicates for a person to combine.
 *
 * What a person decided wins: a hauler chosen on a load, a company made
 * inactive, and a name marked "Not our hauler" are all left as they are.
 *
 * Pure functions; scaleHaulers.jsx holds the stores.
 */

'use strict'

const M = require('./cassMath.cjs')
const { withAliases } = require('./missingInfo.cjs')
const { editDistance } = require('./labImport.cjs')

const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
const live = (item) => Boolean(item) && item.active !== false
const plainKey = (value) => text(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const plainTruck = (value) => M.truckKey(plainKey(value))
const PLACEHOLDERS = new Set(['', 'na', 'none', 'unknown', 'tbd'])

const sameCompany = (company, name) => M.isNamed(company, name) || [company.name, ...(company.scaleAliases || [])].some((known) => plainKey(known) === plainKey(name))
const sameTruck = (unit, number) => M.isTruck(unit, number) || [unit.truckNumber, ...(unit.scaleAliases || [])].some((known) => plainTruck(known) === plainTruck(number))

/** An active match first, then an inactive one. */
const pick = (list, test) => list.find((item) => live(item) && test(item)) || list.find(test) || null

/**
 * Create the profiles these saved loads name and the app does not have.
 * @param {{ haulerName: string, truckNumber: string, companyId: string }[]} rows  companyId is a hauler already chosen on the load
 * @param {{ companies: object[], units: object[], dismissed?: string[] }} have
 * @param {{ addCompany, updateCompany, addUnit, updateUnit }} store
 */
function createProfiles(rows, have, store) {
  const companies = [...(have.companies || [])]
  const units = [...(have.units || [])]
  const dismissed = new Set(have.dismissed || [])
  const created = { companies: [], units: [] }
  const change = (list, item, patch, save) => {
    save(item.id, patch)
    const next = { ...item, ...patch }
    list[list.indexOf(item)] = next
    return next
  }

  const owners = new Map()
  function ownerOf(name) {
    const key = text(name).toLowerCase()
    if (owners.has(key)) return owners.get(key)
    let company = PLACEHOLDERS.has(plainKey(name)) ? null : pick(companies, (item) => sameCompany(item, name))
    if (company && live(company) && !M.isNamed(company, name)) company = change(companies, company, { scaleAliases: withAliases(company, [name]) }, store.updateCompany)
    if (!company && !PLACEHOLDERS.has(plainKey(name)) && !dismissed.has(`hauler:${key}`)) {
      company = store.addCompany({ name: text(name) })
      companies.push(company)
      created.companies.push(company)
    }
    const id = live(company) ? company.id : ''
    owners.set(key, id)
    return id
  }

  const trucks = new Map()
  for (const row of rows || []) {
    const hauler = text(row.haulerName)
    const owner = row.companyId || (hauler ? ownerOf(hauler) : '')
    const number = text(row.truckNumber)
    if (PLACEHOLDERS.has(plainKey(number)) || (hauler && !owner)) continue
    trucks.set(`${owner}|${number.toLowerCase()}`, { owner, number, hauler })
  }
  // Trucks with a hauler go first, so the same number without one is not a second truck.
  for (const { owner, number, hauler } of [...trucks.values()].sort((a, b) => Boolean(b.owner) - Boolean(a.owner))) {
    const key = `truck:${M.truckKey(number)}`
    const known = pick(units, (unit) => (!owner || unit.companyId === owner) && sameTruck(unit, number))
    if (known) {
      if (live(known) && !M.isTruck(known, number)) change(units, known, { scaleAliases: [...(known.scaleAliases || []), number] }, store.updateUnit)
      continue
    }
    if ([key, `${key}|${owner}`, `${key}|${hauler.toLowerCase()}`].some((item) => dismissed.has(item))) continue
    const loose = owner && units.find((unit) => live(unit) && !unit.companyId && sameTruck(unit, number))
    if (loose) {
      change(units, loose, { companyId: owner }, store.updateUnit)
      continue
    }
    const unit = store.addUnit({ companyId: owner, truckNumber: number })
    units.push(unit)
    created.units.push(unit)
  }
  return { ...created, all: { companies, units } }
}

/** The company and truck a load is missing, never one it already has. */
function linksFor(load, { companies = [], units = [] }) {
  const name = text(load.haulerName)
  const company = load.truckingCompanyId ? null : name && companies.find((item) => live(item) && M.isNamed(item, name))
  const owner = load.truckingCompanyId || company?.id || ''
  const patch = company ? { truckingCompanyId: company.id, truckingCompanyName: company.name } : {}
  const unit = !load.truckUnitId && owner && text(load.truckNumber) && units.find((item) => live(item) && item.companyId === owner && M.isTruck(item, load.truckNumber))
  return unit ? { ...patch, truckUnitId: unit.id } : patch
}

/** Waiting HMC tickets keep the company and truck themselves (a store draft). CASS loads find theirs by name. */
function linkWaiting(draft, have) {
  for (const entry of draft.harvests.hmc?.held || []) {
    if (!entry.fromScale || !entry.load) continue
    const patch = linksFor(entry.load, have)
    if (Object.keys(patch).length) entry.load = { ...entry.load, ...patch }
  }
}

/**
 * Scale tickets of HMC loads already on Harvest Day, as the load would read with
 * its blanks filled. A load a person gave another hauler or truck is left out.
 */
function harvestDayRows(tickets, loads, ticketKey) {
  const byTicket = new Map((loads || []).map((load) => [ticketKey(load.ticketNumber), load]))
  const rows = []
  for (const ticket of tickets || []) {
    const load = byTicket.get(ticketKey(ticket.ticketNumber))
    if (!load || load.settled || load.settledAt || !(ticket.haulerName || ticket.truckNumber)) continue
    const hauler = load.haulerName || load.truckingCompanyName || ''
    if (hauler && ticket.haulerName && plainKey(hauler) !== plainKey(ticket.haulerName)) continue
    if (load.truckNumber && ticket.truckNumber && plainTruck(load.truckNumber) !== plainTruck(ticket.truckNumber)) continue
    rows.push({ id: load.id, haulerName: hauler || ticket.haulerName || '', truckNumber: load.truckNumber || ticket.truckNumber || '', companyId: load.truckingCompanyId || '', load })
  }
  return rows
}

/** What to fill in on those Harvest Day loads: `[{ id, patch }]`. */
function harvestDayPatches(rows, have) {
  return rows
    .map(({ id, load, haulerName, truckNumber }) => ({
      id,
      patch: {
        ...(!load.haulerName && !load.truckingCompanyName && haulerName ? { haulerName, truckingCompanyName: haulerName } : {}),
        ...(!load.truckNumber && truckNumber ? { truckNumber } : {}),
        ...linksFor({ ...load, haulerName, truckNumber }, have),
      },
    }))
    .filter(({ patch }) => Object.keys(patch).length)
}

const LEGAL_WORDS = new Set(['llc', 'inc', 'co', 'corp', 'company', 'ltd', 'lp', 'llp', 'the', 'and'])
const TRADE_WORDS = new Set(['trucking', 'trucks', 'truck', 'hauling', 'haulers', 'hauler', 'transport', 'transportation', 'logistics', 'services', 'service', 'farm', 'farms', 'ranch'])

/** The words that tell one company from another. */
function coreWords(name) {
  const words = text(name).toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((word) => word && !LEGAL_WORDS.has(word))
  const core = words.filter((word) => !TRADE_WORDS.has(word))
  return core.length ? core : words
}

function looksAlike(a, b) {
  const [left, right] = [coreWords(a), coreWords(b)]
  const [x, y] = [left.join(''), right.join('')]
  if (!x || !y) return false
  if (x === y) return true
  const [few, many] = left.length <= right.length ? [left, right] : [right, left]
  if (few.every((word) => many.includes(word)) && few.some((word) => word.length >= 4)) return true
  const shortest = Math.min(x.length, y.length)
  return shortest >= 5 && x.replace(/\D/g, '') === y.replace(/\D/g, '') && editDistance(x, y) <= (shortest >= 8 ? 2 : 1)
}

const pairKey = (a, b) => `same-hauler:${[a.id, b.id].sort().join('|')}`

/** Pairs of active companies whose names look like one company, without the ones a person said are different. */
function possibleDuplicates(companies, dismissed = []) {
  const hidden = new Set(dismissed)
  const list = (companies || []).filter(live)
  return list.flatMap((a, at) =>
    list
      .slice(at + 1)
      .filter((b) => !hidden.has(pairKey(a, b)) && (plainKey(a.name) === plainKey(b.name) || looksAlike(a.name, b.name)))
      .map((b) => ({ key: pairKey(a, b), a, b })),
  )
}

const isBlank = (value) => value == null || value === '' || (typeof value === 'object' && !Object.keys(value).length)

/**
 * Combine two companies in the main store's lists. The one kept takes the other's
 * names, trucks, drivers, and loads, and any contact detail it has blank. The
 * other stays on file as inactive, because settled loads still name it.
 * `units` maps each truck both had to the one kept.
 */
function combineMain(state, keepId, dropId) {
  const keep = state.truckingCompanies.find((item) => item.id === keepId)
  const drop = state.truckingCompanies.find((item) => item.id === dropId)
  if (!keep || !drop || keep === drop) return null
  const { id: _id, name: _name, active: _active, scaleAliases = [], ...details } = drop
  const kept = {
    ...keep,
    ...Object.fromEntries(Object.entries(details).filter(([key, value]) => isBlank(keep[key]) && !isBlank(value))),
    scaleAliases: withAliases(keep, [drop.name, ...scaleAliases]),
  }
  const mine = state.truckUnits.filter((unit) => live(unit) && unit.companyId === keepId)
  const units = {}
  const aliases = {}
  for (const unit of state.truckUnits) {
    if (unit.companyId !== dropId) continue
    const same = mine.find((item) => sameTruck(item, unit.truckNumber))
    if (!same) continue
    units[unit.id] = same.id
    aliases[same.id] = [...(aliases[same.id] || same.scaleAliases || []), unit.truckNumber, ...(unit.scaleAliases || [])].filter((name) => !M.isTruck({ truckNumber: same.truckNumber }, name))
  }
  const unitOf = (id) => units[id] || id
  return {
    units,
    state: {
      truckingCompanies: state.truckingCompanies.map((item) => (item === keep ? kept : item === drop ? { ...drop, active: false, mergedInto: keepId } : item)),
      truckUnits: state.truckUnits.map((unit) => {
        if (aliases[unit.id]) return { ...unit, scaleAliases: [...new Set(aliases[unit.id])] }
        if (unit.companyId !== dropId) return unit
        return units[unit.id] ? { ...unit, active: false } : { ...unit, companyId: keepId }
      }),
      drivers: (state.drivers || []).map((driver) => (driver.companyId === dropId || units[driver.truckUnitId] ? { ...driver, companyId: driver.companyId === dropId ? keepId : driver.companyId, truckUnitId: unitOf(driver.truckUnitId) } : driver)),
      loads: (state.loads || []).map((load) => (load.truckingCompanyId === dropId && !load.settled && !load.settledAt ? { ...load, truckingCompanyId: keepId, truckingCompanyName: kept.name, ...(load.truckUnitId ? { truckUnitId: unitOf(load.truckUnitId) } : {}) } : load)),
    },
  }
}

/** The same for the CASS book (a store draft): loads, waiting loads, fields, and default haulers. */
function combineCass(draft, keep, dropId, units = {}) {
  const swap = (item, key = 'truckingCompanyId') => {
    if (item?.[key] === dropId) item[key] = keep.id
  }
  for (const harvest of Object.values(draft.harvests || {})) {
    for (const assigned of Object.values(harvest.assign || {})) if (!assigned?.settled && !assigned?.settledAt) swap(assigned)
    for (const entry of harvest.held || []) {
      swap(entry.assign)
      if (entry.load?.truckingCompanyId !== dropId) continue
      entry.load = { ...entry.load, truckingCompanyId: keep.id, truckingCompanyName: keep.name, ...(entry.load.truckUnitId ? { truckUnitId: units[entry.load.truckUnitId] || entry.load.truckUnitId } : {}) }
    }
  }
  for (const field of draft.fields || []) swap(field)
  for (const pricing of Object.values(draft.pricing || {})) swap(pricing, 'defaultTruckingCompanyId')
  for (const sale of draft.sales || []) for (const load of sale.loads || []) swap(load)
}

function createdText(created) {
  const count = (n, one, many) => (n ? [`${n.toLocaleString('en-US')} new ${n === 1 ? one : many}`] : [])
  const parts = [...count(created?.companies?.length || 0, 'hauler company', 'hauler companies'), ...count(created?.units?.length || 0, 'truck', 'trucks')]
  return parts.length ? `Created ${parts.join(' and ')} from the file.` : ''
}

module.exports = { createProfiles, linkWaiting, harvestDayRows, harvestDayPatches, looksAlike, pairKey, possibleDuplicates, combineMain, combineCass, createdText }
