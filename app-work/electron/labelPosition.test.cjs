const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const Track = require('../src/cass/simpleTrack.cjs')
const Ship = require('../src/cass/simpleTrackShipments.cjs')
const FlowCore = require('../src/cass/labelFlowCore.cjs')
const FitLib = require('../src/cass/labelFit.cjs')
const Layout = require('../src/cass/labelLayout.cjs')
const { calibrationPage, calibrationSvg } = require('../src/cass/calibrationLabel.cjs')
const { createLabelLedger } = require('../src/cass/labelOnce.cjs')

function mainBundle() {
  const html = read('dist', 'index.html')
  return read('dist', 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1])
}

const model = { facilityName: 'Kraft Farms', sampleId: '33066', growerName: 'John Smith', commodity: 'High Moisture Corn', moisture: 18.4, testWeight: 56.2, temperature: 72, sampleDate: '12/4/2026', sampleTime: '9:30 AM' }

test('the bottom margin has its own setting, a larger default, and a safe range', () => {
  assert.equal(Track.bottomMarginIn({}), 0.3, 'the default is larger than the old 0.2')
  assert.equal(Track.bottomMarginIn({ labelBottomMarginIn: 0.45 }), 0.45)
  assert.equal(Track.bottomMarginIn({ labelBottomMarginIn: 5 }), 0.8)
  assert.equal(Track.bottomMarginIn({ labelBottomMarginIn: 0.01 }), 0.1)
  assert.equal(Track.bottomMarginIn({ labelBottomMarginIn: 'x' }), 0.3)
  assert.equal(Track.safeMarginIn({}), 0.2, 'the right margin keeps its own setting and default')
  assert.deepEqual(Track.placementIn({ labelSafeMarginIn: 0.2 }), { rightIn: 0.2, bottomIn: 0.3, offsetXIn: 0, offsetYIn: 0 }, 'settings saved before this setting existed get the new bottom margin')
})

test('a shift is limited to half an inch each way and defaults to none', () => {
  assert.equal(Track.offsetIn(undefined), 0)
  assert.equal(Track.offsetIn('x'), 0)
  assert.equal(Track.offsetIn(-0.1), -0.1)
  assert.equal(Track.offsetIn(0.123), 0.12)
  assert.equal(Track.offsetIn(9), 0.5)
  assert.equal(Track.offsetIn(-9), -0.5)
})

test('the page carries the margins and the shift for the preview and the printer alike', () => {
  const settings = { labelSafeMarginIn: 0.25, labelBottomMarginIn: 0.4, labelOffsetXIn: 0.05, labelOffsetYIn: -0.1 }
  const page = Track.labelPage(model, settings)
  assert.match(page.html, /--st-safe-r: 0\.25in; --st-safe-b: 0\.4in; --st-off-x: 0\.05in; --st-off-y: -0\.1in;/)
  assert.deepEqual(page.placement, { rightIn: 0.25, bottomIn: 0.4, offsetXIn: 0.05, offsetYIn: -0.1 })
  assert.match(page.html, /\.st-label \.st-inner\{[^}]*position:relative;left:var\(--st-off-x,0in\);top:var\(--st-off-y,0in\)\}/, 'the shift moves the content, so the fit check sees it')
  const box = Ship.boxLabelPage({ companyName: 'Kraft Farms', boxId: 'BOX-1', boxNumber: 1, boxCount: 2, boxText: 'Box 1 of 2', datePacked: '12/4/2026' }, settings)
  assert.match(box.html, /--st-safe-b: 0\.4in; --st-off-x: 0\.05in; --st-off-y: -0\.1in;/, 'the box label uses the same position')
  assert.equal(Track.printPayload(page, 'Star').html, page.html, 'the printer is sent the same page')
  assert.match(Track.labelPage(model, {}).html, /--st-safe-r: 0\.2in; --st-safe-b: 0\.3in; --st-off-x: 0in; --st-off-y: 0in;/)
})

