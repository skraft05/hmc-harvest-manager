/**
 * The Harvest Day load form is one screen for High Moisture Corn and Dry Corn:
 * the HMC screen in the main bundle (function `as`). Given commodity
 * "dry_corn", it asks window.HmcCass.useHarvestDayEntry for this adapter and
 * reads Dry Corn's contracts, loads, pay figures and save from here instead of
 * the HMC store. The fields, buttons, GAC inbox, label printer and order on
 * screen stay the HMC screen's own, so the two crops cannot drift apart.
 *
 * Dry Corn data stays where it always was: loads, assignments and parked loads
 * in the CASS book under harvests.dry_corn, contracts in the CASS contracts
 * list, pricing in pricing.dry_corn. Pure functions; the hook is in
 * harvestDayEntry.jsx.
 */

'use strict'

const M = require('./cassMath.cjs')
const { scaleNumber } = require('./loadIdentity.cjs')
const Checkoff = require('./cornCheckoffStates.cjs')
const Rules = require('./assessmentRules.cjs')
const { moistureProblem } = require('./moistureLimits.cjs')

const { DC, DS, Held, Alloc } = M
const DRY = 'dry_corn'
const LABEL_COMMODITY = 'Dry Corn'
const LABEL_SOURCE = 'gac-dry-corn'

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function positive(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function money(value) {
  return `$${num(value).toFixed(2)}`
}

/** A grower's fields for one contract: the contract's own field names, then the grower's fields in the field book. */
function fieldChoices(contract, book, growerId) {
  const rows = []
  const seen = new Set()
  const add = (field, id) => {
    const name = String(field?.name || '').trim()
    const key = name.toLowerCase()
    if (!name || seen.has(key)) return
    seen.add(key)
    rows.push({ id, name, field })
  }
  for (const field of contract?.fields || []) {
    if (field.active === false) continue
    add(field, `contract:${field.id}`)
  }
  for (const field of book || []) {
    if (field.growerId === growerId && field.active !== false) add(field, field.id)
  }
  return rows
}

/**
 * Active Dry Corn contracts in the shape the HMC form reads: `growerId`,
 * `active`, `name`, and `fields` ({ id, name, location, active }). The form
 * takes a grower's first one, as it does for HMC, so each grower's contracts
 * are listed with the one the next load goes to first: the earliest contract
 * date that has not reached its Contracted bushels (see dryCornAlloc.cjs).
 *
 * `lines` are the presented Dry Corn lines. A load split across two contracts
 * also gets an inactive stand-in contract at its blended $ / bu, so Recent
 * loads figures it the way the load list does. A contract that was turned off is
 * listed last, still inactive, while loads are on it, for the same reason.
 */
function entryContracts(cass, lines) {
  const filled = Alloc.filledByContract(lines || [])
  const active = (cass?.contracts || []).filter((contract) => contract.commodity === DRY && contract.active !== false)
  const shaped = (contract) => ({
    ...contract,
    fields: fieldChoices(contract, cass.fields, contract.growerId).map((row) => ({
      id: row.id,
      name: row.name,
      location: row.field?.location || '',
      active: true,
    })),
  })
  const out = []
  const done = new Set()
  for (const contract of active) {
    if (done.has(contract.growerId)) continue
    done.add(contract.growerId)
    const mine = active.filter((item) => item.growerId === contract.growerId)
    const ranked = Alloc.rankContracts(mine, contract.growerId)
    const open = Alloc.openContract(ranked, filled)
    const order = [...(open ? [open] : []), ...ranked.filter((item) => item !== open), ...mine.filter((item) => !ranked.includes(item))]
    for (const item of order) out.push(shaped(item))
  }
  for (const line of lines || []) {
    if (!(line.splitContracts > 1) || !line.growerId || !(num(line.dryCorn?.correctedBushels) > 0)) continue
    out.push({ id: `split:${line.ticketNumber}`, growerId: line.growerId, commodity: DRY, name: 'Split load', active: false, live: true, fields: [], blendedPricePerBu: line.growerPrice })
  }
  const used = new Set((lines || []).map((line) => line.contractId).filter(Boolean))
  for (const contract of cass?.contracts || []) {
    if (contract.commodity === DRY && contract.active === false && used.has(contract.id)) out.push(shaped(contract))
  }
  return out
}

/** The price a Dry Corn load is paid at: its contract's $ / bu, also after the contract is turned off, else the Pricing rules default. */
function contractPrice(contract, settings) {
  const dc = DC.normalizeSettings(settings)
  if (contract && contract.blendedPricePerBu != null) return num(contract.blendedPricePerBu)
  if (contract && contract.live !== false && num(contract.pricePerBu) > 0) return num(contract.pricePerBu)
  return num(dc.defaultPricePerBu)
}

/**
 * The HMC result strip and Recent loads read these names from the HMC load
 * calculation. Dry Corn fills them from its own figuring (dryCorn.cjs): base
 * moisture shrink, corrected bushels, the moisture premium or discount table
 * and the state corn assessment. `savedLine` is the presented line when the load
 * is already saved, so a paid load shows the assessment it was paid at.
 */
function calculate(input, settings, parts, savedLine) {
  const typed = DC.normalizeSettings(settings)
  const moisture = positive(input?.testedMoisture)
  const rule = savedLine?.assessmentRule || Rules.currentDryRule(typed.assessment, { ids: [], bushels: bushelsOf(input?.deliveredTons, moisture, typed) })
  const dc = DC.normalizeSettings(Rules.withRule(typed, rule))
  const price = Math.max(0, num(input?.contractPricePerBu))
  const base = { moisturePct: moisture, foreignMaterialPct: num(input?.foreignMaterial), overnight: Boolean(input?.nightBefore), settings: dc }
  const wetTons = num(input?.deliveredTons)
  const shared = Array.isArray(parts) && parts.length > 1
  const calc = shared
    ? DC.calculateSplitLoad({ ...base, wetTons }, parts.map((part) => ({ share: part.share, pricePerBu: Math.max(0, num(part.pricePerBu)) }))).calc
    : DC.calculateDryCornLoad({ ...base, wetTons, pricePerBu: price })
  const blended = shared ? num(calc.pricePerBu) : price
  const unpriced = !(blended > 0)
  const over = moisture != null && moisture > dc.maxMoisturePct
  const band = calc.band ? calc.band.label || DC.bandText(calc.band) : 'No range'
  const adjust = calc.premium + calc.fmDock
  const result = {
    commodity: DRY,
    correctedTons: calc.correctedTons,
    bushelWeightAdjFactor: calc.factor,
    correctedBushels: calc.correctedBushels,
    correctedBushelWeight: num(input?.testedBushelWeight),
    bushelWeightPass: true,
    moistureBand: over ? 'too_wet' : calc.band ? 'band' : 'blank',
    moisturePayoutPerBu: calc.moisturePerBu,
    payoutLabel: DC.perBuLabel(calc.moisturePerBu),
    statusLabel: over ? `${band} · over the ${dc.maxMoisturePct}% limit` : band,
    moistureForPremium: moisture == null ? 0 : (calc.premiumMoisturePct ?? moisture) / 100,
    foreignMaterialPass: !(adjust < 0),
    premiumPerLoad: adjust,
    blendedPricePerBu: blended,
    coloradoCornAssessment: calc.assessment,
    grossPayout: calc.grossPay,
    netPayout: calc.netPay,
    unpriced,
    correctedTonsLabel: `Corrected tons @ ${dc.baseMoisturePct}%`,
    ccaHint: dc.assessment.enabled
      ? dc.assessment.rateType === 'percent_of_value' && dc.assessment.ratePct > 0
        ? `−${Checkoff.formatPct(dc.assessment.ratePct)} of value`
        : `−${Checkoff.formatPerBu(dc.assessment.perBu)} / corrected bu`
      : rule.use === 'feeds' && rule.per === 'none' ? 'Not held: own feed' : typed.assessment.enabled ? 'No state assessment' : 'Off in Pricing rules',
    contractHint: shared ? ` · Dry Corn, split across ${parts.length} contracts` : ' · Dry Corn',
    premiumHint: calc.fmDock < 0 ? 'Moisture + foreign material dock' : 'Moisture premium / discount',
  }
  if (!unpriced) return result
  return { ...result, premiumPerLoad: 0, coloradoCornAssessment: 0, grossPayout: 0, netPayout: 0, blendedPricePerBu: 0, payoutLabel: '—' }
}

/**
 * Where a load of this size would go for one grower: [{ contractId, share, pricePerBu }]
 * in contract-date order, with the first contract landing exactly on its amount.
 * Used for the result strip and for saving.
 */
function planFor(cass, growerId, filled, correctedBushels, settings) {
  const ranked = Alloc.rankContracts(cass?.contracts, growerId)
  if (!ranked.length) return []
  const plan = Alloc.planLoad(ranked, filled, correctedBushels)
  return plan.parts.map((part) => ({
    contractId: part.contractId,
    share: part.share,
    bushels: part.bushels,
    pricePerBu: contractPrice(ranked.find((contract) => contract.id === part.contractId), settings),
    overfilled: plan.overfilled,
  }))
}

/** Corrected bushels of a load of these tons and this moisture (price does not matter). */
function bushelsOf(tons, moisture, settings) {
  return DC.calculateDryCornLoad({ wetTons: num(tons), moisturePct: moisture, pricePerBu: 0, settings }).correctedBushels
}

/** The load's pay the way the form would show it for this grower, split across contracts when the load crosses an amount. */
function calculateFor(cass, growerId, filled, input, settings) {
  const moisture = positive(input?.testedMoisture)
  const tons = num(input?.deliveredTons)
  const parts = moisture != null && tons > 0 && growerId ? planFor(cass, growerId, filled, bushelsOf(tons, moisture, settings), settings) : []
  return calculate(input, settings, parts.length > 1 ? parts : null)
}

/**
 * Dry Corn loads in the shape the HMC Recent loads list reads, oldest first.
 * `lines` are the presented Dry Corn lines (they carry the contract, grower and
 * field the load list shows); the raw loads add what only the load keeps.
 */
function entryLoads(lines, harvest) {
  const raw = new Map((harvest?.loads || []).map((load) => [DS.ticketKey(load.ticketNumber), load]))
  return (lines || [])
    .map((line) => {
      const load = raw.get(DS.ticketKey(line.ticketNumber)) || {}
      return {
        id: `dry:${line.ticketNumber}`,
        ticketNumber: line.ticketNumber,
        growerId: line.growerId || '',
        contractId: line.contractId || '',
        fieldId: line.fieldId || '',
        date: M.F.localDay(line.arrivedAt || ''),
        arrivedAt: line.arrivedAt || '',
        testedMoisture: line.moisturePct ?? 0,
        testedBushelWeight: line.testWeightLbsBu ?? load.testWeightLbsBu ?? 0,
        foreignMaterial: load.foreignMaterial ?? 0,
        deliveredTons: num(line.wetTons),
        nightBefore: Boolean(load.nightBefore),
        truckingCompanyName: line.haulerName || load.haulerName || '',
        truckNumber: line.truckNumber || load.truckNumber || '',
        driverName: load.driverName || '',
      }
    })
    .sort((a, b) => String(a.arrivedAt).localeCompare(String(b.arrivedAt)))
}

function findRaw(harvest, ticket) {
  const key = DS.ticketKey(ticket)
  if (!key) return null
  return (harvest?.loads || []).find((load) => DS.ticketKey(load.ticketNumber) === key) || null
}

/**
 * The saved load a ticket would duplicate, or null. A load already on the list
 * from the scale file with no moisture yet is not a duplicate: saving the form
 * puts the moisture on it, the way a GAC reading did before.
 */
function findLoad(harvest, ticket) {
  const load = findRaw(harvest, ticket)
  if (!load || positive(load.moisturePct) == null) return null
  return { ticketNumber: load.ticketNumber, date: M.F.localDay(load.arrivedAt || '') }
}

/** The newest GAC reading for this ticket's own number with the moisture the form is saving, if any. */
function readingFor(readings, ticket, moisture) {
  const key = DS.ticketKey(scaleNumber(ticket))
  const list = (readings || []).filter((reading) => DS.usableReading(reading) && DS.ticketKey(reading.sampleId) === key && Math.abs(num(reading.moisturePct) - moisture) < 1e-9)
  return list.length ? list[list.length - 1] : null
}

/** Moisture, test weight and the GAC source (when the moisture came from a reading) for a load. */
function withMoisture(row, { moisture, testWeight, reading }) {
  const typed = DS.typeMoisture(row, String(moisture))
  const next = reading ? DS.applyReading(typed, reading) : typed
  next.testWeightLbsBu = testWeight
  return next
}

function arrivedNow(now) {
  return {
    arrivedAt: now.toISOString(),
    arrivedWall: now.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  }
}

/**
 * Save what the HMC form built (its load object) as a Dry Corn load in the CASS
 * book `draft`. With a grower and contract the load goes on the load list;
 * without one it is parked under Needs grower / field, as HMC does. A ticket
 * already on the list from the scale file with no moisture gets the moisture
 * and test weight; its scale weights stay.
 *
 * ctx: { growers, readings, newId, now }
 */
function saveLoad(draft, load, ctx = {}) {
  const hv = draft.harvests[DRY]
  const number = String(load?.ticketNumber || '').trim()
  if (!number) return { ok: false, message: 'Ticket number is required.' }
  const moisture = positive(load.testedMoisture)
  if (moisture == null) return { ok: false, message: 'Enter the moisture as a percent.' }
  const impossible = moistureProblem(moisture, DRY)
  if (impossible) return { ok: false, message: impossible }
  const testWeight = positive(load.testedBushelWeight)
  const existing = findRaw(hv, number)
  if (existing && positive(existing.moisturePct) != null) {
    return { ok: false, message: `Ticket ${number} is already saved. Each ticket number can only be used once.` }
  }
  const reading = readingFor(ctx.readings, number, moisture)
  const tons = positive(load.deliveredTons) || 0
  const extras = {
    foreignMaterial: num(load.foreignMaterial),
    nightBefore: Boolean(load.nightBefore),
  }
  const growerId = String(load.growerId || '')
  const contractId = String(load.contractId || '')
  const grower = (ctx.growers || []).find((item) => item.id === growerId) || null
  const contract = (draft.contracts || []).find((item) => item.id === contractId && item.commodity === DRY) || null

  if (existing) {
    hv.loads = hv.loads.map((row) => {
      if (row !== existing) return row
      const next = withMoisture({ ...row, ...extras }, { moisture, testWeight, reading })
      if (!(num(row.wetTons) > 0) && tons > 0) next.wetTons = tons
      if (!row.truckNumber && load.truckNumber) next.truckNumber = load.truckNumber
      if (!row.haulerName && load.truckingCompanyName) next.haulerName = load.truckingCompanyName
      if (!row.driverName && load.driverName) next.driverName = load.driverName
      return next
    })
    const ticket = String(existing.ticketNumber)
    let placed = null
    if (grower && contract) {
      if (!hv.assign) hv.assign = {}
      const fieldId = bookFieldId(draft, grower, contract, load.fieldId)
      const current = hv.assign[ticket] || {}
      const several = Alloc.rankContracts(draft.contracts, grower.id).length > 1
      const pinned = Object.prototype.hasOwnProperty.call(current, 'contractId')
      if (several && !pinned && !isSettled(current)) {
        const filled = Alloc.filledByContract(presentLines(draft, ctx.growers).filter((line) => DS.ticketKey(line.ticketNumber) !== DS.ticketKey(ticket)))
        const row = hv.loads.find((item) => DS.ticketKey(item.ticketNumber) === DS.ticketKey(ticket))
        placed = placement(draft, grower, row, filled)
      }
      const pick = placed || (isSettled(current) || (several && pinned) ? { contractId: current.contractId, ...(current.split ? { split: current.split } : {}), ...(current.auto ? { auto: true } : {}) } : { contractId: contract.id })
      hv.assign[ticket] = {
        ...current,
        ...pick,
        ...(fieldId ? { fieldId } : {}),
        ...(load.truckingCompanyId ? { truckingCompanyId: load.truckingCompanyId } : {}),
      }
      if (!pick.split) delete hv.assign[ticket].split
      if (placed) {
        if (placed.provisional) hv.assign[ticket].provisional = true
        else delete hv.assign[ticket].provisional
      }
    }
    hv.held = (hv.held || []).filter((item) => DS.ticketKey(item.ticketNumber) !== DS.ticketKey(number))
    const moved = grower && contract ? settleProvisional(draft, { growers: ctx.growers }) : null
    const base = `Saved the moisture on ticket ${ticket}, already on the Dry Corn load list from the scale file`
    const notes = [placed && placed.note, moved && moved.note].filter(Boolean)
    return { ok: true, message: '', saved: notes.length ? `${base}. ${notes.join(' ')}` : base }
  }

  const when = arrivedNow(ctx.now || new Date())
  const base = {
    ticketNumber: number,
    customer: '',
    ...when,
    wetTons: tons,
    ...(load.tonsConvertedFromLb ? { netLb: num(load.tonsConvertedFromLb) } : {}),
    truckNumber: String(load.truckNumber || ''),
    haulerName: String(load.truckingCompanyName || ''),
    driverName: String(load.driverName || ''),
    handEntered: true,
    ...extras,
  }
  const row = withMoisture(base, { moisture, testWeight, reading })

  if (!grower || !contract) {
    const result = Held.holdLoad(
      hv,
      { ticketNumber: number, growerId: '', contractId: '', fieldId: '', row, assign: { truckingCompanyId: load.truckingCompanyId || '' } },
      ctx.newId,
    )
    return { ok: result.ok, message: result.message }
  }

  const fieldId = bookFieldId(draft, grower, contract, load.fieldId)
  const fieldName = (draft.fields || []).find((item) => item.id === fieldId)?.name || ''
  row.customer = [grower.name, fieldName].filter(Boolean).join(' ')
  const several = Alloc.rankContracts(draft.contracts, grower.id).length > 1
  const placed = several ? placement(draft, grower, row, Alloc.filledByContract(presentLines(draft, ctx.growers))) : null
  hv.loads = [...(hv.loads || []), row]
  if (!hv.assign) hv.assign = {}
  hv.assign[number] = {
    ...(hv.assign[number] || {}),
    contractId: placed ? placed.contractId : contract.id,
    ...(placed && placed.split ? { split: placed.split } : {}),
    ...(placed ? { auto: true } : {}),
    ...(placed && placed.provisional ? { provisional: true } : {}),
    fieldId,
    truckingCompanyId: load.truckingCompanyId || '',
  }
  hv.held = (hv.held || []).filter((item) => DS.ticketKey(item.ticketNumber) !== DS.ticketKey(number))
  const moved = several ? settleProvisional(draft, { growers: ctx.growers }) : null
  const notes = [placed && placed.note, moved && moved.note].filter(Boolean)
  return notes.length ? { ok: true, message: '', saved: `Saved ticket ${number}. ${notes.join(' ')}` } : { ok: true, message: '' }
}

function presentLines(draft, growers) {
  return M.presentHarvest({
    commodity: DRY,
    harvest: draft.harvests[DRY],
    pricing: draft.pricing && draft.pricing[DRY],
    contracts: draft.contracts,
    growers,
    fields: draft.fields,
  }).lines
}

function dryCornSettings(draft) {
  return M.normalizePricing(DRY, draft.pricing && draft.pricing[DRY]).dryCorn
}

/**
 * Where a saved load goes for a grower with two or more contracts: the
 * earliest contract date still short of its Contracted bushels, and the rest
 * on the next one when the load crosses the amount. `note` says so in words
 * for the Saved message when the load was split or went past the last amount.
 */
function placement(draft, grower, row, filled) {
  const ranked = Alloc.rankContracts(draft.contracts, grower.id)
  const bushels = bushelsOf(row.wetTons, positive(row.moisturePct), dryCornSettings(draft))
  const plan = Alloc.planLoad(ranked, filled, bushels)
  const nameOf = (id) => ranked.find((contract) => contract.id === id)?.name || 'Contract'
  const bu = (value) => Math.round(value * 100) / 100
  const provisional = !(bushels > 0)
  let note = ''
  if (provisional) {
    note = plan.overfilled
      ? `No tons yet. Every contract is at its amount, so this load is held provisionally on ${nameOf(plan.contractId)}, past its amount, until tons are entered.`
      : `No tons yet, so this load is placed provisionally on ${nameOf(plan.contractId)}. It is placed again by contract date when tons are entered.`
  } else if (plan.split) {
    note = `Split by contract amount: ${plan.parts.map((part, index) => `${bu(part.bushels)} bu to ${nameOf(part.contractId)}${index < plan.parts.length - 1 ? ' (now at its amount)' : ''}`).join(', ')}.`
  } else if (plan.overfilled) {
    note = `Every contract is at its amount; this load went on ${nameOf(plan.contractId)}, past its amount.`
  }
  return { contractId: plan.contractId, split: plan.split, note, overfilled: plan.overfilled, provisional }
}

/** The Dry Corn tickets on one contract, whole or in part, however they came to be on it. */
function loadsOnContract(draft, growers, contractId) {
  const on = (item) => item && (item.contractId === contractId || (item.split || item.portions || []).some((part) => part.contractId === contractId))
  const assign = draft.harvests[DRY].assign || {}
  const saved = new Set((draft.harvests[DRY].loads || []).map((load) => String(load.ticketNumber)))
  const placed = Object.keys(assign).filter((ticket) => saved.has(ticket) && on(assign[ticket]))
  return [...new Set([...presentLines(draft, growers).filter(on).map((line) => String(line.ticketNumber)), ...placed])]
}

/**
 * Turn a contract off, or on again. The loads already on it are pinned to it
 * first, so a load the scale name put there, or one still waiting for its tons,
 * keeps this contract and its price; only new loads go elsewhere.
 * Returns how many loads stay on it.
 */
function setContractActive(draft, growers, contractId, active) {
  const contract = draft.contracts.find((item) => item.id === contractId)
  if (!contract) return 0
  const tickets = loadsOnContract(draft, growers, contractId)
  if (!active) {
    const hv = draft.harvests[DRY]
    if (!hv.assign) hv.assign = {}
    for (const ticket of tickets) {
      const current = hv.assign[ticket] || {}
      const next = { ...current, contractId: Object.prototype.hasOwnProperty.call(current, 'contractId') ? current.contractId : contractId }
      if (current.provisional || !current.split) delete next.auto
      delete next.provisional
      hv.assign[ticket] = next
    }
  }
  contract.active = active
  return tickets.length
}

/** Settled Dry Corn loads on any of a grower's contracts, for the question before the grower is deleted. */
function settledForGrower(draft, growerId) {
  const mine = new Set((draft.contracts || []).filter((contract) => contract.commodity === DRY && contract.growerId === growerId).map((contract) => contract.id))
  const assign = (draft.harvests && draft.harvests[DRY] && draft.harvests[DRY].assign) || {}
  return Object.entries(assign)
    .filter(([, item]) => isSettled(item) && (mine.has(item.contractId) || (item.split || []).some((part) => mine.has(part.contractId))))
    .map(([ticket, item]) => ({ ticketNumber: `${ticket} (Dry Corn)`, settled: true, settledAs: item.settledAs, paidDate: item.paidDate }))
}

/** A settled load is never moved. Set when its settlement is finalized or marked paid; cleared only by Unsettle in Settlements. */
function isSettled(assigned) {
  return Boolean(assigned && (assigned.settled || assigned.settledAt))
}

/**
 * A settlement was finalized (as 'finalized') or marked paid (as 'paid'): the
 * loads it includes become settled and never move. Only loads that are in the
 * settlement's pay are settled: placed on a contract, with tons and a moisture,
 * not held off the check, not provisional, not already settled. The contract is
 * pinned on the load, so a contract that was matched by scale name stays put too.
 * Returns { settled, skipped: [{ ticketNumber, reason }] }.
 */
function localDateIso(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now)
  if (!Number.isFinite(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function normalizePaidDate(paidDate, now = new Date()) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(paidDate || '').trim())
  return m ? m[1] : localDateIso(now)
}

function settleLoads(draft, tickets, { as = 'finalized', now = new Date(), paidDate, growers } = {}) {
  const hv = draft.harvests[DRY]
  if (!hv.assign) hv.assign = {}
  const wanted = new Set((tickets || []).map((ticket) => DS.ticketKey(ticket)))
  const out = { settled: 0, skipped: [] }
  const stamp = (now instanceof Date ? now : new Date(now)).toISOString()
  const effectivePaidDate = as === 'paid' ? normalizePaidDate(paidDate, now) : ''
  for (const line of presentLines(draft, growers)) {
    if (!wanted.has(DS.ticketKey(line.ticketNumber))) continue
    const current = hv.assign[line.ticketNumber] || {}
    const skip = (reason) => out.skipped.push({ ticketNumber: line.ticketNumber, reason })
    if (isSettled(current)) {
      if (as === 'paid' && current.settledAs !== 'paid') {
        hv.assign[line.ticketNumber] = {
          ...current,
          settled: true,
          settledAs: 'paid',
          settledAt: stamp,
          paidDate: effectivePaidDate,
          paidAssessment: M.lineAssessment(line),
        }
        out.settled += 1
      }
      continue
    }
    if (!line.contractId) skip('no contract')
    else if (!(num(line.wetTons) > 0)) skip('no tons yet')
    else if (!line.matched) skip('no moisture')
    else if (line.holdGrower) skip('held off the check')
    else if (current.provisional) skip('still provisional')
    else {
      hv.assign[line.ticketNumber] = {
        ...current,
        contractId: Object.prototype.hasOwnProperty.call(current, 'contractId') ? current.contractId : line.contractId,
        settled: true,
        settledAs: as === 'paid' ? 'paid' : 'finalized',
        settledAt: stamp,
        ...(as === 'paid' ? { paidDate: effectivePaidDate, paidAssessment: M.lineAssessment(line) } : {}),
      }
      out.settled += 1
    }
  }
  return out
}

/** The explicit Unsettle action: the loads can move again. Returns how many were unsettled. */
function unsettleLoads(draft, tickets) {
  const hv = draft.harvests[DRY]
  let count = 0
  for (const ticket of tickets || []) {
    const key = Object.keys(hv.assign || {}).find((item) => DS.ticketKey(item) === DS.ticketKey(ticket))
    const current = key ? hv.assign[key] : null
    if (!isSettled(current)) continue
    const next = { ...current }
    delete next.settled
    delete next.settledAs
    delete next.settledAt
    delete next.paidDate
    delete next.paidAssessment
    hv.assign[key] = next
    count += 1
  }
  return count
}

function byArrival(a, b) {
  return String(a.arrivedAt).localeCompare(String(b.arrivedAt)) || String(a.ticketNumber).localeCompare(String(b.ticketNumber), undefined, { numeric: true })
}

/**
 * Recalculate the loads that are only provisionally on a contract.
 *
 * A load is provisional when the rule placed it (assign.auto) while it had no
 * tons yet (assign.provisional, or it still has no tons). With the grower's
 * priority contract it goes whole to the first contract with room. When tons
 * arrive, the provisional loads are placed again in load date order, against the
 * room left after every fixed load: the priority contract fills first, the load
 * that crosses its amount is split, and the rest roll to the next contract. A
 * load that got its tons becomes fixed. Loads still without tons stay
 * provisional, on whichever contract is open after that. This can move many
 * provisional loads at once.
 *
 * Never touched: settled loads, loads placed by hand or pinned (an assignment
 * with no `auto`), loads with tons that were already placed by the split rule,
 * and growers with fewer than two live contracts. With includeUnplaced, loads
 * that have a grower and moisture but no contract yet are placed too.
 *
 * Returns { placed, moved, split, overfilled, note }: `placed` counts loads whose
 * placement changed, `moved` the loads still without tons that went to another
 * contract.
 */
function settleProvisional(draft, { growers, includeUnplaced = false } = {}) {
  const out = { placed: 0, moved: 0, split: 0, overfilled: 0, note: '' }
  const hv = draft.harvests[DRY]
  if (!hv.assign) hv.assign = {}
  const lines = presentLines(draft, growers)
  const settings = dryCornSettings(draft)
  const hasTons = (line) => num(line.wetTons) > 0
  const candidates = lines.filter((line) => {
    const assigned = hv.assign[line.ticketNumber] || {}
    if (isSettled(assigned) || !line.growerId) return false
    if (Alloc.rankContracts(draft.contracts, line.growerId).length < 2) return false
    if (Object.prototype.hasOwnProperty.call(assigned, 'contractId')) return Boolean(assigned.auto) && (Boolean(assigned.provisional) || !hasTons(line))
    return includeUnplaced && line.matched && !line.contractPinned && !line.contractId
  })
  if (!candidates.length) return out
  const skip = new Set(candidates.map((line) => line.ticketNumber))
  const filled = Alloc.filledByContract(lines.filter((line) => !skip.has(line.ticketNumber)))
  const ready = candidates.filter((line) => hasTons(line) && positive(line.moisturePct) != null).sort(byArrival)
  const waiting = candidates.filter((line) => !hasTons(line)).sort(byArrival)
  const nameOf = new Map((draft.contracts || []).map((contract) => [contract.id, contract.name || 'Contract']))
  const unnamed = new Set()

  const write = (line, contractId, split, provisional, countMove) => {
    const before = hv.assign[line.ticketNumber]
    const had = before && Object.prototype.hasOwnProperty.call(before, 'contractId')
    const next = { ...(before || {}), contractId, auto: true }
    delete next.split
    delete next.provisional
    if (split) next.split = split
    if (provisional) next.provisional = true
    const same = had && before.contractId === contractId && JSON.stringify(before.split || null) === JSON.stringify(split || null)
    hv.assign[line.ticketNumber] = next
    if (!same) {
      out.placed += 1
      if (had && countMove) out.moved += 1
    }
  }

  for (const line of ready) {
    const ranked = Alloc.rankContracts(draft.contracts, line.growerId)
    const plan = Alloc.planLoad(ranked, filled, bushelsOf(line.wetTons, line.moisturePct, settings))
    write(line, plan.contractId, plan.split, false, false)
    for (const part of plan.parts) filled.set(part.contractId, (filled.get(part.contractId) || 0) + part.bushels)
    if (plan.split) out.split += 1
    if (plan.overfilled) out.overfilled += 1
  }
  for (const line of waiting) {
    const ranked = Alloc.rankContracts(draft.contracts, line.growerId)
    const target = Alloc.openContract(ranked, filled)
    write(line, target.id, null, true, true)
    if (!ranked.some((contract) => Alloc.roomOf(contract, filled) > 0)) {
      out.overfilled += 1
      unnamed.add(nameOf.get(target.id))
    }
  }
  const notes = []
  if (out.moved) notes.push(`${out.moved} load${out.moved === 1 ? '' : 's'} placed by contract date moved to another contract.`)
  if (waiting.length && unnamed.size) notes.push(`Every contract is at its amount: loads with no tons yet stay provisionally on ${[...unnamed].join(', ')}, past its amount.`)
  out.note = notes.join(' ')
  return out
}

/**
 * Place loads that no one has put on a contract (no contract chosen and no
 * scale-name match) by contract date, and recalculate the provisional ones.
 * Oldest first, so the contract amounts fill in the order the corn arrived.
 * A load pinned to a contract, including one chosen by hand, is never
 * touched, and neither is a load that already has a split.
 * Returns { placed, moved, split, overfilled }.
 */
function placeByPriority(draft, { growers } = {}) {
  const { placed, moved, split, overfilled } = settleProvisional(draft, { growers, includeUnplaced: true })
  return { placed, moved, split, overfilled }
}

/**
 * Growers whose every live Dry Corn contract is at its amount, so a new load
 * goes past the last one. Contracts with no amount never fill, so a grower
 * with one of those is never listed.
 */
function fullGrowers(draft, growers) {
  const lines = presentLines(draft, growers)
  const filled = Alloc.filledByContract(lines)
  const ids = [...new Set((draft.contracts || []).filter((contract) => contract.commodity === DRY).map((contract) => contract.growerId).filter(Boolean))]
  const out = []
  for (const growerId of ids) {
    const ranked = Alloc.rankContracts(draft.contracts, growerId)
    if (!ranked.length || ranked.some((contract) => Alloc.roomOf(contract, filled) > 0)) continue
    const name = (growers || []).find((item) => item.id === growerId)?.name || 'This grower'
    out.push({ growerId, growerName: name, message: `Every Dry Corn contract for ${name} is at its amount. New loads go on ${ranked[ranked.length - 1].name || 'the last contract'}, past its amount.` })
  }
  return out
}

/** The field-book id for a form field choice; a contract field name is added to the book first, as the hand entry form did. */
function bookFieldId(draft, grower, contract, choice) {
  const id = String(choice || '').trim()
  if (!id) return ''
  if (!id.startsWith('contract:')) return (draft.fields || []).some((field) => field.id === id) ? id : ''
  const picked = fieldChoices(contract, draft.fields, grower.id).find((row) => row.id === id)
  if (!picked) return ''
  const year = String(contract.harvestYear || new Date().getFullYear()).slice(0, 4)
  let count = 0
  draft.fields = M.rememberFields(draft.fields, grower.id, [picked.field], year, () => `field_${Date.now().toString(36)}_${(count += 1)}`)
  return (draft.fields || []).find((field) => field.growerId === grower.id && M.fieldNameKey(field.name) === M.fieldNameKey(picked.name))?.id || ''
}

/** The label printer's commodity list with Dry Corn in it, first. */
function labelCommodities(list) {
  const rest = (Array.isArray(list) ? list : []).filter((item) => String(item).trim().toLowerCase() !== LABEL_COMMODITY.toLowerCase())
  return [LABEL_COMMODITY, ...rest]
}

/** What the Simple Track catalog keeps for a Dry Corn label beyond what the HMC label sends. */
function labelExtra(cass, fieldId, contract) {
  const id = String(fieldId || '')
  const choice = (contract?.fields || []).find((field) => field.id === id)
  const bookId = id.startsWith('contract:') ? '' : id
  const book = (cass?.fields || []).find((field) => field.id === bookId)
  return { fieldId: bookId, fieldName: choice?.name || book?.name || '' }
}

const HEADER = {
  kicker: 'Pit entry',
  title: 'Dry Corn Harvest',
  lead: 'Enter ticket, moisture, and bushel weight to save. Optionally attach trucking company, truck #, and driver. Field and delivered tons can wait (or come from the Dry Corn scale file under More for Dry Corn). GAC Sample ID fills moisture & test weight when it matches the ticket.',
}

const TEXT = {
  nightBefore: 'Night-before load (kept on the load; no overnight setting in Pricing rules, so pay is unchanged)',
  fieldTip: 'Tip: add field names to the Dry Corn contract or the field book (optional) to track loads by field later.',
}

/** Form texts that depend on the company's Pricing rules for Dry Corn. */
function textFor(settings) {
  const dc = DC.normalizeSettings(settings)
  const points = dc.overnight.pointsOff
  const fm = dc.foreignMaterial
  return {
    ...TEXT,
    nightBefore: points > 0 ? `Night-before load (reads the premium range ${points} point${points === 1 ? '' : 's'} drier, per Pricing rules)` : TEXT.nightBefore,
    foreignMaterial: fm.dockPerBuPerPoint > 0 ? `Foreign material %: over ${fm.freePct}% docks ${money(fm.dockPerBuPerPoint)} / bu per point (Pricing rules)` : '',
  }
}

module.exports = {
  DRY,
  LABEL_COMMODITY,
  LABEL_SOURCE,
  HEADER,
  TEXT,
  textFor,
  fieldChoices,
  entryContracts,
  contractPrice,
  calculate,
  calculateFor,
  planFor,
  bushelsOf,
  placeByPriority,
  settleProvisional,
  fullGrowers,
  loadsOnContract,
  setContractActive,
  settledForGrower,
  isSettled,
  settleLoads,
  unsettleLoads,
  entryLoads,
  findLoad,
  readingFor,
  saveLoad,
  bookFieldId,
  labelCommodities,
  labelExtra,
}
