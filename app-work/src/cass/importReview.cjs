'use strict'

/*
 * Review step for a scanned or pasted CASS contract.
 *
 * buildReview() compares what the parser read from the paper with what is on
 * file and lists only what would change. applyReview() turns the ticked rows
 * into a grower patch, a contract patch and the old values needed to undo it.
 *
 * Rules:
 *  - A value that was not read from the paper never appears, so blanks never overwrite.
 *  - A row is checked when the form is blank there, and unchecked and marked
 *    as differing when something is already on file. A row with the same value is hidden.
 *  - Landowner split and information premium can only be turned on.
 *  - Fields and payout options are added to, never replaced. Fields are
 *    removed only when the user asks for it.
 */

const forms = require('./contractForms.cjs')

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

function describeTranches(tranches) {
  const list = tranches || []
  return list.map((row) => `${row.label || row.option} — ${Math.round((Number(row.percentOfTons) || 0) * 1000) / 10}%`).join('; ')
}

function paperTranches(commodity, ids) {
  const share = 1 / ids.length
  return ids.map((id) => {
    const option = forms.payoutOption(commodity, id)
    return { ...forms.blankTranche(commodity), option: id, label: option.label, percentOfTons: share, payoutDueDate: option.due || '' }
  })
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
  const review = { growerRows: [], contractRows: [], fieldRows: [], payoutRow: null, removable: [], kept: [], same: 0 }
  if (!scan) return review
  const g = grower || {}
  const c = contract || {}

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
  offerMeasured(review, {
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

  const customDates = Array.isArray(scan.customDueDates) ? scan.customDueDates : []
  const scheduleOpen = scheduleIsTemplate(c, commodity)
  if (scan.payouts && scan.payouts.length && !customDates.length) {
    const current = c.tranches || []
    const nowIds = [...new Set(current.map((row) => row.option))].sort().join('|')
    const paperIds = [...new Set(scan.payouts)].sort().join('|')
    if (nowIds === paperIds) review.same += 1
    else {
      const blank = current.length === 0 || scheduleOpen
      review.payoutRow = {
        id: 'payouts',
        scope: 'contract',
        label: 'Payout options',
        current: describeTranches(current),
        paper: describeTranches(paperTranches(commodity || c.commodity, scan.payouts)),
        value: scan.payouts,
        differs: !blank,
        checked: blank,
      }
    }
  } else if (customDates.length) {
    const current = c.tranches || []
    const rows = dueTranches(commodity || c.commodity, scan.payouts || [], customDates)
    const blank = current.length === 0 || scheduleOpen
    review.payoutRow = {
      id: 'payouts',
      scope: 'contract',
      label: 'Payout options',
      current: describeTranches(current),
      paper: describeTranches(rows),
      value: { ids: scan.payouts || [], dates: customDates },
      differs: !blank,
      checked: blank,
    }
  }
  return review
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

function dueTranches(commodity, ids, dates) {
  const rows = [
    ...(ids.length ? paperTranches(commodity, ids) : []),
    ...dates.map((due) => ({
      ...forms.blankTranche(commodity),
      option: `date_${due}`,
      label: forms.formatLong(due) || due,
      percentOfTons: 0,
      payoutDueDate: due,
    })),
  ]
  const share = rows.length ? 1 / rows.length : 1
  return rows.map((row) => ({ ...row, percentOfTons: share }))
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
    const value = review.payoutRow.value
    contractPatch.tranches = Array.isArray(value)
      ? paperTranches(commodity || contract.commodity, value)
      : dueTranches(commodity || contract.commodity, value.ids || [], value.dates || [])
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
