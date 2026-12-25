const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const LabelPrint = require('./labelPrint.cjs')
const Track = require('../src/cass/simpleTrack.cjs')
const { migrateLabelSettings, COMMODITIES } = require('../src/cass/labelSettings.cjs')

function mainBundle() {
  const html = read('dist', 'index.html')
  return read('dist', 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1])
}

const onePagePdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Pages /Count 1 /Kids [2 0 R] >> endobj\n2 0 obj << /Type /Page /Parent 1 0 R /MediaBox [0 0 227.04 142.056] >> endobj\n')
const twoPagePdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 /Kids [2 0 R 3 0 R] >> endobj\n2 0 obj << /Type /Page /MediaBox [0 0 227.04 142.056] >> endobj\n3 0 obj << /Type /Page /MediaBox [0 0 227.04 142.056] >> endobj\n')

test('the Star media is the nearest size the printer takes, and the PDF page is exactly that media', () => {
  const star = LabelPrint.starMedia(3.15, 2)
  assert.deepEqual(star, { media: 'X80MMY50MM', widthMm: 80, heightMm: 50 })
  assert.equal(LabelPrint.starMedia(3.15, 1.55).media, 'X80MMY40MM', 'the shorter size wins so it never overruns the die cut')
  assert.equal(LabelPrint.starMedia(2.2, 2).media, 'X72MMY50MM')
  const page = LabelPrint.mediaPageIn(star)
  assert.deepEqual(page, { widthIn: 3.1496, heightIn: 1.9685 })
})

