/**
 * node --test app-work/electron/simpleTrack.test.cjs
 * Simple Track: the sample form's rules, the sample ID, the catalog (search, filters, print, CSV),
 * the label with its QR code, the GAC flows noting their labels, and the shipped bundle.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const jsQR = require('jsqr')

const T = require('../src/cass/simpleTrack.cjs')
const DS = require('../src/cass/dryCornSamples.cjs')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const html = read('dist', 'index.html')
const mainName = html.match(/assets\/(main-[\w-]+\.js)/)[1]
const main = () => read('dist', 'assets', mainName)

const lookups = {
  growerName: (id) => ({ g1: 'Kraft Farms', g2: 'Wiggins Brothers' })[id] || '',
  fieldName: (growerId, fieldId) => ({ f1: 'North 80', f2: 'River Bottom' })[fieldId] || '',
}
const NOW = new Date(2026, 11, 4, 9, 30, 0)

function form(over = {}) {
  return { type: 'High Moisture Corn', typeOther: '', growerId: 'g1', fieldId: 'f1', date: '2026-12-04', time: '09:30', moisturePct: '', testWeightLbsBu: '', temperatureF: '', ...over }
}

function make(track, over, now = NOW) {
  const built = T.buildSample(form(over), track, lookups, now)
  assert.equal(built.ok, true, built.message)
  return { built, track: T.addSample(track, built) }
}

/* ------------------------------------- the form ------------------------------------- */

test('the sample types are the eight in the brief, in order, and Other takes a write-in', () => {
  assert.deepEqual(T.TYPES, ['High Moisture Corn', 'Dry Corn', 'Corn Silage', 'Alfalfa Haylage', 'Sorghum Silage', 'Small Grains Silage', 'Grinder', 'Other'])
  const missing = T.buildSample(form({ type: 'Other', typeOther: '  ' }), T.blankTrack(), lookups, NOW)
  assert.equal(missing.ok, false)
  assert.match(missing.message, /Write in the sample type/)
  const other = T.buildSample(form({ type: 'Other', typeOther: ' Wheat ' }), T.blankTrack(), lookups, NOW)
  assert.equal(other.sample.typeOther, 'Wheat')
  assert.equal(T.typeLine(other.sample), 'Wheat', 'the Commodity line shows the write-in')
  const plain = T.buildSample(form({ type: 'Grinder', typeOther: 'ignored' }), T.blankTrack(), lookups, NOW)
  assert.equal(plain.sample.typeOther, '', 'a write-in is kept only for Other')
  assert.equal(T.typeLine(plain.sample), 'Grinder')
  assert.equal(T.buildSample(form({ type: '' }), T.blankTrack(), lookups, NOW).ok, false)
  assert.equal(T.buildSample(form({ type: 'Wheat' }), T.blankTrack(), lookups, NOW).ok, false)
  assert.equal(T.buildSample(form({ type: 'Other', typeOther: 'x'.repeat(T.OTHER_MAX + 1) }), T.blankTrack(), lookups, NOW).ok, false)
})

test('moisture, BU test weight and temperature are optional and checked when given', () => {
  const none = T.buildSample(form(), T.blankTrack(), lookups, NOW)
  assert.equal(none.ok, true)
  for (const key of ['moisturePct', 'testWeightLbsBu', 'temperatureF']) assert.equal(key in none.sample, false, `${key} stays off when blank`)
  const full = T.buildSample(form({ moisturePct: '24.7', testWeightLbsBu: '56.4', temperatureF: '61' }), T.blankTrack(), lookups, NOW)
  assert.equal(full.sample.moisturePct, 24.7)
  assert.equal(full.sample.testWeightLbsBu, 56.4)
  assert.equal(full.sample.temperatureF, 61)
  for (const bad of [{ moisturePct: '0' }, { moisturePct: '101' }, { moisturePct: 'abc' }, { testWeightLbsBu: '-3' }, { testWeightLbsBu: '400' }, { temperatureF: '900' }]) {
    assert.equal(T.buildSample(form(bad), T.blankTrack(), lookups, NOW).ok, false, JSON.stringify(bad))
  }
})

