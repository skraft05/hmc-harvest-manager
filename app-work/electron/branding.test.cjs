const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

test('the visible name is Simple Harvest', () => {
  const html = read('dist', 'index.html')
  assert.match(html, /<title>Simple Harvest — Kraft Family Dairies<\/title>/)
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = read('dist', 'assets', entry)
  assert.ok(bundle.includes('children:`Simple Harvest`'), 'sidebar brand')
  assert.ok(!/HMC Harvest Manager(?!\\\\|\.bat|\.exe| folder together)/.test(bundle), 'old name left in main bundle')
  const main = read('electron', 'main.cjs')
  assert.match(main, /title: APP_DISPLAY_NAME,/)
  assert.match(main, /const APP_DISPLAY_NAME = 'Simple Harvest'/)
})

test('renaming keeps the saved-data folder, storage keys and update feed', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.name, 'hmc-harvest-manager')
  assert.equal(pkg.productName, undefined, 'productName would move the userData folder')
  const main = read('electron', 'main.cjs')
  assert.match(main, /const USER_DATA_DIR_NAME = 'hmc-harvest-manager'/)
  assert.match(main, /app\.setPath\('userData', path\.join\(app\.getPath\('appData'\), USER_DATA_DIR_NAME\)\)/)
  const html = read('dist', 'index.html')
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = read('dist', 'assets', entry)
  assert.ok(bundle.includes('name:`hmc-harvest-manager-v1`'), 'main localStorage key')
  assert.ok(bundle.includes('https://api.github.com/repos/skraft05/hmc-harvest-manager/releases'), 'update feed')
  const cass = read('dist', 'assets', 'cass.js')
  assert.ok(cass.includes('hmc-cass-v1') && cass.includes('hmc-harvest-day-v2'), 'CASS storage keys')
  assert.match(read('electron', 'githubReleases.cjs'), /GITHUB_REPO = 'hmc-harvest-manager'/)
})

test('Mac update zip layout still matches what installed copies look for', () => {
  const main = read('electron', 'main.cjs')
  assert.match(main, /'HMC_Harvest_Manager_Desktop',\s+`HMC Harvest Manager \(\$\{archLabel\}\)\.app`/)
})

test('RFV pricing tab titles carry no workbook cell references', () => {
  const src = read('src', 'cass', 'rfvPricing.jsx')
  assert.ok(!/\b(B4|B5|B6|B7|B8|A9|N18|B5–B8|A9–N18)\b/.test(src))
  for (const label of [
    'December CME Corn Price',
    'Workbook Anchor Parameters',
    'Corn Silage Anchor Multiplier',
    'Corn Silage Anchor RFV',
    'Corn Silage Anchor DM %',
    'Corn Silage $/lb CP AF (anchor)',
    'Forage &amp; Corn Valuation Schedule',
  ]) {
    assert.ok(src.includes(label), label)
  }
})
