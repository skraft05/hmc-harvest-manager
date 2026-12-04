/**
 * Simple Track shipments: boxes of scanned samples, the box label, the manifest
 * and the shipment CSV.
 *
 * Pure functions only; simpleTrackShipments.jsx does the screen, scanning focus
 * and printing. Everything lives in the catalog's track object:
 *   track.shipments       the shipments, oldest first
 *   track.shipSeq         { YYMMDD: last shipment number of that day }
 *   track.manifestContact { contactName, contactPhone, emails } from the last manifest
 *
 * A shipment: { id, shipmentId (SH-YYMMDD-NN), status ('open' | 'finished'),
 *   startedAt, finishedAt, boxCount, boxes, manifest }
 * A box: { id, boxId (BX-YYMMDD-NN-NN), number, status ('open' | 'closed'),
 *   openedAt, closedAt, items }
 * An item is a copy of the sample's catalog row taken when it was scanned, so a
 * manifest still reads the same if the catalog row is removed later.
 *
 * The box QR holds only the box ID. Scanning it in the app opens the box.
 */

'use strict'

const Track = require('./simpleTrack.cjs')
const Layout = require('./labelLayout.cjs')

const SHIPMENT_PREFIX = 'SH'
const BOX_PREFIX = 'BX'
const COMMENT_MAX = 500
const NAME_MAX = 80
const PHONE_MAX = 40
const EMAILS_MAX = 10
const MAX_SHIPMENTS = 2000

/** Rows that fit on a manifest page: the first page has the full header. */
const FIRST_PAGE_ROWS = 11
const NEXT_PAGE_ROWS = 14

const { text, pad, escapeHtml, csvCell, numberText } = Track

function blankContact() {
  return { contactName: '', contactPhone: '', emails: [] }
}

/* ------------------------------------- details form ------------------------------------- */

const EMAIL_PATTERN = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/

/** "a@x.com, b@y.com; c@z.com" or one per line, to a list. Returns { emails, bad }. */
function parseEmails(value) {
  const parts = (Array.isArray(value) ? value.join(',') : String(value ?? '')).split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean)
  const emails = []
  const bad = []
  const seen = new Set()
  for (const part of parts) {
    if (!EMAIL_PATTERN.test(part)) {
      bad.push(part)
      continue
    }
    const key = part.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    emails.push(part)
  }
  return { emails, bad }
}

/**
 * What the form before a manifest or CSV asks for. The tests comment is free text;
 * the contact name, phone and one or more result email addresses are required.
 */
function validateDetails(input) {
  const source = input || {}
  const testsComment = String(source.testsComment ?? '').replace(/\r\n?/g, '\n').trim()
  const contactName = text(source.contactName)
  const contactPhone = text(source.contactPhone)
  const { emails, bad } = parseEmails(source.emails)
  if (testsComment.length > COMMENT_MAX) return { ok: false, message: `The tests comment can be up to ${COMMENT_MAX} characters.` }
  if (!contactName) return { ok: false, message: 'Enter a contact name.' }
  if (contactName.length > NAME_MAX) return { ok: false, message: `The contact name can be up to ${NAME_MAX} characters.` }
  if (!contactPhone) return { ok: false, message: 'Enter a contact phone number.' }
  if (contactPhone.length > PHONE_MAX) return { ok: false, message: `The phone number can be up to ${PHONE_MAX} characters.` }
  if (bad.length) return { ok: false, message: `Not an email address: ${bad.slice(0, 3).join(', ')}.` }
  if (!emails.length) return { ok: false, message: 'Enter at least one result email address.' }
  if (emails.length > EMAILS_MAX) return { ok: false, message: `Up to ${EMAILS_MAX} result email addresses.` }
  return { ok: true, details: { testsComment, contactName, contactPhone, emails } }
}

function normalizeContact(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    contactName: text(source.contactName).slice(0, NAME_MAX),
    contactPhone: text(source.contactPhone).slice(0, PHONE_MAX),
    emails: parseEmails(source.emails).emails.slice(0, EMAILS_MAX),
  }
}

/** The form's starting values: the last manifest's contact, and a blank tests comment. */
function formDefaults(track) {
  const contact = normalizeContact(track && track.manifestContact)
  return { testsComment: '', contactName: contact.contactName, contactPhone: contact.contactPhone, emails: contact.emails.join(', ') }
}

