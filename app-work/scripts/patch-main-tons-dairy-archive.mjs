#!/usr/bin/env node
/**
 * Three decisions from the 1.20.66 recheck (Stratton, Nov 2026):
 *
 *  1. HMC delivered tons over 60 on one load were typed in pounds. Every way a
 *     load gets its tons (HMC Harvest, the Load audit editor, Scale import, a
 *     season workbook, and the store itself) converts 1,000-120,000 lb to tons
 *     with hmcRuleTons, keeps the pounds on the load as tonsConvertedFromLb, and
 *     says so on screen. A number that is neither is not saved from the forms.
 *  2. Dairy Analytics rows of a pricing option with no CME price show the basis
 *     and the finish $/ton cells blank. The numbers behind them, and every
 *     total, are unchanged.
 *  3. Season Archive: "Snapshot current season" always saves under this
 *     calendar year (the Harvest year box is for workbook imports), does not
 *     save a second identical snapshot of the same year, and its message shows
 *     once, in the card where the button was pressed.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run the other patch scripts first.
 *
 *   node scripts/patch-main-tons-dairy-archive.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')
const require = createRequire(import.meta.url)
const rules = require('../src/cass/hmcRules.cjs')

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
const inChunk = (label, from, to) => {
  chunk = once(label, chunk, from, to, chunkName)
}
const inMain = (label, from, to) => {
  main = once(label, main, from, to, mainName)
}

function share(name, alias) {
  const exported = alias.replace('__', 'hmcShared_')
  if (!chunk.includes(`${name} as ${exported}`)) {
    const exportAt = chunk.lastIndexOf('export{')
    const closeAt = chunk.indexOf('}', exportAt)
    if (exportAt < 0 || closeAt < 0) throw new Error('shared chunk has no export list')
    chunk = `${chunk.slice(0, closeAt)},${name} as ${exported}${chunk.slice(closeAt)}`
    changes.push(`patched: chunk exports ${name}`)
  }
  if (!main.includes(`${exported} as ${alias}`)) {
    const importAt = main.indexOf(`}from"./${chunkName}"`)
    if (importAt < 0) throw new Error('main import of the shared chunk not found')
    main = `${main.slice(0, importAt)},${exported} as ${alias}${main.slice(importAt)}`
    changes.push(`patched: main imports ${name}`)
  }
}

const START = '/*hmc-rules:start*/'
const END = '/*hmc-rules:end*/'
if (!chunk.includes(START)) throw new Error('run patch-main-audit-fixes.mjs first')
{
  const block = `${START}${rules.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n')}${END}`
  const next = chunk.slice(0, chunk.indexOf(START)) + block + chunk.slice(chunk.indexOf(END) + END.length)
  changes.push(next === chunk ? 'already applied: shared rule functions' : 'patched: shared rule functions (refreshed)')
  chunk = next
}
share('hmcRuleTons', '__hrTons')
share('hmcRuleTonsNote', '__hrTonsNote')
share('hmcRuleTonsPatch', '__hrTonsPatch')

/* ------------------------- 1. pounds typed as tons ------------------------ */

const HINT = 'function __tonsHint(v){let t=__hrTonsNote(v);return t?(0,X.jsx)(`div`,{className:`hint`,role:`status`,style:{marginTop:4,color:__hrTons(v).bad?`#b42318`:`#8a5a00`},children:t}):null}'
const LB_NOTE = (v) => `${v}.tonsConvertedFromLb?(0,X.jsx)(\`div\`,{className:\`muted\`,title:__hrTonsNote(${v}.tonsConvertedFromLb),children:\`from \${K(${v}.tonsConvertedFromLb,0)} lb\`}):null`

