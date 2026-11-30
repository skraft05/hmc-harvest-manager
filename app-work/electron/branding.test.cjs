const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

test('the visible name is Simple Harvest', () => {
  const html = read('dist', 'index.html')
  assert.match(html, /<title>Simple Harvest<\/title>/)
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = read('dist', 'assets', entry)
  assert.ok(
    bundle.includes(
      'className:`brand-block`,children:[(0,X.jsx)(`p`,{className:`brand-name`,children:c.shortName||c.legalName}),c.shortName&&c.legalName&&c.legalName!==c.shortName?(0,X.jsx)(`p`,{className:`brand-legal`,children:c.legalName}):null,(0,X.jsx)(`p`,{className:`brand-sub`,children:`Simple Harvest`})]',
    ),
    'sidebar brand is the short name, then the legal name, then Simple Harvest',
  )
  assert.ok(!/HMC Harvest Manager(?!\\\\|\.bat|\.exe| folder together)/.test(bundle), 'old name left in main bundle')
  const main = read('electron', 'main.cjs')
  assert.match(main, /title: APP_DISPLAY_NAME,/)
  assert.match(main, /const APP_DISPLAY_NAME = 'Simple Harvest'/)
  assert.match(main, /app\.setName\(APP_DISPLAY_NAME\)/)
  assert.match(main, /page-title-updated/)
})

test('a new install opens as the sample company, and a saved company stays', () => {
  const html = read('dist', 'index.html')
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = read('dist', 'assets', entry)
  const runtimeName = bundle.match(/jsx-runtime-[\w-]+\.js/)[0]
  const runtime = read('dist', 'assets', runtimeName)
  assert.match(runtime, /legalName:`Cedar Ridge Grain, LLC`,shortName:`Cedar Ridge Grain`/)
  assert.doesNotMatch(bundle, /kraft family dairies/i)
  assert.doesNotMatch(runtime, /kraft family dairies/i)
  assert.match(bundle, /\{\.\.\.t,\.\.\.r\.companyProfile\?\?\{\}/)
  const harvest = read('src', 'harvest-day', 'index.html')
  assert.match(harvest, /Cedar Ridge Grain/)
  assert.doesNotMatch(harvest, /Kraft Family Dairies/)
  assert.doesNotMatch(read('src', 'harvest-day', 'harvest-day.js'), /Badger/)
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

test('copyright notice sits at the bottom of each page and in Help', () => {
  const html = read('dist', 'index.html')
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = read('dist', 'assets', entry)
  const notice = '© 2026 Stratton Kraft'
  assert.ok(bundle.includes('Nn=`' + notice + '`'), 'exact notice text')
  assert.ok(
    bundle.includes('className:`page-copyright`,children:Nn'),
    'footer at the bottom of the page',
  )
  assert.ok(
    bundle.includes('className:`page-stage`'),
    'page content sits above the copyright footer',
  )
  assert.ok(!bundle.includes('nav-version`,children:Nn'), 'copyright is not in the sidebar')
  assert.ok(!bundle.includes('className:`nav-foot`'), 'sidebar status block is gone')
  assert.ok(bundle.includes('className:`page-status`'), 'status sits with the page footer')
  assert.ok(!bundle.includes('label:`Copyright`'), 'there is no copyright page')
  assert.ok(
    bundle.includes('children:[`App v`,zn,j?` · Desktop`:``,` — step-by-step guides, not a support ticket`]}),(0,X.jsx)(`p`,{className:`muted`,style:{margin:`2px 0 0`,fontSize:11},children:Nn})'),
    'Help footer under the app version',
  )
  assert.ok(!bundle.includes('Stratton Roy Kraft'), 'longer name is not the visible copyright')
  assert.ok(!bundle.includes('All rights reserved'), 'notice has no extra wording')
  assert.match(read('electron', 'main.cjs'), /copyright: '© 2026 Stratton Kraft'/)
  const version = JSON.parse(read('package.json')).version
  assert.ok(bundle.includes('zn=`' + version + '`'), 'version string is unchanged')
})

test('Mac update zip layout still matches what installed copies look for', () => {
  const main = read('electron', 'main.cjs')
  assert.match(main, /'HMC_Harvest_Manager_Desktop',\s+'Simple Harvest\.app'/)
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
