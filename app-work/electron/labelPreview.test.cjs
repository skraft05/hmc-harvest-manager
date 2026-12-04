const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const Layout = require('../src/cass/labelLayout.cjs')
const Track = require('../src/cass/simpleTrack.cjs')
const Ship = require('../src/cass/simpleTrackShipments.cjs')
const FlowCore = require('../src/cass/labelFlowCore.cjs')
const LabelPrint = require('./labelPrint.cjs')
const { createLabelLedger } = require('../src/cass/labelOnce.cjs')

function mainBundle() {
  const html = read('dist', 'index.html')
  return read('dist', 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1])
}

const model = { facilityName: 'Kraft Farms', sampleId: '33066', growerName: 'John Smith', commodity: 'High Moisture Corn', moisture: 18.4, testWeight: 56.2, temperature: 72, sampleDate: '12/4/2026', sampleTime: '9:30 AM' }
const fieldKeys = (html) => [...html.matchAll(/data-field="(\w+)"/g)].map((match) => match[1])

/* ------------------------------------- the arrangement ------------------------------------- */

test('every label type starts with the label as it was: the same fields in the same order, date and time off', () => {
  assert.deepEqual(Object.keys(Layout.LABEL_TYPES), ['hmc', 'dryCorn', 'track', 'box'])
  for (const type of ['hmc', 'dryCorn', 'track']) {
    assert.deepEqual(Layout.defaultLayout(type), { order: ['company', 'sampleId', 'grower', 'commodity', 'moisture', 'testWeight', 'temp', 'date', 'time'], hidden: ['date', 'time'] })
  }
  assert.deepEqual(Layout.defaultLayout('box'), { order: ['company', 'boxNumber', 'datePacked'], hidden: [] })
  assert.deepEqual(fieldKeys(Track.labelHtml(model)), ['company', 'sampleId', 'grower', 'commodity', 'moisture', 'testWeight', 'temp', 'qr'])
  assert.equal(Track.labelHtml(model), Track.labelHtml(model, Layout.defaultLayout('hmc')), 'no saved arrangement is the default arrangement')
})

test('a saved arrangement is made safe, and moving, dragging and hiding work', () => {
  assert.deepEqual(Layout.normalizeLayout('hmc', { order: ['temp', 'bogus', 'temp', 'company'], hidden: ['bogus', 'grower'] }), { order: ['temp', 'company', 'sampleId', 'grower', 'commodity', 'moisture', 'testWeight', 'date', 'time'], hidden: ['grower', 'date', 'time'] }, 'date and time are new fields, so they start hidden for a layout saved without them')
  assert.deepEqual(Layout.normalizeLayout('hmc', null), Layout.defaultLayout('hmc'))
  assert.deepEqual(Layout.normalizeLayout('hmc', { order: ['sampleId'] }).hidden, ['date', 'time'], 'a layout with no hidden list keeps the defaults')
  const base = Layout.defaultLayout('hmc')
  assert.deepEqual(Layout.moveField('hmc', base, 'grower', -1).order.slice(0, 3), ['company', 'grower', 'sampleId'])
  assert.deepEqual(Layout.moveField('hmc', base, 'company', -1), base, 'the first field cannot move up')
  assert.deepEqual(Layout.moveField('hmc', base, 'time', 1), base, 'the last cannot move down')
  assert.deepEqual(Layout.moveFieldTo('hmc', base, 'temp', 'sampleId').order.slice(0, 3), ['company', 'temp', 'sampleId'])
  assert.deepEqual(Layout.setFieldShown('hmc', base, 'moisture', false).hidden.sort(), ['date', 'moisture', 'time'])
  assert.deepEqual(Layout.setFieldShown('hmc', base, 'date', true).hidden, ['time'])
  assert.deepEqual(Layout.visibleKeys('hmc', Layout.setFieldShown('hmc', base, 'grower', false)), ['company', 'sampleId', 'commodity', 'moisture', 'testWeight', 'temp'])
})

