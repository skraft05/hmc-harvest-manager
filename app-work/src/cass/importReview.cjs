'use strict'

/*
 * Review step for a scanned or pasted CASS contract.
 *
 * buildReview() compares what the parser read from the paper with what is on
 * file and lists only what would change. applyReview() turns the ticked rows
 * into a grower patch, a contract patch and the old values needed to undo it.
 *
 * Rules:
 *  - Paper for another grower, commodity or harvest year says so, and no row is checked.
 *  - A value that was not read from the paper never appears, so blanks never overwrite.
 *  - A row is checked when the form is blank there, and unchecked and marked
 *    as differing when something is already on file. A row with the same value is hidden.
 *  - Landowner split and information premium can only be turned on.
 *  - Fields and payout options are added to, never replaced. Fields are
 *    removed only when the user asks for it.
 */

const forms = require('./contractForms.cjs')
const { contractIsLive } = require('./cassMath.cjs')

const GROWER_ROWS = [
  ['growerName', 'name', 'Grower name'],
  ['contactName', 'contactName', 'Grower contact'],
  ['phone', 'phone', 'Grower telephone'],
  ['address', 'address', 'Grower address'],
  ['lienHolder', 'lienHolder', 'Lien holder / lender'],
  ['lienHolderPhone', 'lienHolderPhone', 'Lien holder telephone'],
  ['lienHolderAddress', 'lienHolderAddress', 'Lien holder address'],
  ['landownerName', 'landownerName', 'Landowner contact'],
  ['landownerPhone', 'landownerPhone', 'Landowner telephone'],
  ['landownerAddress', 'landownerAddress', 'Landowner address'],
]

const CONTRACT_ROWS = [
  ['contractDate', 'contractDate', 'Contract date'],
  ['price', 'pricePerPayTon', 'Price ($ / pay ton)'],
  ['acres', 'acres', 'Acres contracted'],
  ['varieties', 'varieties', 'Varieties'],
  ['yearPlanted', 'yearPlanted', 'Year planted'],
  ['crop', 'crop', 'Crop planted'],
  ['plantedSeason', 'plantedSeason', 'Spring or fall planted'],
]

const FIELD_KEYS = ['location', 'crossroads', 'latitude', 'longitude', 'acres', 'township', 'range', 'section', 'piece', 'pieceAcres']

function isBlank(value) {
  if (value == null) return true
  if (typeof value === 'number') return !Number.isFinite(value) || value === 0
  return String(value).trim() === ''
}

function isBlankCoordinate(value) {
  return value == null || String(value).trim() === ''
}

function norm(value, key) {
  if (typeof value === 'number') return String(Math.round(value * 1e6) / 1e6)
  const text = String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (/phone/i.test(key || '')) return text.replace(/\D/g, '')
  const asNumber = Number(text)
  return text !== '' && Number.isFinite(asNumber) ? String(asNumber) : text
}

function show(value, key) {
  if (isBlank(value)) return ''
  if (key === 'pricePerPayTon') return `$${Number(value).toFixed(2)}`
  return String(value)
}