test('the fit check reads the shift: moving the label too far off a margin is refused', () => {
  const source = FitLib.measureLabelFit.toString()
  assert.match(source, /rect\.bottom > bottom \+ tolerance/, 'the bottom limit is the bottom padding, which is the bottom margin')
  assert.match(source, /rect\.top < top - tolerance/)
})

/* ------------------------------------ the calibration label ------------------------------------ */

test('the calibration label draws the page edge, 0.1 in rulers on all four edges and inset boxes', () => {
  const svg = calibrationSvg(3.1496, 1.9685, Track.placementIn({}))
  const lines = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/g)].map((m) => m.slice(1).map(Number))
  const top = lines.filter(([x1, y1, x2, y2]) => y1 === 0 && x1 === x2 && y2 > 0)
  const bottom = lines.filter(([x1, , x2, , ]) => x1 === x2).filter(([, y1, , y2]) => y2 === 1.969)
  const left = lines.filter(([x1, y1, x2, y2]) => x1 === 0 && y1 === y2)
  const right = lines.filter(([, y1, x2, y2]) => y1 === y2 && x2 === 3.15)
  assert.equal(top.length, 30, 'a tick every 0.1 in along the top')
  assert.equal(bottom.length, 30, 'and the bottom')
  assert.equal(left.length, 19, 'and down the left')
  assert.equal(right.length, 19, 'and down the right')
  assert.equal(top[0][0], 0.1)
  assert.equal(top[4][0], 0.5)
  assert.ok(top[4][3] > top[3][3], 'every 0.5 in tick is longer')
  const rects = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map((m) => m.slice(1).map(Number))
  assert.ok(rects.some(([x, y, w, h]) => x === 0.01 && y === 0.01 && Math.abs(w - 3.1296) < 0.001 && Math.abs(h - 1.9485) < 0.001), 'the outer box is at the page edge')
  for (const inset of [0.1, 0.2, 0.3, 0.4, 0.5]) {
    assert.ok(rects.some(([x, y, w, h]) => x === inset && y === inset && Math.abs(w - (3.1496 - inset * 2)) < 0.001 && Math.abs(h - (1.9685 - inset * 2)) < 0.001), `an inset box at ${inset} in`)
  }
  const texts = [...svg.matchAll(/>([^<]+)<\/text>/g)].map((m) => m[1])
  for (const label of ['0.1', '0.2', '0.3', '0.4', '0.5', '1.0', '1.5', '2.0', '2.5', '3.0', 'QR']) assert.ok(texts.includes(label), label)
  assert.equal(texts.filter((t) => t === '0.3').length, 4, 'each inset box is numbered on all four sides')
})

test('the calibration label marks where the QR code sits with the current margins and shift', () => {
  const at = (settings) => {
    const svg = calibrationSvg(3.1496, 1.9685, Track.placementIn(settings))
    const rect = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="0.62" height="0.62"/g)].map((m) => m.slice(1).map(Number))[0]
    return { right: Math.round((rect[0] + 0.62) * 100) / 100, bottom: Math.round((rect[1] + 0.62) * 100) / 100 }
  }
  assert.deepEqual(at({}), { right: 2.95, bottom: 1.67 })
  assert.deepEqual(at({ labelBottomMarginIn: 0.5, labelSafeMarginIn: 0.3, labelOffsetXIn: -0.1, labelOffsetYIn: 0.05 }), { right: 2.75, bottom: 1.52 })
})

test('the calibration label is one page at the printer media size and is never shrunk or refused', () => {
  const page = calibrationPage({})
  assert.equal(page.calibration, true)
  assert.equal(page.cutAfterLabel, true)
  assert.deepEqual([page.widthIn, page.heightIn], [3.15, 2])
  assert.match(page.html, /@page \{ size: 3\.15in 2in; margin: 0; \}/)
  assert.doesNotMatch(page.html, /class="[^"]*st-label/, 'no label box, so the fit check leaves it alone')
  assert.match(page.html, /viewBox="0 0 3\.15 1\.969"/, 'drawn for the Star media size, so 0.1 in on paper is 0.1 in')
  assert.match(calibrationPage({}, { isWindows: true }).html, /viewBox="0 0 3\.15 2"/, 'Windows prints at the label size')
  assert.equal(calibrationPage({ cutAfterLabel: false }).cutAfterLabel, false)
  assert.equal(Track.printPayload(page, 'Star').pageHeightIn, 2)
  assert.doesNotMatch(page.html, /<script/i)
})