test('the date and time are required and become one moment; grower and field are saved by name', () => {
  assert.equal(T.buildSample(form({ date: '' }), T.blankTrack(), lookups, NOW).ok, false)
  assert.equal(T.buildSample(form({ time: 'noon' }), T.blankTrack(), lookups, NOW).ok, false)
  const { sample } = T.buildSample(form({ date: '2026-12-03', time: '14:05' }), T.blankTrack(), lookups, NOW)
  assert.deepEqual(T.inputsFor(sample.at), { date: '2026-12-03', time: '14:05' })
  assert.equal(sample.growerName, 'Kraft Farms')
  assert.equal(sample.fieldName, 'North 80')
  const bare = T.buildSample(form({ growerId: '', fieldId: '' }), T.blankTrack(), lookups, NOW).sample
  assert.equal(bare.growerName, '')
  assert.equal(bare.fieldName, '')
  assert.equal(T.inputsFor(NOW.toISOString()).time, '09:30', 'the form default is the current time')
})

test('each sample gets its own unique Sample ID, and a removed sample number is never handed out again', () => {
  let track = T.blankTrack()
  const ids = []
  for (let i = 0; i < 12; i += 1) {
    const made = make(track, {})
    track = made.track
    ids.push(made.built.sample.sampleId)
  }
  assert.equal(new Set(ids).size, 12)
  assert.equal(ids[0], 'ST-261204-001')
  assert.equal(ids[11], 'ST-261204-012')
  assert.match(ids[0], /^ST-\d{6}-\d{3}$/)
  const last = track.samples[track.samples.length - 1]
  track = T.removeSample(track, last.id)
  assert.equal(T.nextSampleId(track, NOW).sampleId, 'ST-261204-013', 'the number of a removed sample is not reused')
  assert.equal(T.nextSampleId(track, new Date(2026, 11, 5, 8, 0)).sampleId, 'ST-261205-001', 'a new day starts again')
  const clash = { samples: [{ id: 'x', sampleId: 'ST-261204-001', type: 'Grinder', at: NOW.toISOString() }], seq: {} }
  assert.equal(T.nextSampleId(clash, NOW).sampleId, 'ST-261204-002', 'an ID already in the catalog is skipped')
  assert.doesNotMatch(ids[0], /^\d+$/, 'it cannot be mistaken for a scale ticket number')
})

/* ------------------------------------- the label ------------------------------------- */

function decodeQr(value) {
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

test('the QR code holds only the sample ID and reads back', () => {
  for (const id of ['ST-261204-001', 'ST-261204-999', '10234', 'T 55-a']) {
    const read = decodeQr(id)
    assert.ok(read, `${id} decodes`)
    assert.equal(read.data, id)
  }
  const model = T.labelModel(make(T.blankTrack(), { moisturePct: '24.7' }).built.sample, { facilityName: 'Sample Elevator' })
  const label = T.labelHtml(model)
  assert.equal((label.match(/<svg /g) || []).length, 1, 'one QR code')
  assert.doesNotMatch(label, /<img|barcode|code128|code39/i, 'the 1D bar code is gone')
  const path = label.match(/<path d="([^"]+)"/)[1]
  const svgFor = T.qrSvg(model.sampleId).match(/<path d="([^"]+)"/)[1]
  assert.equal(path, svgFor)
  assert.equal(path.includes('Sample Elevator'), false, 'nothing but the ID goes into the code')
  assert.deepEqual(T.qrMatrix('ST-261204-001'), T.qrMatrix('ST-261204-001'))
  assert.notDeepEqual(T.qrMatrix('ST-261204-001'), T.qrMatrix('ST-261204-002'))
})

