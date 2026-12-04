/**
 * node --test app-work/electron/simpleTrackShipments.test.cjs
 * Simple Track shipments: the box flow and its warnings, the details form, the box label,
 * the manifest pages, the shipment CSV, and the shipped bundle.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const jsQR = require('jsqr')

const T = require('../src/cass/simpleTrack.cjs')
const S = require('../src/cass/simpleTrackShipments.cjs')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const NOW = new Date(2026, 11, 4, 9, 30, 0)
const later = (minutes) => new Date(NOW.getTime() + minutes * 60000)
const lookups = { growerName: () => 'Kraft Farms', fieldName: () => 'North 80' }

function catalog(count = 6) {
  let track = T.blankTrack()
  for (let i = 0; i < count; i += 1) {
    const built = T.buildSample({ type: ['Corn Silage', 'High Moisture Corn', 'Grinder'][i % 3], growerId: 'g', fieldId: 'f', date: '2026-12-04', time: '08:00', moisturePct: String(20 + i), testWeightLbsBu: '', temperatureF: String(60 + i) }, track, lookups, NOW)
    assert.equal(built.ok, true, built.message)
    track = T.addSample(track, built)
  }
  return track
}

const id = (n) => `ST-261204-${String(n).padStart(3, '0')}`

function run(track, ...steps) {
  let current = track
  const results = []
  for (const stepFn of steps) {
    const result = stepFn(current)
    results.push(result)
    if (result.ok) current = result.track
  }
  return { track: current, results }
}

const details = { testsComment: 'RFV and starch', contactName: 'Pat Lab', contactPhone: '555-0100', emails: ['pat@example.com', 'results@example.org'] }

function finished(count = 6, perBox = [3, 3]) {
  let track = catalog(count)
  track = S.startShipment(track, NOW).track
  let n = 0
  perBox.forEach((size, boxIndex) => {
    track = S.startBox(track, later(boxIndex * 10)).track
    for (let i = 0; i < size; i += 1) {
      n += 1
      const result = S.scanCode(track, id(n), later(boxIndex * 10 + i))
      assert.equal(result.ok, true, result.message)
      track = result.track
    }
    track = S.stopBox(track, later(boxIndex * 10 + 5)).track
  })
  const done = S.finishShipment(track, later(60))
  assert.equal(done.ok, true, done.message)
  return done.track
}

function decode(value) {
  const grid = T.qrMatrix(value)
  const scale = 8
  const border = 4
  const size = (grid.length + border * 2) * scale
  const data = new Uint8ClampedArray(size * size * 4).fill(255)
  grid.forEach((row, r) => row.forEach((dark, c) => {
    if (!dark) return
    for (let y = 0; y < scale; y += 1) {
      for (let x = 0; x < scale; x += 1) {
        const at = (((r + border) * scale + y) * size + (c + border) * scale + x) * 4
        data[at] = 0
        data[at + 1] = 0
        data[at + 2] = 0
      }
    }
  }))
  return jsQR(data, size, size)
}

/* ------------------------------------- the flow ------------------------------------- */

test('start shipment, start box, scan, stop box, start the next box, finish: Box N of M', () => {
  const { track, results } = run(
    catalog(),
    (t) => S.startShipment(t, NOW),
    (t) => S.startBox(t, later(1)),
    (t) => S.scanCode(t, id(1), later(2)),
    (t) => S.scanCode(t, id(2), later(3)),
    (t) => S.stopBox(t, later(4)),
    (t) => S.startBox(t, later(5)),
    (t) => S.scanCode(t, id(3), later(6)),
    (t) => S.finishShipment(t, later(7)),
  )
  assert.deepEqual(results.map((result) => result.ok), [true, true, true, true, true, true, true, true])
  assert.equal(results[0].shipment.shipmentId, 'SH-261204-01')
  assert.equal(results[2].count, 1)
  assert.equal(results[3].count, 2, 'a running count per box')
  assert.match(results[3].message, /added to Box 1 \(2\)/)
  assert.match(results[4].message, /Box 1 stopped with 2 samples/)
  const [shipment] = track.shipments
  assert.equal(shipment.status, 'finished')
  assert.equal(shipment.boxCount, 2)
  assert.deepEqual(shipment.boxes.map((box) => [box.number, box.boxId, box.items.length, box.status]), [[1, 'BX-261204-01-01', 2, 'closed'], [2, 'BX-261204-01-02', 1, 'closed']])
  assert.equal(S.boxLabelText(shipment.boxes[1], shipment), 'Box 2 of 2')
  assert.equal(S.openShipment(track), null)
  assert.match(results[7].message, /2 boxes, 3 samples/)
})

