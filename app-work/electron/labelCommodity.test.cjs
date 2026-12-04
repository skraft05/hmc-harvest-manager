const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const Commodity = require('../src/cass/labelCommodity.cjs')
const Layout = require('../src/cass/labelLayout.cjs')
const Track = require('../src/cass/simpleTrack.cjs')
const Ship = require('../src/cass/simpleTrackShipments.cjs')
const FlowCore = require('../src/cass/labelFlowCore.cjs')
const { calibrationPage } = require('../src/cass/calibrationLabel.cjs')
const { COMMODITIES, migrateLabelSettings } = require('../src/cass/labelSettings.cjs')
const { createLabelLedger } = require('../src/cass/labelOnce.cjs')

function mainBundle() {
  const html = read('dist', 'index.html')
  return read('dist', 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1])
}

const fieldKeys = (html) => [...html.matchAll(/data-field="(\w+)"/g)].map((match) => match[1])
const model = (commodity) => ({ facilityName: 'Kraft Farms', sampleId: '33066', growerName: 'John Smith', commodity, moisture: 18.4, testWeight: 56.2, temperature: 72, sampleDate: '12/4/2026', sampleTime: '9:30 AM' })
const withDateTime = Layout.setFieldShown('hmc', Layout.setFieldShown('hmc', Layout.defaultLayout('hmc'), 'date', true), 'time', true)
const noGrower = Layout.setFieldShown('hmc', Layout.defaultLayout('hmc'), 'grower', false)
// Settings saved before per-commodity setups existed: a per-type arrangement and shared margins.
const oldSettings = { printerName: 'Star', facilityName: 'Kraft Farms', commodities: COMMODITIES, labelWidthIn: 3.15, labelHeightIn: 2, labelSafeMarginIn: 0.2, labelBottomMarginIn: 0.35, labelOffsetXIn: 0, labelOffsetYIn: 0, labelLayouts: { hmc: noGrower } }

test('the commodity of a label is matched to the commodity list; box labels have none', () => {
  assert.equal(Commodity.commodityKey(oldSettings, 'corn silage'), 'Corn Silage')
  assert.equal(Commodity.commodityKey(oldSettings, 'Other — Rye'), 'Other')
  assert.equal(Commodity.commodityKey(oldSettings, 'Grinder'), '', 'not in the list: the shared default')
  assert.equal(Commodity.commodityKey(oldSettings, ''), '')
  assert.equal(Commodity.commodityFor('box', oldSettings, model('Corn Silage')), '')
  assert.equal(Commodity.commodityFor('dryCorn', oldSettings, model('High Moisture Corn')), 'Dry Corn', 'a Dry Corn label is always Dry Corn')
  assert.equal(Commodity.commodityFor('track', oldSettings, model('Rye'), 'Other'), 'Other', 'Simple Track hands in the sample type')
  assert.equal(Commodity.commodityFor('hmc', oldSettings, model('Alfalfa Haylage')), 'Alfalfa Haylage')
  assert.deepEqual(Commodity.commodityList({}), COMMODITIES)
})

test('old saved settings keep working: every commodity starts from the per-type arrangement and the shared margins', () => {
  for (const commodity of COMMODITIES) {
    for (const type of ['hmc', 'dryCorn', 'track']) {
      const effective = Commodity.effectiveSettings(oldSettings, commodity, type)
      assert.deepEqual(Layout.layoutFor(effective, type), Layout.layoutFor(oldSettings, type), `${commodity} ${type}`)
      assert.deepEqual(Track.placementIn(effective), Track.placementIn(oldSettings), `${commodity} ${type}`)
      assert.equal(Track.labelPage(model(commodity), effective, Layout.layoutFor(effective, type)).html, Track.labelPage(model(commodity), oldSettings, Layout.layoutFor(oldSettings, type)).html, 'the same page as before')
    }
    assert.equal(Commodity.hasOwnSetup(oldSettings, commodity), false)
  }
})

