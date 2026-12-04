const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..')
const release = fs.readFileSync(path.join(root, '..', 'scripts', 'release-mac.sh'), 'utf8')

test('release-mac.sh has a local-only test build mode that cannot publish, tag, clean up or touch /Applications', () => {
  assert.match(release, /--test-version=\*\)/)
  assert.match(release, /\^\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+-test\[0-9\]\*\$/)
  const option = release.slice(release.indexOf('--test-version=*)'), release.indexOf('--test-version=*)') + 600)
  assert.match(option, /PUBLISH=0/)
  assert.match(option, /CLEANUP=0/)
  assert.match(release, /\[ -z "\$TEST_VERSION" \] && TAG_LINES=/)
  assert.match(release, /\[ "\$GH_MODE" != none \] && \[ -z "\$TEST_VERSION" \]/)
  assert.match(release, /git -C "\$REPO_DIR" checkout -q -- app-work\/package\.json/)
  const publishStep = release.slice(release.indexOf('PUBLISHED_OK=0\nif'))
  assert.ok(publishStep.indexOf('if [ -n "$TEST_VERSION" ]') < publishStep.indexOf('publish_with_gh'))
})

test('the Windows pack takes --test-version, stamps package.json and the sidebar, and puts both back', async () => {
  const { stampTestVersion, windowsPackPlan, TEST_VERSION_PATTERN } = await import('../scripts/pack-desktop.mjs')
  assert.equal(TEST_VERSION_PATTERN.test('1.20.83-test'), true)
  assert.equal(TEST_VERSION_PATTERN.test('1.20.83'), false)
  assert.equal(windowsPackPlan({ version: '1.20.83-test' }).zipName, 'HMC-Harvest-Manager-1.20.83-test-windows.zip')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-stamp-'))
  fs.mkdirSync(path.join(dir, 'dist', 'assets'), { recursive: true })
  const pkg = '{\n  "version": "1.20.82"\n}\n'
  const bundle = 'x;var zn=`1.20.82`,Bn=1\n'
  fs.writeFileSync(path.join(dir, 'package.json'), pkg)
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<script src="/assets/main-ab_C-1.js"></script>')
  fs.writeFileSync(path.join(dir, 'dist', 'assets', 'main-ab_C-1.js'), bundle)

  const restore = stampTestVersion(dir, '1.20.83-test')
  assert.match(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), /"version": "1.20.83-test"/)
  assert.match(fs.readFileSync(path.join(dir, 'dist', 'assets', 'main-ab_C-1.js'), 'utf8'), /var zn=`1\.20\.83-test`/)
  restore()
  assert.equal(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), pkg)
  assert.equal(fs.readFileSync(path.join(dir, 'dist', 'assets', 'main-ab_C-1.js'), 'utf8'), bundle)
  assert.throws(() => stampTestVersion(dir, '1.20.83'), /must look like/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the updater does not offer the shipped release to a test build that is one patch ahead', () => {
  const { compareVersions } = require('./githubReleases.cjs')
  assert.equal(compareVersions('1.20.82', '1.20.83-test'), -1)
})
