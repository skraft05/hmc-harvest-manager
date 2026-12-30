#!/usr/bin/env node
/**
 * High moisture corn pays one figure everywhere.
 *
 * - Dairy Analytics takes out the state's corn checkoff, the same as the
 *   settlement, in place of a fixed 1 cent a bushel.
 * - The load sheet marks the loads the settlement holds off the check (over the
 *   contracted bushels) as HELD and leaves them out of its totals. The walk
 *   (hmcRuleOverContract) lives in src/cass/hmcRules.cjs.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run the older patch scripts first.
 *
 *   node scripts/patch-main-hmc-one-pay-figure.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const assets = path.join(here, '../dist/assets')
const rules = createRequire(import.meta.url)('../src/cass/hmcRules.cjs')

const mainName = fs.readFileSync(path.join(here, '../dist/index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const chunkName = fs.readFileSync(path.join(assets, mainName), 'utf8').match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
if (!chunkName) throw new Error('main bundle does not import the shared chunk')
const chunkPath = path.join(assets, chunkName)
let chunk = fs.readFileSync(chunkPath, 'utf8')

const START = '/*hmc-rules:start*/'
const END = '/*hmc-rules:end*/'
if (!chunk.includes(START)) throw new Error('run patch-main-audit-fixes.mjs first')
const block = `${START}${rules.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n')}${END}`
chunk = chunk.slice(0, chunk.indexOf(START)) + block + chunk.slice(chunk.indexOf(END) + END.length)

const edits = [
  ['Dairy Analytics uses the state checkoff', 'y=m*ne,__qk=l.qualityDock*n,b=i*m+v-__qk', 'y=hmcStateAssessment(l.correctedBushels,t.tranches,0,l.premium-l.qualityDock)*n,__qk=l.qualityDock*n,b=i*m+v-__qk', 'l.premium-l.qualityDock,l.assessed)*n,__qk='],
  [
    'load sheets know which loads are held',
    'function hmcLoadSheets(e,t,n,r,f){[t,n]=hmcRulePaidView(t,n);let a=t.filter(c=>n.some(l=>l.contractId===c.id)).map(c=>Zt(e,c,n.filter(l=>l.contractId===c.id),r,f)).join(``),o=n.filter(l=>!t.some(c=>c.id===l.contractId));return n.length?a+(o.length?Zt(e,null,o,r,f):``):``}',
    'function hmcLoadSheets(e,t,n,r,f){[t,n]=hmcRulePaidView(t,n);let h=hmcRuleOverContract(t,n,l=>Kt(l,t.find(c=>c.id===l.contractId)||null).correctedBushels),a=t.filter(c=>n.some(l=>l.contractId===c.id)).map(c=>Zt(e,c,n.filter(l=>l.contractId===c.id),r,f,h)).join(``),o=n.filter(l=>!t.some(c=>c.id===l.contractId));return n.length?a+(o.length?Zt(e,null,o,r,f,h):``):``}',
  ],
  ['load sheet takes the held loads', 'function Zt(e,t,n,r=zt,__f={}){', 'function Zt(e,t,n,r=zt,__f={},__h=new Set){'],
  [
    'load sheet row says HELD',
    '<td class="n">${n.unpriced?`—`:T(n.netPayout)}${hmcRuleDockText(n)?`<br/><small>${D(hmcRuleDockText(n))}</small>`:``}</td>\n      </tr>`}).join(``),o=n.reduce((e,n)=>{let r=',
    '<td class="n">${__h.has(e)?`HELD`:n.unpriced?`—`:T(n.netPayout)}${hmcRuleDockText(n)?`<br/><small>${D(hmcRuleDockText(n))}</small>`:``}</td>\n      </tr>`}).join(``),o=n.reduce((e,n)=>{if(__h.has(n))return e;let r=',
  ],
  [
    'load sheet lists the held loads under the totals',
    '<td class="n"><strong>${T(me(o.net-o.fee))}</strong></td>\n        </tr>\n      </tfoot>',
    '<td class="n"><strong>${T(me(o.net-o.fee))}</strong></td>\n        </tr>${n.some(e=>__h.has(e))?`<tr><td colspan="21">HELD loads are over the contracted bushels. They are held off the check and are not in the totals: ${n.filter(e=>__h.has(e)).length} load(s).</td></tr>`:``}\n      </tfoot>',
  ],
]
for (const [label, from, to, done] of edits) {
  if (chunk.includes(to) || (done && chunk.includes(done))) {
    console.log(`already applied: ${label}`)
    continue
  }
  const count = chunk.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${chunkName}, found ${count}`)
  chunk = chunk.replace(from, () => to)
  console.log(`patched: ${label}`)
}
fs.writeFileSync(chunkPath, chunk)