test('editing one commodity leaves every other commodity unchanged', () => {
  const before = Object.fromEntries(COMMODITIES.map((c) => [c, Commodity.resolvedSetup(oldSettings, c)]))
  let settings = { ...oldSettings, ...Commodity.setupPatch(oldSettings, 'Corn Silage', { layout: withDateTime }) }
  settings = { ...settings, ...Commodity.setupPatch(settings, 'Corn Silage', { labelBottomMarginIn: 0.5, labelOffsetYIn: -0.05 }) }
  const after = Object.fromEntries(COMMODITIES.map((c) => [c, Commodity.resolvedSetup(settings, c)]))
  assert.deepEqual(after['Corn Silage'], { layout: Layout.normalizeLayout('hmc', withDateTime), labelSafeMarginIn: 0.2, labelBottomMarginIn: 0.5, labelOffsetXIn: 0, labelOffsetYIn: -0.05 })
  for (const commodity of COMMODITIES.filter((c) => c !== 'Corn Silage')) assert.deepEqual(after[commodity], before[commodity], commodity)
  assert.deepEqual(settings.labelLayouts, oldSettings.labelLayouts, 'the shared per-type arrangement is untouched')
  assert.equal(settings.labelBottomMarginIn, 0.35, 'the shared margins are untouched')
  assert.equal(Commodity.hasOwnSetup(settings, 'Corn Silage'), true)
  const page = Track.labelPage(model('Corn Silage'), Commodity.effectiveSettings(settings, 'Corn Silage', 'hmc'), Layout.layoutFor(Commodity.effectiveSettings(settings, 'Corn Silage', 'hmc'), 'hmc'))
  assert.match(page.html, /--st-safe-b: 0\.5in; --st-off-x: 0in; --st-off-y: -0\.05in;/)
  assert.ok(fieldKeys(page.html).includes('date') && fieldKeys(page.html).includes('grower'))
  const other = Commodity.effectiveSettings(settings, 'Alfalfa Haylage', 'hmc')
  const otherPage = Track.labelPage(model('Alfalfa Haylage'), other, Layout.layoutFor(other, 'hmc'))
  assert.match(otherPage.html, /--st-safe-b: 0\.35in;/)
  assert.ok(!fieldKeys(otherPage.html).includes('date') && !fieldKeys(otherPage.html).includes('grower'), 'Alfalfa Haylage keeps the shared arrangement')
})

test('editing the shared default changes only the commodities without their own setup', () => {
  let settings = { ...oldSettings, ...Commodity.setupPatch(oldSettings, 'Corn Silage', { labelBottomMarginIn: 0.5 }) }
  settings = { ...settings, ...Commodity.setupPatch(settings, '', { labelBottomMarginIn: 0.25 }) }
  assert.equal(Commodity.resolvedSetup(settings, 'Corn Silage').labelBottomMarginIn, 0.5)
  assert.equal(Commodity.resolvedSetup(settings, 'Sorghum Silage').labelBottomMarginIn, 0.25)
  const shared = { ...settings, ...Commodity.setupPatch(settings, '', { layout: withDateTime }, 'track') }
  assert.deepEqual(shared.labelLayouts.track, Layout.normalizeLayout('track', withDateTime), 'the shared default saves per label type, as before')
})

test('Copy from another commodity copies only when asked, and Use the shared default drops a setup', () => {
  let settings = { ...oldSettings, ...Commodity.setupPatch(oldSettings, 'Corn Silage', { layout: withDateTime, labelBottomMarginIn: 0.5 }) }
  const copied = { ...settings, ...Commodity.copySetupPatch(settings, 'Corn Silage', 'Sorghum Silage') }
  assert.deepEqual(Commodity.resolvedSetup(copied, 'Sorghum Silage'), Commodity.resolvedSetup(copied, 'Corn Silage'))
  assert.deepEqual(Commodity.resolvedSetup(copied, 'Small Grains Silage'), Commodity.resolvedSetup(oldSettings, 'Small Grains Silage'), 'nobody else is copied to')
  const changed = { ...copied, ...Commodity.setupPatch(copied, 'Sorghum Silage', { labelBottomMarginIn: 0.6 }) }
  assert.equal(Commodity.resolvedSetup(changed, 'Corn Silage').labelBottomMarginIn, 0.5, 'a copy is a copy: changing it later does not change the source')
  const fromShared = { ...changed, ...Commodity.copySetupPatch(changed, '', 'Corn Silage') }
  assert.deepEqual(Commodity.resolvedSetup(fromShared, 'Corn Silage'), Commodity.resolvedSetup(oldSettings, 'Corn Silage'), 'copy from the shared default')
  settings = { ...changed, ...Commodity.resetSetupPatch(changed, 'Sorghum Silage') }
  assert.equal(Commodity.hasOwnSetup(settings, 'Sorghum Silage'), false)
  assert.deepEqual(Commodity.resolvedSetup(settings, 'Sorghum Silage'), Commodity.resolvedSetup(oldSettings, 'Sorghum Silage'))
})

test('the setups survive a restart: JSON and the load-time migration keep them', () => {
  const settings = { ...oldSettings, ...Commodity.setupPatch(oldSettings, 'Dry Corn', { layout: withDateTime, labelBottomMarginIn: 0.45 }), labelEditCommodity: 'Dry Corn' }
  const reloaded = migrateLabelSettings(JSON.parse(JSON.stringify(settings)), { facilityName: 'Facility', commodities: COMMODITIES, defaultCommodity: 'High Moisture Corn', labelCommoditySetups: {}, labelEditCommodity: '' })
  assert.deepEqual(Commodity.resolvedSetup(reloaded, 'Dry Corn'), Commodity.resolvedSetup(settings, 'Dry Corn'))
  assert.equal(reloaded.labelEditCommodity, 'Dry Corn')
})

