#!/usr/bin/env node
/**
 * Board prices locked on the day a High Moisture Corn contract is signed
 * (src/cass/priceLock.cjs), in the screens that live only in the main bundle:
 *
 *  - paid loads keep the pricing they were paid on (hmcRulePaidView) on
 *    Settlements, the settlement and load sheets, Reports, the Load audit and the
 *    recent loads list,
 *  - a new contract starts as an unsigned offer,
 *  - the CME price of a signed contract is not typed over in its pricing row,
 *  - the printed contract, on paper and in Word, shows the locked prices and the
 *    signing date, marks an unsigned offer's prices "(not locked)", and leaves a
 *    blank where there is no price.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run patch-main-audit-fixes.mjs first: it copies
 * the shared rules into the chunk.
 *
 *   node scripts/patch-main-price-lock.mjs
 */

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
const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
if (!chunkName) throw new Error('main bundle does not import the shared chunk')
const chunkPath = path.join(dist, 'assets', chunkName)
let chunk = fs.readFileSync(chunkPath, 'utf8')

const changes = []

function once(label, text, from, to, file) {
  if (text.includes(to)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}

/* ------------------------------ shared chunk ------------------------------ */

if (!chunk.includes('function hmcRulePaidView(')) throw new Error('run patch-main-audit-fixes.mjs first: the shared chunk has no hmcRulePaidView')

for (const [label, head] of [
  ['settlement figures', 'function It(e,t,n,r){'],
  ['settlement sheet', 'function an(e,t,n,r={}){'],
  ['load sheets', 'function hmcLoadSheets(e,t,n,r,f){'],
]) {
  chunk = once(`${label}: paid loads keep their pricing`, chunk, head, `${head}[t,n]=hmcRulePaidView(t,n);`, chunkName)
}

// Beside the first shared rules, not at the end of the list: the archived grower
// portal is restored against the end of it.
chunk = once(
  'shared chunk exports',
  chunk,
  ',hmcRulePadDock as hmcRulePad,',
  ',hmcRulePaidView as hmcRulePaid,hmcRulePaidContract as hmcRulePaidOn,hmcRulePadDock as hmcRulePad,',
  chunkName,
)

/* ------------------------------- main bundle ------------------------------ */

main = once('main imports', main, ',hmcRulePad as __hrPad,', ',hmcRulePaid as __hrPaid,hmcRulePaidOn as __hrPaidOn,hmcRulePad as __hrPad,', mainName)

const CME_INPUT = '(0,X.jsx)(`label`,{children:`CME $/bu`}),(0,X.jsx)(`input`,{type:`number`,step:`0.001`,value:e.cmePrice||``,'
const SIGNED = 'window.HmcCass?.cme?.isSigned?.(W)'
const print = (grower, contract) => `[${grower},${contract}]=globalThis.HmcCass?.cme?.printParts?.(${grower},${contract})??[${grower},${contract}];`

const edits = [
  [
    'Settlements: paid loads keep their pricing',
    'k=t.filter(e=>e.growerId===D),A=n.filter(e=>e.growerId===D),j=k[0]',
    '[k,A]=__hrPaid(t.filter(e=>e.growerId===D),n.filter(e=>e.growerId===D)),j=k[0]',
  ],
  [
    'Load audit: paid loads keep their pricing',
    'i=t.find(e=>e.id===n.contractId&&e.growerId===n.growerId)??null',
    'i=__hrPaidOn(t.find(e=>e.id===n.contractId&&e.growerId===n.growerId)??null,n)',
  ],
  [
    'Recent loads: paid loads keep their pricing',
    'n=t.find(t=>t.id===e.contractId&&t.growerId===e.growerId)??null',
    'n=__hrPaidOn(t.find(t=>t.id===e.contractId&&t.growerId===e.growerId)??null,e)',
  ],
  [
    'New contracts start unsigned',
    'contractAdditions:``,active:!0,harvestYear:String(new Date().getFullYear())}}',
    'contractAdditions:``,active:!0,harvestYear:String(new Date().getFullYear()),priceLock:{v:1,rev:0,status:`open`}}}',
  ],
  [
    'The CME price of a signed contract is read-only in its pricing row',
    CME_INPUT,
    CME_INPUT.replace('`CME $/bu`}', `${SIGNED}?\`CME $/bu (locked)\`:\`CME $/bu\`}`).replace('type:', `disabled:!!${SIGNED},type:`),
  ],
  ['Printed contract uses the locked prices', 'function Ci(e,t){let n=_i;', `function Ci(e,t){${print('e', 't')}let n=_i;`],
  ['Printed contract date keeps its own year', '`this ${vi(r)} day of ${vi(i)} 2026`', '`this ${vi(r)} day of ${vi(i)} ${vi(t[1])}`'],
  [
    'Printed contract, options 1 to 5',
    'function bi(e,t,n,r){if(!r)return e;let i=ae(r),a=i*ue,o=K(r.cmePrice,3),',
    'function bi(e,t,n,r){if(!r)return e;if(r.boardOnly)return e.replace(RegExp(`<p>Option ${t}\\\\)[\\\\s\\\\S]*?</p>`),e=>e.replace(/(CME board \\$)[\\s_]*/,(e,t)=>`${t} ${vi(r.cmeText)} `));let i=ae(r),a=i*ue,o=r.noPrice?`________`:r.cmeText??K(r.cmePrice,3),',
  ],
  [
    'Printed contract, options 1 to 5 with no price',
    '$ ${vi(K(i,2))} /bu = $ ${vi(K(a,2))} / ton, delivered corrected to 15.5% moisture: ${f}',
    '$ ${vi(r.noPrice?`________`:K(i,2))} /bu = $ ${vi(r.noPrice?`________`:K(a,2))} / ton, delivered corrected to 15.5% moisture: ${f}',
  ],
  [
    'Printed contract, option 6',
    'signing $ ${vi(K(r.cmePrice,3))} /BU+ Basis $ ${vi(K(r.basis,3))} = ${vi(K(i,2))} /bu  = $ ${vi(K(a,2))} / ton',
    'signing $ ${vi(r.noPrice?`________`:r.cmeText??K(r.cmePrice,3))} /BU+ Basis $ ${vi(K(r.basis,3))} = ${vi(r.noPrice?`________`:K(i,2))} /bu  = $ ${vi(r.noPrice?`________`:K(a,2))} / ton',
  ],
  ['Word contract uses the locked prices', 'function xr(e,t,n){let r=ar(e);', `function xr(e,t,n){${print('t', 'n')}let r=ar(e);`],
  ['Word contract date keeps its own year', 'return t?{day:String(Number(t[3])),month:[`January`', 'return t?{year:t[1],day:String(Number(t[3])),month:[`January`'],
  ['Word contract date line', '`this ${o.day} day of ${o.month} 2026`', '`this ${o.day} day of ${o.month} ${o.year}`'],
  [
    'Word contract, options 1 to 5',
    'function br(e,t,n,r){if(!r)return t;let i=ae(r),a=i*ue,o=K(r.cmePrice,3),',
    // the option is shadowed further down, where the totals are filled: r0 keeps "no price" in reach
    'function br(e,t,n,r){if(!r)return t;let r0=r.noPrice,i=ae(r),a=i*ue,o=r.noPrice?``:r.cmeText??K(r.cmePrice,3),',
  ],
  [
    'Word contract, a locked month the contract does not price from',
    'hr(e,n,n+l[2].length,_r(o,l[2].length)),t=e.map(e=>e.text).join(``)}{let r=RegExp(',
    'hr(e,n,n+l[2].length,_r(o,l[2].length)),t=e.map(e=>e.text).join(``)}if(r.boardOnly)return t;{let r=RegExp(',
  ],
  ['Word contract, no price per bushel', '_r(K(i,2),o[1].length)', '_r(r0?``:K(i,2),o[1].length)'],
  ['Word contract, no price per ton', '_r(K(a,2),c[1].length)', '_r(r0?``:K(a,2),c[1].length)'],
  ['Word contract, option 6 price', '_r(K(e.cmePrice,3),r[2].length)', '_r(e.noPrice?``:e.cmeText??K(e.cmePrice,3),r[2].length)'],
  ['Word contract, option 6 per bushel', '_r(K(t,2),c[2].length)', '_r(e.noPrice?``:K(t,2),c[2].length)'],
  ['Word contract, option 6 per ton', 'let e=s.exec(a);if(e&&e.index!=null){let t=e.index+e[1].length+e[2].length+e[3].length;hr(i,t,t+e[4].length,_r(K(n,2),e[4].length))', 'let r=s.exec(a);if(r&&r.index!=null){let t=r.index+r[1].length+r[2].length+r[3].length;hr(i,t,t+r[4].length,_r(e.noPrice?``:K(n,2),r[4].length))'],
]

for (const edit of edits) {
  main = once(edit[0], main, edit[1], edit[2], mainName)
}

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