inMain('store converts pounds when a load is added', 'addLoad:t=>{let r=String(t.ticketNumber??``).trim();', 'addLoad:t=>{t=__hrTonsPatch(null,t);let r=String(t.ticketNumber??``).trim();')
inMain('store converts pounds when a load is changed', 'updateLoad:(t,r)=>{if(r.ticketNumber!=null)', 'updateLoad:(t,r)=>{r=__hrTonsPatch(n().loads.find(e=>e.id===t),r);if(r.ticketNumber!=null)')
inMain(
  'store converts pounds from a scale file',
  'applyScaleTons:t=>{let r=new Map(t.map(e=>[String(e.ticketNumber).trim(),e.deliveredTons]))',
  'applyScaleTons:t=>{t=t.map(e=>__hrTonsPatch(null,e));let __lb=new Map(t.map(e=>[String(e.ticketNumber).trim(),e.tonsConvertedFromLb])),r=new Map(t.map(e=>[String(e.ticketNumber).trim(),e.deliveredTons]))',
)
inMain('scale tons keep the pounds they came from', 'return{...e,deliveredTons:t,tonsFromScale:!0,padDockApplied:n', 'return{...e,deliveredTons:t,tonsFromScale:!0,tonsConvertedFromLb:__lb.get(String(e.ticketNumber).trim())||void 0,padDockApplied:n')
inMain('store converts pounds when loads are loaded from a workbook', 't&&!wt(n,t)&&n.push({...e,ticketNumber:t})', 't&&!wt(n,t)&&n.push(__hrTonsPatch(null,{...e,ticketNumber:t}))')

inMain(
  'HMC Harvest save converts pounds and refuses a number that is neither',
  'let e=Number(y.deliveredTons),t=y.truckingCompanyId?',
  'let __tn=__hrTons(y.deliveredTons);if(__tn.bad){w(__hrTonsNote(y.deliveredTons)),S(``);return}let e=__tn.tons,t=y.truckingCompanyId?',
)
inMain('HMC Harvest save keeps the pounds on the load', 'deliveredTons:Number.isFinite(e)&&e>0?e:0,nightBefore:y.nightBefore,truckingCompanyId:', 'deliveredTons:Number.isFinite(e)&&e>0?e:0,tonsConvertedFromLb:__tn.fromLb||void 0,nightBefore:y.nightBefore,truckingCompanyId:')
inMain('HMC Harvest says the tons were converted', 'w(``),S(`Saved ticket ${c}`)', 'w(``),S((z&&B?`Saved ticket ${c}`:`Saved ticket ${c} under Needs grower / field`)+(__tn.fromLb?`. ${__hrTonsNote(__tn.fromLb)}`:``))')
inMain('HMC Harvest preview uses the converted tons', 'r=Number(y.deliveredTons);return L(', 'r=__hrTons(y.deliveredTons).tons;return L(')
inMain('HMC Harvest shows the conversion under the tons box', 'onChange:e=>ue(`deliveredTons`,e.target.value),placeholder:`32.09`})]})', 'onChange:e=>ue(`deliveredTons`,e.target.value),placeholder:`32.09`}),__tonsHint(y.deliveredTons)]})')

inMain('Load editor reads tons through the pounds rule', 'A=Number(h.deliveredTons),j=', '__tE=__hrTons(h.deliveredTons),A=__tE.tons,j=')
inMain('Load editor refuses a number that is neither', 'if(!h.growerId||!h.contractId){v(`Grower and contract are required.`);return}', 'if(__tE.bad){v(__hrTonsNote(h.deliveredTons));return}if(!h.growerId||!h.contractId){v(`Grower and contract are required.`);return}')
inMain('Load editor keeps the pounds on the load', 'deliveredTons:j,nightBefore:h.nightBefore,notes:h.notes.trim()||void 0}', 'deliveredTons:j,...(__tE.fromLb?{tonsConvertedFromLb:__tE.fromLb}:{}),nightBefore:h.nightBefore,notes:h.notes.trim()||void 0}')
inMain('Load editor shows the conversion under the tons box', 'onChange:e=>F(`deliveredTons`,e.target.value)})]})', 'onChange:e=>F(`deliveredTons`,e.target.value)}),__tonsHint(h.deliveredTons)]})')
inMain('Load audit rows say when tons came from pounds', '(0,X.jsx)(`td`,{children:K(e.load.deliveredTons,2)})', `(0,X.jsxs)(\`td\`,{children:[K(e.load.deliveredTons,2),${LB_NOTE('e.load')}]})`)

