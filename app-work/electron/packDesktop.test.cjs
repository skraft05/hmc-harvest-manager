const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const releases = require('./githubReleases.cjs')

test('the Windows pack uses electron-packager and leaves the Mac bundle alone', async () => {
  const { windowsPackPlan } = await import('../scripts/pack-desktop.mjs')
  const version = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version
  const plan = windowsPackPlan({
    appDir: path.join(__dirname, '..'),
    outDir: path.join(__dirname, '..', '..', 'release-windows'),
    version,
  })
  assert.equal(plan.name, 'HMC Harvest Manager')
  assert.equal(plan.exeName, 'HMC Harvest Manager.exe')
  assert.equal(plan.platform, 'win32')
  assert.equal(plan.arch, 'x64')
  assert.equal(plan.zipName, `HMC-Harvest-Manager-${version}-windows.zip`)
  assert.match(plan.args.join(' '), /--platform=win32/)
  assert.match(plan.args.join(' '), /--arch=x64/)
  assert.match(plan.args.join(' '), /icon\.ico/)
  const joined = plan.args.join('\n')
  assert.doesNotMatch(joined, /codesign|osx-sign|app-bundle-id|CFBundleName|productName/i)
  const src = fs.readFileSync(path.join(__dirname, '../scripts/pack-desktop.mjs'), 'utf8')
  assert.doesNotMatch(src, /codesign\s+--force|osxSign/)
  const asset = releases.selectWinAsset([{ name: plan.zipName }, { name: 'notes.txt' }, { name: 'HMC-Harvest-Manager-1.20.73-mac.zip' }])
  assert.equal(asset.name, plan.zipName)
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'))
  assert.equal(pkg.productName, undefined)
  assert.equal(pkg.name, 'hmc-harvest-manager')
})
