'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const M = require('../src/cass/cassMath.cjs')

const dist = (...parts) => path.join(__dirname, '..', 'dist', ...parts)
const src = (name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'cass', name), 'utf8')

function shippedMain() {
  const html = fs.readFileSync(dist('index.html'), 'utf8')
  return fs.readFileSync(dist('assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
}

test('Dry Corn is a Harvest Day commodity: its data stays in the CASS book but no CASS screen lists it', () => {
  assert.ok(M.CASS_IDS.includes('dry_corn'), 'loads, contracts, and pricing are still stored with the CASS book')
  assert.deepEqual(M.HARVEST_DAY_IDS, ['dry_corn'])
  assert.deepEqual(M.CASS_SCREEN_IDS, ['corn_silage', 'alfalfa_silage', 'sorghum_silage', 'small_grains_silage'])
  assert.deepEqual(
    M.CASS_SCREEN_COMMODITIES.map((item) => item.id),
    ['hmc', 'corn_silage', 'alfalfa_silage', 'sorghum_silage', 'small_grains_silage'],
  )
})

test('the CASS commodity picker, dashboard, export, printed statement, and growers table skip Dry Corn', () => {
  assert.match(src('ui.jsx'), /include \? M\.COMMODITIES : M\.CASS_SCREEN_COMMODITIES/)
  assert.match(src('cass.jsx'), /include=\{M\.CASS_SCREEN_IDS\}/)
  assert.match(src('dashboard.jsx'), /for \(const id of M\.CASS_SCREEN_IDS\)/)
  assert.match(src('dashboard.jsx'), /M\.CASS_SCREEN_COMMODITIES\.map/)
  assert.match(src('dairy.jsx'), /M\.CASS_SCREEN_IDS\.map/)
  assert.match(src('exportScreen.jsx'), /commodity === ALL \? M\.CASS_SCREEN_IDS/)
  assert.match(src('growers.jsx'), /M\.CASS_SCREEN_COMMODITIES\.map/)
  assert.doesNotMatch(src('growers.jsx'), /DryCornContracts|isDryCorn/)
  assert.doesNotMatch(src('pgcil.jsx'), /DryCornSettings|isDryCorn\(commodity\)/)
})

test('a stored Dry Corn working commodity falls back to a silage page on CASS', () => {
  assert.match(src('cass.jsx'), /fixedCommodity \|\| \(M\.CASS_SCREEN_IDS\.includes\(s\.commodity\)/)
})

test('the Harvest Day screen shows one load form for both crops and keeps the whole Dry Corn workflow', () => {
  const day = src('dryCornDay.jsx')
  for (const part of ['CassScreen fixedCommodity={DRY} harvestDay', 'CommoditySettlements', 'DryCornContracts', 'CassExportPanel', 'DryCornSettings']) {
    assert.ok(day.includes(part), part)
  }
  assert.match(day, /useView\('harvestDay', 'hmc'\)/, 'High Moisture Corn is the default view')
  assert.match(day, /<HeldLoads key=\{`held-\$\{active\}`\} commodity=\{active\} \/>/, 'each crop has its parked loads above the form')
  assert.match(day, /\{Hmc \? <Hmc key=\{active\} commodity=\{active\} \/> : null\}/, 'the HMC screen is the form for both crops, remounted per crop')
  assert.match(day, /\{active === DRY \? <DryCornMore \/> : null\}/, 'Dry Corn records follow the form')
  assert.match(day, /useView\('dryCornMore', ''\)/, 'More for Dry Corn starts closed')
  assert.doesNotMatch(day, /DryCornDay/, 'the old Dry Corn page is gone')
  assert.match(src('index.jsx'), /HarvestDay: HarvestDayScreen/)
  assert.match(src('index.jsx'), /useHarvestDayEntry,/)
})

test('inside Harvest Day the Dry Corn load list leaves new entry, GAC, and parked loads to the shared form', () => {
  const cass = src('cass.jsx')
  assert.match(cass, /\{harvestDay \? null : <HandLoad key=\{commodity\} commodity=\{commodity\} [^\n]*\/>\}/)
  assert.match(cass, /\{harvestDay \? null : <HeldLoads commodity=\{commodity\} \/>\}/)
  assert.ok(!cass.includes('SampleStation'), 'the Dry Corn-only sample station is gone')
  assert.match(cass, /title="Change or remove a load by weight"/, 'gross / tare / net, date and time, and Remove this ticket stay under the list')
  assert.match(cass, /printDryCornLabel\(line/, 'each load keeps its Print label button')
  assert.ok(!src('dryCornSamples.jsx').includes('export function SampleStation'))
})

test('the shipped Harvest Day route hands the HMC screen to HarvestDay', () => {
  const main = shippedMain()
  assert.match(main, /e===`harvest`\?__cw\(`HarvestDay`,\w+\):null,/)
  assert.ok(!/e===`harvest`\?\(0,X\.jsx\)\(\w+,\{\}\):null/.test(main), 'no direct HMC route left')
  const cass = fs.readFileSync(dist('assets', 'cass.js'), 'utf8')
  assert.ok(cass.includes('data-harvest-day-crop') && cass.includes('data-dry-tab'), 'the built CASS bundle has the Harvest Day screen')
})

test('the shipped HMC harvest form stays on screen and saves with no growers', () => {
  const main = shippedMain()
  assert.ok(!main.includes('data-hmc-no-growers'), 'the old banner is gone')
  assert.ok(!main.includes('data-hmc-save-off'), 'Save is no longer switched off')
  assert.ok(!main.includes('e.length?(0,X.jsxs)(X.Fragment,{children:[(0,X.jsx)(`div`,{className:`grower-picker`,'), 'the form is not gated on the grower list')
  assert.ok(!main.includes('Add a grower or import harvest data first — then log loads here.'))
  assert.ok(main.includes('disabled:!ne,onClick:__me'), 'Save needs only a ticket, moisture, and bushel weight')
  assert.ok(main.includes('function me(){if(!ne)return;'))
  assert.ok(main.includes('(__dc?__dc.save:z&&B?a:window.HmcCass.holdHmcLoad)'), 'a load with no grower or contract is parked, not refused; Dry Corn saves through its adapter')
  assert.ok(main.includes('under Needs grower / field'))
  assert.ok(main.includes('data-hmc-held-hint'))
})

test('the sidebar names the tab Harvest Day, puts Math Check between Export and Season Archive and keeps the version', () => {
  const main = shippedMain()
  const order = [...main.matchAll(/\{id:`(\w+)`,label:`([^`]+)`/g)].map((m) => m[2])
  const at = (label) => order.indexOf(label)
  assert.ok(at('Harvest Day') > 0, 'the sidebar tab is called Harvest Day')
  assert.equal(at('HMC harvest'), -1, 'no tab still carries the old label')
  assert.ok(main.includes('{id:`harvest`,label:`Harvest Day`}'))
  assert.ok(main.includes('title:`HMC Harvest`,lead:`Enter ticket'), 'the High Moisture Corn view keeps its own heading')
  assert.equal(at('Math Check'), at('Export') + 1)
  assert.equal(at('Season Archive'), at('Math Check') + 1)
  assert.ok(main.includes('var zn=`1.20.94`'))
})