/** Remembers the contact name, phone and emails (never the tests comment), and what this shipment's manifest said. */
function rememberDetails(track, shipmentKey, details, now = new Date()) {
  const next = Track.normalizeTrack(track)
  next.manifestContact = normalizeContact(details)
  const shipment = next.shipments.find((item) => item.id === shipmentKey)
  if (shipment) shipment.manifest = { ...normalizeContact(details), testsComment: text(details.testsComment).slice(0, COMMENT_MAX), at: now.toISOString() }
  return next
}

/* ------------------------------------- normalizing ------------------------------------- */

function normalizeItem(row) {
  if (!row || typeof row !== 'object') return null
  const sampleId = text(row.sampleId)
  if (!sampleId) return null
  const out = {
    ref: text(row.ref) || `sample_${sampleId}`,
    sampleId,
    source: text(row.source) || 'track',
    type: text(row.type) || 'Other',
    typeOther: text(row.typeOther),
    growerName: text(row.growerName),
    fieldName: text(row.fieldName),
    at: Number.isNaN(new Date(row.at).getTime()) ? '' : new Date(row.at).toISOString(),
    scannedAt: Number.isNaN(new Date(row.scannedAt).getTime()) ? '' : new Date(row.scannedAt).toISOString(),
  }
  for (const key of ['moisturePct', 'testWeightLbsBu']) {
    const n = Number(row[key])
    if (row[key] !== '' && row[key] != null && Number.isFinite(n) && n > 0) out[key] = n
  }
  const temp = Number(row.temperatureF)
  if (row.temperatureF !== '' && row.temperatureF != null && Number.isFinite(temp)) out.temperatureF = temp
  return out
}