test('the label is the company name, the lines, and the QR in the lower right', () => {
  const sample = make(T.blankTrack(), { type: 'Other', typeOther: 'Wheat', moisturePct: '24.74', testWeightLbsBu: '56.4', temperatureF: '61' }).built.sample
  const model = T.labelModel(sample, { facilityName: 'Sample Elevator' })
  assert.deepEqual(model, {
    facilityName: 'Sample Elevator',
    sampleId: 'ST-261204-001',
    sampleDate: '12/4/2026',
    sampleTime: '9:30 AM',
    growerName: 'Kraft Farms',
    commodity: 'Wheat',
    moisture: 24.7,
    testWeight: 56.4,
    temperature: 61,
  })
  const label = T.labelHtml(model)
  const names = [...label.matchAll(/<span class="st-k">([^<]+)<\/span>/g)].map((match) => match[1])
  assert.deepEqual(names, ['Sample ID', 'Grower', 'Commodity', 'Moisture', 'BU test wt', 'Temp'], 'no Date or Time rows')
  assert.ok(label.indexOf('st-head') < label.indexOf('Sample ID'), 'the company name is on top')
  assert.ok(label.indexOf('Temp') < label.indexOf('<svg'), 'the QR follows the lines')
  assert.match(label, /<div class="st-low"><div class="st-fields">[\s\S]*<\/div><div class="st-qr" data-field="qr"><svg /, 'the QR sits beside the last lines')
  assert.match(label, /\.st-label \.st-qr\{[^}]*align-self:flex-end/, 'and at the lower right')
  assert.doesNotMatch(label, />Date<|>Time<|12\/4\/2026|9:30 AM/, 'date and time stay in the catalog and the manifest')
  for (const text of ['Sample Elevator', 'ST-261204-001', 'Kraft Farms', '24.7%', '56.4 lb/bu', '61 °F', 'Wheat']) assert.ok(label.includes(text), text)
  const blank = T.labelHtml(T.labelModel(make(T.blankTrack(), { growerId: '', fieldId: '' }).built.sample, {}))
  const blankNames = [...blank.matchAll(/<span class="st-k">([^<]+)<\/span>/g)].map((match) => match[1])
  assert.deepEqual(blankNames, ['Sample ID', 'Commodity'], 'a row with no value is left off')
  assert.doesNotMatch(blank, /—/)
  assert.ok(blank.includes('<svg '), 'the QR is still there')
  const some = T.labelHtml(T.labelModel(make(T.blankTrack(), { testWeightLbsBu: '50.4' }).built.sample, {}))
  assert.deepEqual([...some.matchAll(/<span class="st-k">([^<]+)<\/span>/g)].map((match) => match[1]), ['Sample ID', 'Grower', 'Commodity', 'BU test wt'])
  const zero = T.labelHtml({ sampleId: 'A1', commodity: 'Grinder', temperature: 0 })
  assert.ok(zero.includes('0 °F'), 'a temperature of zero is a value')
  const escaped = T.labelHtml({ ...model, growerName: '<b>x</b>' })
  assert.ok(escaped.includes('&lt;b&gt;x&lt;/b&gt;'))
})