inMain('Scale import reads pounds in a tons column as pounds', 'r.push({ticketNumber:o.replace(/\\D/g,``)||o,deliveredTons:Math.round(u*1e3)/1e3,', 'r.push({ticketNumber:o.replace(/\\D/g,``)||o,...__hrTonsPatch(null,{deliveredTons:Math.round(u*1e3)/1e3}),')
inMain('Scale import hands the pounds to the store', 't(a.map(e=>({ticketNumber:e.ticketNumber,deliveredTons:e.deliveredTons})))', 't(a.map(e=>({ticketNumber:e.ticketNumber,deliveredTons:e.deliveredTons,tonsConvertedFromLb:e.tonsConvertedFromLb})))')
inMain(
  'Scale import says how many tons were converted',
  '(skipped ${t.skippedNonHmc} non-HMC rows).`',
  '(skipped ${t.skippedNonHmc} non-HMC rows).${(n=>n?` ${n} ton value${n===1?` was`:`s were`} over 60, so read as pounds and divided by 2,000 (marked below).`:``)(t.hmcRows.filter(e=>e.tonsConvertedFromLb).length)}`',
)
inMain('Scale import table marks converted tons', '(0,X.jsx)(`td`,{children:K(t.deliveredTons,3)})', `(0,X.jsxs)(\`td\`,{children:[K(t.deliveredTons,3),${LB_NOTE('t')}]})`)
inMain('season workbook tons go through the pounds rule', 'foreignMaterial:__hrPct(a[`G${e+1}`]),deliveredTons:n,nightBefore:', 'foreignMaterial:__hrPct(a[`G${e+1}`]),deliveredTons:n,...__hrTonsPatch(null,{deliveredTons:n}),nightBefore:')

/* ------------------------ 2. unpriced Dairy rows -------------------------- */

inChunk('Dairy rows say when the pricing option has no price', 'basis:e.basis||0,totalPerBu:i,', 'basis:e.basis||0,unpriced:!hmcRuleTranchePriced(e),totalPerBu:i,')
const blank = (field) => `e.unpriced?\`\`:q(e.${field})`
inMain('Dairy table leaves the basis blank when unpriced', '(0,X.jsx)(`td`,{children:q(e.basis)})', `(0,X.jsx)(\`td\`,{children:${blank('basis')}})`)
inMain(
  'Dairy table leaves finish $/ton blank when unpriced',
  '(0,X.jsx)(`td`,{children:q(e.finishPerTon)}),(0,X.jsx)(`td`,{children:q(e.finishPerTonAfterShrink)}),(0,X.jsx)(`td`,{children:q(e.shrinkAddPerTon)}),(0,X.jsx)(`td`,{children:q(e.finishPerTonAfterInterest)})',
  ['finishPerTon', 'finishPerTonAfterShrink', 'shrinkAddPerTon', 'finishPerTonAfterInterest'].map((f) => `(0,X.jsx)(\`td\`,{children:${blank(f)}})`).join(','),
)
inMain('Dairy sheet leaves the basis blank when unpriced', 'q(e.cmePrice),q(e.basis),q(e.totalPerBu),K(e.perLb,4)', `q(e.cmePrice),${blank('basis')},q(e.totalPerBu),K(e.perLb,4)`)
inMain(
  'Dairy sheet leaves finish $/ton blank when unpriced',
  'q(e.finishPerTon),q(e.finishPerTonAfterShrink),q(e.shrinkAddPerTon),q(e.finishPerTonAfterInterest),K(e.dmPerLbBeforeShrink,4)',
  `${['finishPerTon', 'finishPerTonAfterShrink', 'shrinkAddPerTon', 'finishPerTonAfterInterest'].map(blank).join(',')},K(e.dmPerLbBeforeShrink,4)`,
)

