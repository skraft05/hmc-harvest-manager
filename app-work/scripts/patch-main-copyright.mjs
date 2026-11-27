#!/usr/bin/env node
/**
 * Shows the copyright notice next to the sidebar version and in the Help footer.
 *
 * Exact text: © 2026 Stratton Kraft
 *
 * Safe to run more than once (idempotent no-op once applied).
 * Usage: node scripts/patch-main-copyright.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const NOTICE = '© 2026 Stratton Kraft'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')

const changes = []

function once(label, text, from, to) {
  if (text.includes(to)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}

main = once(
  'help footer copyright text',
  main,
  'var jn=`Stratton Roy Kraft`,Mn=2026,Nn=`© ${Mn} ${jn}. All rights reserved.`',
  'var Nn=`' + NOTICE + '`',
)

main = once(
  'sidebar copyright line under the version',
  main,
  '(0,X.jsxs)(`span`,{className:`nav-version`,children:[`© `,Mn,` `,jn]})',
  '(0,X.jsx)(`span`,{className:`nav-version`,children:Nn})',
)

if (!main.includes('children:[`v`,zn]}),(0,X.jsx)(`br`,{}),(0,X.jsx)(`span`,{className:`nav-version`,children:Nn})')) {
  throw new Error('sidebar version line is not followed by the copyright notice')
}
if (!main.includes('children:[`App v`,zn') || !main.includes(',children:Nn})')) {
  throw new Error('Help footer no longer shows the copyright notice under the app version')
}
if (main.includes('Stratton Roy Kraft') || main.includes('All rights reserved')) {
  throw new Error('old copyright wording is still in ' + mainName)
}
if (!main.includes('Nn=`' + NOTICE + '`')) {
  throw new Error('copyright notice text is missing from ' + mainName)
}

if (main !== fs.readFileSync(mainPath, 'utf8')) fs.writeFileSync(mainPath, main)
for (const line of changes) console.log(line)