test('settings saved before the arranger existed still work: no layouts and no print modes means the old label and confirm mode', () => {
  const old = { printerName: 'Star', labelWidthIn: 3.15, labelHeightIn: 2 }
  for (const type of ['hmc', 'dryCorn', 'track', 'box']) {
    assert.deepEqual(Layout.layoutFor(old, type), Layout.defaultLayout(type))
    assert.equal(Layout.printModeFor(old, type), 'confirm', 'confirm is the default')
  }
  assert.equal(Layout.printModeFor({ printModes: { track: 'automatic' } }, 'track'), 'automatic')
  assert.equal(Layout.printModeFor({ printModes: { track: 'automatic' } }, 'hmc'), 'confirm')
  assert.equal(Layout.printModeFor({ printModes: { hmc: 'nonsense' } }, 'hmc'), 'confirm')
  const arranged = Layout.layoutsPatch({ labelLayouts: { box: { order: ['datePacked', 'company', 'boxNumber'], hidden: [] } } }, 'hmc', Layout.moveField('hmc', Layout.defaultLayout('hmc'), 'grower', -1))
  assert.deepEqual(Object.keys(arranged.labelLayouts).sort(), ['box', 'hmc'], 'saving one type keeps the others')
  assert.deepEqual(Layout.layoutsPatch(arranged, 'hmc', Layout.defaultLayout('hmc')).labelLayouts, { box: arranged.labelLayouts.box }, 'the default arrangement is not stored')
  assert.deepEqual(Layout.printModesPatch({ printModes: { hmc: 'automatic' } }, 'track', 'automatic').printModes, { hmc: 'automatic', track: 'automatic' })
})

test('the label draws the fields in the saved order and leaves hidden ones off', () => {
  const layout = Layout.moveField('hmc', Layout.defaultLayout('hmc'), 'grower', -1)
  assert.deepEqual(fieldKeys(Track.labelHtml(model, layout)), ['company', 'grower', 'sampleId', 'commodity', 'moisture', 'testWeight', 'temp', 'qr'])
  const hidden = Layout.setFieldShown('hmc', Layout.defaultLayout('hmc'), 'grower', false)
  assert.doesNotMatch(Track.labelHtml(model, hidden), /John Smith|data-field="grower"/)
  const more = Layout.setFieldShown('hmc', Layout.setFieldShown('hmc', Layout.defaultLayout('hmc'), 'date', true), 'time', true)
  const html = Track.labelHtml(model, more)
  assert.match(html, /<span class="st-k">Date<\/span><span class="st-v">12\/4\/2026<\/span>/)
  assert.match(html, /<span class="st-k">Time<\/span><span class="st-v">9:30 AM<\/span>/)
  const company = Layout.moveField('hmc', Layout.defaultLayout('hmc'), 'company', 1)
  assert.equal(fieldKeys(Track.labelHtml(model, company))[0], 'sampleId', 'the company name can move')
})

test('the QR code is not a field: it keeps its size at the lower right and the last three lines sit beside it', () => {
  for (const layout of [Layout.defaultLayout('hmc'), Layout.moveField('hmc', Layout.defaultLayout('hmc'), 'temp', -4), Layout.setFieldShown('hmc', Layout.defaultLayout('hmc'), 'temp', false)]) {
    const html = Track.labelHtml(model, layout)
    assert.equal((html.match(/data-field="qr"/g) || []).length, 1)
    const low = html.slice(html.indexOf('<div class="st-low">'))
    assert.match(low, /<div class="st-fields">[\s\S]*<\/div><div class="st-qr" data-field="qr"><svg /)
    const beside = fieldKeys(low.slice(0, low.indexOf('data-field="qr"')))
    assert.ok(beside.length <= 3, `at most three lines beside the QR: ${beside}`)
  }
  assert.match(Track.LABEL_CSS, /\.st-label \.st-qr\{[^}]*align-self:flex-end/)
  assert.doesNotMatch(Track.LABEL_CSS, /\.st-qr\{[^}]*width/, 'the QR size is the code itself, not set by the arrangement')
  assert.deepEqual(Layout.fieldsFor('hmc').map((field) => field.key).filter((key) => key === 'qr'), [], 'the arranger has no QR entry')
})

