#!/usr/bin/env node
/**
 * Mounts the dismissible in-app UpdateBanner at the top of <main class="main">,
 * migrates the Help → Updates feed URL to https://simpleharvestmanager.com/api/version,
 * and routes manual Help → Updates installs through the subscription/license check.
 *
 * Safe to run more than once (idempotent no-op once applied).
 * Usage: node scripts/patch-main-update-banner.mjs
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')
const changes = []

function once(label, from, to) {
  if (main.includes(to)) {
    changes.push(`already applied: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  main = main.replace(from, () => to)
  changes.push(`patched: ${label}`)
}

once(
  'mount UpdateBanner at top of main',
  '(0,X.jsxs)(`main`,{className:`main`,children:[(0,X.jsx)(`div`,{className:`page-stage`,',
  '(0,X.jsxs)(`main`,{className:`main`,children:[typeof window<`u`&&window.HmcCass&&window.HmcCass.UpdateBanner?(0,X.jsx)(window.HmcCass.UpdateBanner,{demo:__hmcDemo}):null,(0,X.jsx)(`div`,{className:`page-stage`,',
)

once(
  'route manual Help -> Updates check by license status',
  'if(setYErr(e?.ok===!1),b(e.message),e.update?.url&&confirm(`Update ${e.update.version} is available.\\n\\n${e.update.notes||``}\\n\\nDownload and install now?`)){setYErr(!1),b(`Downloading & installing update…`);let t=await window.hmcDesktop.downloadUpdate({url:e.update.url,sha256:e.update.sha256});setYErr(t?.ok===!1),b(t.message)}',
  'if(setYErr(e?.ok===!1),b(e.message),e.update?.url){if(e.update.unlocked===!1){if(confirm(`Update ${e.update.version} is available.\\n\\n${e.update.notes||``}\\n\\nUpdates require an active Simple Harvest subscription. Open simpleharvestmanager.com/trial.html?`)){let t=window.hmcDesktop.openTrialPage?await window.hmcDesktop.openTrialPage():await window.hmcDesktop.downloadUpdate({url:e.update.url,sha256:e.update.sha256});setYErr(t?.ok===!1),b(t?.message||`Opened simpleharvestmanager.com/trial.html — updates require an active Simple Harvest subscription.`)}}else if(confirm(`Update ${e.update.version} is available.\\n\\n${e.update.notes||``}\\n\\nDownload and install now?`)){setYErr(!1),b(`Downloading & installing update…`);let t=await window.hmcDesktop.downloadUpdate({url:e.update.url,sha256:e.update.sha256});setYErr(t?.ok===!1),b(t.message)}}',
)

once(
  'default updateFeedUrl in store',
  'updateFeedUrl:`https://api.github.com/repos/skraft05/hmc-harvest-manager/releases`,setUpdateFeedUrl:',
  'updateFeedUrl:`https://simpleharvestmanager.com/api/version`,setUpdateFeedUrl:',
)

once(
  'migrate legacy github feedUrl in store persistence',
  'e.includes(`hmc-kraft-kfd`)||e.includes(`hmc-kraft-kfd`)?`https://api.github.com/repos/skraft05/hmc-harvest-manager/releases`:e',
  'e.includes(`hmc-kraft-kfd`)||e.includes(`api.github.com/repos/skraft05/hmc-harvest-manager/releases`)?`https://simpleharvestmanager.com/api/version`:e',
)

once(
  'Help guide text for Updates feed URL',
  'Confirm the Update feed URL is https://api.github.com/repos/skraft05/hmc-harvest-manager/releases (stable link).',
  'Confirm the Update feed URL is https://simpleharvestmanager.com/api/version (stable link).',
)

once(
  'Help input placeholder for Updates feed URL',
  'placeholder:`https://api.github.com/repos/skraft05/hmc-harvest-manager/releases`',
  'placeholder:`https://simpleharvestmanager.com/api/version`',
)

fs.writeFileSync(mainPath, main)
const check = spawnSync(process.execPath, ['--check', mainPath], { encoding: 'utf8' })
if (check.status !== 0) throw new Error(`Syntax check failed after patch: ${check.stderr}`)
console.log(mainName)
for (const c of changes) console.log(' -', c)
