#!/usr/bin/env node
/**
 * Fills the High Moisture Corn contract from Company & Access, adds the two
 * optional contract phones to that page, and gives the corn assessment form's
 * starting purchaser the sample phone.
 *
 *   node scripts/patch-main-contract-buyer.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist/assets')
const html = fs.readFileSync(path.join(assets, '../index.html'), 'utf8')
const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
const runtimeName = html.match(/assets\/(jsx-runtime-[\w-]+\.js)/)?.[1]
if (!mainName || !runtimeName) throw new Error('index.html is missing the main bundle or its runtime')

function edit(name, change) {
  const file = path.join(assets, name)
  fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')))
}

function report(label, before, after) {
  console.log(`${before === after ? 'already applied' : 'patched'}: ${label}`)
  return after
}

function once(label, text, from, to) {
  if (text.includes(to)) {
    console.log(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match, found ${count}`)
  console.log(`patched: ${label}`)
  return text.replace(from, () => to)
}

const SAMPLE_PHONE = '(970) 555-0148'

function samplePurchaserPhone(text) {
  const next = text.replace(
    /(name:`Cedar Ridge Grain, LLC`,mailingAddress:`400 Harvest Lane`,cityStateZip:`Harrow Bend, CO 80500`,phone:`)[^`]*`/,
    (_whole, head) => `${head}${SAMPLE_PHONE}\``,
  )
  return report('sample phone on the starting purchaser', text, next)
}

function markContractBody(text) {
  const start = text.indexOf('var _i=`')
  const end = text.indexOf('`', start + 'var _i=`'.length)
  if (start < 0 || end < 0) throw new Error('contract body not found')
  const body = text
    .slice(start, end)
    .replaceAll('Cedar Ridge Grain, LLC', '{{buyerName}}')
    .replaceAll('Attn: Alex Morgan', 'Attn: {{buyerContact}}')
    .replaceAll('400 Harvest Lane', '{{buyerAddress}}')
    .replaceAll('HARROW BEND, CO 80500', '{{buyerCityCaps}}')
    .replaceAll('Harrow Bend, CO 80500', '{{buyerCity}}')
    .replaceAll('(970) 555-0148', '{{buyerPhone}}')
    .replaceAll('(970) 555-0149', '{{buyerPhone2}}')
    .replaceAll('(970) 555-0150', '{{buyerPhone3}}')
  return report('buyer marks in the contract body', text, text.slice(0, start) + body + text.slice(end))
}

const phoneField = (key, label) =>
  `(0,X.jsxs)(\`div\`,{className:\`field\`,children:[(0,X.jsx)(\`label\`,{htmlFor:\`company-${key}\`,children:\`${label}\`}),(0,X.jsx)(\`input\`,{id:\`company-${key}\`,value:e.${key}||\`\`,onChange:e=>n({${key}:e.target.value})})]})`
const phoneInput = '(0,X.jsx)(`input`,{value:e.phone,onChange:e=>n({phone:e.target.value})})]}),'

edit(mainName, (source) => {
  let main = markContractBody(samplePurchaserPhone(source))
  main = once(
    'fill the exported contract from company settings',
    main,
    '`<div class="sheet contract-doc word-exact">${n}</div>`}function wi(',
    '`<div class="sheet contract-doc word-exact">${window.HmcCass.fillBuyerMarkup(n,Y.getState().companyProfile)}</div>`}function wi(',
  )
  main = once(
    'fill the Word contract from company settings',
    main,
    'let a=xr(await i.async(`string`),e,t);return r.file(`word/document.xml`,a)',
    'let a=window.HmcCass.fillBuyerMarkup(xr(await i.async(`string`),e,t),Y.getState().companyProfile);return r.file(`word/document.xml`,a)',
  )
  main = once(
    'second and third contract phone on Company & access',
    main,
    phoneInput,
    `${phoneInput}${phoneField('phone2', 'Second phone (contracts, optional)')},${phoneField('phone3', 'Third phone (contracts, optional)')},`,
  )
  return once(
    'say that contracts use the company identity',
    main,
    'Used as the buyer party on settlement / progress sheets and in email signatures.',
    'Used as the buyer party on contracts, settlement / progress sheets and in email signatures.',
  )
})

edit(runtimeName, (source) =>
  once(
    'blank second and third phone on the starting company',
    source,
    'phone:`(970) 555-0148`,email:`office@cedarridge.example`,contactName:',
    'phone:`(970) 555-0148`,phone2:``,phone3:``,email:`office@cedarridge.example`,contactName:',
  ),
)

// An older copy of the main bundle still ships in the folder.
for (const name of fs.readdirSync(assets)) {
  if (/^main-.*\.js$/.test(name) && name !== mainName) edit(name, samplePurchaserPhone)
}