test('the box label takes the same arrangement', () => {
  const box = { companyName: 'Kraft Farms', boxId: 'BX-261204-001', boxNumber: 2, boxCount: 5, boxText: 'Box 2 of 5', datePacked: '12/4/2026' }
  assert.deepEqual(fieldKeys(Ship.boxLabelHtml(box)), ['company', 'boxNumber', 'datePacked', 'qr'])
  const layout = Layout.moveField('box', Layout.defaultLayout('box'), 'datePacked', -2)
  assert.deepEqual(fieldKeys(Ship.boxLabelHtml(box, layout)), ['datePacked', 'company', 'boxNumber', 'qr'])
  assert.doesNotMatch(Ship.boxLabelHtml(box, Layout.setFieldShown('box', Layout.defaultLayout('box'), 'datePacked', false)), /Date packed/)
  assert.equal(Ship.boxLabelPage(box, {}, layout).widthIn, 3.15)
})

/* ------------------------------------- the one print rule ------------------------------------- */

function makeDeps(options = {}) {
  const log = { previews: [], sends: [], saved: [] }
  const ledger = createLabelLedger()
  const deps = {
    ledger,
    pageFor: (type, m, settings, layout) => ({ page: type === 'box' ? Ship.boxLabelPage(m, settings, layout) : Track.labelPage(m, settings, layout), bodyHtml: '' }),
    preview: async (request) => {
      log.previews.push(request)
      return options.choice ? options.choice(request) : { action: 'print', layout: request.layout }
    },
    send: async (page) => {
      log.sends.push(page)
      return options.failSend ? { ok: false, message: 'printer offline' } : { ok: true, message: 'Printed 1 label (1 page sent)', pages: 1 }
    },
    saveLayout: (type, layout) => log.saved.push([type, layout]),
  }
  return { deps, log, ledger }
}
const confirmSettings = { printerName: 'Star' }
const autoSettings = { printerName: 'Star', printModes: { hmc: 'automatic', dryCorn: 'automatic', track: 'automatic', box: 'automatic' } }

test('confirm mode opens the preview first and sends one label only after Print', async () => {
  const { deps, log } = makeDeps()
  let printed = 0
  const result = await FlowCore.runLabelPrint({ type: 'hmc', model, settings: confirmSettings, onPrinted: () => (printed += 1) }, deps)
  assert.equal(log.previews.length, 1)
  assert.equal(log.sends.length, 1, 'exactly one label')
  assert.equal(result.ok, true)
  assert.equal(printed, 1)
  assert.deepEqual(log.previews[0].layout, Layout.defaultLayout('hmc'))
  assert.equal(log.previews[0].pageFor(Layout.defaultLayout('hmc')).page.html, log.sends[0].html, 'the preview page is the page that is sent')
})

test('Cancel in the preview sends nothing and notes nothing', async () => {
  const { deps, log } = makeDeps({ choice: () => ({ action: 'cancel' }) })
  let printed = 0
  const result = await FlowCore.runLabelPrint({ type: 'track', model, settings: confirmSettings, onPrinted: () => (printed += 1) }, deps)
  assert.deepEqual([result.ok, result.cancelled, log.sends.length, printed], [false, true, 0, 0])
  assert.match(result.message, /not printed/)
})

test('automatic mode prints straight away, one label, no preview; each type has its own mode', async () => {
  const { deps, log } = makeDeps()
  const result = await FlowCore.runLabelPrint({ type: 'dryCorn', model, settings: autoSettings }, deps)
  assert.deepEqual([result.ok, log.previews.length, log.sends.length], [true, 0, 1])
  const mixed = { printerName: 'Star', printModes: { hmc: 'automatic' } }
  await FlowCore.runLabelPrint({ type: 'hmc', model, settings: mixed }, deps)
  assert.equal(log.previews.length, 0, 'HMC is automatic')
  await FlowCore.runLabelPrint({ type: 'track', model, settings: mixed }, deps)
  assert.equal(log.previews.length, 1, 'Simple Track still confirms')
})

