const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const security = require('./security.cjs')
const seasonCore = require('../src/season/seasonCore.cjs')
const seasonArchive = require('./seasonArchive.cjs')

const APP = path.join(__dirname, '..')
const ROOT = path.join(APP, '..')
const DIST = path.join(APP, 'dist')
const ARCHIVE = path.join(ROOT, 'archive', 'grower-portal')

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-desktop-'))
}

function bundles() {
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8')
  const mainName = indexHtml.match(/assets\/(main-[\w-]+\.js)/)[1]
  const main = fs.readFileSync(path.join(DIST, 'assets', mainName), 'utf8')
  const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  return { indexHtml, mainName, main, chunkName }
}

test('season archives never contain portal secrets; old archives are scrubbed', () => {
  const hmc = {
    growers: [{ id: 'g1', name: 'A' }],
    contracts: [],
    loads: [],
    portalPinVault: { g1: '1234' },
    portalKeyVault: { g1: { v: 3, key: 'ab'.repeat(32) } },
  }
  const built = seasonCore.buildArchive({ modules: ['hmc'], hmc, cass: {}, label: 't' })
  assert.ok(!('portalPinVault' in built.data.hmc))
  assert.ok(!('portalKeyVault' in built.data.hmc))
  const plan = seasonCore.planClear({ modules: ['hmc'], options: {}, hmc, cass: {}, blankCass: { harvests: {} } })
  assert.deepEqual(plan.hmcPatch.portalPinVault, {})
  assert.deepEqual(plan.hmcPatch.portalKeyVault, {})

  const dir = tmpDir()
  const stored = seasonArchive.createArchive(dir, { manifest: built.manifest, data: { hmc: { ...built.data.hmc, portalPinVault: { g1: '9999' } } } })
  assert.ok(!fs.readFileSync(path.join(dir, 'season-archives', stored.id, 'data.json'), 'utf8').includes('9999'))

  // An archive written by an older version, with plain-text PINs inside.
  const id = 'sa-oldarchive-abcd'
  const old = path.join(dir, 'season-archives', id)
  fs.mkdirSync(old, { recursive: true })
  const dataText = JSON.stringify({ hmc: { growers: [{ id: 'g1' }], portalPinVault: { g1: '4321' } } })
  fs.writeFileSync(path.join(old, 'data.json'), dataText)
  fs.writeFileSync(path.join(old, 'manifest.json'), JSON.stringify({ format: seasonArchive.FORMAT, id, createdAt: '2026-01-01', sha256: require('crypto').createHash('sha256').update(dataText).digest('hex') }))
  assert.deepEqual(seasonArchive.scrubArchiveSecrets(dir), [id])
  const read = seasonArchive.readArchive(dir, id)
  assert.ok(!('portalPinVault' in read.data.hmc))
  assert.deepEqual(read.data.hmc.growers, [{ id: 'g1' }])
  assert.deepEqual(seasonArchive.scrubArchiveSecrets(dir), [], 'second run changes nothing')
})