test('only one shipment and one box are open at a time, and each step needs the one before it', () => {
  const base = catalog()
  assert.equal(S.startBox(base, NOW).ok, false)
  assert.match(S.startBox(base, NOW).message, /Start a shipment first/)
  assert.equal(S.stopBox(base, NOW).ok, false)
  assert.equal(S.finishShipment(base, NOW).ok, false)
  const started = S.startShipment(base, NOW).track
  assert.equal(S.startShipment(started, NOW).ok, false, 'a second shipment cannot start')
  assert.equal(S.scanCode(started, id(1), NOW).kind, 'no-box')
  assert.match(S.scanCode(started, id(1), NOW).message, /Start a box/)
  assert.equal(S.scanCode(base, id(1), NOW).kind, 'no-box')
  const boxed = S.startBox(started, NOW).track
  assert.equal(S.startBox(boxed, NOW).ok, false, 'a second box cannot start')
  assert.match(S.finishShipment(boxed, NOW).message, /at least one sample/)
  assert.equal(S.finishShipment(started, NOW).ok, false, 'a shipment with no boxes cannot finish')
  assert.equal(S.openShipment(started).boxes.length, 0)
})

test('a second shipment on the same day gets the next number, and numbers are not reused after removing one', () => {
  let track = finished()
  assert.equal(track.shipments[0].shipmentId, 'SH-261204-01')
  track = S.startShipment(track, later(90)).track
  assert.equal(S.openShipment(track).shipmentId, 'SH-261204-02')
  assert.equal(S.openShipment(track).boxes.length, 0)
  track = S.removeShipment(track, S.openShipment(track).id)
  assert.equal(S.startShipment(track, later(95)).shipment.shipmentId, 'SH-261204-03')
  assert.equal(S.startShipment(finished(), new Date(2026, 11, 5, 8, 0)).shipment.shipmentId, 'SH-261205-01', 'a new day starts again')
})

test('Finish shipment stops an open box, and an empty box is dropped so Box numbers have no gaps', () => {
  let track = S.startShipment(catalog(), NOW).track
  track = S.startBox(track, NOW).track
  track = S.scanCode(track, id(1), NOW).track
  const closed = S.stopBox(track, NOW)
  assert.equal(closed.ok, true)
  track = S.startBox(closed.track, NOW).track
  const dropped = S.stopBox(track, NOW)
  assert.match(dropped.message, /no samples, so it was not kept/)
  assert.equal(S.openShipment(dropped.track).boxes.length, 1)
  track = S.startBox(dropped.track, NOW).track
  assert.equal(S.openShipment(track).boxes[1].number, 2)
  track = S.scanCode(track, id(2), NOW).track
  const done = S.finishShipment(track, later(5))
  assert.equal(done.ok, true, 'the open box was stopped for the user')
  assert.deepEqual(done.shipment.boxes.map((box) => [box.number, box.status, box.items.length]), [[1, 'closed', 1], [2, 'closed', 1]])
  assert.equal(done.shipment.boxCount, 2)
})

test('warns when a code is scanned twice, is in another box (this or an earlier shipment), or is not in the catalog', () => {
  let track = S.startShipment(catalog(), NOW).track
  track = S.startBox(track, NOW).track
  track = S.scanCode(track, id(1), NOW).track
  const twice = S.scanCode(track, id(1), later(1))
  assert.equal(twice.kind, 'duplicate')
  assert.equal(twice.ok, false)
  assert.match(twice.message, /already scanned into this box/)
  assert.equal(S.scanCode(track, id(1).toLowerCase(), later(1)).kind, 'duplicate', 'letter case does not matter')
  assert.equal(S.scanCode(track, `  ${id(1)}  `, later(1)).kind, 'duplicate', 'a scanner that adds spaces')
  assert.equal(S.openBox(S.openShipment(twice.track)).items.length, 1, 'a warning adds nothing')
  const missing = S.scanCode(track, 'ST-261204-777', later(1))
  assert.equal(missing.kind, 'not-in-catalog')
  assert.match(missing.message, /not in the catalog/)
  track = S.stopBox(track, later(2)).track
  track = S.startBox(track, later(3)).track
  const other = S.scanCode(track, id(1), later(4))
  assert.equal(other.kind, 'in-other-box')
  assert.match(other.message, /already in Box 1 of this shipment/)
  track = S.scanCode(track, id(2), later(5)).track
  track = S.finishShipment(track, later(6)).track
  track = S.startShipment(track, later(10)).track
  track = S.startBox(track, later(11)).track
  const earlier = S.scanCode(track, id(1), later(12))
  assert.equal(earlier.kind, 'in-other-box')
  assert.match(earlier.message, /already in Box 1 of 2 of shipment SH-261204-01/)
  assert.equal(S.scanCode(track, id(3), later(13)).kind, 'added')
})