test('the arrangement set in the preview is the one that prints and is saved; an unchanged one is not saved again', async () => {
  const moved = Layout.moveField('hmc', Layout.defaultLayout('hmc'), 'grower', -1)
  const { deps, log } = makeDeps({ choice: () => ({ action: 'print', layout: moved }) })
  await FlowCore.runLabelPrint({ type: 'hmc', model, settings: confirmSettings }, deps)
  assert.deepEqual(fieldKeys(log.sends[0].html).slice(0, 3), ['company', 'grower', 'sampleId'])
  assert.deepEqual(log.saved, [['hmc', moved]])
  const again = makeDeps({ choice: (request) => ({ action: 'print', layout: request.layout }) })
  await FlowCore.runLabelPrint({ type: 'hmc', model, settings: { printerName: 'Star', labelLayouts: { hmc: moved } } }, again.deps)
  assert.equal(again.log.saved.length, 0)
  assert.deepEqual(fieldKeys(again.log.sends[0].html).slice(0, 3), ['company', 'grower', 'sampleId'], 'a saved arrangement is used for every print of that type')
  const other = makeDeps({ choice: (request) => ({ action: 'print', layout: request.layout }) })
  await FlowCore.runLabelPrint({ type: 'track', model, settings: { printerName: 'Star', labelLayouts: { hmc: moved } } }, other.deps)
  assert.deepEqual(fieldKeys(other.log.sends[0].html).slice(0, 3), ['company', 'sampleId', 'grower'], 'another type keeps its own')
})

test('one rule for both modes: the claim from Apply is marked printed, declined or released, so Save never prints a second label', async () => {
  for (const settings of [confirmSettings, autoSettings]) {
    const { deps, log, ledger } = makeDeps()
    assert.equal(ledger.claim('gac-hmc', '33066', null), true, 'Apply claims the sample')
    await FlowCore.runLabelPrint({ type: 'hmc', model, settings, source: 'gac-hmc', claimed: true }, deps)
    assert.equal(ledger.claim('gac-hmc', '33066', null), false, 'Save is refused')
    assert.equal(log.sends.length, 1)
  }
  const cancelled = makeDeps({ choice: () => ({ action: 'cancel' }) })
  cancelled.ledger.claim('gac-hmc', '1', null)
  await FlowCore.runLabelPrint({ type: 'hmc', model: { ...model, sampleId: '1' }, settings: confirmSettings, source: 'gac-hmc', claimed: true }, cancelled.deps)
  assert.equal(cancelled.ledger.claim('gac-hmc', '1', null), false, 'a cancelled preview is not asked again at Save')
  const failed = makeDeps({ failSend: true })
  failed.ledger.claim('gac-hmc', '2', null)
  const result = await FlowCore.runLabelPrint({ type: 'hmc', model: { ...model, sampleId: '2' }, settings: autoSettings, source: 'gac-hmc', claimed: true }, failed.deps)
  assert.equal(result.ok, false)
  assert.equal(failed.ledger.claim('gac-hmc', '2', null), true, 'a failed print can be tried again')
  const pending = makeDeps({ choice: () => new Promise(() => {}) })
  pending.ledger.claim('gac-hmc', '3', null)
  FlowCore.runLabelPrint({ type: 'hmc', model: { ...model, sampleId: '3' }, settings: confirmSettings, source: 'gac-hmc', claimed: true }, pending.deps)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(pending.ledger.claim('gac-hmc', '3', null), false, 'while the preview is open Save does not open another')
})

test('a second preview is not stacked, and a failed send is reported and sends once', async () => {
  const { deps, log, ledger } = makeDeps({ choice: () => ({ action: 'cancel', busy: true }) })
  ledger.claim('gac-hmc', '5', null)
  const result = await FlowCore.runLabelPrint({ type: 'hmc', model: { ...model, sampleId: '5' }, settings: confirmSettings, source: 'gac-hmc', claimed: true }, deps)
  assert.deepEqual([result.busy, result.ok, log.sends.length], [true, false, 0])
  assert.equal(ledger.claim('gac-hmc', '5', null), true, 'the busy request gave its claim back')
  const failing = makeDeps({ failSend: true })
  const failed = await FlowCore.runLabelPrint({ type: 'track', model, settings: autoSettings }, failing.deps)
  assert.deepEqual([failed.ok, failed.message, failing.log.sends.length], [false, 'printer offline', 1])
})

/* --------------------------------- the page the preview shows --------------------------------- */

