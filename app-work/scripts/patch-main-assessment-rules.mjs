#!/usr/bin/env node
/**
 * Lets each High Moisture Corn load carry its own state assessment rule in the
 * built main bundle and shared chunk.
 *
 *  - shared chunk (jsx-runtime-*.js):
 *      - `hmcStateAssessment` asks `checkoff.hmcAssessment` and passes the loads,
 *        so a paid load keeps the assessment it was paid at.
 *      - the label used before the state is known no longer says Colorado 1 cent.
 *  - main bundle (main-*.js):
 *      - the same for its Colorado 1 cent texts.
 *      - the assessment forms are figured again when the company profile changes,
 *        and a silage form lists tons.
 *      - texts every state sees no longer name Colorado or its assessment.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-assessment-rules.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainName = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)?.[1]
if (!mainName) throw new Error('dist/index.html does not load a main-*.js bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')
const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
if (!chunkName) throw new Error('main bundle does not import the shared chunk')
const chunkPath = path.join(dist, 'assets', chunkName)
let chunk = fs.readFileSync(chunkPath, 'utf8')

const changes = []

function once(label, text, done, from, to, file) {
  if (text.includes(done)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}

const inChunk = (label, done, from, to) => { chunk = once(`chunk: ${label}`, chunk, done, from, to, chunkName) }
const inMain = (label, done, from, to) => { main = once(`main: ${label}`, main, done, from, to, mainName) }

inChunk(
  'each load is charged at its own rule',
  'if(c&&c.hmcAssessment)return c.hmcAssessment(',
  'function hmcStateAssessment(bu,tranches,singlePrice,premium){let c=typeof globalThis<`u`&&globalThis.HmcCass&&globalThis.HmcCass.checkoff;',
  'function hmcStateAssessment(bu,tranches,singlePrice,premium,items){let c=typeof globalThis<`u`&&globalThis.HmcCass&&globalThis.HmcCass.checkoff;if(c&&c.hmcAssessment)return c.hmcAssessment({items:items||[{load:null,bushels:bu}],bushels:bu,gross:()=>hmcRuleBlend(tranches,singlePrice,bu,premium,0).gross});',
)
inChunk(
  'calculateLoad names the load',
  '[{load:e.assessmentLoad,bushels:l}]',
  'f=hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d-__dk.qualityDock)',
  'f=hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d-__dk.qualityDock,[{load:e.assessmentLoad,bushels:l}])',
)
inChunk('Dairy Analytics keeps the loads of a contract', 'xe(t.tranches[0]):0,__al=[];', 'let __qd=0,i=0,a=0,o=0,s=0,c=0,l=0,u=0,d=0,f=t.tranches[0]?xe(t.tranches[0]):0;', 'let __qd=0,i=0,a=0,o=0,s=0,c=0,l=0,u=0,d=0,f=t.tranches[0]?xe(t.tranches[0]):0,__al=[];')
inChunk('Dairy Analytics collects the bushels of each load', '__al.push(', 'o+=e.correctedBushels,l+=e.premiumPerLoad,__qd+=e.qualityDock,', 'o+=e.correctedBushels,__al.push({load:p,bushels:e.correctedBushels}),l+=e.premiumPerLoad,__qd+=e.qualityDock,')
inChunk('Dairy Analytics returns the loads', 'pullOut:d,assessed:__al}', 'premium:l,qualityDock:__qd,padDock:u,pullOut:d}', 'premium:l,qualityDock:__qd,padDock:u,pullOut:d,assessed:__al}')
inChunk('Dairy Analytics passes the loads', 'l.premium-l.qualityDock,l.assessed)', 'y=hmcStateAssessment(l.correctedBushels,t.tranches,0,l.premium-l.qualityDock)', 'y=hmcStateAssessment(l.correctedBushels,t.tranches,0,l.premium-l.qualityDock,l.assessed)')
inChunk('settlement label before the state is known', 'c.settlementLineLabel(c.getActiveConfig()):`State corn assessment total`', 'c.settlementLineLabel(c.getActiveConfig()):`Colorado Corn Assessment $0.01/Bushel total`', 'c.settlementLineLabel(c.getActiveConfig()):`State corn assessment total`')

inMain('Load audit heading before the state is known', '`${c.assessmentName} (${c.rateLabel})`:`State corn assessment`', '`${c.assessmentName} (${c.rateLabel})`:`Colorado Corn Assessment −$0.01/bu`', '`${c.assessmentName} (${c.rateLabel})`:`State corn assessment`')
inMain('Harvest Day hint before the state is known', 'rateHint(window.HmcCass.checkoff.getActiveConfig()):`Per corrected bushel`', 'rateHint(window.HmcCass.checkoff.getActiveConfig()):`−$0.01 / corrected bu`', 'rateHint(window.HmcCass.checkoff.getActiveConfig()):`Per corrected bushel`')
inMain(
  'CARF text takes the rate from the state',
  'assessment ${window.HmcCass?.checkoff?.formatPerBu',
  'corrected bushels × payout %, assessment $0.01/bu)',
  'corrected bushels × payout %, assessment ${window.HmcCass?.checkoff?.formatPerBu?.(__ccState?.ratePerBu)??`per`}/bu)',
)
inMain('assessment forms follow the company profile', '[e,t,n,h?.state].concat([h])', 'nt(e,t,n),[e,t,n,h?.state]);(0,J.useEffect)', 'nt(e,t,n),[e,t,n,h?.state].concat([h]));(0,J.useEffect)')
inMain('a silage form lists tons', 'e.units===`ton`?` tons ·`', 'K(e.totalBushels,0),` bu ·`,` `,q(e.totalAssessment)', 'K(e.totalBushels,0),e.units===`ton`?` tons ·`:` bu ·`,` `,q(e.totalAssessment)')

/** Colorado wording that every state sees. Each text is replaced wherever it stands. */
const wording = [
  ['and monthly Colorado Corn Assessment (CARF) forms.`', 'and the state corn assessment forms.`'],
  ['` — monthly Colorado Corn Assessment (CARF) forms for state remittance`', '` — monthly state corn assessment forms for remittance`'],
  ['label:`CARF (Colorado Corn Assessment)`', 'label:`State corn assessment forms`'],
  ['`Open Settlements — Colorado Corn Assessment (CARF).`', '`Open Settlements and scroll to the state corn assessment.`'],
  ['CCA purchaser details are admin-only', 'Purchaser details are admin-only'],
  ['`CCA purchaser information', '`Assessment purchaser information'],
  ["check and sent to the Colorado Corn Promotion Council. It is not your cost", "check and sent to the state corn board. It is not your cost"],
  ['The assessment goes to the Colorado Corn Promotion Council, not to you', 'The assessment goes to the state corn board, not to you'],
  ['children:[`CCA `,q(V.cca)', 'children:[`State assessment `,q(V.cca)'],
  ['` after CCA`', '` after the state assessment`'],
  ['title:`Net grower payout after CCA`', 'title:`Net grower payout after the state assessment`'],
]
for (const [from, to] of wording) {
  if (main.includes(from)) {
    main = main.split(from).join(to)
    changes.push(`patched: wording: ${to}`)
  } else if (main.includes(to)) changes.push(`already applied: wording: ${to}`)
  else throw new Error(`wording not found: ${from}`)
}

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