test('a code that matches two catalog rows is not guessed, and a scanned box code is recognised', () => {
  let track = T.recordGacLabel(T.blankTrack(), { source: 'gac-hmc', sampleId: '33066', commodity: 'Corn Silage' }, NOW)
  track = T.recordGacLabel(track, { source: 'gac-dry-corn', sampleId: '33066', commodity: 'Dry Corn' }, NOW)
  track = S.startBox(S.startShipment(track, NOW).track, NOW).track
  const clash = S.scanCode(track, '33066', NOW)
  assert.equal(clash.kind, 'ambiguous')
  assert.equal(clash.ok, false)
  const done = finished()
  const found = S.scanCode(done, 'bx-261204-01-02', NOW)
  assert.equal(found.kind, 'box-label')
  assert.equal(found.found.box.number, 2)
  assert.equal(S.scanCode(done, 'BX-999999-01-01', NOW).kind, 'not-in-catalog')
  assert.equal(S.scanCode(done, '', NOW).kind, 'empty')
})

test('a sample can be removed from the open box, and then scanned again, but a closed box cannot change', () => {
  let track = S.startBox(S.startShipment(catalog(), NOW).track, NOW).track
  track = S.scanCode(track, id(1), NOW).track
  track = S.scanCode(track, id(2), NOW).track
  const box = S.openBox(S.openShipment(track))
  const removed = S.removeFromBox(track, box.id, box.items[0].ref)
  assert.equal(removed.ok, true)
  assert.match(removed.message, /removed from Box 1/)
  assert.equal(S.openBox(S.openShipment(removed.track)).items.length, 1)
  assert.equal(S.scanCode(removed.track, id(1), NOW).kind, 'added', 'it is free again')
  assert.equal(S.removeFromBox(track, box.id, 'nope').ok, false)
  assert.equal(S.removeFromBox(track, 'nope', 'x').ok, false)
  const stopped = S.stopBox(track, NOW).track
  const closed = S.openShipment(stopped).boxes[0]
  assert.equal(S.removeFromBox(stopped, closed.id, closed.items[0].ref).ok, false)
})

test('a boxed sample keeps its own copy, so the manifest reads the same after the catalog row is removed', () => {
  let track = finished()
  const before = JSON.stringify(track.shipments[0].boxes[0].items)
  const first = track.samples[0]
  assert.ok(S.boxOfSample(track, first.id), 'the catalog can tell where a sample is, to stop its removal')
  track = T.removeSample(track, first.id)
  assert.equal(JSON.stringify(track.shipments[0].boxes[0].items), before)
  assert.equal(track.shipments.length, 1, 'catalog changes keep the shipments')
  assert.equal(T.recordGacLabel(track, { source: 'gac-hmc', sampleId: '1', commodity: 'x' }, NOW).shipments.length, 1)
  assert.equal(T.addSample(track, T.buildSample({ type: 'Grinder', date: '2026-12-04', time: '10:00' }, track, lookups, NOW)).shipments.length, 1)
})

