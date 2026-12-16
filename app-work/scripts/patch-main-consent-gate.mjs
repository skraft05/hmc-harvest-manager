#!/usr/bin/env node
/**
 * Mounts the blocking in-app ConsentGate modal inside <main class="main">
 * alongside UpdateBanner so unconsented companies must accept the current
 * Privacy Notice & Terms before using the app.
 *
 * Safe to run more than once (idempotent no-op once applied).
 * Usage: node scripts/patch-main-consent-gate.mjs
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
  'mount ConsentGate inside main',
  ':null):e}),(0,X.jsxs)(`footer`,{className:`page-status`,',
  ':null):e}),typeof window<`u`&&window.HmcCass&&window.HmcCass.ConsentGate?(0,X.jsx)(window.HmcCass.ConsentGate,{demo:__hmcDemo,setDemo:__hmcSetDemo}):null,(0,X.jsxs)(`footer`,{className:`page-status`,',
)

fs.writeFileSync(mainPath, main)
const check = spawnSync(process.execPath, ['--check', mainPath], { encoding: 'utf8' })
if (check.status !== 0) throw new Error(`Syntax check failed after patch: ${check.stderr}`)
console.log(mainName)
for (const c of changes) console.log(' -', c)