test('desktop hardening helpers', () => {
  assert.equal(security.psQuote("O'Brien"), "'O''Brien'")
  assert.equal(security.psQuote('O\u2019Brien; Remove-Item C:\\'), "'O\u2019\u2019Brien; Remove-Item C:\\'")
  assert.equal(security.psQuote('\u2018x\u201A\u201B'), "'\u2018\u2018x\u201A\u201A\u201B\u201B'")

  assert.ok(security.isSafeRedirect('https://api.github.com/a', 'https://objects.githubusercontent.com/b'))
  assert.ok(!security.isSafeRedirect('https://api.github.com/a', 'http://objects.githubusercontent.com/b'))
  assert.ok(!security.isSafeRedirect('https://api.github.com/a', 'file:///etc/passwd'))
  const h = security.headersForRedirect({ Authorization: 'Bearer x', Accept: 'a' }, 'https://api.github.com/a', 'https://objects.githubusercontent.com/b')
  assert.deepEqual(h, { Accept: 'a' })
  assert.deepEqual(security.headersForRedirect({ Authorization: 'Bearer x' }, 'https://api.github.com/a', 'https://api.github.com/b'), { Authorization: 'Bearer x' })

  for (const ok of ['https://api.github.com/repos/skraft05/hmc-harvest-manager/releases', 'https://release-assets.githubusercontent.com/x.zip']) {
    assert.ok(security.isAllowedUpdateUrl(ok), ok)
  }
  for (const bad of ['https://filebin.net/hmc-portal-kfd/grower-feed.json', 'https://store1.gofile.io/x.zip', 'https://files.catbox.moe/x.zip', 'http://github.com/x.zip', 'https://user:pw@github.com/x']) {
    assert.ok(!security.isAllowedUpdateUrl(bad), bad)
    assert.ok(!security.isAllowedExternalHttps(bad), bad)
  }

  assert.ok(security.isPlausibleGithubToken('github_pat_' + 'A1'.repeat(20)))
  assert.ok(!security.isPlausibleGithubToken('ghp_abc\nrm -rf'))
  assert.ok(!security.isPlausibleGithubToken('short'))

  assert.ok(security.isAllowedTempOpenName('2026_HMC_Contract_Smith.docx'))
  assert.ok(security.isAllowedTempOpenName('Settlement.PDF'))
  for (const bad of ['evil.command', 'run.sh', 'x.exe', 'x.bat', 'x.js', 'x.app', 'page.html', '.docx', '../x.docx']) {
    assert.ok(!security.isAllowedTempOpenName(bad), bad)
  }

  const root = path.resolve(APP)
  assert.ok(security.isAppFileUrl(`file://${path.join(root, 'dist', 'index.html')}`, root))
  assert.ok(!security.isAppFileUrl('file:///Users/someone/Downloads/dist/evil.html', root))
  assert.ok(!security.isAppFileUrl(`file://${root}-evil/dist/index.html`, root))
  assert.ok(!security.isAppFileUrl('https://example.com/dist/index.html', root))
  assert.doesNotMatch(security.DESKTOP_CSP, /filebin|catbox|gofile/)
  assert.doesNotMatch(security.DESKTOP_CSP, /:8787/)
})

test('the Grower Portal is not wired into the app', () => {
  const { indexHtml, main } = bundles()
  assert.ok(!fs.existsSync(path.join(DIST, 'grower.html')), 'grower.html is archived, not shipped')
  assert.ok(!fs.existsSync(path.join(DIST, 'grower-manifest.webmanifest')))
  assert.ok(!fs.readdirSync(path.join(DIST, 'assets')).some((f) => f.startsWith('grower-')), 'no grower page bundles in dist')
  assert.doesNotMatch(indexHtml, /:8787/)

  for (const gone of ['Grower Portal (mobile', 'Grower Portal (phone', 'Publish grower portal now', 'Copy LAN portal link', 'needs a new password', 'ensurePortalServer', 'writePortalFeed', 'portalStatus', 'upgradePortalVault', 'setPortalPin', 'hmcPortal', '{id:`grower-pin-reset`', '{id:`grower-portal`', 'sec-portal-pins', '(0,X.jsx)(Ir,{})']) {
    assert.ok(!main.includes(gone), `main bundle still has ${gone}`)
  }
  assert.match(main, /portalPinVault:r\.portalPinVault\?\?\{\}/, 'saved portal data is still loaded and kept as is')

  const mainCjs = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  const preload = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8')
  assert.doesNotMatch(mainCjs, /portal/i)
  assert.doesNotMatch(preload, /hmc:[\w-]*portal|writePortalFeed|publishPortalFeed|ensurePortalServer|portalStatus/i, 'no portal bridge')
  assert.doesNotMatch(mainCjs, /scrubArchiveSecrets|removeLegacyFeed/, 'start-up does not rewrite archives or delete files')
  assert.ok(!fs.existsSync(path.join(__dirname, 'portalServer.cjs')))
  assert.equal(security.PORTAL_CSP, undefined)
  assert.equal(security.securityStatus().portalHeaders, undefined)
})

