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

const { DC, DS, Held } = M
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
 * takes a grower's first one, as it does for HMC.
 */
function entryContracts(cass) {
  return (cass?.contracts || [])
    .filter((contract) => contract.commodity === DRY && contract.active !== false)
    .map((contract) => ({
      ...contract,
      fields: fieldChoices(contract, cass.fields, contract.growerId).map((row) => ({
        id: row.id,
        name: row.name,
        location: row.field?.location || '',
        active: true,
      })),
    }))
}

/** The price a Dry Corn load is paid at: a live contract's $ / bu, else the Pricing rules default. */
function contractPrice(contract, settings) {
  const dc = DC.normalizeSettings(settings)
  if (contract && contract.live !== false && contract.active !== false && num(contract.pricePerBu) > 0) return num(contract.pricePerBu)
  return num(dc.defaultPricePerBu)
}

/**
 * The HMC result strip and Recent loads read these names from the HMC load
 * calculation. Dry Corn fills them from its own figuring (dryCorn.cjs): base
 * moisture shrink, corrected bushels, the moisture premium or discount table
 * and the Colorado Corn Assessment, all from Pricing rules.
 */
function calculate(input, settings) {
  const dc = DC.normalizeSettings(settings)
  const moisture = positive(input?.testedMoisture)
  const price = Math.max(0, num(input?.contractPricePerBu))
  const calc = DC.calculateDryCornLoad({ wetTons: num(input?.deliveredTons), moisturePct: moisture, pricePerBu: price, settings: dc })
  const unpriced = !(price > 0)
  const over = moisture != null && moisture > dc.maxMoisturePct
  const band = calc.band ? calc.band.label || DC.bandText(calc.band) : 'No range'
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
    moistureForPremium: moisture == null ? 0 : moisture / 100,
    foreignMaterialPass: !(calc.premium < 0),
    premiumPerLoad: calc.premium,
    blendedPricePerBu: price,
    coloradoCornAssessment: calc.assessment,
    grossPayout: calc.grossPay,
    netPayout: calc.netPay,
    unpriced,
    correctedTonsLabel: `Corrected tons @ ${dc.baseMoisturePct}%`,
    ccaHint: dc.assessment.enabled ? `−${money(dc.assessment.perBu)} / corrected bu` : 'Off in Pricing rules',
    contractHint: ' · Dry Corn',
    premiumHint: 'Moisture premium / discount',
  }
  if (!unpriced) return result
  return { ...result, premiumPerLoad: 0, coloradoCornAssessment: 0, grossPayout: 0, netPayout: 0, blendedPricePerBu: 0, payoutLabel: '—' }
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
        date: String(line.arrivedAt || '').slice(0, 10),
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
  return { ticketNumber: load.ticketNumber, date: String(load.arrivedAt || '').slice(0, 10) }
}

/** The newest GAC reading for this ticket with the moisture the form is saving, if any. */
function readingFor(readings, ticket, moisture) {
  const key = DS.ticketKey(ticket)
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
  const limit = DC.LIMITS.maxMoisturePct.max
  if (moisture == null || moisture > limit) return { ok: false, message: `Moisture must be a percent between 0 and ${limit}.` }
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
    if (grower && contract) {
      if (!hv.assign) hv.assign = {}
      const fieldId = bookFieldId(draft, grower, contract, load.fieldId)
      hv.assign[ticket] = {
        ...(hv.assign[ticket] || {}),
        contractId: contract.id,
        ...(fieldId ? { fieldId } : {}),
        ...(load.truckingCompanyId ? { truckingCompanyId: load.truckingCompanyId } : {}),
      }
    }
    hv.held = (hv.held || []).filter((item) => DS.ticketKey(item.ticketNumber) !== DS.ticketKey(number))
    return { ok: true, message: '', saved: `Saved the moisture on ticket ${ticket}, already on the Dry Corn load list from the scale file` }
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
  hv.loads = [...(hv.loads || []), row]
  if (!hv.assign) hv.assign = {}
  hv.assign[number] = {
    ...(hv.assign[number] || {}),
    contractId: contract.id,
    fieldId,
    truckingCompanyId: load.truckingCompanyId || '',
  }
  hv.held = (hv.held || []).filter((item) => DS.ticketKey(item.ticketNumber) !== DS.ticketKey(number))
  return { ok: true, message: '' }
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
  nightBefore: 'Night-before load (kept on the load; Dry Corn pay does not take 2% off)',
  fieldTip: 'Tip: add field names to the Dry Corn contract or the field book (optional) to track loads by field later.',
}

module.exports = {
  DRY,
  LABEL_COMMODITY,
  LABEL_SOURCE,
  HEADER,
  TEXT,
  fieldChoices,
  entryContracts,
  contractPrice,
  calculate,
  entryLoads,
  findLoad,
  readingFor,
  saveLoad,
  bookFieldId,
  labelCommodities,
  labelExtra,
}