/* --------------------------- 3. Season Archive ---------------------------- */

inMain('archive page helpers', 'function rC(){let e=Y(e=>e.seasonArchives)', `var __arcAt=\`top\`;${HINT}function rC(){let e=Y(e=>e.seasonArchives)`)
inMain(
  'snapshot saves under this calendar year, once per identical season',
  'function w(){let e=_.trim()||tC(void 0,i)||String(new Date().getFullYear()),o=nC({harvestYear:e,label:`Snapshot ${e}`,notes:`Manual snapshot of live workspace + dairy parameters`,dairySettings:t,growers:n,contracts:r,loads:i});a(o),b(o.id),m(`Snapshotted live season as ${e} (${n.length} growers, ${i.length} loads).`)}',
  'function w(){let __yr=String(new Date().getFullYear()),__typed=_.trim(),o=nC({harvestYear:__yr,label:`Snapshot ${__yr}`,notes:`Manual snapshot of live workspace + dairy parameters`,dairySettings:t,growers:n,contracts:r,loads:i}),__key=s=>JSON.stringify([s.dairySettings,s.growers,s.contracts,s.loads]),__same=e.find(s=>s.harvestYear===__yr&&!s.sourceFileName&&__key(s)===__key(o)),__note=__typed&&__typed!==__yr?` The Harvest year box (${__typed}) is only for workbook imports; a snapshot of the live season is always saved under ${__yr}.`:``;__arcAt=`top`;if(__same){b(__same.id),m(`Nothing new to save: the ${__yr} snapshot from ${new Date(__same.archivedAt).toLocaleString()} already has these ${n.length} growers and ${i.length} loads.${__note}`);return}a(o),b(o.id),m(`Snapshotted live season as ${__yr} (${n.length} growers, ${i.length} loads).${__note}`)}',
)
inMain('workbook import message shows in the import card', 'async function C(e,n){if(e){f(!0),g(``),m(``);', 'async function C(e,n){if(e){__arcAt=`top`,f(!0),g(``),m(``);')
inMain('recall message shows in the archive card', 'function T(){if(!x)return;let e=s(x.id);m(', 'function T(){if(!x)return;let e=s(x.id);__arcAt=`detail`;m(')
inMain('apply parameters message shows in the archive card', 'function E(){x&&(l(x.dairySettings),m(', 'function E(){x&&(l(x.dairySettings),__arcAt=`detail`,m(')
inMain(
  'import card shows only its own message',
  'p?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:p}):null,(0,X.jsx)(`p`,{className:`muted`,style:{marginBottom:0},children:`Archive import keeps',
  'p&&__arcAt!==`detail`?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:p}):null,(0,X.jsx)(`p`,{className:`muted`,style:{marginBottom:0},children:`Archive import keeps',
)
inMain(
  'archive card shows only its own message',
  'p?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:p}):null,(0,X.jsx)(`h3`,{className:`section-title`,style:{marginTop:24},children:`Growers in archive`})',
  'p&&__arcAt===`detail`?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:p}):null,(0,X.jsx)(`h3`,{className:`section-title`,style:{marginTop:24},children:`Growers in archive`})',
)
inMain(
  'archived years list shows when each was saved',
  'children:[e.growers.length,` growers · `,e.loads.length,` loads`]',
  'children:[e.growers.length,` growers · `,e.loads.length,` loads · `,new Date(e.archivedAt).toLocaleString([],{month:`short`,day:`numeric`,year:`numeric`,hour:`numeric`,minute:`2-digit`})]',
)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