function sameName(a, b) {
  return String(a || '').trim().toLowerCase().replace(/\s+/g, ' ') === String(b || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function isPlaceholderField(field) {
  if (!field) return false
  const generic = !String(field.name || '').trim() || /^field\s*\d*$/i.test(String(field.name).trim())
  if (!generic) return false
  return FIELD_KEYS.every((key) => (key === 'latitude' || key === 'longitude' ? isBlankCoordinate(field[key]) : isBlank(field[key])))
}

function fieldBlank(field, key) {
  return key === 'latitude' || key === 'longitude' ? isBlankCoordinate(field[key]) : isBlank(field[key])
}

function describeField(field) {
  const gps = field.latitude != null && field.longitude != null ? `${field.latitude}, ${field.longitude}` : ''
  const legal = [field.township, field.range, field.section ? `Sec ${field.section}` : '', field.piece].map((part) => String(part || '').trim()).filter(Boolean).join(' ')
  return [field.name, legal, field.location, field.crossroads, gps, field.acres ? `${Number(field.acres)} ac` : ''].map((part) => String(part || '').trim()).filter(Boolean).join(' · ') || 'Field'
}

function describeTranches(tranches, contract, commodity) {
  const list = tranches || []
  return list.map((row) => `${row.option ? forms.payoutText(contract, row, commodity) : row.label || 'Payout'} — ${Math.round((Number(row.percentOfTons) || 0) * 1000) / 10}%`).join('; ')
}

/**
 * The paper's payment choices as payout rows. A date the contract offers is that
 * choice; any other date is kept as it is on the paper.
 */
function paperTranches(commodity, contract, { ids, dates }, paperYear) {
  const paper = { harvestYear: paperYear || forms.contractYear(contract) }
  const offered = forms.payoutOptions(commodity, contract)
  const picked = [...ids.map((id) => forms.payoutOption(commodity, id, paper).due || id), ...dates]
  return [...new Set(picked)].map((pick, _index, all) => {
    const option = offered.find((item) => item.id === pick || (item.due && item.due === pick)) || forms.payoutOption(commodity, `date_${pick}`, contract)
    return { ...forms.blankTranche(commodity), option: option.id, label: option.label, percentOfTons: 1 / all.length, payoutDueDate: option.custom ? pick : option.due }
  })
}

/** A person or farm name as words to compare. Business words do not tell two growers apart. */
const BUSINESS_WORDS = new Set(['farm', 'farms', 'ranch', 'ranches', 'dairy', 'dairies', 'cattle', 'ag', 'land', 'llc', 'llp', 'lp', 'inc', 'co', 'company', 'corp', 'bros', 'brothers', 'and', 'sons', 'son', 'the', 'jr', 'sr', 'partnership', 'trust', 'family'])
function nameWords(value) {
  const words = String(value || '').toLowerCase().replace(/['’.]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
  const own = words.filter((word) => !BUSINESS_WORDS.has(word))
  return own.length ? own : words
}

/** The same word, an initial of it, or one letter misread. */
function sameWord(a, b) {
  if (a === b) return true
  if (a.length === 1 || b.length === 1) return a[0] === b[0]
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false
  let at = 0
  while (at < a.length && a[at] === b[at]) at += 1
  return a.slice(at + 1) === b.slice(at + 1) || a.slice(at) === b.slice(at + 1) || a.slice(at + 1) === b.slice(at)
}

/** Whether a name on the paper can be this grower. A name that is blank on either side is not a mismatch. */
function couldBeGrower(paper, grower) {
  const names = [grower.name, grower.contactName, ...(Array.isArray(grower.scaleAliases) ? grower.scaleAliases : [])].filter((name) => String(name || '').trim())
  if (!names.length || !String(paper || '').trim()) return true
  const read = nameWords(paper)
  return names.some((name) => {
    const own = nameWords(name)
    const [few, many] = own.length <= read.length ? [own, read] : [read, own]
    return few.some((word) => word.length > 1) && few.every((word) => many.some((other) => sameWord(word, other)))
  })
}

const FORM_NAMES = { corn_silage: 'Corn Silage', sorghum_silage: 'Sorghum Silage', alfalfa_silage: 'Alfalfa Haylage', small_grains_silage: 'Small Grains Silage', hmc: 'High Moisture Corn' }

/** Why this paper looks like another contract's, in words. Empty when nothing disagrees. */
function mismatches(scan, grower, contract, commodity) {
  const out = []
  if (!couldBeGrower(scan.growerName, grower)) out.push(`This paper names ${scan.growerName}. This contract is for ${grower.name}.`)
  if (scan.commodity && commodity && scan.commodity !== commodity) out.push(`This paper is a ${FORM_NAMES[scan.commodity]} contract. This contract is ${FORM_NAMES[commodity] || commodity}.`)
  if (scan.harvestYear && contractIsLive(contract) && Number(scan.harvestYear) !== forms.contractYear(contract)) out.push(`This paper is for the ${scan.harvestYear} harvest. This contract is for ${forms.contractYear(contract)}.`)
  return out
}

/* Pair each paper field with the existing field it fills: same name first, then an empty placeholder. */
function pairFields(scan, contract) {
  const existing = contract.fields || []
  const paper = scan.fields && scan.fields.length
    ? scan.fields
    : scan.fieldLocation
      ? [{ name: (existing[0] && existing[0].name) || 'Field 1', location: scan.fieldLocation }]
      : []
  const taken = new Set()
  const pairs = paper.map((field, index) => {
    const name = field.name || `Field ${index + 1}`
    let at = existing.findIndex((row, i) => !taken.has(i) && sameName(row.name, name))
    if (at < 0) at = existing.findIndex((row, i) => !taken.has(i) && isPlaceholderField(row))
    if (at >= 0) taken.add(at)
    return { index, paper: { ...field, name }, at }
  })
  return { pairs, taken, existing }
}

function buildReview({ scan, grower, contract, commodity }) {
  const review = { growerRows: [], contractRows: [], fieldRows: [], payoutRow: null, removable: [], kept: [], same: 0, mismatch: [], paperYear: '' }
  if (!scan) return review
  const g = grower || {}
  const c = contract || {}
  const crop = commodity || c.commodity
  review.mismatch = mismatches(scan, g, c, crop)
  review.paperYear = scan.harvestYear || ''

  for (const [from, to, label] of GROWER_ROWS) {
    const paper = scan[from]
    if (isBlank(paper)) continue
    const current = g[to]
    if (!isBlank(current) && norm(current, to) === norm(paper, to)) { review.same += 1; continue }
    const blank = isBlank(current)
    review.growerRows.push({ id: `grower:${to}`, scope: 'grower', key: to, label, current: show(current, to), paper: show(paper, to), value: paper, differs: !blank, checked: blank })
  }
  if (scan.landownerSplit) {
    if (g.landownerSplit) review.same += 1
    else review.growerRows.push({ id: 'grower:landownerSplit', scope: 'grower', key: 'landownerSplit', label: 'Landowner split (separate checks)', current: 'No', paper: 'Yes', value: true, differs: false, checked: true })
  }

  for (const [from, to, label] of CONTRACT_ROWS) {
    const paper = scan[from]
    if (isBlank(paper)) continue
    const current = c[to]
    if (!isBlank(current) && norm(current, to) === norm(paper, to)) { review.same += 1; continue }
    const blank = isBlank(current)
    review.contractRows.push({ id: `contract:${to}`, scope: 'contract', key: to, label, current: show(current, to), paper: show(paper, to), value: paper, differs: !blank, checked: blank })
  }
  if (scan.harvestYear) {
    const current = String(c.harvestYear || '').trim()
    if (current === String(scan.harvestYear)) review.same += 1
    else review.contractRows.push({ id: 'contract:harvestYear', scope: 'contract', key: 'harvestYear', label: 'Harvest year', current, paper: String(scan.harvestYear), value: String(scan.harvestYear), differs: Boolean(current), checked: !current || (!review.mismatch.length && !contractIsLive(c)) })
  }
  if (scan.infoPremium) {
    if (c.infoPremiumAddon) review.same += 1
    else review.contractRows.push({ id: 'contract:infoPremiumAddon', scope: 'contract', key: 'infoPremiumAddon', label: 'Information premium ($0.50/ton add-on)', current: 'Off', paper: 'On', value: true, differs: false, checked: true })
  }
  if (scan.cuttings) {
    const now = forms.contractCuttings(c)
    for (const cutting of forms.CUTTINGS) {
      if (!scan.cuttings[cutting.id]) continue
      if (now[cutting.id].on) { review.same += 1; continue }
      review.contractRows.push({ id: `cutting:${cutting.id}`, scope: 'contract', key: `cutting:${cutting.id}`, label: cutting.label, current: 'Not on this contract', paper: 'On this contract', value: true, differs: false, checked: true })
    }
  }

  const { pairs, taken, existing } = pairFields(scan, c)
  for (const pair of pairs) {
    const label = `Field: ${pair.paper.name}`
    if (pair.at < 0) {
      review.fieldRows.push({ id: `field:${pair.index}`, scope: 'contract', kind: 'add', label, current: '', paper: `New field. ${describeField(pair.paper)}`, paperField: pair.paper, differs: false, checked: true })
      continue
    }
    const now = existing[pair.at]
    const fill = {}
    for (const key of FIELD_KEYS) {
      const paper = pair.paper[key]
      if (key === 'latitude' || key === 'longitude' ? isBlankCoordinate(paper) : isBlank(paper)) continue
      if (fieldBlank(now, key)) fill[key] = paper
      else if (norm(now[key], key) !== norm(paper, key)) review.kept.push(`${now.name || 'Field'} ${key}: kept ${now[key]} (paper says ${paper})`)
    }
    const genericName = !String(now.name || '').trim() || /^field\s*\d*$/i.test(String(now.name).trim())
    if (genericName && !sameName(now.name, pair.paper.name) && Object.keys(fill).length) fill.name = pair.paper.name
    if (!Object.keys(fill).length) { review.same += 1; continue }
    review.fieldRows.push({ id: `field:${pair.index}`, scope: 'contract', kind: 'fill', label, current: describeField(now), paper: `Fill in blanks: ${Object.entries(fill).map(([k, v]) => `${k} ${v}`).join(', ')}`, at: pair.at, fill, differs: false, checked: true })
  }
  if (pairs.length) {
    review.removable = existing.filter((_, i) => !taken.has(i)).map((row) => ({ id: row.id, name: row.name || 'Field' }))
  }

  const template = forms.templateDefaults(commodity || c.commodity)
  if (!forms.isHay(commodity || c.commodity)) offerMeasured(review, {
    id: 'contract:payTargetDmPct',
    key: 'payTargetDmPct',
    label: 'Dry matter basis (%)',
    paper: scan.payTargetDmPct,
    stored: c.payTargetDmPct,
    fallback: template.payTargetDmPct,
  })
  offerMeasured(review, {
    id: 'contract:maxMoisturePct',
    key: 'maxMoisturePct',
    label: 'Moisture cap (%)',
    paper: scan.maxMoisturePct,
    stored: c.maxMoisturePct,
    fallback: template.maxMoisturePct,
  })

  const value = { ids: scan.payouts || [], dates: Array.isArray(scan.customDueDates) ? scan.customDueDates : [] }
  if (value.ids.length || value.dates.length) {
    const current = c.tranches || []
    const rows = paperTranches(crop, contractAfter(review, c), value, review.paperYear)
    const idsOf = (list) => [...new Set(list.map((row) => row.option))].sort().join('|')
    if (idsOf(current) === idsOf(rows)) review.same += 1
    else {
      const blank = current.length === 0 || scheduleIsTemplate(c, crop)
      review.payoutRow = {
        id: 'payouts',
        scope: 'contract',
        label: 'Payout options',
        current: describeTranches(current, c, crop),
        paper: describeTranches(rows, contractAfter(review, c), crop),
        value,
        differs: !blank,
        checked: blank,
      }
    }
  }
  if (review.mismatch.length) for (const row of rowsOf(review)) row.checked = false
  return review
}

/** The contract with the paper's harvest year on it, when that row starts ticked. */
function contractAfter(review, contract) {
  const year = review.contractRows.find((row) => row.key === 'harvestYear' && row.checked)
  return year ? { ...contract, harvestYear: year.value } : contract
}

function scheduleIsTemplate(contract, commodity) {
  if (!contract || contract.live !== false) return false
  const rows = contract.tranches || []
  if (!rows.length) return true
  if (rows.length !== 1) return false
  const first = forms.payoutOptions(commodity || contract.commodity)[0]
  return rows[0].option === first?.id
}

function offerMeasured(review, { id, key, label, paper, stored, fallback }) {
  const value = Number(paper)
  if (!(value > 0)) return
  const storedValue = Number(stored) > 0 ? Number(stored) : null
  const effective = storedValue || Number(fallback) || 0
  if (value === effective) {
    review.same += 1
    return
  }
  const blank = storedValue == null
  review.contractRows.push({
    id,
    scope: 'contract',
    key,
    label,
    current: blank ? '' : String(storedValue),
    paper: String(value),
    value,
    differs: !blank,
    checked: blank,
  })
}

function rowsOf(review) {
  return [...review.growerRows, ...review.contractRows, ...review.fieldRows, ...(review.payoutRow ? [review.payoutRow] : [])]
}

function defaultPicks(review) {
  const checked = {}
  for (const row of rowsOf(review)) checked[row.id] = Boolean(row.checked)
  return { checked, removeFields: false }
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function applyReview(review, picks, { grower, contract, commodity, now }) {
  const on = (row) => Boolean(picks && picks.checked && picks.checked[row.id])
  const growerPatch = {}
  const contractPatch = {}
  const labels = []

  for (const row of review.growerRows) {
    if (!on(row)) continue
    growerPatch[row.key] = row.value
    labels.push(row.label)
  }
  const cuttingOn = []
  for (const row of review.contractRows) {
    if (!on(row)) continue
    labels.push(row.label)
    if (row.key.startsWith('cutting:')) cuttingOn.push(row.key.slice(8))
    else contractPatch[row.key] = row.value
  }
  if (cuttingOn.length) {
    const current = forms.contractCuttings(contract)
    contractPatch.cuttings = { ...current }
    for (const id of cuttingOn) contractPatch.cuttings[id] = { ...current[id], on: true }
  }

  const fieldRows = review.fieldRows.filter(on)
  const removeIds = new Set(picks && picks.removeFields ? review.removable.map((row) => row.id) : [])
  if (fieldRows.length || removeIds.size) {
    let fields = (contract.fields || []).map((field) => ({ ...field }))
    for (const row of fieldRows) {
      labels.push(row.label)
      if (row.kind === 'fill') {
        const target = fields[row.at]
        if (!target) continue
        for (const [key, value] of Object.entries(row.fill)) target[key] = value
      } else {
        fields.push({ ...forms.blankField(row.paperField.name), ...row.paperField })
      }
    }
    if (removeIds.size) {
      const before = fields.length
      fields = fields.filter((field) => !removeIds.has(field.id))
      if (fields.length < before) labels.push(`Removed ${before - fields.length} field${before - fields.length === 1 ? '' : 's'} not on the paper`)
      if (!fields.length) fields = [forms.blankField('Field 1')]
    }
    contractPatch.fields = fields
  }

  if (review.payoutRow && on(review.payoutRow)) {
    contractPatch.tranches = paperTranches(commodity || contract.commodity, { ...contract, ...contractPatch }, review.payoutRow.value, review.paperYear)
    labels.push('Payout options')
  }

  const undo = { grower: {}, contract: {} }
  for (const key of Object.keys(growerPatch)) undo.grower[key] = clone(grower ? grower[key] : undefined)
  for (const key of Object.keys(contractPatch)) undo.contract[key] = clone(contract[key])

  if (labels.length) {
    undo.contract.lastImport = clone(contract.lastImport) ?? null
    undo.contract.live = clone(contract.live) ?? null
    contractPatch.lastImport = { at: (now || new Date()).toISOString(), changed: labels }
    contractPatch.live = true
  }
  return { growerPatch, contractPatch, labels, undo }
}

module.exports = { buildReview, applyReview, defaultPicks, rowsOf, isPlaceholderField }