test('the label still prints the same size, and a label size set in the HMC label settings is kept', () => {
  const model = T.labelModel(make(T.blankTrack(), {}).built.sample, {})
  const page = T.labelPage(model, {})
  assert.equal(page.widthIn, 3.15)
  assert.equal(page.heightIn, 2)
  assert.match(page.html, /@page \{ size: 3\.15in 2in; margin: 0; \}/)
  assert.match(page.html, /html, body \{ width: 3\.15in; height: 2in;/)
  const custom = T.labelPage(model, { labelWidthIn: 4, labelHeightIn: 6 })
  assert.deepEqual([custom.widthIn, custom.heightIn], [4, 6])
  assert.match(custom.html, /@page \{ size: 4in 6in; margin: 0; \}/)
  assert.match(T.labelHtml(model), /padding:0\.06in var\(--st-safe-r,0\.2in\) var\(--st-safe-b,0\.3in\) 0\.18in/, 'the label keeps a safe margin at the right and bottom edge')
    assert.match(page.html, /--st-safe-r: 0\.2in; --st-safe-b: 0\.3in;/)
  assert.match(T.labelPage(model, { labelBottomMarginIn: 0.4 }).html, /--st-safe-b: 0\.4in;/)
  assert.match(T.labelPage(model, { labelSafeMarginIn: 0.3 }).html, /--st-safe-r: 0\.3in;/)
  assert.match(main(), /labelWidthIn:3\.15,labelHeightIn:2/, 'the default settings did not move')
  assert.deepEqual(DS.labelSize({}), T.labelSize({}))
  assert.equal(DS.labelPage, T.labelPage)
  assert.equal(DS.labelHtml, T.labelHtml)
})

test('the label carries its own style so the print preview and the label printer draw it the same', () => {
  const label = T.labelHtml(T.labelModel(make(T.blankTrack(), {}).built.sample, {}))
  assert.match(label, /<style>[\s\S]*\.sample-label\.st-label\{/)
  assert.match(label, /class="sheet sample-label st-label"/, 'the print preview still treats it as a label')
})

/* ------------------------------------- the catalog ------------------------------------- */

function sampleCatalog() {
  let track = T.blankTrack()
  const add = (over, now) => {
    track = make(track, over, now).track
  }
  add({ type: 'High Moisture Corn', growerId: 'g1', fieldId: 'f1', date: '2026-12-01', time: '08:00', moisturePct: '24.7' }, new Date(2026, 11, 1, 8, 0))
  add({ type: 'Corn Silage', growerId: 'g2', fieldId: 'f2', date: '2026-12-02', time: '13:15', moisturePct: '65.2' }, new Date(2026, 11, 2, 13, 15))
  add({ type: 'Other', typeOther: 'Wheat', growerId: 'g1', fieldId: '', date: '2026-12-03', time: '17:45', temperatureF: '70' }, new Date(2026, 11, 3, 17, 45))
  add({ type: 'Grinder', growerId: '', fieldId: '', date: '2026-12-04', time: '09:30', testWeightLbsBu: '48' }, new Date(2026, 11, 4, 9, 30))
  return track
}

test('the catalog searches any text and lists the newest first', () => {
  const { samples } = sampleCatalog()
  assert.deepEqual(T.filterSamples(samples, {}).map((row) => row.sampleId), ['ST-261204-001', 'ST-261203-001', 'ST-261202-001', 'ST-261201-001'])
  const ids = (filters) => T.filterSamples(samples, filters).map((row) => row.sampleId)
  assert.deepEqual(ids({ text: 'wiggins' }), ['ST-261202-001'], 'grower')
  assert.deepEqual(ids({ text: 'river bottom' }), ['ST-261202-001'], 'field, and more than one word')
  assert.deepEqual(ids({ text: 'wheat' }), ['ST-261203-001'], 'a written-in type')
  assert.deepEqual(ids({ text: 'grinder' }), ['ST-261204-001'], 'type')
  assert.deepEqual(ids({ text: '261202' }), ['ST-261202-001'], 'Sample ID')
  assert.deepEqual(ids({ text: '65.2' }), ['ST-261202-001'], 'a reading')
  assert.deepEqual(ids({ text: '2026-12-01' }), ['ST-261201-001'], 'a date')
  assert.deepEqual(ids({ text: 'simple track' }).length, 4, 'the source')
  assert.deepEqual(ids({ text: 'kraft north' }), ['ST-261201-001'], 'every word must match')
  assert.deepEqual(ids({ text: 'nothing like this' }), [])
})

test('the catalog filters by date and time range, type, grower and field, alone and together', () => {
  const { samples } = sampleCatalog()
  const ids = (filters) => T.filterSamples(samples, filters).map((row) => row.sampleId)
  assert.deepEqual(ids({ from: '2026-12-02T13:15' }), ['ST-261204-001', 'ST-261203-001', 'ST-261202-001'], 'a start is included')
  assert.deepEqual(ids({ from: '2026-12-02T13:16' }), ['ST-261204-001', 'ST-261203-001'])
  assert.deepEqual(ids({ to: '2026-12-02T13:15' }), ['ST-261202-001', 'ST-261201-001'], 'an end is included')
  assert.deepEqual(ids({ to: '2026-12-02T13:14' }), ['ST-261201-001'])
  assert.deepEqual(ids({ from: '2026-12-02T00:00', to: '2026-12-03T23:59' }), ['ST-261203-001', 'ST-261202-001'])
  assert.deepEqual(ids({ from: '2026-12-03', to: '2026-12-03' }), ['ST-261203-001'], 'a date alone covers the whole day')
  assert.deepEqual(ids({ type: 'Corn Silage' }), ['ST-261202-001'])
  assert.deepEqual(ids({ type: 'Other' }), ['ST-261203-001'])
  assert.deepEqual(ids({ grower: 'Kraft Farms' }), ['ST-261203-001', 'ST-261201-001'])
  assert.deepEqual(ids({ grower: 'kraft farms' }), ['ST-261203-001', 'ST-261201-001'], 'case does not matter')
  assert.deepEqual(ids({ field: 'North 80' }), ['ST-261201-001'])
  assert.deepEqual(ids({ grower: 'Kraft Farms', type: 'Other', from: '2026-12-03' }), ['ST-261203-001'], 'filters add up')
  assert.deepEqual(ids({ grower: 'Kraft Farms', text: 'silage' }), [])
  assert.deepEqual(ids({ from: 'garbage' }).length, 4, 'a bad date is ignored, not fatal')
  assert.deepEqual(T.distinct(samples, 'growerName'), ['Kraft Farms', 'Wiggins Brothers'])
  assert.deepEqual(T.distinct(samples, 'fieldName'), ['North 80', 'River Bottom'])
  assert.equal(T.filterSummary({}), 'all samples')
  assert.match(T.filterSummary({ text: 'a', type: 'Grinder', grower: 'Kraft Farms' }), /search "a", type Grinder, grower Kraft Farms/)
})

test('the catalog prints, full or filtered, and the print page escapes what it shows', () => {
  const { samples } = sampleCatalog()
  const full = T.catalogHtml(T.filterSamples(samples, {}), { company: 'Sample Elevator', summary: 'all samples', generatedAt: NOW })
  assert.match(full, /4 samples \(all samples\)/)
  for (const text of ['ST-261201-001', 'ST-261204-001', 'Wheat', 'Kraft Farms', 'River Bottom', 'Sample Elevator', 'Date and time']) assert.ok(full.includes(text), text)
  const part = T.catalogHtml(T.filterSamples(samples, { grower: 'Wiggins Brothers' }), { summary: T.filterSummary({ grower: 'Wiggins Brothers' }) })
  assert.match(part, /1 sample \(grower Wiggins Brothers\)/)
  assert.equal(part.includes('ST-261201-001'), false)
  assert.doesNotMatch(full, /sample-label/, 'the viewer must not take the catalog for a label')
  const evil = T.catalogHtml([{ ...samples[0], growerName: '<script>x</script>' }], {})
  assert.equal(evil.includes('<script>x'), false)
  assert.match(T.catalogHtml([], {}), /No samples\./)
})

test('the CSV has a header, one row per sample, quotes where needed, and guards a formula', () => {
  const { samples } = sampleCatalog()
  const csv = T.toCsv(T.filterSamples(samples, {}))
  assert.equal(csv.charCodeAt(0), 0xfeff, 'a byte-order mark so Excel reads it as UTF-8')
  const lines = csv.slice(1).trimEnd().split('\r\n')
  assert.equal(lines[0], 'Sample ID,Date,Time,Type,Grower,Field,Moisture %,BU test wt lb/bu,Temp F,Source,Labels printed')
  assert.equal(lines.length, 5)
  assert.equal(lines[1], 'ST-261204-001,2026-12-04,09:30,Grinder,,,,48,,Simple Track,0')
  assert.equal(lines[4], 'ST-261201-001,2026-12-01,08:00,High Moisture Corn,Kraft Farms,North 80,24.7,,,Simple Track,0')
  const tricky = T.toCsv([{ ...samples[0], growerName: 'Smith, "Bud" & Sons', fieldName: '=HYPERLINK("x")' }])
  assert.ok(tricky.includes('"Smith, ""Bud"" & Sons"'))
  assert.ok(tricky.includes('\'=HYPERLINK'), 'a cell that starts with = is guarded')
  assert.equal(T.toCsv([]).slice(1).trimEnd().split('\r\n').length, 1, 'an empty catalog is the header alone')
})

test('a saved catalog is made safe on load, and an old install with no catalog starts empty', () => {
  const empty = { samples: [], seq: {}, shipments: [], shipSeq: {}, manifestContact: { contactName: '', contactPhone: '', emails: [] } }
  assert.deepEqual(T.normalizeTrack(undefined), empty)
  assert.deepEqual(T.normalizeTrack('nope'), empty)
  assert.deepEqual(T.normalizeTrack({ samples: [], seq: {} }), empty, 'a catalog saved before shipments gets an empty shipment list')
  const odd = T.normalizeTrack({ samples: [null, 5, { sampleId: '' }, { sampleId: 'A1', type: 'Mystery', at: 'bad', moisturePct: '-4', printCount: 'x' }, { id: 'dup', sampleId: 'A2' }, { id: 'dup', sampleId: 'A3' }], seq: { '261204': 3, bad: 9, '261205': -1 } })
  assert.deepEqual(odd.samples.map((row) => row.sampleId), ['A1', 'A2'])
  assert.equal(odd.samples[0].type, 'Other')
  assert.equal(odd.samples[0].at, '')
  assert.equal('moisturePct' in odd.samples[0], false)
  assert.equal(odd.samples[0].printCount, 0)
  assert.deepEqual(odd.seq, { '261204': 3 })
  const again = T.normalizeTrack(JSON.parse(JSON.stringify(sampleCatalog())))
  assert.equal(again.samples.length, 4)
})

test('reprinting a label counts it in the catalog', () => {
  const { built, track } = make(T.blankTrack(), {})
  const printed = T.notePrinted(track, built.sample.id, new Date(2026, 11, 4, 10, 0))
  assert.equal(printed.samples[0].printCount, 1)
  assert.ok(printed.samples[0].printedAt)
  assert.equal(T.notePrinted(track, 'missing').samples[0].printCount, 0)
})

/* ---------------------------- labels printed from the GAC flows ---------------------------- */

test('a label printed from the HMC GAC flow is noted in the catalog, once per Sample ID', () => {
  const entry = { source: 'gac-hmc', sampleId: '33066', growerId: 'g1', growerName: 'Kraft Farms', commodity: 'High Moisture Corn', date: '12/4/2026', time: '2:05 PM', moisture: 24.7, testWeight: 56.4, temperature: 61 }
  let track = T.recordGacLabel(T.blankTrack(), entry, NOW)
  assert.equal(track.samples.length, 1)
  const row = track.samples[0]
  assert.equal(row.source, 'gac-hmc')
  assert.equal(row.sampleId, '33066')
  assert.equal(row.type, 'High Moisture Corn')
  assert.equal(row.growerName, 'Kraft Farms')
  assert.equal(row.moisturePct, 24.7)
  assert.equal(row.testWeightLbsBu, 56.4)
  assert.equal(row.temperatureF, 61)
  assert.deepEqual(T.inputsFor(row.at), { date: '2026-12-04', time: '14:05' })
  assert.equal(row.printCount, 1)
  track = T.recordGacLabel(track, { ...entry, moisture: 23.9 }, new Date(2026, 11, 4, 15, 0))
  assert.equal(track.samples.length, 1, 'the same Sample ID is one row')
  assert.equal(track.samples[0].printCount, 2)
  assert.equal(track.samples[0].moisturePct, 23.9, 'it shows what the latest label said')
  track = T.recordGacLabel(track, { ...entry, source: 'gac-dry-corn', commodity: 'Dry Corn' }, NOW)
  assert.equal(track.samples.length, 2, 'the same number from the other flow is its own row')
  assert.deepEqual(T.filterSamples(track.samples, { text: 'gac label (dry corn)' }).map((item) => item.type), ['Dry Corn'])
  assert.deepEqual(T.filterSamples(track.samples, { type: 'Dry Corn' }).map((item) => item.source), ['gac-dry-corn'])
})

test('a commodity the catalog has no type for is kept as Other with its own name, and bad entries are ignored', () => {
  for (const [commodity, line] of [['Alfalfa Hay', 'Alfalfa Hay'], ['Wheat', 'Wheat'], ['corn silage', 'Corn Silage'], ['Other', 'Other']]) {
    const track = T.recordGacLabel(T.blankTrack(), { source: 'gac-hmc', sampleId: 'A', commodity }, NOW)
    assert.equal(T.typeLine(track.samples[0]), line, commodity)
  }
  assert.equal(T.recordGacLabel(T.blankTrack(), { source: 'gac-hmc', sampleId: '  ' }, NOW).samples.length, 0)
  assert.equal(T.recordGacLabel(T.blankTrack(), { source: 'track', sampleId: 'A' }, NOW).samples.length, 0, 'only the GAC flows record this way')
  assert.equal(T.recordGacLabel(T.blankTrack(), { source: 'nope', sampleId: 'A' }, NOW).samples.length, 0)
  assert.equal(T.recordGacLabel(T.blankTrack(), null, NOW).samples.length, 0)
  const dash = T.recordGacLabel(T.blankTrack(), { source: 'gac-dry-corn', sampleId: 'D9', date: '—', time: '—', moisture: '—', testWeight: '—', temperature: '—' }, NOW).samples[0]
  assert.equal(dash.at, NOW.toISOString(), 'a label with no date is dated when it printed')
  assert.equal('moisturePct' in dash, false)
})

test('both existing GAC label paths note the label, and only once it went to the printer', () => {
  const dry = read('src', 'cass', 'dryCornSamples.jsx')
  assert.match(dry, /recordGacLabel\(\{\s+source: 'gac-dry-corn'/)
  assert.match(dry, /onPrinted: note/)
  assert.match(read('src', 'cass', 'labelFlowCore.cjs'), /if \(result && result\.ok !== false\) \{[\s\S]*req\.onPrinted\(result\)/, 'the label is noted only after the send worked')
  const bundle = main()
  assert.ok(bundle.includes('__tk={source:`gac-hmc`,sampleId:n,growerId:z,growerName:St(e,z),commodity:k||d.defaultCommodity,date:c,time:l,moisture:r,testWeight:i,temperature:a}'))
  assert.ok(bundle.includes('onPrinted:()=>window.HmcCass?.recordGacLabel?.(__tk)'))
  const entry = DS.labelModel({ ticketNumber: 'D7', moisturePct: 18, growerName: 'Test Farm' }, {})
  assert.equal(entry.sampleId, 'D7')
})

/* ------------------------------- the tab in the shipped app ------------------------------- */

test('the Simple Track tab is right after CASS, open to the roles CASS is open to, and routed', () => {
  const bundle = main()
  const bar = bundle.match(/var Nr=\[(.*?)\];function __hmcPayLine/)[1]
  const labels = [...bar.matchAll(/label:`([^`]+)`/g)].map((match) => match[1])
  assert.equal(labels[labels.indexOf('CASS') + 1], 'Simple Track')
  assert.equal(labels[labels.indexOf('Simple Track') + 1], 'Dairy Analytics')
  assert.ok(bundle.includes('{id:`track`,label:`Simple Track`}'))
  assert.ok(!bundle.includes('{id:`track`,label:`Simple Track`,adminOnly'), 'it is not admin only')
  assert.ok(bundle.includes('Te=[`dashboard`,`harvest`,`cass`,`track`,`audit`'))
  assert.ok(bundle.includes('e===`track`&&__cass&&__cass.SimpleTrack?(0,X.jsx)(__cass.SimpleTrack,{}):null'))
})

test('the patch script is the pattern the other patch scripts use and leaves a patched bundle as it is', () => {
  const script = read('scripts', 'patch-main-simple-track.mjs')
  assert.match(script, /expected exactly one match/)
  assert.match(script, /already patched/)
  const before = main()
  const run = require('node:child_process').spawnSync(process.execPath, [path.join(root, 'scripts', 'patch-main-simple-track.mjs')], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal((run.stdout.match(/already patched/g) || []).length, 6)
  assert.equal(main(), before)
})

test('the screen has the form, the catalog, and the print and CSV buttons', () => {
  const jsx = read('src', 'cass', 'simpleTrack.jsx')
  for (const text of ['Sample type', 'Type (write in)', 'label="Grower"', 'label="Field"', 'label="Date"', 'label="Time"', 'Moisture (%), optional', 'BU test wt (lb/bu), optional', 'Temperature (°F), optional', 'Save and print label', 'data-track-search', 'datetime-local', 'Print this view', 'Print all samples', 'Export CSV (this view)', 'Export CSV (all samples)']) {
    assert.ok(jsx.includes(text), text)
  }
  const device = read('src', 'cass', 'trackDevice.js')
  assert.match(device, /exportToFolder/)
  assert.match(read('src', 'cass', 'labelSend.js'), /printHtmlSilent/)
  assert.match(device, /printLabel\(\{ type: 'track'/)
  assert.doesNotMatch(jsx + device, /fetch\(/)
  const built = read('dist', 'assets', 'cass.js')
  for (const text of ['Simple Track', 'Save and print label', 'Export CSV (this view)', 'SimpleTrack:']) assert.ok(built.includes(text), text)
  const store = read('src', 'cass', 'store.js')
  assert.match(store, /track: Track\.blankTrack\(\)/)
  assert.match(store, /next\.track = Track\.normalizeTrack\(saved\.track\)/)
})

test('the QR library is a dependency and is inside the shipped bundle, so it works offline in the packaged app', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.match(pkg.dependencies['qrcode-generator'], /^\d+\.\d+\.\d+$/, 'a pinned version')
  assert.ok(fs.existsSync(path.join(root, 'node_modules', 'qrcode-generator', 'package.json')), 'installed')
  const built = read('dist', 'assets', 'cass.js')
  assert.ok(built.includes('getModuleCount'), 'the encoder is in the bundle')
  assert.doesNotMatch(built, /require\(["']qrcode/, 'the packaged app does not need it at run time')
  assert.doesNotMatch(built, /https?:\/\/[^"'\s]*qr/i, 'no web service draws the code')
  assert.doesNotMatch(read('src', 'cass', 'simpleTrack.cjs').replace('http://www.w3.org/2000/svg', ''), /fetch\(|https?:\/\//)
})

test('the Mac release and the Windows zip both pack the app with its dist and node_modules', async () => {
  const { windowsPackPlan } = await import('../scripts/pack-desktop.mjs')
  const plan = windowsPackPlan({ appDir: root, outDir: path.join(root, '..', 'release-windows'), version: '0.0.0' })
  const ignores = plan.args.filter((arg) => arg.startsWith('--ignore='))
  assert.deepEqual(ignores, ['--ignore=^/vendor($|/)', '--ignore=^/release'])
  const mac = fs.readFileSync(path.join(root, '..', 'scripts', 'release-mac.sh'), 'utf8')
  assert.ok(mac.includes('"--ignore=^/vendor($|/)" "--ignore=^/release"'))
  assert.match(mac, /npm install --no-audit --no-fund/)
  const bundleIgnored = [...ignores, '--ignore=^/vendor($|/)'].some((arg) => new RegExp(arg.slice('--ignore='.length)).test('/dist/assets/cass.js'))
  assert.equal(bundleIgnored, false, 'dist/assets/cass.js is packed')
  assert.equal(new RegExp('^/release').test('/node_modules/qrcode-generator/dist/qrcode.js'), false)
})

test('the release checklist lists the Simple Track hardware checks and the Windows zip step', () => {
  const list = fs.readFileSync(path.join(root, '..', 'RELEASE_CHECKLIST.md'), 'utf8')
  assert.match(list, /Star printer/)
  assert.match(list, /real Windows label printer/)
  assert.match(list, /real scanner/)
  assert.match(list, /Print manifest/)
  assert.match(list, /npm run desktop:pack/)
  assert.match(list, /gh release upload vX\.Y\.Z/)
})

test('on Windows the label goes straight to the system printer path; the CUPS lp path stays for the Mac', () => {
  const source = read('electron', 'main.cjs')
  assert.match(source, /if \(hasSize && process\.platform !== 'win32'\) \{/)
  const win = source.indexOf("process.platform !== 'win32'")
  const lp = source.indexOf("await execFilePromise('lp', [", win)
  const chromium = source.indexOf('win.webContents.print(', win)
  assert.ok(win > 0 && lp > win && chromium > lp, 'lp is inside the guard; the Chromium print is after it')
  const options = require('./labelPrint.cjs').silentPrintOptions({ deviceName: 'Label', silent: true, widthIn: 3.15, heightIn: 2 })
  assert.deepEqual(options.pageSize, { width: 80010, height: 50800 }, 'print() takes microns')
  assert.deepEqual(options.pageRanges, [{ from: 0, to: 0 }], 'one page is sent')
  assert.equal(options.silent, true)
  assert.equal(options.deviceName, 'Label')
})