/* ------------------------------------ the print rule ------------------------------------ */

test('a position chosen in the preview is used for the print and handed back to be saved', async () => {
  const saved = []
  const sent = []
  const previews = []
  const deps = {
    ledger: createLabelLedger(),
    pageFor: (type, m, settings, layout) => ({ page: Track.labelPage(m, settings, layout), bodyHtml: '' }),
    preview: async (request) => {
      previews.push(request)
      const moved = { labelSafeMarginIn: 0.2, labelBottomMarginIn: 0.45, labelOffsetXIn: 0, labelOffsetYIn: -0.05 }
      assert.match(request.pageFor(request.layout, { ...request.settings, ...moved }).page.html, /--st-safe-b: 0\.45in; --st-off-x: 0in; --st-off-y: -0\.05in;/, 'the preview is built from the numbers it is handed')
      return { action: 'print', layout: request.layout, placement: moved }
    },
    send: async (page, bodyHtml, doneText, settings) => {
      sent.push({ page, settings })
      return { ok: true, message: 'Printed 1 label (1 page sent)', pages: 1 }
    },
    saveLayout: () => {},
    savePlacement: (patch) => saved.push(patch),
  }
  const result = await FlowCore.runLabelPrint({ type: 'hmc', model, settings: { printerName: 'Star' } }, deps)
  assert.equal(result.ok, true)
  assert.equal(sent.length, 1, 'one label')
  assert.match(sent[0].page.html, /--st-safe-b: 0\.45in; --st-off-x: 0in; --st-off-y: -0\.05in;/)
  assert.deepEqual(saved, [{ labelSafeMarginIn: 0.2, labelBottomMarginIn: 0.45, labelOffsetXIn: 0, labelOffsetYIn: -0.05 }])
  assert.equal(previews.length, 1)
})

test('a preview that did not change the position saves nothing about it', async () => {
  const saved = []
  const deps = {
    ledger: createLabelLedger(),
    pageFor: (type, m, settings, layout) => ({ page: Track.labelPage(m, settings, layout), bodyHtml: '' }),
    preview: async (request) => ({ action: 'print', layout: request.layout, placement: null }),
    send: async () => ({ ok: true, message: 'ok', pages: 1 }),
    saveLayout: () => {},
    savePlacement: (patch) => saved.push(patch),
  }
  await FlowCore.runLabelPrint({ type: 'track', model, settings: { printerName: 'Star' } }, deps)
  assert.deepEqual(saved, [])
  assert.ok(Layout.LABEL_TYPES.track)
})

/* ------------------------------------ the screens ------------------------------------ */

test('the label settings screen has the four position numbers and the calibration button', () => {
  const main = mainBundle()
  const panel = read('src', 'cass', 'labelCommoditySetup.jsx')
  for (const key of ['labelBottomMarginIn', 'labelSafeMarginIn', 'labelOffsetXIn', 'labelOffsetYIn']) assert.ok(panel.includes(`key: '${key}'`), key)
  assert.match(panel, /data-label-position=\{field\.key\}/)
  assert.ok(main.includes('(0,X.jsx)(window.HmcCass.LabelCommoditySetup,{})'), 'the settings show the per-commodity panel with the four numbers')
  assert.ok(main.includes('data-print-calibration-label'))
  assert.ok(main.includes('Print calibration label'))
  assert.ok(main.includes('window.HmcCass.trackCalibrationLabelPrint') || main.includes('e.trackCalibrationLabelPrint'))
  assert.ok(main.includes('labelSafeMarginIn:.2,cutAfterLabel:!0,labelBottomMarginIn:.3,labelOffsetXIn:0,labelOffsetYIn:0,'), 'the defaults')
  assert.ok(!main.includes('Safe margin at the right and bottom edge'), 'the old single margin field is replaced')
  const cass = read('dist', 'assets', 'cass.js')
  assert.ok(cass.includes('trackCalibrationLabelPrint'))
  assert.ok(cass.includes('Calibration label sent'))
  assert.doesNotMatch(main.slice(0, main.indexOf('var gt=')) + main.slice(main.indexOf('function _t(')), /dry_corn|Dry Corn/)
})