test('the preview uses the page size and page-box rule the print step uses', () => {
  const page = Track.labelPage(model, { labelWidthIn: 3.15, labelHeightIn: 2 }, Layout.defaultLayout('hmc'))
  const mac = LabelPrint.previewPage(page.html, page.widthIn, page.heightIn, false)
  assert.deepEqual([mac.widthIn, mac.heightIn, mac.media], [3.1496, 1.9685, 'X80MMY50MM'], 'Mac and Linux: the Star media size')
  assert.match(mac.html, /width: 3\.1496in !important; height: 1\.9685in !important/)
  assert.ok(mac.html.indexOf('width: 3.1496in !important') < mac.html.indexOf('</head>'))
  const win = LabelPrint.previewPage(page.html, page.widthIn, page.heightIn, true)
  assert.deepEqual([win.widthIn, win.heightIn, win.media], [3.15, 2, null], 'Windows: the label size')
  assert.equal(LabelPrint.pageBoxCss(3.1496, 1.9685), LabelPrint.pageBoxCss(mac.widthIn, mac.heightIn))
})

/* ------------------------------ the shipped app ------------------------------ */

test('every print entry point goes through the preview flow', () => {
  const flow = read('src', 'cass', 'labelFlow.js')
  assert.match(flow, /FlowCore\.runLabelPrint/)
  assert.match(read('src', 'cass', 'trackDevice.js'), /printLabel\(\{ type: 'track'/)
  assert.match(read('src', 'cass', 'simpleTrackShipments.jsx'), /printLabel\(\{ type: 'box'/)
  assert.match(read('src', 'cass', 'dryCornSamples.jsx'), /printLabel\(\{\s+type: 'dryCorn'/)
  const main = mainBundle()
  assert.ok(main.includes('window.HmcCass.labelFlow.print({type:__dc?`dryCorn`:`hmc`,model:__m,settings:d'), 'Harvest Day HMC and Dry Corn Harvest Day')
  assert.ok(main.includes('claimed:__cl'), 'Apply and Save still claim a sample once')
  assert.doesNotMatch(main, /trackLabelPageFor\(o,s,d\)/, 'the main window no longer builds the page itself')
  const sendSites = ['src/cass/dryCornSamples.jsx', 'src/cass/simpleTrack.jsx', 'src/cass/simpleTrackShipments.jsx'].map((file) => read(...file.split('/')))
  for (const source of sendSites) assert.doesNotMatch(source, /printHtmlSilent\(/, 'no entry point prints around the flow')
})

test('the label settings choose confirm or automatic per label type and open the arranger', () => {
  const main = mainBundle()
  assert.ok(main.includes('printModes:{hmc:`confirm`,dryCorn:`confirm`,track:`confirm`,box:`confirm`},labelLayouts:{}'), 'confirm is the default')
  assert.ok(main.includes('data-label-print-mode'))
  assert.ok(main.includes('data-arrange-label'))
  assert.ok(main.includes('e.sampleLabelSettings=__migLabel(e.sampleLabelSettings,_t(e.companyProfile))'), 'saved settings are migrated after every load, not only when the stored version changes')
  const built = read('dist', 'assets', 'cass.js')
  for (const text of ['Fits on one label', 'Does not fit: ', 'Save arrangement', 'data-label-preview', 'Confirm each label before printing', 'Print automatically']) assert.ok(built.includes(text), text)
  assert.doesNotMatch(main.slice(0, main.indexOf('var gt=')) + main.slice(main.indexOf('function _t(')), /dry_corn|Dry Corn/, 'the settings take the label type names from the CASS bundle')
})

test('real Electron: preview, arranger, fit check, Cancel and automatic mode (set HMC_ELECTRON_TESTS=1)', { skip: process.env.HMC_ELECTRON_TESTS !== '1' }, () => {
  const electron = path.join(root, 'node_modules', '.bin', 'electron')
  const run = spawnSync(electron, ['--no-sandbox', path.join(root, 'scripts', 'check-label-preview.cjs')], { encoding: 'utf8', timeout: 120000 })
  const line = String(run.stdout).split('\n').find((text) => text.startsWith('RESULT '))
  assert.ok(line, `no result (${String(run.stderr).slice(-400)})`)
  const result = JSON.parse(line.slice(7))
  assert.deepEqual(result.failed, [])
  assert.equal(result.ok, true)
})
