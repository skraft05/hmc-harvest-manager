'use strict'

/*
 * Review step for a scanned or uploaded High Moisture Corn contract.
 *
 * The main window's reader (es in the main bundle) hands over what it found and
 * the text it read. buildReview() lists what would change; applyReview() turns
 * the ticked rows into a grower patch and a contract patch.
 *
 * Rules, the same as the silage import (importReview.cjs):
 *  - A value that was not read from the paper never appears, so blanks never overwrite.
 *  - A row is ticked when nothing is on file there, and unticked when it would
 *    replace something.
 *  - The landowner split and the information premium move money, so they start
 *    unticked, and they can only be turned on.
 */

const R = require('./hmcRules.cjs')

const GROWER_ROWS = [
  ['growerName', 'name', 'Grower name'],
  ['contactName', 'contactName', 'Grower contact'],
  ['phone', 'phone', 'Grower telephone'],
  ['address', 'address', 'Grower address'],
  ['cityStateZip', 'cityStateZip', 'City / state / ZIP'],
  ['contractDate', 'contractDate', 'Contract date'],
  ['lienHolder', 'lienHolder', 'Lien holder / lender'],
  ['lienHolderPhone', 'lienHolderPhone', 'Lien holder telephone'],
  ['lienHolderAddress', 'lienHolderAddress', 'Lien holder address'],
  ['landownerName', 'landownerName', 'Landowner contact'],
  ['landownerPhone', 'landownerPhone', 'Landowner telephone'],
  ['landownerAddress', 'landownerAddress', 'Landowner address'],
]