test('the calibration button reports the page count it sent', () => {
  const device = read('src', 'cass', 'trackDevice.js')
  assert.match(device, /export async function printCalibrationLabel\((settings|saved)\)/)
  assert.match(device, /Pages sent: \$\{pages\}/)
  assert.match(device, /Set the printer name first, then print the calibration label/)
})

test('the preview has +/- steppers for the margins and the shift', () => {
  const preview = read('src', 'cass', 'labelPreview.js')
  for (const key of ['labelBottomMarginIn', 'labelSafeMarginIn', 'labelOffsetXIn', 'labelOffsetYIn']) assert.ok(preview.includes(key), key)
  assert.match(preview, /data-place-plus/)
  assert.match(preview, /data-place-minus/)
  assert.match(preview, /here\.bottomIn/, 'the dashed guide follows the bottom margin')
})

test('real Electron: the QR code lands where the margins and shift say, and the calibration label is one page (set HMC_ELECTRON_TESTS=1)', { skip: process.env.HMC_ELECTRON_TESTS !== '1' }, () => {
  const electron = path.join(root, 'node_modules', '.bin', 'electron')
  const run = (name, settings) => {
    const out = spawnSync(electron, ['--no-sandbox', path.join(root, 'scripts', 'check-label-pages.cjs')], { env: { ...process.env, CASE: name, SETTINGS: JSON.stringify(settings) }, encoding: 'utf8', timeout: 60000 })
    const line = String(out.stdout).split('\n').find((text) => text.startsWith('RESULT '))
    assert.ok(line, `${name}: no result (${String(out.stderr).slice(-300)})`)
    return JSON.parse(line.slice(7))
  }
  const gap = (r) => r.geometry.label.bottom - r.geometry.qr.bottom
  const rightGap = (r) => r.geometry.label.right - r.geometry.qr.right
  const base = run('normal', {})
  assert.equal(base.pages, 1)
  assert.ok(Math.abs(gap(base) - 0.3) < 0.02, `default bottom gap ${gap(base)}`)
  assert.ok(Math.abs(rightGap(base) - 0.2) < 0.02, `default right gap ${rightGap(base)}`)
  const margin = run('normal', { labelBottomMarginIn: 0.45 })
  assert.ok(Math.abs(gap(margin) - 0.45) < 0.02, `bottom margin 0.45: ${gap(margin)}`)
  const up = run('normal', { labelOffsetYIn: -0.05 })
  assert.ok(Math.abs(gap(up) - 0.35) < 0.02, `shift up 0.05: ${gap(up)}`)
  assert.equal(run('normal', { labelOffsetYIn: -0.15 }).ok, false, 'a shift up that pushes the company name off the top is refused, not printed cut off')
  const left = run('normal', { labelOffsetXIn: -0.1 })
  assert.ok(Math.abs(rightGap(left) - 0.3) < 0.02, `shift left 0.1: ${rightGap(left)}`)
  for (const result of [margin, up, left]) assert.deepEqual([result.ok, result.pages, result.layoutPages, result.fit.fits], [true, 1, 1, true])
  const far = run('normal', { labelOffsetYIn: 0.5, labelBottomMarginIn: 0.1 })
  assert.equal(far.ok, false, 'a shift that pushes a field below the bottom margin is refused, not printed cut off')
  const calibration = run('calibration', {})
  assert.deepEqual([calibration.ok, calibration.pages, calibration.layoutPages], [true, 1, 1])
  assert.ok(Math.abs(calibration.geometry.calibration.box.right - calibration.boxes[0].widthIn) < 0.01 || calibration.geometry.calibration.box.right > 3.1)
  assert.ok(calibration.geometry.calibration.lines >= 98)
})
