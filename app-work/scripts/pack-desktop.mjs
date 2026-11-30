#!/usr/bin/env node
/**
 * Build the Windows copy of Simple Harvest with electron-packager.
 *
 * From the app-work folder:
 *   npm run desktop:pack
 *
 * The zip is written to release-windows/HMC-Harvest-Manager-<version>-windows.zip
 * (one folder up from app-work). Unzip it and open "HMC Harvest Manager.exe".
 * Send that zip to a buyer as the demo. The same 30-day lock and offline
 * purchase code apply as on the Mac.
 *
 * This does not codesign. It does not set CFBundleName, the bundle id, or the
 * saved-data folder. The exe name stays "HMC Harvest Manager.exe" so the
 * existing Windows update path can find it.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(here, '..')
const repoDir = path.resolve(appDir, '..')
const pkg = require(path.join(appDir, 'package.json'))
const { DEMO_DAYS, lockMessage, buyOffer } = require(path.join(appDir, 'electron', 'demoLicense.cjs'))

const APP_NAME = 'HMC Harvest Manager'

export function windowsPackPlan({
  appDir: packedAppDir = appDir,
  outDir = path.join(repoDir, 'release-windows'),
  version = pkg.version,
} = {}) {
  const packDir = path.join(outDir, 'pack')
  const builtDir = path.join(packDir, `${APP_NAME}-win32-x64`)
  const zipName = `HMC-Harvest-Manager-${version}-windows.zip`
  const args = [
    '.',
    APP_NAME,
    '--platform=win32',
    '--arch=x64',
    `--icon=${path.join(packedAppDir, 'build', 'icon.ico')}`,
    `--out=${packDir}`,
    '--overwrite',
    '--ignore=^/vendor($|/)',
    '--ignore=^/release',
  ]
  return {
    name: APP_NAME,
    exeName: `${APP_NAME}.exe`,
    platform: 'win32',
    arch: 'x64',
    args,
    packDir,
    builtDir,
    zipName,
    zipPath: path.join(outDir, zipName),
    outDir,
    readmeName: 'READ ME — Windows.txt',
    version,
  }
}

function readmeText(version) {
  return [
    `Simple Harvest ${version} for Windows.`,
    '',
    'Unzip this folder, then open "HMC Harvest Manager.exe".',
    `The window title is Simple Harvest. The first time it opens, a ${DEMO_DAYS}-day demo starts.`,
    `When the demo ends, the working screens lock. ${lockMessage()}`,
    buyOffer(),
    'The computer code is at the bottom of the page, with the version. Send that code to get a purchase code.',
    '',
  ].join('\n')
}

function runPack(plan) {
  const packager = path.join(appDir, 'node_modules', '.bin', 'electron-packager')
  if (!fs.existsSync(packager)) {
    throw new Error('electron-packager is not installed. From app-work, run npm install.')
  }
  if (plan.args.some((arg) => /codesign|osx-sign|app-bundle-id|CFBundleName/i.test(arg))) {
    throw new Error('Refusing to codesign or change the bundle id or CFBundleName.')
  }
  fs.rmSync(plan.packDir, { recursive: true, force: true })
  fs.mkdirSync(plan.outDir, { recursive: true })
  const built = spawnSync(packager, plan.args, { cwd: appDir, stdio: 'inherit' })
  if (built.status !== 0) throw new Error('electron-packager failed')
  const exe = path.join(plan.builtDir, plan.exeName)
  if (!fs.existsSync(exe)) throw new Error(`Expected ${exe}`)
  fs.writeFileSync(path.join(plan.builtDir, plan.readmeName), readmeText(plan.version))
  fs.rmSync(plan.zipPath, { force: true })
  const zipped = spawnSync('zip', ['-qry', plan.zipPath, path.basename(plan.builtDir)], {
    cwd: plan.packDir,
    stdio: 'inherit',
  })
  if (zipped.status !== 0) throw new Error('Could not zip the Windows build')
  return plan.zipPath
}

function isMain() {
  const invoked = process.argv[1] ? path.resolve(process.argv[1]) : ''
  return invoked === fileURLToPath(import.meta.url)
}

if (isMain()) {
  const dry = process.argv.includes('--dry-run')
  const plan = windowsPackPlan()
  if (dry) {
    console.log(JSON.stringify({ zipPath: plan.zipPath, args: plan.args, exeName: plan.exeName }, null, 2))
  } else {
    const zip = runPack(plan)
    console.log(zip)
  }
}