function iso(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

function normalizeBox(row, index) {
  if (!row || typeof row !== 'object') return null
  const boxId = text(row.boxId)
  if (!boxId) return null
  const seen = new Set()
  const items = []
  for (const item of Array.isArray(row.items) ? row.items : []) {
    const clean = normalizeItem(item)
    if (!clean || seen.has(clean.ref)) continue
    seen.add(clean.ref)
    items.push(clean)
  }
  const number = Math.floor(Number(row.number))
  return {
    id: text(row.id) || `box_${boxId}`,
    boxId,
    number: Number.isFinite(number) && number > 0 ? number : index + 1,
    status: row.status === 'open' ? 'open' : 'closed',
    openedAt: iso(row.openedAt),
    closedAt: iso(row.closedAt),
    items,
  }
}

function normalizeShipment(row) {
  if (!row || typeof row !== 'object') return null
  const shipmentId = text(row.shipmentId)
  if (!shipmentId) return null
  const boxes = []
  const seen = new Set()
  ;(Array.isArray(row.boxes) ? row.boxes : []).forEach((box, index) => {
    const clean = normalizeBox(box, index)
    if (!clean || seen.has(clean.boxId)) return
    seen.add(clean.boxId)
    boxes.push(clean)
  })
  const status = row.status === 'finished' ? 'finished' : 'open'
  const count = Math.floor(Number(row.boxCount))
  const manifest = row.manifest && typeof row.manifest === 'object' ? { ...normalizeContact(row.manifest), testsComment: text(row.manifest.testsComment).slice(0, COMMENT_MAX), at: iso(row.manifest.at) } : null
  return {
    id: text(row.id) || `shipment_${shipmentId}`,
    shipmentId,
    status,
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    boxCount: status === 'finished' ? (Number.isFinite(count) && count > 0 ? count : boxes.length) : 0,
    boxes,
    manifest,
  }
}

/** Adds the shipments part to the normalized catalog. `raw` is what was saved; `kept` has the samples. */
function normalizeShipments(raw, kept) {
  const out = kept
  const ids = new Set()
  const shipments = []
  let openSeen = false
  for (const row of Array.isArray(raw.shipments) ? raw.shipments : []) {
    const clean = normalizeShipment(row)
    if (!clean || ids.has(clean.id)) continue
    if (clean.status === 'open') {
      if (openSeen) clean.status = 'finished'
      openSeen = true
      if (clean.status === 'finished') clean.boxCount = clean.boxes.length
    }
    ids.add(clean.id)
    shipments.push(clean)
  }
  out.shipments = shipments.slice(-MAX_SHIPMENTS)
  const shipSeq = {}
  for (const [key, value] of Object.entries(raw.shipSeq && typeof raw.shipSeq === 'object' ? raw.shipSeq : {})) {
    if (/^\d{6}$/.test(key) && Number.isFinite(Number(value)) && Number(value) > 0) shipSeq[key] = Math.floor(Number(value))
  }
  out.shipSeq = shipSeq
  out.manifestContact = normalizeContact(raw.manifestContact)
  return out
}

/* ------------------------------------- lookups ------------------------------------- */

function openShipment(track) {
  return ((track && track.shipments) || []).find((shipment) => shipment.status === 'open') || null
}

function openBox(shipment) {
  return (shipment && shipment.boxes.find((box) => box.status === 'open')) || null
}

function boxLabelText(box, shipment) {
  const total = shipment && shipment.status === 'finished' ? ` of ${shipment.boxCount}` : ''
  return `Box ${box.number}${total}`
}

/** Finds a box by the code on its label (the box ID), whatever the letter case. */
function findBox(track, code) {
  const wanted = text(code).toLowerCase()
  if (!wanted) return null
  for (const shipment of (track && track.shipments) || []) {
    for (const box of shipment.boxes) {
      if (box.boxId.toLowerCase() === wanted) return { shipment, box }
    }
  }
  return null
}

function looksLikeBoxCode(code) {
  return new RegExp(`^${BOX_PREFIX}-`, 'i').test(text(code))
}

/** Where a catalog sample already is: { shipment, box } or null. */
function boxOfSample(track, sampleRef) {
  for (const shipment of (track && track.shipments) || []) {
    for (const box of shipment.boxes) {
      if (box.items.some((item) => item.ref === sampleRef)) return { shipment, box }
    }
  }
  return null
}

function whereText(found, current) {
  const sameShipment = current && found.shipment.id === current.id
  const label = found.shipment.status === 'finished' ? boxLabelText(found.box, found.shipment) : `Box ${found.box.number}`
  return sameShipment ? `${label} of this shipment` : `${label} of shipment ${found.shipment.shipmentId}`
}

/* ------------------------------------- the flow ------------------------------------- */

function shipmentKey(now) {
  return Track.dayKey(now)
}

function copy(track) {
  return Track.normalizeTrack(track)
}

/** Start shipment: only one is open at a time. */
function startShipment(track, now = new Date()) {
  const next = copy(track)
  if (openShipment(next)) return { ok: false, track: next, message: 'A shipment is already open. Finish it first.' }
  const key = shipmentKey(now)
  const n = Math.max(0, next.shipSeq[key] || 0) + 1
  next.shipSeq[key] = n
  const shipmentId = `${SHIPMENT_PREFIX}-${key}-${pad(n)}`
  const shipment = { id: `shipment_${now.getTime().toString(36)}_${n}`, shipmentId, status: 'open', startedAt: now.toISOString(), finishedAt: '', boxCount: 0, boxes: [], manifest: null }
  next.shipments.push(shipment)
  return { ok: true, track: next, shipment, message: `Started shipment ${shipmentId}.` }
}

/** Start box: Box 1, 2, 3 of the open shipment; one box is open at a time. */
function startBox(track, now = new Date()) {
  const next = copy(track)
  const shipment = openShipment(next)
  if (!shipment) return { ok: false, track: next, message: 'Start a shipment first.' }
  if (openBox(shipment)) return { ok: false, track: next, message: 'A box is already open. Stop it first.' }
  const number = shipment.boxes.length ? Math.max(...shipment.boxes.map((box) => box.number)) + 1 : 1
  const parts = shipment.shipmentId.split('-')
  const boxId = `${BOX_PREFIX}-${parts[1]}-${parts[2]}-${pad(number)}`
  const box = { id: `box_${now.getTime().toString(36)}_${number}`, boxId, number, status: 'open', openedAt: now.toISOString(), closedAt: '', items: [] }
  shipment.boxes.push(box)
  return { ok: true, track: next, shipment, box, message: `Box ${number} started. Scan the samples.` }
}

function closeBoxIn(shipment, now) {
  const box = openBox(shipment)
  if (!box) return null
  if (!box.items.length) {
    shipment.boxes = shipment.boxes.filter((item) => item !== box)
    return { box, discarded: true }
  }
  box.status = 'closed'
  box.closedAt = now.toISOString()
  return { box, discarded: false }
}

/** Stop box. A box with nothing scanned into it is dropped, so Box numbers have no gaps. */
function stopBox(track, now = new Date()) {
  const next = copy(track)
  const shipment = openShipment(next)
  if (!shipment || !openBox(shipment)) return { ok: false, track: next, message: 'There is no open box.' }
  const closed = closeBoxIn(shipment, now)
  if (closed.discarded) return { ok: true, track: next, shipment, message: `Box ${closed.box.number} had no samples, so it was not kept.` }
  const count = closed.box.items.length
  return { ok: true, track: next, shipment, box: closed.box, message: `Box ${closed.box.number} stopped with ${count} sample${count === 1 ? '' : 's'}.` }
}

/** Finish shipment: stops an open box, then sets the box count (Box N of M). */
function finishShipment(track, now = new Date()) {
  const next = copy(track)
  const shipment = openShipment(next)
  if (!shipment) return { ok: false, track: next, message: 'There is no open shipment.' }
  closeBoxIn(shipment, now)
  shipment.boxes.forEach((box, index) => {
    box.number = index + 1
  })
  if (!shipment.boxes.length) return { ok: false, track: next, message: 'Scan at least one sample into a box before finishing the shipment.' }
  shipment.status = 'finished'
  shipment.finishedAt = now.toISOString()
  shipment.boxCount = shipment.boxes.length
  const samples = shipment.boxes.reduce((sum, box) => sum + box.items.length, 0)
  return { ok: true, track: next, shipment, message: `Finished shipment ${shipment.shipmentId}: ${shipment.boxCount} box${shipment.boxCount === 1 ? '' : 'es'}, ${samples} sample${samples === 1 ? '' : 's'}.` }
}

/**
 * A scanned code, typed by a USB or Bluetooth scanner and ended with Enter.
 * kind: 'added' | 'duplicate' | 'in-other-box' | 'not-in-catalog' | 'ambiguous' | 'box-label' | 'no-box'
 * Only 'added' changes the box; every other kind is a warning.
 */
function scanCode(track, code, now = new Date()) {
  const next = copy(track)
  const value = text(code)
  if (!value) return { ok: false, kind: 'empty', track: next, message: '' }
  if (looksLikeBoxCode(value)) {
    const found = findBox(next, value)
    if (found) return { ok: false, kind: 'box-label', track: next, found, message: `That is the label of ${boxLabelText(found.box, found.shipment)} (${found.shipment.shipmentId}).` }
    return { ok: false, kind: 'not-in-catalog', track: next, message: `${value} is a box code the app does not know.` }
  }
  const shipment = openShipment(next)
  const box = openBox(shipment)
  if (!shipment || !box) return { ok: false, kind: 'no-box', track: next, message: shipment ? 'Start a box before scanning samples.' : 'Start a shipment and a box before scanning samples.' }
  const wanted = value.toLowerCase()
  const matches = next.samples.filter((sample) => sample.sampleId.toLowerCase() === wanted)
  if (!matches.length) return { ok: false, kind: 'not-in-catalog', track: next, message: `${value} is not in the catalog. Check the label, or save the sample first.` }
  if (matches.length > 1) return { ok: false, kind: 'ambiguous', track: next, message: `More than one sample in the catalog has the ID ${value} (${matches.map((sample) => Track.SOURCES[sample.source] || sample.source).join(', ')}). Remove the extra row from the catalog first.` }
  const sample = matches[0]
  const found = boxOfSample(next, sample.id)
  if (found && found.box.id === box.id) return { ok: false, kind: 'duplicate', track: next, sample, message: `${sample.sampleId} was already scanned into this box.` }
  if (found) return { ok: false, kind: 'in-other-box', track: next, sample, found, message: `${sample.sampleId} is already in ${whereText(found, shipment)}.` }
  const item = normalizeItem({ ...sample, ref: sample.id, scannedAt: now.toISOString() })
  box.items.push(item)
  return { ok: true, kind: 'added', track: next, sample, box, count: box.items.length, message: `${sample.sampleId} added to Box ${box.number} (${box.items.length}).` }
}

/** Takes a sample back out of the open box. */
function removeFromBox(track, boxKey, ref) {
  const next = copy(track)
  const shipment = openShipment(next)
  const box = shipment && shipment.boxes.find((item) => item.id === boxKey)
  if (!box) return { ok: false, track: next, message: 'That box is not part of the open shipment.' }
  if (box.status !== 'open') return { ok: false, track: next, message: 'Only a box that is still open can be changed.' }
  const item = box.items.find((row) => row.ref === ref)
  if (!item) return { ok: false, track: next, message: 'That sample is not in the box.' }
  box.items = box.items.filter((row) => row.ref !== ref)
  return { ok: true, track: next, message: `${item.sampleId} removed from Box ${box.number}.` }
}

/** Removes a whole shipment from the list; its samples can be scanned again. */
function removeShipment(track, key) {
  const next = copy(track)
  next.shipments = next.shipments.filter((shipment) => shipment.id !== key)
  return next
}

/* ------------------------------------- the box label ------------------------------------- */

function packedDate(box, shipment) {
  const when = new Date(box.closedAt || (shipment && shipment.finishedAt) || box.openedAt)
  return Number.isNaN(when.getTime()) ? '' : when.toLocaleDateString('en-US')
}

function boxLabelModel(shipment, box, company) {
  return {
    companyName: text(company) || 'Facility',
    boxId: box.boxId,
    boxNumber: box.number,
    boxCount: shipment.boxCount,
    boxText: `Box ${box.number} of ${shipment.boxCount}`,
    datePacked: packedDate(box, shipment),
  }
}

const BOX_LABEL_CSS = `
.st-label .st-boxno{font-size:20pt;font-weight:800;line-height:1.1;margin:0.07in 0 0.03in}
`

/** The box label: company name, date packed, Box N of M, and the box QR (the box ID only) at the lower right. */
function boxLabelHtml(model, layout) {
  const qr = text(model.boxId) ? `<div class="st-qr" data-field="qr">${Track.qrSvg(text(model.boxId))}</div>` : ''
  const parts = {
    company: () => `<div class="st-head" data-field="company"${Track.headSize(model.companyName)}>${escapeHtml(model.companyName)}</div>`,
    boxNumber: () => `<div class="st-boxno" data-field="boxNumber">${escapeHtml(model.boxText)}</div>`,
    datePacked: () => `<div class="st-row" data-field="datePacked"><span class="st-k">Date packed</span><span class="st-v">${escapeHtml(model.datePacked)}</span></div>`,
  }
  const top = Layout.visibleKeys('box', layout).map((key) => parts[key]()).join('\n')
  return Track.labelShell(`<style>${BOX_LABEL_CSS}</style><div class="st-top">
${top}
</div>
<div class="st-low"><div class="st-fields"></div>${qr}</div>`)
}

function boxLabelPage(model, labelSettings, layout) {
  return Track.labelPageFor(boxLabelHtml(model, layout), `Box label — ${model.boxText} — ${model.boxId}`, labelSettings)
}

/* ------------------------------------- the manifest ------------------------------------- */

function chunk(items) {
  const pages = []
  let at = 0
  let size = FIRST_PAGE_ROWS
  while (at < items.length) {
    pages.push(items.slice(at, at + size))
    at += size
    size = NEXT_PAGE_ROWS
  }
  return pages.length ? pages : [[]]
}

function dateText(iso) {
  const when = new Date(iso)
  return Number.isNaN(when.getTime()) ? '' : when.toLocaleDateString('en-US')
}

function timeText(iso) {
  const when = new Date(iso)
  return Number.isNaN(when.getTime()) ? '' : when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
}

const MANIFEST_CSS = `
.track-manifest{font-family:Arial,Helvetica,sans-serif;color:#000;font-size:9pt}
.track-manifest .tm-page{position:relative;width:100%;max-width:7.3in;height:9.65in;overflow:hidden;page-break-after:always;break-after:page;box-sizing:border-box;margin:0 auto 12px}
.track-manifest .tm-page.tm-last{page-break-after:auto;break-after:auto}
.track-manifest .tm-head{display:flex;justify-content:space-between;align-items:flex-start;gap:0.2in;border-bottom:1.5px solid #000;padding-bottom:0.08in;margin-bottom:0.08in}
.track-manifest .tm-head.tm-small{align-items:center;padding-bottom:0.04in}
.track-manifest .tm-company{font-size:15pt;font-weight:700;margin:0 0 4px}
.track-manifest .tm-info{border-collapse:collapse;font-size:9pt}
.track-manifest .tm-info th{text-align:left;font-weight:700;padding:1px 10px 1px 0;white-space:nowrap;vertical-align:top}
.track-manifest .tm-info td{padding:1px 0;vertical-align:top}
.track-manifest .tm-comment{white-space:pre-wrap;word-break:break-word}
.track-manifest .tm-box{text-align:center;flex:0 0 auto}
.track-manifest .tm-boxno{font-size:18pt;font-weight:800;line-height:1.1}
.track-manifest .tm-boxqr{line-height:0;margin-top:3px}
.track-manifest .tm-boxid{font-size:7.5pt;margin-top:2px;font-family:ui-monospace,Menlo,Consolas,monospace}
.track-manifest table.tm-rows{width:100%;border-collapse:collapse;table-layout:fixed;font-size:8pt}
.track-manifest .tm-rows th{text-align:left;border-bottom:1.5px solid #000;padding:2px 3px 2px 0;font-size:7.5pt}
.track-manifest .tm-rows td{border-bottom:1px solid #bbb;padding:0 3px 0 0;height:0.55in;vertical-align:middle}
.track-manifest .tm-rows .tm-c{display:block;max-height:0.5in;overflow:hidden;word-break:break-word;line-height:1.15}
.track-manifest .tm-rows .tm-sid{font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:7.6pt}
.track-manifest .tm-rows .num{text-align:right}
.track-manifest .tm-rows .tm-q{text-align:right;line-height:0;padding-right:0}
.track-manifest .tm-foot{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-between;border-top:1px solid #000;padding-top:3px;font-size:8.5pt}
`

const COLUMNS = [
  ['Sample ID', '15%'],
  ['Type', '11%'],
  ['Grower', '12%'],
  ['Field', '10%'],
  ['Date', '8%'],
  ['Time', '8%'],
  ['Moist. %', '7%'],
  ['Test wt', '7%'],
  ['Temp °F', '6%'],
  ['QR', '16%'],
]

function itemRow(item) {
  const cell = (value, extra = '') => `<td${extra}><span class="tm-c">${escapeHtml(value)}</span></td>`
  return `<tr>
<td><span class="tm-c tm-sid">${escapeHtml(item.sampleId)}</span></td>
${cell(Track.typeLine(item))}${cell(item.growerName)}${cell(item.fieldName)}${cell(dateText(item.at))}${cell(timeText(item.at))}
${cell(numberText(item.moisturePct), ' class="num"')}${cell(numberText(item.testWeightLbsBu), ' class="num"')}${cell(numberText(item.temperatureF, 0), ' class="num"')}
<td class="tm-q">${Track.qrSvg(item.sampleId, 0.5)}</td>
</tr>`
}

function infoRow(label, value) {
  return `<tr><th>${escapeHtml(label)}</th><td>${value}</td></tr>`
}

function pageHtml({ shipment, box, details, company, rows, pageIndex, pageCount, last }) {
  const first = pageIndex === 0
  const boxText = `Box ${box.number} of ${shipment.boxCount}`
  const boxQr = `<div class="tm-box"><div class="tm-boxno">${escapeHtml(boxText)}</div><div class="tm-boxqr">${Track.qrSvg(box.boxId, first ? 0.9 : 0.55)}</div>${first ? `<div class="tm-boxid">${escapeHtml(box.boxId)}</div>` : ''}</div>`
  const head = first
    ? `<div class="tm-head"><div><div class="tm-company">${escapeHtml(company || 'Facility')}</div><table class="tm-info"><tbody>
${infoRow('Contact', escapeHtml(details.contactName))}
${infoRow('Phone', escapeHtml(details.contactPhone))}
${infoRow('Result emails', escapeHtml(details.emails.join(', ')))}
${infoRow('Tests to be run', `<span class="tm-comment">${escapeHtml(details.testsComment || '—')}</span>`)}
${infoRow('Date packed', escapeHtml(packedDate(box, shipment)))}
${infoRow('Shipment', escapeHtml(shipment.shipmentId))}
</tbody></table></div>${boxQr}</div>`
    : `<div class="tm-head tm-small"><div><div class="tm-company" style="font-size:11pt;margin:0">${escapeHtml(company || 'Facility')} · ${escapeHtml(shipment.shipmentId)} · continued</div></div>${boxQr}</div>`
  const header = `<tr>${COLUMNS.map(([name, width]) => `<th style="width:${width}">${escapeHtml(name)}</th>`).join('')}</tr>`
  return `<section class="tm-page${last ? ' tm-last' : ''}" data-manifest-box="${escapeHtml(box.boxId)}" data-manifest-page="${pageIndex + 1}">
${head}
<table class="tm-rows"><thead>${header}</thead><tbody>
${rows.map(itemRow).join('\n')}
</tbody></table>
<div class="tm-foot"><span>Samples on this page: ${rows.length}</span><span>Total in ${escapeHtml(boxText)}: ${box.items.length}</span><span>Page ${pageIndex + 1} of ${pageCount}</span></div>
</section>`
}

/** One set of pages per box. `boxes` are the boxes to print; `details` is the checked form. */
function manifestHtml(shipment, boxes, details, company) {
  const list = boxes && boxes.length ? boxes : shipment.boxes
  const pages = []
  list.forEach((box, boxIndex) => {
    const sets = chunk(box.items)
    sets.forEach((rows, pageIndex) => {
      pages.push(
        pageHtml({
          shipment,
          box,
          details,
          company,
          rows,
          pageIndex,
          pageCount: sets.length,
          last: boxIndex === list.length - 1 && pageIndex === sets.length - 1,
        }),
      )
    })
  })
  return `<div class="track-manifest"><style>${MANIFEST_CSS}</style>\n${pages.join('\n')}\n</div>`
}

function manifestTitle(shipment, boxes) {
  const list = boxes && boxes.length === 1 ? ` — Box ${boxes[0].number} of ${shipment.boxCount}` : ''
  return `Manifest ${shipment.shipmentId}${list}`
}

/* ------------------------------------- the CSV ------------------------------------- */

const CSV_ROW_HEADERS = ['Box', 'Box ID', 'Date packed', 'Sample ID', 'Type', 'Grower', 'Field', 'Date', 'Time', 'Moisture %', 'BU test wt lb/bu', 'Temp F']

function clock24(iso) {
  const when = new Date(iso)
  return Number.isNaN(when.getTime()) ? '' : `${pad(when.getHours())}:${pad(when.getMinutes())}`
}

function dayText(iso) {
  const when = new Date(iso)
  return Number.isNaN(when.getTime()) ? '' : `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`
}

/**
 * One file for the whole shipment. The header rows (company, shipment, contact, phone,
 * result emails, tests comment, box count) appear once at the top. Every sample row
 * carries its Box number, so each box's manifest is its own block of rows.
 */
function shipmentCsv(shipment, details, company) {
  const rows = [
    ['Company', company || ''],
    ['Shipment', shipment.shipmentId],
    ['Contact', details.contactName],
    ['Phone', details.contactPhone],
    ['Result emails', details.emails.join('; ')],
    ['Tests to be run', details.testsComment],
    ['Boxes', shipment.boxCount],
    ['Samples', shipment.boxes.reduce((sum, box) => sum + box.items.length, 0)],
    [],
    CSV_ROW_HEADERS,
  ]
  for (const box of shipment.boxes) {
    for (const item of box.items) {
      rows.push([
        box.number,
        box.boxId,
        dayText(box.closedAt || shipment.finishedAt),
        item.sampleId,
        Track.typeLine(item),
        item.growerName,
        item.fieldName,
        dayText(item.at),
        clock24(item.at),
        numberText(item.moisturePct),
        numberText(item.testWeightLbsBu),
        numberText(item.temperatureF, 0),
      ])
    }
  }
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

function csvName(shipment) {
  return `Simple_Track_Shipment_${shipment.shipmentId}.csv`
}

/* ------------------------------------- lists ------------------------------------- */

function sampleCount(shipment) {
  return shipment.boxes.reduce((sum, box) => sum + box.items.length, 0)
}

module.exports = {
  SHIPMENT_PREFIX,
  BOX_PREFIX,
  COMMENT_MAX,
  FIRST_PAGE_ROWS,
  NEXT_PAGE_ROWS,
  CSV_ROW_HEADERS,
  parseEmails,
  validateDetails,
  formDefaults,
  rememberDetails,
  normalizeShipments,
  openShipment,
  openBox,
  boxLabelText,
  findBox,
  looksLikeBoxCode,
  boxOfSample,
  startShipment,
  startBox,
  stopBox,
  finishShipment,
  scanCode,
  removeFromBox,
  removeShipment,
  boxLabelModel,
  boxLabelHtml,
  boxLabelPage,
  chunk,
  manifestHtml,
  manifestTitle,
  shipmentCsv,
  csvName,
  sampleCount,
  blankContact,
}