/* ------------------------------------ printing ------------------------------------ */

function makeDeps(settingsRef, choice) {
  const sent = []
  return {
    sent,
    deps: {
      ledger: createLabelLedger(),
      pageFor: (type, m, settings, layout) => ({ page: type === 'box' ? Ship.boxLabelPage(m, settings, layout) : Track.labelPage(m, settings, layout), bodyHtml: '' }),
      preview: async (request) => (choice ? choice(request) : { action: 'print', layout: request.layout }),
      send: async (page) => {
        sent.push(page)
        return { ok: true, message: 'Printed 1 label (1 page sent)', pages: 1 }
      },
      saveLayout: (type, layout, commodity) => Object.assign(settingsRef.current, Commodity.setupPatch(settingsRef.current, commodity, { layout }, type)),
      savePlacement: (patch, commodity) => Object.assign(settingsRef.current, Commodity.setupPatch(settingsRef.current, commodity, patch)),
    },
  }
}

test('each label prints with its commodity setup: HMC and Dry Corn Harvest Day, Dry Corn CASS, Simple Track', async () => {
  let settings = { ...oldSettings, printModes: { hmc: 'automatic', dryCorn: 'automatic', track: 'automatic', box: 'automatic' } }
  settings = { ...settings, ...Commodity.setupPatch(settings, 'Corn Silage', { layout: withDateTime, labelBottomMarginIn: 0.5 }) }
  settings = { ...settings, ...Commodity.setupPatch(settings, 'Dry Corn', { labelBottomMarginIn: 0.45, labelOffsetXIn: -0.05 }) }
  const ref = { current: settings }
  const run = async (req) => {
    const { deps, sent } = makeDeps(ref)
    const result = await FlowCore.runLabelPrint({ settings, ...req }, deps)
    assert.equal(result.ok, true)
    return sent[0].html
  }
  const hmcSilage = await run({ type: 'hmc', model: model('Corn Silage') })
  assert.match(hmcSilage, /--st-safe-b: 0\.5in;/)
  assert.ok(fieldKeys(hmcSilage).includes('date'))
  const hmcCorn = await run({ type: 'hmc', model: model('High Moisture Corn') })
  assert.match(hmcCorn, /--st-safe-b: 0\.35in;/, 'High Moisture Corn has no setup: the shared default')
  assert.ok(!fieldKeys(hmcCorn).includes('grower'), 'and the shared HMC arrangement')
  const dryDay = await run({ type: 'dryCorn', model: model('Dry Corn') })
  assert.match(dryDay, /--st-safe-b: 0\.45in; --st-off-x: -0\.05in;/, 'Dry Corn Harvest Day')
  const dryCass = await run({ type: 'dryCorn', model: { ...model('Dry Corn'), sampleId: 'DC-1' } })
  assert.match(dryCass, /--st-safe-b: 0\.45in; --st-off-x: -0\.05in;/, 'Dry Corn CASS print uses the same Dry Corn setup')
  const track = await run({ type: 'track', model: model('Corn Silage'), commodity: 'Corn Silage' })
  assert.match(track, /--st-safe-b: 0\.5in;/, 'Simple Track sample')
  const box = await run({ type: 'box', model: { companyName: 'Kraft Farms', boxId: 'BOX-1', boxNumber: 1, boxCount: 2, boxText: 'Box 1 of 2', datePacked: '12/4/2026', commodity: 'Corn Silage' } })
  assert.match(box, /--st-safe-b: 0\.35in;/, 'box labels are not commodity based')
})

test('what the preview saves goes to that commodity only, and the preview says which commodity', async () => {
  const ref = { current: { ...oldSettings } }
  let request = null
  const moved = { labelSafeMarginIn: 0.2, labelBottomMarginIn: 0.55, labelOffsetXIn: 0, labelOffsetYIn: 0 }
  const { deps, sent } = makeDeps(ref, (req) => {
    request = req
    return { action: 'print', layout: withDateTime, placement: moved }
  })
  await FlowCore.runLabelPrint({ type: 'hmc', model: model('Alfalfa Haylage'), settings: ref.current }, deps)
  assert.equal(request.commodity, 'Alfalfa Haylage')
  assert.equal(request.ownSetup, false)
  assert.match(sent[0].html, /--st-safe-b: 0\.55in;/)
  assert.ok(fieldKeys(sent[0].html).includes('date'))
  assert.deepEqual(Object.keys(ref.current.labelCommoditySetups), ['Alfalfa Haylage'])
  assert.deepEqual(ref.current.labelLayouts, oldSettings.labelLayouts, 'the shared arrangement did not change')
  for (const commodity of COMMODITIES.filter((c) => c !== 'Alfalfa Haylage')) assert.deepEqual(Commodity.resolvedSetup(ref.current, commodity), Commodity.resolvedSetup(oldSettings, commodity), commodity)
  const preview = read('src', 'cass', 'labelPreview.js')
  assert.match(preview, /data-label-commodity/)
  assert.match(preview, /Changes here apply to \$\{req\.commodity\} labels only/)
})