test('shipments survive a save and load, and a saved shipment is made safe on load', () => {
  const track = finished()
  const loaded = T.normalizeTrack(JSON.parse(JSON.stringify(track)))
  assert.deepEqual(loaded.shipments, track.shipments)
  assert.deepEqual(loaded.shipSeq, track.shipSeq)
  const odd = T.normalizeTrack({
    samples: [],
    shipments: [
      null,
      { shipmentId: '' },
      { id: 'a', shipmentId: 'SH-1', status: 'open', boxes: [{ boxId: 'B1', number: 'x', status: 'open', items: [null, { sampleId: '' }, { ref: 'r', sampleId: 'S1', at: 'bad', moisturePct: '-1' }, { ref: 'r', sampleId: 'S1' }] }] },
      { id: 'b', shipmentId: 'SH-2', status: 'open', boxes: [] },
      { id: 'a', shipmentId: 'SH-3' },
    ],
    shipSeq: { '261204': 2, bad: 5 },
    manifestContact: { contactName: ' A ', emails: ['x@y.co', 'nope'] },
  })
  assert.deepEqual(odd.shipments.map((item) => [item.shipmentId, item.status]), [['SH-1', 'open'], ['SH-2', 'finished']], 'only one shipment stays open')
  assert.equal(odd.shipments[0].boxes[0].number, 1)
  assert.equal(odd.shipments[0].boxes[0].items.length, 1)
  assert.equal('moisturePct' in odd.shipments[0].boxes[0].items[0], false)
  assert.deepEqual(odd.shipSeq, { '261204': 2 })
  assert.deepEqual(odd.manifestContact, { contactName: 'A', contactPhone: '', emails: ['x@y.co'] })
})

/* ------------------------------------- the details form ------------------------------------- */

test('the form needs a contact name, phone and one or more valid result emails; the tests comment is free text', () => {
  const ok = S.validateDetails({ testsComment: ' Check\r\nRFV ', contactName: ' Pat ', contactPhone: ' 555 ', emails: 'a@x.com, b@y.org;\nc@z.net a@X.com' })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.details, { testsComment: 'Check\nRFV', contactName: 'Pat', contactPhone: '555', emails: ['a@x.com', 'b@y.org', 'c@z.net'] })
  assert.equal(S.validateDetails({ ...details, emails: ['a@x.com', 'b@y.org'] }).ok, true, 'a list works too')
  assert.equal(S.validateDetails({ ...details, testsComment: '' }).ok, true, 'the comment may be empty')
  for (const bad of [{ contactName: '' }, { contactPhone: '  ' }, { emails: '' }, { emails: 'not-an-email' }, { emails: 'a@x.com, oops' }, { testsComment: 'x'.repeat(S.COMMENT_MAX + 1) }, { emails: Array.from({ length: 11 }, (_, i) => `u${i}@x.com`) }]) {
    assert.equal(S.validateDetails({ ...details, ...bad }).ok, false, JSON.stringify(bad).slice(0, 60))
  }
  assert.match(S.validateDetails({ ...details, emails: 'oops' }).message, /Not an email address: oops/)
})

test('the contact name, phone and emails are remembered from the last manifest; the tests comment is not', () => {
  let track = finished()
  assert.deepEqual(S.formDefaults(track), { testsComment: '', contactName: '', contactPhone: '', emails: '' })
  track = S.rememberDetails(track, track.shipments[0].id, details, later(70))
  assert.deepEqual(S.formDefaults(track), { testsComment: '', contactName: 'Pat Lab', contactPhone: '555-0100', emails: 'pat@example.com, results@example.org' })
  assert.equal(JSON.stringify(track.manifestContact).includes('RFV'), false, 'the remembered contact never holds the comment')
  assert.equal(track.shipments[0].manifest.testsComment, 'RFV and starch', 'the shipment shows what its own manifest said')
  const again = T.normalizeTrack(JSON.parse(JSON.stringify(track)))
  assert.deepEqual(S.formDefaults(again), S.formDefaults(track))
  const second = S.rememberDetails(track, 'nope', { contactName: 'Sam', contactPhone: '1', emails: ['s@x.com'], testsComment: 'other' }, later(80))
  assert.equal(second.manifestContact.contactName, 'Sam', 'the newest manifest is the one remembered')
})

/* ------------------------------------- the box label ------------------------------------- */

