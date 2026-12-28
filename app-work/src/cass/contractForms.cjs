/**
 * Contract setup taken from the starting Word contracts.
 * Corn and sorghum are priced per ton standing at 30% dry matter.
 * Their payout choices are the dates those contracts actually name.
 * Alfalfa haylage and small grains are priced from dry hay at 12% moisture
 * (88% dry matter), with Exhibit B kept as the contract's example.
 */

'use strict'

const BODIES = {
  corn_silage: require('./bodies/corn_silage.json'),
  sorghum_silage: require('./bodies/sorghum_silage.json'),
  alfalfa_silage: require('./bodies/alfalfa_silage.json'),
  small_grains_silage: require('./bodies/small_grains_silage.json'),
}

const TEMPLATE_FILES = {
  corn_silage: '2026_Corn_Silage_Contract.docx',
  sorghum_silage: '2026_Sorghum_Silage_Contract.docx',
  alfalfa_silage: '2026_Alfalfa_Haylage_Contract.docx',
  small_grains_silage: '2026_Small_Grains_Cereal_Silage_Contract.docx',
}

/** The year the Word forms and the payout ids below were written for. */
const FORM_YEAR = 2026

const DAYS_30 = { id: 'days_30', label: '30 days after harvest completion' }
const HAY_30 = { id: 'days_30', label: '30 days from the last day of harvest' }
/**
 * Dated payout choices. `next` is a date in the year after harvest. The ids name
 * the 2026 season because saved contracts carry them; the date itself always
 * comes from the contract's own harvest year.
 */
const PRINTED_DATES = [
  { id: 'dec_2026', month: 12 },
  { id: 'jan_2027', month: 1, next: true },
  { id: 'feb_2027', month: 2, next: true },
]
/** The CME board months left after December 10, up to July. The form has no box for them. */
const BOARD_DATES = [
  { id: 'mar_2027', month: 3, next: true, board: true },
  { id: 'may_2027', month: 5, next: true, board: true },
  { id: 'jul_2027', month: 7, next: true, board: true },
]
const PAYOUT_OPTIONS = {
  corn_silage: [DAYS_30, ...PRINTED_DATES, ...BOARD_DATES],
  sorghum_silage: [DAYS_30, ...PRINTED_DATES],
  alfalfa_silage: [HAY_30],
  small_grains_silage: [HAY_30],
}
const PAY_DAY = 10
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const STANDING = new Set(['corn_silage', 'sorghum_silage'])
const HAY = new Set(['alfalfa_silage', 'small_grains_silage'])
const figuring = require('../harvest-day/figuring.cjs')
const { fillBuyer, fillBuyerMarkup } = require('./contractBuyer.cjs')

/** The starting contract's price basis and moisture cap. A customer's file overrides these only when it names a different value. */
function templateDefaults(commodity) {
  const rule = figuring.contractRule(commodity) || {}
  return {
    payTargetDmPct: rule.payTargetDmPct || 0,
    maxMoisturePct: rule.maxMoisturePct || 0,
  }
}

const CUTTINGS = [
  { id: 'first', label: '1st cutting', mark: '1st' },
  { id: 'second', label: '2nd cutting', mark: '2nd' },
  { id: 'third', label: '3rd cutting', mark: '3rd' },
  { id: 'fourth', label: '4th cutting', mark: '4th' },
]

function cuttingRecord(value) {
  if (typeof value === 'boolean') return { on: value, acres: '', price: '' }
  if (!value || typeof value !== 'object') return { on: false, acres: '', price: '' }
  return {
    on: Boolean(value.on ?? value.selected),
    acres: value.acres == null ? '' : value.acres,
    price: value.price == null ? '' : value.price,
    ...(value.lastHarvestDate ? { lastHarvestDate: value.lastHarvestDate } : {}),
  }
}

function contractCuttings(contract) {
  const src = contract?.cuttings || {}
  const rows = {}
  for (const cutting of CUTTINGS) rows[cutting.id] = cuttingRecord(src[cutting.id])
  return rows
}

function selectedCuttingIds(contract) {
  const rows = contractCuttings(contract)
  return CUTTINGS.filter((cutting) => rows[cutting.id].on).map((cutting) => cutting.id)
}

function cuttingDetail(contract) {
  const rows = contractCuttings(contract)
  return CUTTINGS.filter((cutting) => rows[cutting.id].on && (Number(rows[cutting.id].acres) > 0 || Number(rows[cutting.id].price) > 0))
    .map((cutting) => {
      const row = rows[cutting.id]
      const bits = [cutting.label]
      if (Number(row.acres) > 0) bits.push(`${row.acres} ac`)
      if (Number(row.price) > 0) bits.push(`$${moneyText(row.price)} /dry ton`)
      return bits.join(', ')
    })
    .join('; ')
}

