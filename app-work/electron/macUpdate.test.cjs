/**
 * node --test app-work/electron/macUpdate.test.cjs
 *
 * Runs the generated macOS install script with stand-ins for ditto, xattr
 * and open, so it can be checked on any Unix machine. codesign is stubbed to
 * fail: the install must not ad-hoc sign the bundle.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const { UPDATE_FAILED_ARG, assertAppReplaceable, buildInstallScript } = require('./macUpdate.cjs')

const unix = process.platform !== 'win32'
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0

function makeApp(dir, version) {
  const app = path.join(dir, 'HMC Harvest Manager.app')
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true })
  fs.writeFileSync(path.join(app, 'Contents', 'version.txt'), version)
  return app
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hmc-mac-update 'q' "))
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const stub = (name, body) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`)
    fs.chmodSync(path.join(bin, name), 0o755)
  }
  stub('ditto', 'mkdir -p "$(dirname "$2")" && cp -a "$1" "$2"')
  stub('xattr', 'exit 0')
  stub('codesign', 'echo "codesign must not run" >&2; exit 99')
  stub('open', `printf '%s\\n' "$*" >> "${path.join(root, 'open.log')}"`)

  const installed = path.join(root, 'Applications')
  fs.mkdirSync(installed)
  const appDst = makeApp(installed, '1.20.64')
  const tmpRoot = path.join(root, 'hmc-update-1')
  const appSrc = makeApp(path.join(tmpRoot, 'HMC_Harvest_Manager_Desktop'), '1.20.65')
  const deadPid = spawnSync('true').pid
  const logFile = path.join(root, 'Logs', 'update.log')
  const script = buildInstallScript({ appDst, appSrc, pid: deadPid, logFile, tmpRoot })
  const scriptPath = path.join(root, 'install.sh')
  fs.writeFileSync(scriptPath, script)

  const run = () =>
    spawnSync('/bin/bash', [scriptPath], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    })
  const opened = () => fs.readFileSync(path.join(root, 'open.log'), 'utf8').trim()
  const version = () => fs.readFileSync(path.join(appDst, 'Contents', 'version.txt'), 'utf8')
  return { root, installed, appDst, tmpRoot, logFile, run, opened, version }
}

test('swaps in the new app, cleans up and reopens it', { skip: !unix }, () => {
  const t = setup()
  t.run()
  assert.equal(t.version(), '1.20.65')
  assert.equal(t.opened(), t.appDst)
  assert.deepEqual(fs.readdirSync(t.installed), ['HMC Harvest Manager.app'])
  assert.equal(fs.existsSync(t.tmpRoot), false)
  assert.match(fs.readFileSync(t.logFile, 'utf8'), /installed/)
})

test('keeps the old app and reopens it when the folder cannot be written', { skip: !unix || isRoot }, () => {
  const t = setup()
  fs.chmodSync(t.installed, 0o555)
  try {
    t.run()
  } finally {
    fs.chmodSync(t.installed, 0o755)
  }
  assert.equal(t.version(), '1.20.64')
  assert.equal(t.opened(), `${t.appDst} --args ${UPDATE_FAILED_ARG}`)
  assert.deepEqual(fs.readdirSync(t.installed), ['HMC Harvest Manager.app'])
  assert.match(fs.readFileSync(t.logFile, 'utf8'), /update failed/)
})

test('restores the old app when the new one cannot be moved into place', { skip: !unix }, () => {
  const t = setup()
  const bin = path.join(t.root, 'bin')
  fs.writeFileSync(
    path.join(bin, 'mv'),
    `#!/bin/bash\ncase "$1" in */new/*) exit 1 ;; esac\nexec /bin/mv "$@"\n`,
  )
  fs.chmodSync(path.join(bin, 'mv'), 0o755)
  t.run()
  assert.equal(t.version(), '1.20.64')
  assert.equal(t.opened(), `${t.appDst} --args ${UPDATE_FAILED_ARG}`)
  assert.deepEqual(fs.readdirSync(t.installed), ['HMC Harvest Manager.app'])
})

test('strips quarantine and does not ad-hoc sign', { skip: !unix }, () => {
  const t = setup()
  const result = t.run()
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stderr, /codesign must not run/)
  const script = fs.readFileSync(path.join(t.root, 'install.sh'), 'utf8')
  assert.match(script, /xattr -cr/)
  assert.doesNotMatch(script, /codesign/)
  const release = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'release-mac.sh'), 'utf8')
  assert.doesNotMatch(release, /codesign\s+--force\s+--deep\s+--sign/)
  assert.doesNotMatch(release, /Set :CFBundleName/)
  assert.doesNotMatch(release, /Set :CFBundleExecutable/)
  assert.doesNotMatch(release, /Set :CFBundleDisplayName \$DISPLAY_NAME/)
})

test('the Dock and menu name is the localized display name', () => {
  const release = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'release-mac.sh'), 'utf8')
  assert.match(release, /APP_NAME="Simple Harvest"/)
  assert.match(release, /DISPLAY_NAME="Simple Harvest"/)
  assert.match(release, /APP_BUNDLE="\$\{APP_NAME\}\.app"/)
  assert.match(release, /PACK_ARGS=\(\. "\$APP_NAME"/)
  assert.match(release, /--app-bundle-id=com\.electron\.hmc-harvest-manager/)
  assert.doesNotMatch(release, /--executable-name|executableName/)
  // Finder shows InfoPlist.strings only when Info.plist CFBundleDisplayName
  // equals the .app file name. That strings file is what the Dock reads.
  assert.match(release, /BUNDLE_FILE_NAME="\$\{APP_BUNDLE%\.app\}"/)
  assert.match(release, /Set :CFBundleDisplayName \$BUNDLE_FILE_NAME/)
  assert.match(release, /Add :LSHasLocalizedDisplayName bool true/)
  assert.match(release, /CFBundleDisplayName = \\"\$\{DISPLAY_NAME\}\\";/)
  assert.match(release, /CFBundleName = \\"\$\{DISPLAY_NAME\}\\";/)
  assert.match(release, /Contents\/MacOS\/\$APP_NAME/)
  assert.doesNotMatch(release, /codesign\s+--force/)
  assert.doesNotMatch(release, /\n\s*strip\s/)
})

test('refuses a translocated app before quitting', () => {
  assert.throws(
    () =>
      assertAppReplaceable(
        '/private/var/folders/x/AppTranslocation/ABC/d/HMC Harvest Manager.app',
      ),
    /temporary read-only location/,
  )
})

test('refuses an app in a folder it cannot write', { skip: !unix || isRoot }, () => {
  const t = setup()
  assert.doesNotThrow(() => assertAppReplaceable(t.appDst))
  fs.chmodSync(t.installed, 0o555)
  try {
    assert.throws(() => assertAppReplaceable(t.appDst), /will not let Simple Harvest replace/)
  } finally {
    fs.chmodSync(t.installed, 0o755)
  }
})
