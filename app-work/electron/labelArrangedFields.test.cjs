const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const Track = require('../src/cass/simpleTrack.cjs')
const Layout = require('../src/cass/labelLayout.cjs')
const FlowCore = require('../src/cass/labelFlowCore.cjs')
const { migrateLabelSettings, COMMODITIES } = require('../src/cass/labelSettings.cjs')
const { createLabelLedger } = require('../src/cass/labelOnce.cjs')

function mainBundle() {
  const html = read('dist', 'index.html')
  return read('dist', 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1])
}

const fieldKeys = (html) => [...html.matchAll(/data-field="(\w+)"/g)].map((match) => match[1])
const withDateTime = (type) => Layout.setFieldShown(type, Layout.setFieldShown(type, Layout.defaultLayout(type), 'date', true), 'time', true)
// What the Harvest Day "Print sample label" button sends when no GAC reading was applied, before the fix.
const handModel = { facilityName: 'Kraft Farms', sampleId: '33066', growerName: 'John Smith', commodity: 'High Moisture Corn', moisture: 18.4, testWeight: 56.2, temperature: '—', sampleDate: '—', sampleTime: '—' }
const gacModel = { ...handModel, temperature: 68, sampleDate: '12/4/2026', sampleTime: '9:30 AM' }

function makeDeps(choice) {
  const sent = []
  const saved = []
  return {
    sent,
    saved,
    deps: {
      ledger: createLabelLedger(),
      pageFor: (type, m, settings, layout) => ({ page: Track.labelPage(m, settings, layout), bodyHtml: '' }),
      preview: async (request) => choice(request),
      send: async (page) => {
        sent.push(page)
        return { ok: true, message: 'Printed 1 label (1 page sent)', pages: 1 }
      },
      saveLayout: (type, layout) => saved.push([type, layout]),
    },
  }
}

test('Date and Time shown in the preview are on the label that is sent', async () => {
  for (const type of ['hmc', 'dryCorn', 'track']) {
    let previewed = ''
    const { deps, sent, saved } = makeDeps((request) => {
      const layout = withDateTime(type)
      previewed = request.pageFor(layout).page.html
      return { action: 'print', layout }
    })
    const result = await FlowCore.runLabelPrint({ type, model: gacModel, settings: { printerName: 'Star' } }, deps)
    assert.equal(result.ok, true)
    assert.equal(sent.length, 1)
    const keys = fieldKeys(sent[0].html)
    assert.ok(keys.includes('date') && keys.includes('time'), `${type}: ${keys}`)
    assert.equal(sent[0].html, previewed, `${type}: the page sent is the page previewed`)
    assert.deepEqual(saved.map(([t]) => t), [type], `${type}: the arrangement is saved`)
  }
})

test('a Date or Time turned on with no value still prints, as —, so the label matches the arrangement', () => {
  const html = Track.labelHtml(handModel, withDateTime('hmc'))
  const keys = fieldKeys(html)
  assert.ok(keys.includes('date') && keys.includes('time'), keys)
  assert.match(html, /<span class="st-k">Date<\/span><span class="st-v">—<\/span>/)
  assert.match(html, /<span class="st-k">Time<\/span><span class="st-v">—<\/span>/)
  assert.ok(!fieldKeys(Track.labelHtml(handModel, Layout.defaultLayout('hmc'))).includes('date'), 'off by default, they stay off')
  assert.ok(!fieldKeys(Track.labelHtml(handModel, withDateTime('hmc'))).includes('temp'), 'other empty lines are still left off as before')
})

test('the Harvest Day label takes the print time when there is no GAC date or time', () => {
  const main = mainBundle()
  assert.ok(main.includes('let __now=new Date();l=fmtT(l)||(recv&&!Number.isNaN(recv.getTime())?recv:__now).toLocaleTimeString('))
  assert.ok(main.includes('c||(c=__now.toLocaleDateString());let __m={facilityName:d.facilityName'))
  assert.ok(!main.includes('c||(c=`—`);let __m='), 'the date no longer falls back to —')
})

test('the test label has a date and time, so a test print shows them when they are turned on', () => {
  const now = new Date(2026, 11, 4, 9, 30)
  for (const longest of [false, true]) {
    const model = Track.testLabelModel({}, longest, now)
    assert.equal(model.sampleDate, '12/4/2026')
    assert.equal(model.sampleTime, '9:30 AM')
    const keys = fieldKeys(Track.labelHtml(model, withDateTime('hmc')))
    assert.ok(keys.includes('date') && keys.includes('time'), keys)
  }
})

test('a saved arrangement survives a restart and is used by the next automatic print', async () => {
  const layout = withDateTime('hmc')
  const before = { printerName: 'Star', facilityName: 'Kraft Farms', commodities: COMMODITIES, ...Layout.layoutsPatch({}, 'hmc', layout), printModes: { hmc: 'automatic' } }
  // The app stores its state as JSON and runs the label-settings migration on every load.
  const stored = JSON.parse(JSON.stringify({ state: { sampleLabelSettings: before } }))
  const base = { facilityName: 'Facility', commodities: COMMODITIES, defaultCommodity: 'High Moisture Corn', labelWidthIn: 3.15, labelHeightIn: 2, labelLayouts: {}, printModes: { hmc: 'confirm', dryCorn: 'confirm', track: 'confirm', box: 'confirm' } }
  const after = migrateLabelSettings(stored.state.sampleLabelSettings, base)
  assert.deepEqual(Layout.layoutFor(after, 'hmc'), Layout.normalizeLayout('hmc', layout))
  const { deps, sent } = makeDeps(() => assert.fail('automatic mode does not open the preview'))
  const result = await FlowCore.runLabelPrint({ type: 'hmc', model: gacModel, settings: after }, deps)
  assert.equal(result.ok, true)
  const keys = fieldKeys(sent[0].html)
  assert.ok(keys.includes('date') && keys.includes('time'), keys)
})

test('real Electron: a label with Date and Time on is one page with both lines (set HMC_ELECTRON_TESTS=1)', { skip: process.env.HMC_ELECTRON_TESTS !== '1' }, () => {
  const electron = path.join(root, 'node_modules', '.bin', 'electron')
  const settings = { labelLayouts: { hmc: withDateTime('hmc') } }
  const out = spawnSync(electron, ['--no-sandbox', path.join(root, 'scripts', 'check-label-pages.cjs')], { env: { ...process.env, CASE: 'withDateTime', SETTINGS: JSON.stringify(settings) }, encoding: 'utf8', timeout: 60000 })
  const line = String(out.stdout).split('\n').find((text) => text.startsWith('RESULT '))
  assert.ok(line, String(out.stderr).slice(-300))
  const result = JSON.parse(line.slice(7))
  assert.deepEqual([result.ok, result.pages, result.layoutPages, result.fit.fits], [true, 1, 1, true])
  assert.ok(result.geometry.fields.includes('date') && result.geometry.fields.includes('time'), result.geometry.fields)
})