test('archived Grower Portal restores cleanly (dry run against the real tree)', () => {
  for (const f of ['README.md', 'restore-grower-portal.mjs', 'source-edits.json', 'app-work/electron/portalServer.cjs', 'app-work/src/portal/portalSecurity.cjs', 'app-work/scripts/patch-main-portal-security.mjs', 'app-work/dist/grower.html']) {
    assert.ok(fs.existsSync(path.join(ARCHIVE, f)), `archive has ${f}`)
  }
  const out = execFileSync(process.execPath, [path.join(ARCHIVE, 'restore-grower-portal.mjs')], { encoding: 'utf8' })
  assert.match(out, /Dry run\. Nothing written\./)
  assert.doesNotMatch(out, /already restored/)
})

test('restore then remove again gives back the same app (round trip in a temp copy)', () => {
  const { mainName, chunkName } = bundles()
  const dir = tmpDir()
  const files = [
    'app-work/dist/index.html',
    `app-work/dist/assets/${mainName}`,
    `app-work/dist/assets/${chunkName}`,
    'app-work/electron/main.cjs',
    'app-work/electron/preload.cjs',
    'app-work/electron/security.cjs',
    'app-work/scripts/patch-main-remove-grower-portal.mjs',
    'app-work/scripts/remove-grower-portal-edits.json',
  ]
  const copyTree = (from, to) => {
    for (const name of fs.readdirSync(from)) {
      const a = path.join(from, name)
      const b = path.join(to, name)
      if (fs.statSync(a).isDirectory()) {
        fs.mkdirSync(b, { recursive: true })
        copyTree(a, b)
      } else fs.copyFileSync(a, b)
    }
  }
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f))
  }
  fs.mkdirSync(path.join(dir, 'archive/grower-portal'), { recursive: true })
  copyTree(ARCHIVE, path.join(dir, 'archive/grower-portal'))

  execFileSync(process.execPath, [path.join(dir, 'archive/grower-portal/restore-grower-portal.mjs'), '--apply'], { encoding: 'utf8' })
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8')
  assert.ok(fs.existsSync(path.join(dir, 'app-work/dist/grower.html')))
  assert.ok(fs.existsSync(path.join(dir, 'docs/grower-portal-security.md')))
  assert.ok(!fs.existsSync(path.join(dir, 'app-work/scripts/patch-main-remove-grower-portal.mjs')), 'removal script is deleted on restore')
  assert.match(read(`app-work/dist/assets/${mainName}`), /Grower Portal \(mobile \/ tablet \/ PC\)/)
  assert.match(read('app-work/electron/main.cjs'), /ipcMain\.handle\('hmc:portal-server'/)
  assert.match(read('app-work/electron/preload.cjs'), /ensurePortalServer/)
  assert.match(read('app-work/electron/security.cjs'), /PORTAL_SECURITY_HEADERS/)
  assert.match(read(`app-work/dist/assets/${mainName}`), /landownerSplit:!1,portalEnabled:!1,portalAccessCode:``,portalPinSet:!1,active:!0\}\}/, 'restore gives new growers their portal fields back')

  const again = execFileSync(process.execPath, [path.join(dir, 'app-work/scripts/patch-main-portal-security.mjs')], { encoding: 'utf8' })
  assert.doesNotMatch(again, /^patched:/m, 'the restored bundles are exactly what the portal patch script produces')

  for (const f of ['app-work/scripts/patch-main-remove-grower-portal.mjs', 'app-work/scripts/remove-grower-portal-edits.json']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f))
  execFileSync(process.execPath, [path.join(dir, 'app-work/scripts/patch-main-remove-grower-portal.mjs')], { encoding: 'utf8' })
  for (const f of ['app-work/dist/index.html', `app-work/dist/assets/${mainName}`]) assert.equal(read(f), fs.readFileSync(path.join(ROOT, f), 'utf8'), f)
})
