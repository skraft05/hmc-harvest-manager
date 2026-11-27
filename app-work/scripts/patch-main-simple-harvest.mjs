#!/usr/bin/env node
/**
 * Renames the visible app name from "HMC Harvest Manager" to "Simple Harvest" in the built
 * main window (dist/index.html, the main-*.js bundle and the shared chunk it preloads).
 *
 * Only the product name changes. HMC business wording (High Moisture Corn, the "HMC Harvest"
 * screen, HMC contract templates, ...), localStorage keys, the update feed URL and the
 * Windows package file names are left alone on purpose.
 *
 * Safe to run more than once (idempotent no-op once applied).
 * Usage: node scripts/patch-main-simple-harvest.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const indexPath = path.join(root, 'dist/index.html')
const html = readFileSync(indexPath, 'utf8')
const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)?.[1]
if (!entry) throw new Error('dist/index.html does not load a main-*.js bundle')
const chunks = [...html.matchAll(/href="\.\/assets\/(jsx-runtime-[\w-]+\.js)"/g)].map((m) => m[1])

const APP = 'Simple Harvest'

// "HMC Harvest Manager" stays where it names a file or folder of the Windows package.
const PRODUCT_NAME = /HMC Harvest Manager(?!\\\\|\.bat|\.exe| folder together)/g

function patchFile(file, label, edits) {
  let code = readFileSync(file, 'utf8')
  const before = code
  for (const edit of edits) {
    const pattern = edit.pattern
    const hits =
      typeof pattern === 'string' ? code.split(pattern).length - 1 : (code.match(pattern) || []).length
    if (hits === 0) {
      console.log(`already applied: ${edit.label}`)
      continue
    }
    if (edit.expected != null && hits !== edit.expected) {
      throw new Error(`${edit.label}: expected ${edit.expected} match(es) in ${label}, found ${hits}`)
    }
    code = typeof pattern === 'string' ? code.split(pattern).join(edit.replace) : code.replace(pattern, edit.replace)
    console.log(`patched: ${edit.label} (${hits})`)
  }
  if (code !== before) writeFileSync(file, code)
}

patchFile(indexPath, 'dist/index.html', [
  {
    label: 'HTML title',
    pattern: '<title>HMC Harvest Manager — Kraft Family Dairies</title>',
    replace: `<title>${APP} — Kraft Family Dairies</title>`,
    expected: 1,
  },
])

patchFile(path.join(root, 'dist/assets', entry), entry, [
  { label: 'product name in sidebar, tour, help, document export and help request', pattern: PRODUCT_NAME, replace: APP },
  {
    label: 'help request e-mail subject',
    pattern: '[HMC Help]',
    replace: `[${APP} Help]`,
    expected: 1,
  },
  {
    label: 'progress e-mail help: desktop app name',
    pattern: 'Keep the desktop HMC app open at send time.',
    replace: `Keep the desktop ${APP} app open at send time.`,
    expected: 1,
  },
  {
    label: 'progress e-mail schedule hint: closed',
    pattern: 'OS schedule will also launch a background send if HMC is closed.',
    replace: `OS schedule will also launch a background send if ${APP} is closed.`,
    expected: 1,
  },
  {
    label: 'progress e-mail schedule hint: open',
    pattern: ' Keep HMC open around that time',
    replace: ` Keep ${APP} open around that time`,
    expected: 1,
  },
  {
    label: 'progress e-mail troubleshooting: retry',
    pattern: 'then retry from HMC.',
    replace: `then retry from ${APP}.`,
    expected: 1,
  },
  {
    label: 'progress e-mail troubleshooting: draft',
    pattern: 'If Outlook is missing, HMC opens a draft',
    replace: `If Outlook is missing, ${APP} opens a draft`,
    expected: 1,
  },
])

for (const chunk of chunks) {
  patchFile(path.join(root, 'dist/assets', chunk), chunk, [
    { label: `product name in ${chunk}`, pattern: PRODUCT_NAME, replace: APP },
  ])
}