test('printToPDF is given inches, not microns, and one page when asked', () => {
  const options = LabelPrint.pdfOptions(3.1496, 1.9685)
  assert.deepEqual(options.pageSize, { width: 3.1496, height: 1.9685 }, 'inches: print() is the call that takes microns')
  assert.equal(options.preferCSSPageSize, false)
  assert.equal(options.pageRanges, undefined)
  assert.equal(LabelPrint.pdfOptions(3.1496, 1.9685, { firstPageOnly: true }).pageRanges, '1')
  const main = read('electron', 'main.cjs')
  assert.doesNotMatch(main, /pageSize: \{\s*width: Math\.round\(widthIn \* 25400\)[\s\S]{0,200}printToPDF/, 'the old micron page size is not passed to printToPDF')
})

test('the page count and page boxes are read from the PDF itself', () => {
  assert.equal(LabelPrint.pdfPageCount(onePagePdf), 1)
  assert.equal(LabelPrint.pdfPageCount(twoPagePdf), 2)
  assert.equal(LabelPrint.pdfPageCount(Buffer.from('not a pdf')), 0)
  assert.deepEqual(LabelPrint.pdfPageBoxesIn(onePagePdf), [{ widthIn: 3.153, heightIn: 1.973 }])
})

function fakeContents({ fit, pdfs }) {
  const calls = []
  return {
    calls,
    async insertCSS(css) { calls.push(['insertCSS', css]) },
    async executeJavaScript(script) { calls.push(['fit', script.includes('fitLabelToPage')]); return fit },
    async printToPDF(options) { calls.push(['pdf', options.pageRanges || null]); return pdfs.shift() },
  }
}

test('exactly one page is sent: an extra page is dropped by page range, and a label that does not fit is never sent', async () => {
  const fits = { checked: true, fits: true, cutOff: [], shortened: [], scale: 1 }
  const extra = fakeContents({ fit: fits, pdfs: [twoPagePdf, onePagePdf] })
  const made = await LabelPrint.renderOneLabelPdf(extra, 3.1496, 1.9685)
  assert.equal(made.ok, true)
  assert.equal(made.layoutPages, 2)
  assert.equal(made.pages, 1)
  assert.deepEqual(extra.calls.filter((call) => call[0] === 'pdf'), [['pdf', null], ['pdf', '1']])
  assert.match(extra.calls.find((call) => call[0] === 'insertCSS')[1], /width: 3\.1496in !important; height: 1\.9685in !important/)

  const clean = fakeContents({ fit: fits, pdfs: [onePagePdf] })
  const one = await LabelPrint.renderOneLabelPdf(clean, 3.1496, 1.9685)
  assert.equal(one.pages, 1)
  assert.equal(clean.calls.filter((call) => call[0] === 'pdf').length, 1, 'no second render when the layout is one page')

  const tooBig = fakeContents({ fit: { checked: true, fits: false, cutOff: ['temp', 'qr'], shortened: [], scale: 0.72 }, pdfs: [onePagePdf] })
  const refused = await LabelPrint.renderOneLabelPdf(tooBig, 3.1496, 1.9685)
  assert.equal(refused.ok, false)
  assert.match(refused.message, /does not fit.*temp, qr would be cut off/)
  assert.equal(tooBig.calls.some((call) => call[0] === 'pdf'), false, 'nothing is rendered for the printer')
})

test('the print step has no Python or pypdf, sends only one page, and the cut command can be turned off', () => {
  const main = read('electron', 'main.cjs')
  const handler = main.slice(main.indexOf("ipcMain.handle('hmc:print-html'"), main.indexOf('Write an export package'))
  assert.doesNotMatch(handler, /pypdf|PyPDF2|python3/)
  assert.match(handler, /labelPrint\.renderOneLabelPdf\(win\.webContents, page\.widthIn, page\.heightIn\)/)
  assert.match(handler, /if \(pdfPages !== 1\)/)
  assert.match(handler, /'page-ranges=1'/)
  assert.match(handler, /payload\?\.cutAfterLabel !== false/)
  assert.match(handler, /if \(cutAfterLabel\) \{/)
  assert.match(handler, /labelPrint\.silentPrintOptions\(/, 'Windows and the fallback print one page through the same layout')
  const windows = handler.slice(handler.indexOf('The silent print path'))
  assert.match(windows, /renderOneLabelPdf\(win\.webContents, widthIn, heightIn\)/, 'the fit check runs on Windows too')
})

test('the test label has sample content, and the longest one fills every line', () => {
  const normal = Track.testLabelModel({ facilityName: 'Kraft Farms', defaultCommodity: 'Dry Corn' })
  assert.equal(normal.facilityName, 'Kraft Farms')
  assert.equal(normal.commodity, 'Dry Corn')
  assert.equal(normal.sampleId, 'TEST-0001')
  const longest = Track.testLabelModel({}, true)
  assert.ok(longest.growerName.length > 55 && longest.facilityName.length > 50)
  for (const field of ['moisture', 'testWeight', 'temperature']) assert.equal(typeof longest[field], 'number')
  const html = Track.labelHtml(longest)
  for (const name of ['company', 'sampleId', 'grower', 'commodity', 'moisture', 'testWeight', 'temp', 'qr']) assert.ok(html.includes(`data-field="${name}"`), name)
  const payload = Track.printPayload(Track.labelPage(normal, { cutAfterLabel: false }), 'Star')
  assert.deepEqual([payload.deviceName, payload.pageWidthIn, payload.pageHeightIn, payload.cutAfterLabel], ['Star', 3.15, 2, false])
  assert.equal(Track.printPayload(Track.labelPage(normal, {}), 'Star').cutAfterLabel, true)
})

test('the label keeps a safe margin that the settings can change', () => {
  assert.equal(Track.safeMarginIn({}), 0.2)
  assert.equal(Track.safeMarginIn({ labelSafeMarginIn: 0.3 }), 0.3)
  assert.equal(Track.safeMarginIn({ labelSafeMarginIn: 5 }), 0.5)
  assert.equal(Track.safeMarginIn({ labelSafeMarginIn: 0.01 }), 0.1)
  assert.equal(Track.safeMarginIn({ labelSafeMarginIn: 'x' }), 0.2)
  const html = Track.labelPage(Track.testLabelModel({}), { labelSafeMarginIn: 0.25 }).html
  assert.match(html, /--st-safe-r: 0\.25in; --st-safe-b: 0\.3in;/)
})

test('the label commodity list is the Simple Track list, and saved settings move to the new names', () => {
  assert.deepEqual(COMMODITIES, ['High Moisture Corn', 'Dry Corn', 'Corn Silage', 'Alfalfa Haylage', 'Sorghum Silage', 'Small Grains Silage', 'Other'])
  const base = { facilityName: 'Facility', commodities: COMMODITIES, defaultCommodity: 'High Moisture Corn', labelWidthIn: 3.15, labelHeightIn: 2 }
  const oldDefault = migrateLabelSettings({ commodities: ['High Moisture Corn', 'Corn Silage', 'Alfalfa Hay', 'Wheat', 'Other'], defaultCommodity: 'Wheat', facilityName: 'Kraft', printerName: 'Star' }, base)
  assert.deepEqual(oldDefault.commodities, COMMODITIES, 'an unchanged old list becomes the new list')
  assert.equal(oldDefault.defaultCommodity, 'Small Grains Silage', 'Wheat is Small Grains Silage')
  assert.deepEqual([oldDefault.facilityName, oldDefault.printerName], ['Kraft', 'Star'], 'other saved settings are kept')
  const custom = migrateLabelSettings({ commodities: ['High moisture corn', 'Alfalfa Hay', 'Rye', 'Wheat'], defaultCommodity: 'Alfalfa Hay' }, base)
  assert.deepEqual(custom.commodities, ['High Moisture Corn', 'Alfalfa Haylage', 'Rye', 'Small Grains Silage'], 'a changed list keeps its own entries and only renames the old ones')
  assert.equal(custom.defaultCommodity, 'Alfalfa Haylage')
  const unknownDefault = migrateLabelSettings({ commodities: ['Rye'], defaultCommodity: 'Oats' }, base)
  assert.equal(unknownDefault.defaultCommodity, 'Rye')
  assert.deepEqual(migrateLabelSettings(undefined, base).commodities, COMMODITIES)
  assert.deepEqual(migrateLabelSettings({ commodities: [] }, base).commodities, COMMODITIES)
  assert.deepEqual(migrateLabelSettings({ commodities: ['Wheat', 'wheat', 'Small Grains Silage'] }, base).commodities, ['Small Grains Silage'], 'duplicates are dropped')
})

test('the main window loads saved label settings through the same migration, and shows the new settings', () => {
  const main = mainBundle()
  assert.ok(main.includes('var gt=[`High Moisture Corn`,`Dry Corn`,`Corn Silage`,`Alfalfa Haylage`,`Sorghum Silage`,`Small Grains Silage`,`Other`]'))
  assert.ok(main.includes('sampleLabelSettings:__migLabel(r.sampleLabelSettings,_t(o))'))
  const start = main.indexOf('function __migLabel(')
  const source = main.slice(start, main.indexOf(';function _t(', start))
  assert.equal(source, String(migrateLabelSettings).replace(/^function migrateLabelSettings/, 'function __migLabel'), 'the bundle runs the tested code')
  const run = new Function(`${source}; return __migLabel`)()
  assert.equal(run({ commodities: ['High Moisture Corn', 'Corn Silage', 'Alfalfa Hay', 'Wheat', 'Other'] }, { commodities: [] }).commodities.join('|'), COMMODITIES.join('|'))
  assert.match(main, /labelSafeMarginIn:\.2,cutAfterLabel:!0/)
  assert.ok(main.includes('data-print-test-label'))
  assert.ok(main.includes('Print test label (longest names)'))
  assert.ok(main.includes('window.HmcCass.labelFlow.print({type:__dc?'), 'the label goes through the preview flow')
  assert.doesNotMatch(main, /\.sample-label \{ width: 100%; height: 100%; box-sizing: border-box; padding: 0\.06in 0\.10in/, 'the HMC label has no private copy of the page CSS')
  const cass = read('dist', 'assets', 'cass.js')
  for (const name of ['trackLabelPageFor', 'trackPrintPayload', 'trackTestLabelPrint', 'migrateLabelSettings']) assert.ok(cass.includes(name), name)
})

test('the test label button reports the page count it sent', () => {
  const device = read('src', 'cass', 'trackDevice.js')
  assert.match(device, /export async function printTestLabel\((settings|saved), longest\)/)
  assert.match(device, /Pages sent: \$\{pages\}/)
  assert.match(read('src', 'cass', 'labelSend.js'), /pages: result && result\.pdfPages != null \? result\.pdfPages : null/)
})

test('real Electron renders every label as one page with nothing cut off (set HMC_ELECTRON_TESTS=1)', { skip: process.env.HMC_ELECTRON_TESTS !== '1' }, () => {
  const electron = path.join(root, 'node_modules', '.bin', 'electron')
  for (const name of ['normal', 'longest', 'sparse', 'onlyId', 'allFilledLongGrower', 'torture']) {
    const run = spawnSync(electron, ['--no-sandbox', path.join(root, 'scripts', 'check-label-pages.cjs')], { env: { ...process.env, CASE: name }, encoding: 'utf8', timeout: 60000 })
    const line = String(run.stdout).split('\n').find((text) => text.startsWith('RESULT '))
    assert.ok(line, `${name}: no result (${run.stderr.slice(-300)})`)
    const result = JSON.parse(line.slice(7))
    assert.equal(result.ok, true, `${name}: ${result.message}`)
    assert.equal(result.pages, 1, name)
    assert.equal(result.layoutPages, 1, `${name} lays out as one page`)
    assert.equal(result.fit.fits, true, name)
    assert.deepEqual(result.fit.cutOff, [], name)
    assert.ok(result.boxes[0].widthIn < 3.2 && result.boxes[0].heightIn < 2.05, `${name} page box ${JSON.stringify(result.boxes)}`)
  }
})

/* ------------------------------ one automatic label per sample ------------------------------ */

const { createLabelLedger, printedRecently } = require('../src/cass/labelOnce.cjs')
const FlowCore = require('../src/cass/labelFlowCore.cjs')

test('the ledger lets a sample have one automatic label, retries a failed print, and remembers a cancelled preview', () => {
  const ledger = createLabelLedger()
  assert.equal(ledger.claim('gac-hmc', '33066', null), true)
  assert.equal(ledger.claim('gac-hmc', '33066', null), false, 'a second automatic print while the first is under way is refused')
  ledger.done('gac-hmc', '33066')
  assert.equal(ledger.claim('gac-hmc', '33066', null), false, 'and after it printed')
  assert.equal(ledger.claim('gac-dry-corn', '33066', null), true, 'another source is another sample')
  assert.equal(ledger.claim('gac-hmc', '33067', null), true)
  ledger.release('gac-hmc', '33067')
  assert.equal(ledger.claim('gac-hmc', '33067', null), true, 'a failed print is released so it can be tried again')
  ledger.decline('gac-hmc', '33068')
  assert.equal(ledger.claim('gac-hmc', '33068', null), false, 'a cancelled preview is not asked again at Save')
  assert.equal(ledger.claim('gac-hmc', '', null), true, 'no Sample ID: nothing to guard')
})

test('a label the catalog shows as printed in the last 12 hours is not printed again after a restart', () => {
  const now = Date.parse('2026-12-04T18:00:00Z')
  const track = { samples: [{ source: 'gac-hmc', sampleId: '900', printCount: 1, printedAt: '2026-12-04T16:00:00Z' }, { source: 'gac-hmc', sampleId: '901', printCount: 1, printedAt: '2026-12-01T16:00:00Z' }] }
  assert.equal(printedRecently(track, 'gac-hmc', '900', now), true)
  assert.equal(printedRecently(track, 'gac-hmc', '901', now), false, 'an old row: the same ticket number can come round again next season')
  assert.equal(printedRecently(track, 'gac-dry-corn', '900', now), false)
  assert.equal(createLabelLedger().claim('gac-hmc', '900', track, now), false)
  assert.equal(createLabelLedger().claim('gac-hmc', '901', track, now), true)
})

function harvestDayPrintFunction(printCalls, options = {}) {
  const main = mainBundle()
  const start = main.indexOf('async function de(t){')
  const source = main.slice(start, main.indexOf('function fe(t){', start))
  const ledger = createLabelLedger()
  const recorded = []
  const banner = []
  const win = {
    hmcDesktop: {
      printHtmlSilent: async (payload) => {
        printCalls.push(payload)
        if (options.fail && printCalls.length <= options.fail) return { ok: false, message: 'printer offline' }
        if (options.throws && printCalls.length <= options.throws) throw new Error('lp crashed')
        return { ok: true, message: 'Printed 1 label', pdfPages: 1 }
      },
    },
    HmcCass: {
      recordGacLabel: (entry) => recorded.push(entry),
      labelOnce: { claim: (s, id) => ledger.claim(s, id, null), done: ledger.done, release: ledger.release, decline: ledger.decline },
      labelFlow: {
        print: (req) =>
          FlowCore.runLabelPrint(req, {
            ledger,
            pageFor: (type, model, settings, layout) => ({ page: Track.labelPage(model, settings, layout), bodyHtml: Track.labelHtml(model, layout) }),
            preview: options.preview || (async () => ({ action: 'print', layout: null })),
            saveLayout: () => {},
            send: async (page) => win.hmcDesktop.printHtmlSilent(Track.printPayload(page, 'Star')),
          }),
      },
    },
  }
  const build = new Function('bt', 'y', 'xt', 'F', 'St', 'e', 'z', 'k', 'd', 'vt', '__dc', 'B', 'O', 'oe', 'window', `${source}; return de`)
  const de = build(
    (o) => String(o.gacSampleId || o.ticketNumber || '').trim(),
    { ticketNumber: '', testedMoisture: '18.4', testedBushelWeight: '56.2' },
    (n) => n,
    '',
    () => 'Kraft Farms',
    [],
    'g1',
    'High Moisture Corn',
    { facilityName: 'Facility', defaultCommodity: 'High Moisture Corn', printerName: 'Star', labelWidthIn: 3.15, labelHeightIn: 2, printModes: options.modes || { hmc: 'automatic', dryCorn: 'automatic' } },
    Track.labelHtml,
    options.dryCorn || null,
    { id: 'f1' },
    (text) => banner.push(text),
    () => {},
    win,
  )
  return { de, recorded, banner, ledger }
}

test('Apply then Save on the same sample sends exactly one label; the Print sample label button still reprints', async () => {
  const calls = []
  const { de, recorded, banner } = harvestDayPrintFunction(calls)
  const reading = { sampleId: '33066', moisture: 18.4, testWeight: 56.2, temperature: 68, date: '12/4/2026', time: '9:30 AM', silent: true }
  await de(reading)
  assert.equal(calls.length, 1, 'Apply prints the label')
  await de({ ...reading, receivedAt: undefined })
  assert.equal(calls.length, 1, 'Save does not print it again')
  assert.match(banner[banner.length - 1], /already printed.*Print sample label/)
  assert.equal(recorded.length, 1, 'and the catalog counts one print')
  await de({ sampleId: '33066' })
  assert.equal(calls.length, 2, 'the explicit Print sample label button always prints')
  await de({ ...reading, sampleId: '33067' })
  assert.equal(calls.length, 3, 'a different sample prints')
})

test('a load saved without an Apply prints once at Save; two Saves in a row still print once', async () => {
  const calls = []
  const { de } = harvestDayPrintFunction(calls)
  await de({ sampleId: '7001', silent: true })
  await de({ sampleId: '7001', silent: true })
  assert.equal(calls.length, 1)
})

test('Apply and Save at the same moment send one label (the first one is still printing)', async () => {
  const calls = []
  const { de } = harvestDayPrintFunction(calls)
  await Promise.all([de({ sampleId: '7002', silent: true }), de({ sampleId: '7002', silent: true })])
  assert.equal(calls.length, 1)
})

test('a failed print is tried again by the next automatic print, so no sample is left without a label', async () => {
  const calls = []
  const { de, recorded } = harvestDayPrintFunction(calls, { fail: 1 })
  await de({ sampleId: '7003', silent: true })
  assert.equal(recorded.length, 0, 'a failed print is not noted as printed')
  await de({ sampleId: '7003', silent: true })
  assert.equal(calls.length, 2)
  assert.equal(recorded.length, 1)
  const thrown = []
  const second = harvestDayPrintFunction(thrown, { throws: 1 })
  await assert.rejects(second.de({ sampleId: '7004', silent: true }), /lp crashed/)
  await second.de({ sampleId: '7004', silent: true })
  assert.equal(thrown.length, 2, 'an error in the print call also releases the sample')
})

test('Dry Corn Harvest Day samples are guarded under their own source', async () => {
  const calls = []
  const dry = { labelSource: 'gac-dry-corn', labelExtra: () => ({}) }
  const { de, recorded } = harvestDayPrintFunction(calls, { dryCorn: dry })
  await de({ sampleId: '55', silent: true })
  await de({ sampleId: '55', silent: true })
  assert.equal(calls.length, 1)
  assert.equal(recorded[0].source, 'gac-dry-corn')
})

test('the shipped bundle uses the ledger for Apply and Save, and the bridge exposes it', () => {
  const main = mainBundle()
  assert.ok(main.includes('__cl=!!t?.silent;if(__cl&&!window.HmcCass.labelOnce.claim(__lk,n))'))
  assert.ok(main.includes('d.autoPrintOnSample&&de({sampleId:o?.sampleId||y.ticketNumber.trim()'), 'Save still asks de, which now decides')
  assert.ok(main.includes('onClick:()=>void de()'), 'the button is an explicit print')
  assert.ok(read('dist', 'assets', 'cass.js').includes('labelOnce'))
  assert.match(read('scripts', 'patch-main-label-once.mjs'), /silent:true/)
})