function blankCuttings() {
  const rows = {}
  for (const cutting of CUTTINGS) rows[cutting.id] = { on: false, acres: '', price: '' }
  return rows
}

/** The year a contract's crop is harvested: its harvest year, else the year it was signed. */
function contractYear(contract) {
  const typed = String(contract?.harvestYear || '').trim()
  if (/^20\d{2}$/.test(typed)) return Number(typed)
  const signed = /^(20\d{2})-/.exec(String(contract?.contractDate || ''))
  return signed ? Number(signed[1]) : FORM_YEAR
}

/** The payout choices for a commodity, dated for the contract's harvest year. */
function payoutOptions(commodity, contract) {
  const year = contractYear(contract)
  return (PAYOUT_OPTIONS[commodity] || PAYOUT_OPTIONS.corn_silage).map(({ id, label, month, next, board }) => {
    if (!month) return { id, label, due: '', locked: false }
    const paid = next ? year + 1 : year
    return {
      id,
      label: `${MONTHS[month - 1]} ${PAY_DAY}th, ${paid}`,
      due: `${paid}-${String(month).padStart(2, '0')}-${PAY_DAY}`,
      locked: true,
      board: Boolean(board),
    }
  })
}

/** An imported date that is not one of the choices is kept as `date_YYYY-MM-DD`. */
function payoutOption(commodity, id, contract) {
  const options = payoutOptions(commodity, contract)
  const own = /^date_(\d{4}-\d{2}-\d{2})$/.exec(String(id || ''))
  if (own) return { id, label: `Paid on ${formatLong(own[1])}`, due: '', locked: false, custom: true }
  return options.find((option) => option.id === id) || options[0]
}

function isStanding(commodity) {
  return STANDING.has(commodity)
}

function isHay(commodity) {
  return HAY.has(commodity)
}

function ordinal(day) {
  const n = Number(day)
  if (!n) return ''
  const mod = n % 100
  const suffix = mod >= 11 && mod <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'
  return `${n}${suffix}`
}

function addDays(iso, days) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  if (!match) return ''
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  date.setDate(date.getDate() + days)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function formatLong(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  if (!match) return ''
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

/** Exhibit B rounding. $70 at 88% DM is $0.03977 per pound of dry matter. */
function dryHayPerLb(pricePerDryTon) {
  const price = Number(pricePerDryTon)
  if (!(price > 0)) return null
  return Math.round((price / (2000 * 0.88)) * 100000) / 100000
}

function wetTonFromDryHay(pricePerDryTon, dryMatterPct) {
  const perLb = dryHayPerLb(pricePerDryTon)
  const dm = Number(dryMatterPct)
  if (perLb == null || !(dm > 0)) return null
  return Math.round(2000 * (dm / 100) * perLb * 100) / 100
}

function blankField(name = 'Field 1') {
  return {
    id: `f_${Math.random().toString(36).slice(2, 10)}`,
    name,
    location: '',
    crossroads: '',
    latitude: null,
    longitude: null,
    acres: '',
    township: '',
    range: '',
    section: '',
    piece: '',
    pieceAcres: '',
    splitCrop: false,
    acresByCutting: { first: '', second: '', third: '', fourth: '' },
    varieties: '',
    landownerName: '',
    landownerPhone: '',
    landownerAddress: '',
    active: true,
  }
}

function blankTranche(commodity) {
  const option = payoutOptions(commodity)[0]
  return {
    id: `t_${Math.random().toString(36).slice(2, 10)}`,
    option: option.id,
    label: option.label,
    percentOfTons: 1,
    payoutDueDate: option.due || '',
  }
}

function blankSilageContract(growerId, commodity, count, id, now = new Date()) {
  const year = String(now.getFullYear())
  return {
    id: id || `sc_${Math.random().toString(36).slice(2, 10)}`,
    growerId,
    commodity,
    name: `${commodity === 'alfalfa_silage' ? 'Alfalfa Haylage' : commodity === 'corn_silage' ? 'Corn Silage' : commodity === 'sorghum_silage' ? 'Sorghum Silage' : 'Small Grains Silage'} — Contract ${count + 1}`,
    harvestYear: year,
    contractDate: '',
    pricePerPayTon: 0,
    acres: 0,
    contractedTons: 0,
    varieties: '',
    yearPlanted: '',
    cuttings: blankCuttings(),
    crop: '',
    plantedSeason: '',
    scaleNames: '',
    fields: [blankField('Field 1')],
    tranches: [blankTranche(commodity)],
    lastHarvestDate: '',
    payoutDueDate: '',
    specialRecitals: '',
    contractAdditions: '',
    notes: '',
    infoPremiumAddon: false,
    active: true,
    live: false,
  }
}

function fieldAcres(contract) {
  return (contract.fields || []).reduce((sum, field) => sum + (Number(field.acres) || 0), 0)
}

function fieldLine(field) {
  const gps = field.latitude != null && field.longitude != null ? `${field.latitude}, ${field.longitude}` : ''
  const owner = field.landownerName ? `Landowner ${field.landownerName}` : ''
  const legal = [field.township, field.range, field.section ? `Sec ${field.section}` : '', field.piece].map((part) => String(part || '').trim()).filter(Boolean).join(' ')
  return [field.name, legal, field.location, field.crossroads, gps, field.acres ? `${Number(field.acres)} ac` : '', field.varieties, owner]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' — ')
}