test('the box label is the company name, date packed, Box N of M and a QR that holds only the box ID', () => {
  const track = finished()
  const shipment = track.shipments[0]
  const model = S.boxLabelModel(shipment, shipment.boxes[1], 'Kraft Family Dairies')
  assert.deepEqual(model, { companyName: 'Kraft Family Dairies', boxId: 'BX-261204-01-02', boxNumber: 2, boxCount: 2, boxText: 'Box 2 of 2', datePacked: '12/4/2026' })
  const label = S.boxLabelHtml(model)
  for (const text of ['Kraft Family Dairies', 'Box 2 of 2', 'Date packed', '12/4/2026', '<svg ']) assert.ok(label.includes(text), text)
  assert.equal((label.match(/<svg /g) || []).length, 1)
  assert.doesNotMatch(label, /<img|barcode/i)
  assert.ok(label.includes('class="sheet sample-label st-label"'), 'the print path treats it as a label')
  const pathData = label.match(/<path d="([^"]+)"/)[1]
  assert.equal(pathData, T.qrSvg(model.boxId).match(/<path d="([^"]+)"/)[1])
  const read = decode('BX-261204-01-02')
  assert.equal(read.data, 'BX-261204-01-02')
  assert.equal(S.boxLabelModel(shipment, shipment.boxes[0], '').companyName, 'Facility')
})

test('the box label prints at the sample label size, or the size set in the label settings', () => {
  const shipment = finished().shipments[0]
  const model = S.boxLabelModel(shipment, shipment.boxes[0], 'Co')
  const page = S.boxLabelPage(model, {})
  assert.equal(page.widthIn, 3.15)
  assert.equal(page.heightIn, 2)
  assert.match(page.html, /@page \{ size: 3\.15in 2in; margin: 0; \}/)
  const sample = T.labelPage(T.labelModel(catalog().samples[0], {}), {})
  assert.deepEqual([page.widthIn, page.heightIn], [sample.widthIn, sample.heightIn])
  const custom = S.boxLabelPage(model, { labelWidthIn: 4, labelHeightIn: 3 })
  assert.deepEqual([custom.widthIn, custom.heightIn], [4, 3])
  assert.match(page.title, /Box 1 of 2/)
})

/* ------------------------------------- the manifest ------------------------------------- */