/** The contract form's own printed words. A blank on the form is read as the next label, which is not a value. */
const PRINTED = /telephone number|grower contact|grower address|lien ?holder ?\/ ?lender|landowner (split|contact|address)|separate checks|GROWER:|BUYER:|nearest crossroads|varieties planted|number of (acres|bushels|tons)|[☐☑☒]|\{\{/i
const STANDARD_RECITAL = /^any loads loaded the night before[\s\S]*?premium\.?\s*/i
const TICK = '[☑☒✓✔]|\\[x\\]'

function tidy(value) {
  return String(value ?? '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim()
}

function readable(value) {
  const text = tidy(value)
  return !text || PRINTED.test(text) || /^[^\w(]/.test(text) || text.length > 160 ? '' : text
}

/** The rest of the line after a printed label, or null when the paper has no such line. */
function line(text, label) {
  const found = new RegExp(`(?:^|\\n)[ \\t]*${label}[ \\t:]*([^\\n]*)`, 'i').exec(text)
  return found ? found[1] : null
}

function person(text, label) {
  const rest = line(text, label)
  if (rest == null) return null
  const [name, phone = ''] = rest.split(/telephone number:?/i)
  return { name: readable(name), phone: (/[0-9()][0-9()\-. ]{6,}/.exec(phone) || [''])[0].trim() }
}

/** The YES of a YES / NO pair is marked, or is the only one printed. A form with both words and no mark says nothing. */
function saysYes(text) {
  if (new RegExp(`(?:${TICK})\\s*YES`, 'i').test(text)) return true
  return /^\s*YES\b/i.test(text) && !/\bNO\b/i.test(text)
}

function readDate(text) {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const us = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text)
  return us ? `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}` : ''
}

/** What the reader found, with the form's own words taken out and the lines it misreads read again. */
function readScan(scan) {
  const text = String((scan && scan.rawText) || '').replace(/\r/g, '')
  const out = {}
  for (const [from] of GROWER_ROWS) out[from] = readable(scan && scan[from])
  const take = (key, phoneKey, found) => {
    if (!found) return
    out[key] = found.name
    out[phoneKey] = found.phone
  }
  take('contactName', 'phone', person(text, 'Grower Contact'))
  take('lienHolder', 'lienHolderPhone', person(text, '(?:Grower.s )?Lien ?holder ?/ ?Lender(?! *Address)'))
  take('landownerName', 'landownerPhone', person(text, 'Landowner Contact'))
  for (const [key, label] of [['lienHolderAddress', 'Lien ?holder ?/ ?Lender Address'], ['landownerAddress', 'Landowner Address']]) {
    const rest = line(text, label)
    if (rest != null) out[key] = readable(rest)
  }
  const split = line(text, 'Landowner Split')
  out.landownerSplit = split == null ? false : saysYes(split)
  const returned = /Filled out and returned\?\s*([\s\S]{0,40})/i.exec(text)
  out.infoPremium = Boolean(returned && saysYes(returned[1]))
  const office = /Filled out and returned\?([\s\S]{0,240})/i.exec(text)
  out.infoPremiumReturnedOn = office ? readDate(office[1]) : ''
  const acres = /Number of Acres Contracted:?[\s_]*([0-9][0-9,]*(?:\.[0-9]+)?)/i.exec(text)
  out.acres = acres ? Number(acres[1].replace(/,/g, '')) || 0 : Number(scan && scan.acres) || 0
  out.varieties = readable(line(text, 'Varieties Planted') ?? (scan && scan.varieties))
  out.fieldLocation = readable(scan && scan.fieldLocation)
  const recitals = tidy(scan && scan.specialRecitals).replace(STANDARD_RECITAL, '')
  out.specialRecitals = PRINTED.test(recitals) ? '' : recitals
  return out
}

function isBlank(value) {
  return value == null || value === '' || value === 0 || String(value).trim() === ''
}

function same(a, b, key) {
  if (/phone/i.test(key)) return String(a).replace(/\D/g, '') === String(b).replace(/\D/g, '')
  const norm = (value) => String(value).trim().toLowerCase().replace(/\s+/g, ' ')
  return norm(a) === norm(b)
}

/**
 * @param {{ scan: object, grower: object, contract: object, tonsPerAcre?: number, bushelsPerTon?: number }} input
 * Returns { growerRows, contractRows, same }; a row is { id, label, current, paper, differs, checked, patch, scope }.
 */
function buildReview({ scan, grower, contract, tonsPerAcre = 6.8, bushelsPerTon = 35.71 }) {
  const found = readScan(scan)
  const g = grower || {}
  const c = contract || {}
  const review = { growerRows: [], contractRows: [], same: 0 }
  const offer = (rows, scope, key, label, paper, current, patch, shown = paper) => {
    if (isBlank(paper)) return
    if (!isBlank(current) && same(current, paper, key)) {
      review.same += 1
      return
    }
    const blank = isBlank(current)
    rows.push({ id: `${scope}:${key}`, scope, label, current: blank ? '' : String(current), paper: String(shown), differs: !blank, checked: blank, patch })
  }
  const turnOn = (rows, scope, key, label, now, on) => {
    if (!on) return
    if (now) review.same += 1
    else rows.push({ id: `${scope}:${key}`, scope, label, current: 'No', paper: 'Yes', differs: true, checked: false, patch: { [key]: true } })
  }

  for (const [from, to, label] of GROWER_ROWS) offer(review.growerRows, 'grower', to, label, found[from], g[to], { [to]: found[from] })
  turnOn(review.growerRows, 'grower', 'landownerSplit', 'Landowner split (separate checks)', g.landownerSplit, found.landownerSplit)

  const tons = found.acres * tonsPerAcre
  offer(review.contractRows, 'contract', 'acres', 'Acres contracted (also sets tons and bushels)', found.acres, c.acres, { acres: found.acres, contractedTons: tons, contractedBushels: tons * bushelsPerTon }, `${found.acres.toLocaleString('en-US')} acres, ${Math.round(tons).toLocaleString('en-US')} tons`)
  offer(review.contractRows, 'contract', 'varieties', 'Varieties planted', found.varieties, c.varieties, { varieties: found.varieties })
  const fields = Array.isArray(c.fields) && c.fields.length ? c.fields : [{ id: `f_${c.id || 'import'}`, name: 'Field 1' }]
  offer(review.contractRows, 'contract', 'fieldLocation', `Location of ${fields[0].name || 'Field 1'}`, found.fieldLocation, fields[0].location || c.fieldLocation, {
    fieldLocation: found.fieldLocation,
    fields: [{ ...fields[0], name: fields[0].name || 'Field 1', location: found.fieldLocation }, ...fields.slice(1)],
  })
  offer(review.contractRows, 'contract', 'specialRecitals', 'Special recitals', found.specialRecitals, c.specialRecitals, { specialRecitals: found.specialRecitals })
  if (found.infoPremium) {
    const datePatch = found.infoPremiumReturnedOn ? { infoPremiumReturnedOn: found.infoPremiumReturnedOn } : {}
    if (!c.infoPremiumAddon) {
      review.contractRows.push({
        id: 'contract:infoPremiumAddon', scope: 'contract',
        label: `Information premium form returned${found.infoPremiumReturnedOn ? ` on ${found.infoPremiumReturnedOn}` : ''} (pays $${R.hmcRuleInfoPremiumRate()}/bu only when signed off on or before April 15)`,
        current: 'No', paper: 'Yes', differs: true, checked: false, patch: { infoPremiumAddon: true, ...datePatch },
      })
    } else if (found.infoPremiumReturnedOn && c.infoPremiumReturnedOn !== found.infoPremiumReturnedOn) {
      offer(review.contractRows, 'contract', 'infoPremiumReturnedOn', 'Information premium return/sign-off date', found.infoPremiumReturnedOn, c.infoPremiumReturnedOn, datePatch)
    } else review.same += 1
  }
  return review
}

function defaultPicks(review) {
  return Object.fromEntries([...review.growerRows, ...review.contractRows].map((row) => [row.id, row.checked]))
}

function applyReview(review, picks) {
  const out = { growerPatch: {}, contractPatch: {}, labels: [] }
  for (const row of [...review.growerRows, ...review.contractRows]) {
    if (!picks[row.id]) continue
    Object.assign(row.scope === 'grower' ? out.growerPatch : out.contractPatch, row.patch)
    out.labels.push(row.label)
  }
  return out
}

module.exports = { readScan, buildReview, defaultPicks, applyReview }