test('the test and calibration labels use the commodity being set up', () => {
  const settings = { ...oldSettings, ...Commodity.setupPatch(oldSettings, 'Corn Silage', { labelBottomMarginIn: 0.5, labelOffsetYIn: -0.05 }), labelEditCommodity: 'Corn Silage' }
  const effective = Commodity.effectiveSettings(settings, settings.labelEditCommodity, 'hmc')
  assert.match(calibrationPage(effective).html, /QR: right 0\.2 bottom 0\.5 shift 0\/-0\.05/)
  const device = read('src', 'cass', 'trackDevice.js')
  assert.match(device, /Commodity\.effectiveSettings\(settings, settings\.labelEditCommodity, 'hmc'\)/)
  assert.match(device, /const settings = editedCommoditySettings\(saved\)/)
  assert.match(device, /commodity: sample\.type/, 'Simple Track hands in the sample type')
})

test('the label settings show the per-commodity panel; the printer and the label size stay shared', () => {
  const main = mainBundle()
  assert.ok(main.includes('(0,X.jsx)(window.HmcCass.LabelCommoditySetup,{})'))
  assert.ok(main.includes('labelCommoditySetups:{},labelEditCommodity:``'))
  const panel = read('src', 'cass', 'labelCommoditySetup.jsx')
  for (const text of ['data-label-edit-commodity', 'data-label-copy-commodity', 'data-label-reset-commodity', 'data-label-arrange-commodity', 'window.confirm', 'The label size and the printer are shared by every commodity']) assert.ok(panel.includes(text), text)
  assert.ok(!/labelWidthIn|labelHeightIn|printerName/.test(read('src', 'cass', 'labelCommodity.cjs').replace(/^ \*.*$/gm, '')), 'a commodity setup never holds the label size or the printer')
  const cass = read('dist', 'assets', 'cass.js')
  assert.ok(cass.includes('LabelCommoditySetup'))
  assert.ok(cass.includes('Label setup per commodity'))
  assert.doesNotMatch(main.slice(0, main.indexOf('var gt=')) + main.slice(main.indexOf('function _t(')), /dry_corn|Dry Corn/)
})

test('real Electron: two commodities print with their own margins, one page each (set HMC_ELECTRON_TESTS=1)', { skip: process.env.HMC_ELECTRON_TESTS !== '1' }, () => {
  const electron = path.join(root, 'node_modules', '.bin', 'electron')
  const settings = { ...oldSettings, ...Commodity.setupPatch(oldSettings, 'Corn Silage', { layout: withDateTime, labelBottomMarginIn: 0.5 }) }
  const run = (commodity) => {
    const effective = Commodity.effectiveSettings(settings, commodity, 'hmc')
    const out = spawnSync(electron, ['--no-sandbox', path.join(root, 'scripts', 'check-label-pages.cjs')], { env: { ...process.env, CASE: 'withDateTime', SETTINGS: JSON.stringify(effective) }, encoding: 'utf8', timeout: 60000 })
    const line = String(out.stdout).split('\n').find((text) => text.startsWith('RESULT '))
    assert.ok(line, String(out.stderr).slice(-300))
    return JSON.parse(line.slice(7))
  }
  const silage = run('Corn Silage')
  const alfalfa = run('Alfalfa Haylage')
  for (const result of [silage, alfalfa]) assert.deepEqual([result.ok, result.pages, result.layoutPages, result.fit.fits], [true, 1, 1, true])
  const gap = (r) => r.geometry.label.bottom - r.geometry.qr.bottom
  assert.ok(Math.abs(gap(silage) - 0.5) < 0.02, `Corn Silage QR gap ${gap(silage)}`)
  assert.ok(Math.abs(gap(alfalfa) - 0.35) < 0.02, `Alfalfa Haylage QR gap ${gap(alfalfa)}`)
  assert.ok(silage.geometry.fields.includes('date') && !alfalfa.geometry.fields.includes('date'))
  assert.ok(!alfalfa.geometry.fields.includes('grower') && silage.geometry.fields.includes('grower'))
})