function fieldBlock(contract) {
  const lines = (contract.fields || []).map(fieldLine).filter(Boolean)
  if (lines.length) return lines.join('; ')
  return String(contract.fieldLocation || '').trim()
}

function moneyText(value) {
  const n = Number(value)
  if (!(n > 0)) return ''
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** The day a load came in, on the clock here. */
function loadDay(line) {
  const text = String(line?.arrivedAt || '')
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const date = new Date(text)
  if (!text || Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * The last day of a harvest window: the day typed on the contract when someone
 * corrected it, else the day of the last load in `lines`.
 */
function harvestEnd(contract, lines, cutting) {
  const typed = (cutting && cuttingRecord(contract?.cuttings?.[cutting]).lastHarvestDate) || contract?.lastHarvestDate
  return typed || (lines || []).map(loadDay).sort().pop() || ''
}

/**
 * Due date for one pricing row.
 * The contract's dated choices fall in its own harvest year.
 * "30 days" runs from the last day of harvest, unless an arranged later date is entered.
 */
function trancheDue(contract, tranche, commodity, lastDay = contract.lastHarvestDate) {
  const option = payoutOption(commodity, tranche.option, contract)
  if (option.locked) return option.due
  const floor = addDays(lastDay, 30)
  const arranged = String(tranche.payoutDueDate || '')
  if (floor && arranged && arranged < floor) return floor
  return arranged || floor || ''
}

function payoutWarning(contract, tranche, commodity, lastDay = contract.lastHarvestDate) {
  const option = payoutOption(commodity, tranche.option, contract)
  if (option.locked) return ''
  const floor = addDays(lastDay, 30)
  const arranged = String(tranche.payoutDueDate || '')
  if (floor && arranged && arranged < floor) {
    return `The contract will not settle before ${formatLong(floor)} (30 days from the last day of harvest).`
  }
  return ''
}

/** How a payout row reads on the printed contract and in lists. A date someone set is named as the date it is. */
function payoutText(contract, tranche, commodity) {
  const option = payoutOption(commodity, tranche.option, contract)
  if (option.locked) return option.label
  const due = trancheDue(contract, tranche, commodity)
  if (due && (option.custom || due === tranche.payoutDueDate)) return `Paid on ${formatLong(due)}`
  return due ? `${option.label} — ${formatLong(due)}` : option.label
}

function primaryDue(contract, commodity) {
  const rows = contract.tranches || []
  const dates = rows.map((row) => trancheDue(contract, row, commodity)).filter(Boolean).sort()
  return dates[0] || ''
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function markBox(text, label, on) {
  const box = on ? '☑' : '☐'
  return text.replace(new RegExp(`☐\\s*${label}`), `${box}${label}`)
}

function fillOpening(text, { day, month, year, grower }) {
  let next = text
  if (day && month && year) {
    next = next.replace(/this\s+[_\s]+day of\s+[_\s]+(\d{4})/, `this ${day} day of ${month} ${year}`)
  }
  if (grower) next = next.replace(/Between\s*(?:_+\s*)+,?\s*/, `Between ${grower}, `)
  return next
}

/** The forms are written for the 2026 harvest. For another year, every date on them moves with it. */
function yearText(paragraph, contract) {
  const shift = contractYear(contract) - FORM_YEAR
  return shift ? paragraph.replace(/(?<!\d)202[67](?!\d)/g, (year) => String(Number(year) + shift)) : paragraph
}

/** Everything but the buyer's marks, which are filled last so a blank buyer line is never taken for one of the form's own blanks. */
function fillBlanks(paragraph, model) {
  const grower = model.grower || {}
  const contract = model.contract || {}
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(contract.contractDate || '')
  const opening = {
    day: date ? ordinal(date[3]) : '',
    month: date ? MONTHS[Number(date[2]) - 1] : '',
    year: date ? date[1] : '',
    grower: grower.name || '',
  }
  const price = moneyText(contract.pricePerPayTon)
  const acres = Number(contract.acres) > 0 ? String(contract.acres) : ''
  const fields = fieldBlock(contract)
  const selected = new Set((contract.tranches || []).filter((row) => Number(row.percentOfTons) > 0).map((row) => row.option))
  const address = [grower.address, grower.cityStateZip].filter(Boolean).join(', ')
  let text = fillOpening(yearText(paragraph, contract), opening)
    if (price && /Pricing:\s*\$/.test(text) && /standing at 30% dry matter/.test(text)) {
      const dm = Number(contract.payTargetDmPct) > 0 ? contract.payTargetDmPct : 30
      text = text.replace(/Pricing:\s*\$[_\s]+\/\s*ton,\s*standing at 30% dry matter\s*/, `Pricing: $${price} / ton, standing at ${dm}% dry matter`)
    }
    if (Number(contract.maxMoisturePct) > 0) {
      text = text.replace(/over\s+[0-9.]+\s*%\s*moisture/i, `over ${contract.maxMoisturePct}% moisture`)
      text = text.replace(/higher than\s+[0-9.]+\s*%/i, `higher than ${contract.maxMoisturePct}%`)
    }
    if (/Agreed dry hay base Price:/.test(text)) {
      text = text.replace(/Agreed dry hay base Price:\s*\$[_\s0-9]+\/dry ton/, `Agreed dry hay base Price: $${price || '_____________'} /dry ton`)
    }
    if (price && /Agreed dry Cereal hay base Price:/.test(text)) {
      text = text.replace(/Agreed dry Cereal hay base Price:\s*\$[_\s]+\/dry ton/, `Agreed dry Cereal hay base Price: $${price} /dry ton`)
    }
    if (acres && /Number of Acres Contracted:/.test(text)) {
      text = text.replace(/Number of Acres Contracted:\s*[_\s]*/, `Number of Acres Contracted: ${acres} `)
    }
    if (fields && /Field location\(s\)/.test(text)) {
      text = text.replace(/Field location\(s\)[^:]*:\s*[_\s]*/, (label) => `${label.trim().replace(/_+$/, '')} ${fields}`)
      if (!text.includes(fields)) text = `${text} ${fields}`
    }
    if (contract.varieties && /Varieties Planted:/.test(text) && !/Year Planted/.test(text)) {
      text = text.replace(/Varieties Planted:\s*/, `Varieties Planted: ${contract.varieties} `)
    }
    if (/Year Planted:/.test(text)) {
      if (contract.varieties) text = text.replace(/Varieties Planted:\s*/, `Varieties Planted: ${contract.varieties} `)
      if (contract.yearPlanted) text = text.replace(/Year Planted:\s*/, `Year Planted: ${contract.yearPlanted} `)
      if (contract.crop) text = text.replace(/Crop Planted:\s*/, `Crop Planted: ${contract.crop} `)
      if (contract.plantedSeason) text = text.replace(/Spring or Fall Planted:\s*[_\s]*/, `Spring or Fall Planted: ${contract.plantedSeason} `)
    }
    if (/Number of Cuttings Contracted/.test(text)) {
      const rows = contractCuttings(contract)
      if (!/☐\s*3rd|☑\s*3rd/.test(text)) text = `${text.trim()}   ☐3rd   ☐4th`
      for (const cutting of CUTTINGS) text = markBox(text, cutting.mark, rows[cutting.id].on)
      const detail = cuttingDetail(contract)
      if (detail) text = `${text.trim()} Selected: ${detail}.`
    }
    if (grower.lienHolder && /Lien holder\/Lender/.test(text) && /Telephone/.test(text)) {
      text = text.replace(/Grower’s Lien holder\/Lender:?\s*/, `Grower’s Lien holder/Lender: ${grower.lienHolder} `)
      if (grower.lienHolderPhone) text = text.replace(/Telephone number:\s*/, `Telephone number: ${grower.lienHolderPhone} `)
    } else if (grower.lienHolderAddress && /Lien holder\/Lender Address:/.test(text)) {
      text = `Lien holder/Lender Address: ${grower.lienHolderAddress}`
    }
    if (grower.contactName && /^Grower Contact/.test(text)) {
      text = text.replace(/Grower Contact:?\s*/, `Grower Contact: ${grower.contactName} `)
      if (grower.phone) text = text.replace(/Telephone number:\s*/, `Telephone number: ${grower.phone} `)
    } else if (grower.address && /^Grower Address:/.test(text)) {
      text = `Grower Address: ${address}`
    }
    if (/Landowner Split:/.test(text)) {
      text = text.replace('☐Yes', grower.landownerSplit ? '☑Yes' : '☐Yes').replace('☐No', grower.landownerSplit ? '☐No' : '☑No')
    }
    if (grower.landownerName && /^Landowner Contact:/.test(text)) {
      text = text.replace(/Landowner Contact:\s*/, `Landowner Contact: ${grower.landownerName} `)
      if (grower.landownerPhone) text = text.replace(/Telephone number:\s*/, `Telephone number: ${grower.landownerPhone} `)
    } else if (grower.landownerAddress && /^Landowner Address/.test(text)) {
      text = `Landowner Address: ${grower.landownerAddress}`
    }
    if (/Preferred Payment Date:/.test(text)) {
      const box = (id) => (selected.has(id) ? '☑' : '☐')
      text = text.replace(/(30 days after harvest completion\s*)☐/, `$1${box('days_30')}`)
      text = text.replace(/(December 10th, \d{4},\s*)☐/, `$1${box('dec_2026')}`)
      text = text.replace(/(January 10th, \d{4},\s*)☐/, `$1${box('jan_2027')}`)
      text = text.replace(/(February 10th ,\d{4}\s*)☐/, `$1${box('feb_2027')}`)
      const board = payoutOptions(contract.commodity, contract).filter((option) => option.board && selected.has(option.id))
      for (const option of board) text = `${text}  (${option.label}, ☑)`
    }
    if (/^GROWER:/.test(text) && grower.name) {
      text = text.replace('GROWER:', `GROWER: ${grower.name}    `)
    }
    return text
}

function fillOne(paragraph, model) {
  return fillBuyer(fillBlanks(paragraph, model), model.company)
}

function fillParagraphs(commodity, model) {
  const source = BODIES[commodity]
  if (!source) return []
  return source.map((paragraph) => fillOne(paragraph, model))
}

function contractHtml(commodity, model) {
  const contract = { ...model.contract, commodity }
  const paragraphs = fillParagraphs(commodity, { ...model, contract })
  const body = paragraphs
    .map((paragraph) => {
      const tag = /^(Corn Silage Contract|Sorghum Silage Contract|Alfalfa Haylage Contract|Small Grains Cereal Silage Contract|EXHIBIT|Exhibit)/.test(paragraph.trim()) ? 'h2' : 'p'
      return `<${tag}>${escapeHtml(paragraph)}</${tag}>`
    })
    .join('')
  const extra = []
  if (contract.specialRecitals) extra.push(`<h2>Special recitals</h2><p>${escapeHtml(contract.specialRecitals)}</p>`)
  if (contract.contractAdditions) extra.push(`<h2>Contract additions / extra requirements</h2><p>${escapeHtml(contract.contractAdditions)}</p>`)
  const splits = (contract.tranches || [])
    .map((row) => {
      const pct = Math.round((Number(row.percentOfTons) || 0) * 100)
      return `${payoutText(contract, row, commodity)} (${pct}% of tons)`
    })
    .join('; ')
  if (splits) extra.push(`<h2>Pricing options — payout</h2><p>${escapeHtml(splits)}</p>`)
  return `<div class="sheet contract-doc word-exact">${body}${extra.join('')}</div>`
}

module.exports = {
  BODIES,
  TEMPLATE_FILES,
  contractYear,
  payoutOptions,
  payoutOption,
  templateDefaults,
  isStanding,
  isHay,
  CUTTINGS,
  cuttingRecord,
  contractCuttings,
  selectedCuttingIds,
  cuttingDetail,
  blankCuttings,
  ordinal,
  addDays,
  formatLong,
  dryHayPerLb,
  wetTonFromDryHay,
  blankField,
  blankTranche,
  blankSilageContract,
  fieldAcres,
  fieldBlock,
  harvestEnd,
  trancheDue,
  payoutText,
  payoutWarning,
  primaryDue,
  fillBlanks,
  fillOne,
  fillBuyerMarkup,
  fillParagraphs,
  contractHtml,
  moneyText,
}