function pages(html) {
  return [...html.matchAll(/<section class="tm-page[^"]*" data-manifest-box="([^"]+)" data-manifest-page="(\d+)">([\s\S]*?)<\/section>/g)].map((match) => ({ box: match[1], page: Number(match[2]), body: match[3] }))
}

test('the manifest is one set of pages per box, with the header, the rows and the page footer', () => {
  const shipment = finished(8, [5, 3]).shipments[0]
  const html = S.manifestHtml(shipment, shipment.boxes, details, 'Kraft Family Dairies')
  const list = pages(html)
  assert.deepEqual(list.map((page) => [page.box, page.page]), [['BX-261204-01-01', 1], ['BX-261204-01-02', 1]])
  const first = list[0].body
  for (const text of ['Kraft Family Dairies', 'Pat Lab', '555-0100', 'pat@example.com, results@example.org', 'RFV and starch', 'Box 1 of 2', '12/4/2026', 'BX-261204-01-01', 'SH-261204-01']) assert.ok(first.includes(text), text)
  assert.ok(first.includes('Samples on this page: 5'))
  assert.ok(first.includes('Total in Box 1 of 2: 5'))
  assert.ok(list[1].body.includes('Total in Box 2 of 2: 3'))
  assert.ok(list[1].body.includes('Box 2 of 2'))
  const heads = [...first.matchAll(/<th style="width:[^"]+">([^<]+)<\/th>/g)].map((match) => match[1])
  assert.deepEqual(heads, ['Sample ID', 'Type', 'Grower', 'Field', 'Date', 'Time', 'Moist. %', 'Test wt', 'Temp °F', 'QR'])
  const rows = first.match(/<tr>\s*<td><span class="tm-c tm-sid">/g) || []
  assert.equal(rows.length, 5)
  assert.ok(first.includes('ST-261204-001') && first.includes('ST-261204-005') && !first.includes('ST-261204-006'))
  assert.ok(first.includes('Corn Silage') && first.includes('Kraft Farms') && first.includes('North 80') && first.includes('8:00 AM') && first.includes('20'))
  assert.match(html, /\.tm-page\.tm-last\{page-break-after:auto/)
  assert.equal((html.match(/tm-page tm-last/g) || []).length, 1, 'only the last page ends without a page break')
})

test('each manifest row has its sample QR, and the header has the box QR; both read back', () => {
  const shipment = finished(4, [3, 1]).shipments[0]
  const html = S.manifestHtml(shipment, [shipment.boxes[0]], details, 'Co')
  const paths = [...html.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1])
  assert.equal(paths.length, 1 + 3, 'the box QR plus one per sample')
  assert.equal(paths[0], T.qrSvg('BX-261204-01-01').match(/<path d="([^"]+)"/)[1])
  for (const n of [1, 2, 3]) assert.ok(paths.includes(T.qrSvg(id(n)).match(/<path d="([^"]+)"/)[1]), `QR for ${id(n)}`)
  assert.equal(decode(id(2)).data, id(2))
  assert.match(html, /<svg [^>]*width="0\.5in" height="0\.5in"/, 'a sample QR is about half an inch')
  const only = S.manifestHtml(shipment, [shipment.boxes[1]], details, 'Co')
  assert.equal(pages(only).length, 1)
  assert.match(S.manifestTitle(shipment, [shipment.boxes[1]]), /Manifest SH-261204-01 — Box 2 of 2/)
  assert.equal(S.manifestTitle(shipment, shipment.boxes), 'Manifest SH-261204-01')
})

test('a long box runs over several pages: the footer counts the samples on that page and the box total', () => {
  const total = 40
  const shipment = finished(total, [total]).shipments[0]
  const list = pages(S.manifestHtml(shipment, shipment.boxes, details, 'Co'))
  const sizes = list.map((page) => (page.body.match(/<tr>\s*<td><span class="tm-c tm-sid">/g) || []).length)
  assert.equal(sizes.reduce((sum, n) => sum + n, 0), total, 'every sample is on a page once')
  assert.deepEqual(sizes, [S.FIRST_PAGE_ROWS, S.NEXT_PAGE_ROWS, S.NEXT_PAGE_ROWS, total - S.FIRST_PAGE_ROWS - 2 * S.NEXT_PAGE_ROWS])
  list.forEach((page, index) => {
    assert.ok(page.body.includes(`Samples on this page: ${sizes[index]}`))
    assert.ok(page.body.includes(`Total in Box 1 of 1: ${total}`))
    assert.ok(page.body.includes(`Page ${index + 1} of ${list.length}`))
    assert.ok(page.body.includes('Box 1 of 1'), 'every page names its box')
    assert.ok(page.body.includes('<svg '), 'and carries the box QR')
  })
  assert.ok(list[0].body.includes('Pat Lab'))
  assert.ok(list[1].body.includes('continued'))
  assert.deepEqual(S.chunk([]), [[]])
  assert.equal(S.chunk(Array.from({ length: 12 }, (_, i) => i)).length, 2)
})

test('the manifest escapes what the user typed', () => {
  const shipment = finished().shipments[0]
  const html = S.manifestHtml(shipment, shipment.boxes, { ...details, testsComment: '<script>alert(1)</script>', contactName: 'A & B' }, '<b>Co</b>')
  assert.equal(html.includes('<script>alert'), false)
  assert.ok(html.includes('&lt;script&gt;'))
  assert.ok(html.includes('A &amp; B'))
  assert.ok(html.includes('&lt;b&gt;Co&lt;/b&gt;'))
})

/* ------------------------------------- the CSV ------------------------------------- */

test('the shipment CSV is one file: header rows once, and a Box column on every sample row', () => {
  const shipment = finished(6, [4, 2]).shipments[0]
  const csv = S.shipmentCsv(shipment, { ...details, testsComment: 'RFV, "starch"\nand more' }, 'Kraft Family Dairies')
  assert.equal(csv.charCodeAt(0), 0xfeff)
  const lines = csv.slice(1).split('\r\n')
  assert.equal(lines[0], 'Company,Kraft Family Dairies')
  assert.equal(lines[1], 'Shipment,SH-261204-01')
  assert.equal(lines[2], 'Contact,Pat Lab')
  assert.equal(lines[3], 'Phone,555-0100')
  assert.equal(lines[4], 'Result emails,pat@example.com; results@example.org')
  assert.equal(lines[5], 'Tests to be run,"RFV, ""starch""\nand more"', 'a comment with a line break stays in its quoted cell')
  assert.equal(lines[6], 'Boxes,2')
  const body = csv.slice(1)
  const headerAt = body.indexOf('Box,Box ID,Date packed,Sample ID,Type,Grower,Field,Date,Time,Moisture %,BU test wt lb/bu,Temp F')
  assert.ok(headerAt > 0)
  assert.equal(body.split('Box,Box ID,Date packed').length, 2, 'the column header appears once')
  assert.equal(body.split('Result emails,').length, 2, 'header rows appear once')
  const rows = body.slice(headerAt).trimEnd().split('\r\n').slice(1)
  assert.equal(rows.length, 6)
  assert.deepEqual(rows.map((row) => row.split(',')[0]), ['1', '1', '1', '1', '2', '2'], 'every row has its box number')
  assert.equal(rows[0], '1,BX-261204-01-01,2026-12-04,ST-261204-001,Corn Silage,Kraft Farms,North 80,2026-12-04,08:00,20,,60')
  assert.equal(rows[4].split(',')[1], 'BX-261204-01-02')
  assert.ok(body.includes('Boxes,2') && body.includes('Samples,6'))
  assert.equal(S.csvName(shipment), 'Simple_Track_Shipment_SH-261204-01.csv')
})

test('the CSV guards a formula in what was typed', () => {
  const shipment = finished().shipments[0]
  const csv = S.shipmentCsv(shipment, { ...details, contactName: '=HYPERLINK("x")', testsComment: '+1' }, '@Co')
  assert.ok(csv.includes("'=HYPERLINK"))
  assert.ok(csv.includes("Tests to be run,'+1"))
  assert.ok(csv.includes("Company,'@Co"))
})

/* ------------------------------------- the shipped screen ------------------------------------- */

test('the Shipments section is in the Simple Track tab, with the scan input, the warnings and the form', () => {
  const screen = read('src', 'cass', 'simpleTrack.jsx')
  assert.match(screen, /\['shipments', 'Shipments'\]/)
  assert.match(screen, /<ShipmentsPanel cass=\{cass\} \/>/)
  const jsx = read('src', 'cass', 'simpleTrackShipments.jsx')
  for (const text of ['Start shipment', 'Start box', 'Stop box', 'Finish shipment', 'Scan a sample QR code', 'data-track-scan="1"', 'Past shipments', 'Print manifest (all boxes)', 'Print this box manifest', 'Export shipment CSV', 'Print all box labels', 'Print box label', 'Tests to be run (comment)', 'Contact name', 'Contact phone', 'Result emails', 'Scan a box label to open that box']) {
    assert.ok(jsx.includes(text), text)
  }
  assert.match(jsx, /<form className="sh-scan" onSubmit=\{submit\}>/, 'a scanner that presses Enter submits the form')
  assert.match(jsx, /autoFocus/)
  assert.match(jsx, /inputRef\.current\.focus\(\)/, 'the scan input keeps focus after every scan')
  assert.match(jsx, /onOpenBox\(result\.found\.shipment\.id, result\.found\.box\.id\)/, 'a box QR opens that box')
  assert.match(jsx, /Ship\.manifestHtml\(shipment, boxes, details, companyName\)/)
  assert.match(jsx, /companyProfile/, 'the company name comes from company settings')
  assert.match(jsx, /rememberDetails/)
  assert.doesNotMatch(jsx, /fetch\(/)
  assert.match(screen, /it cannot be removed from the catalog/, 'a boxed sample cannot be removed from the catalog')
  const device = read('src', 'cass', 'labelSend.js')
  assert.match(device, /export async function printLabelPage/)
  const built = read('dist', 'assets', 'cass.js')
  for (const text of ['Start shipment', 'Finish shipment', 'Print manifest (all boxes)', 'BX']) assert.ok(built.includes(text), text)
})

test('the box label and the sample label share one print path, so the Mac and Windows paths are the same', () => {
  const device = read('src', 'cass', 'labelSend.js')
  assert.match(device, /printHtmlSilent\(Track\.printPayload\(page, settings\.printerName\)\)/)
  assert.match(device, /kind: 'label'/)
  const shipments = read('src', 'cass', 'simpleTrackShipments.jsx')
  assert.match(shipments, /printLabel\(\{ type: 'box', model/)
  assert.match(read('src', 'cass', 'labelFlow.js'), /Ship\.boxLabelPage\(model, settings, layout\)/)
  assert.match(read('electron', 'main.cjs'), /process\.platform !== 'win32'/)
})
