#!/usr/bin/env node
/**
 * Shows the copyright notice at the bottom of each page, and in the Help footer.
 * It is not in the sidebar, and there is no copyright page.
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

const ancientSidebar = '(0,X.jsxs)(`span`,{className:`nav-version`,children:[`© `,Mn,` `,jn]})'
if (main.includes(ancientSidebar)) {
  main = once(
    'old sidebar copyright span uses the notice',
    main,
    ancientSidebar,
    '(0,X.jsx)(`span`,{className:`nav-version`,children:Nn})',
  )
} else {
  changes.push('already applied: old sidebar copyright span uses the notice')
}

const sidebarNotice = ',(0,X.jsx)(`br`,{}),(0,X.jsx)(`span`,{className:`nav-version`,children:Nn})'
if (main.includes(sidebarNotice)) {
  const count = main.split(sidebarNotice).length - 1
  if (count !== 1) throw new Error(`sidebar copyright: expected exactly one match in ${mainName}, found ${count}`)
  main = main.replace(sidebarNotice, '')
  changes.push('patched: copyright leaves the sidebar')
} else {
  changes.push('already applied: copyright leaves the sidebar')
}

const pageFooter = '(0,X.jsx)(`footer`,{className:`page-copyright`,children:Nn})'
const oldMain = '(0,X.jsx)(`main`,{className:`main`,children:(__hmcDemo&&(__hmcDemo.pending||__hmcDemo.locked))?(__hmcDemo.locked?(0,X.jsx)(__hmcDemoLock,{s:__hmcDemo,setDemo:__hmcSetDemo}):null):e})'
const newMain = '(0,X.jsxs)(`main`,{className:`main`,children:[(0,X.jsx)(`div`,{className:`page-stage`,children:(__hmcDemo&&(__hmcDemo.pending||__hmcDemo.locked))?(__hmcDemo.locked?(0,X.jsx)(__hmcDemoLock,{s:__hmcDemo,setDemo:__hmcSetDemo}):null):e}),' + pageFooter + ']})'
if (main.includes(pageFooter) || main.includes('className:`page-copyright`,children:Nn')) {
  changes.push('already applied: copyright at the bottom of each page')
} else if (main.includes(oldMain)) {
  const count = main.split(oldMain).length - 1
  if (count !== 1) throw new Error(`page footer: expected exactly one main shell in ${mainName}, found ${count}`)
  main = main.replace(oldMain, () => newMain)
  changes.push('patched: copyright at the bottom of each page')
} else {
  throw new Error('could not place the copyright footer on the page shell in ' + mainName)
}

if (main.includes('nav-version`,children:Nn')) {
  throw new Error('copyright notice is still in the sidebar')
}
if (main.includes('label:`Copyright`')) {
  throw new Error('a copyright page was added')
}
if (!main.includes('className:`page-copyright`,children:Nn')) {
  throw new Error('copyright notice is not at the bottom of the page')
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
