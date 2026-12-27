#!/usr/bin/env node
/**
 * The High Moisture Corn load form and the Load audit editor, in the parts that
 * live only in the main bundle:
 *
 *  - a moisture that cannot be right stops before the save (moistureLimits.cjs),
 *    and the box no longer suggests typing a fraction,
 *  - no grower is chosen when the app opens, and a grower with two or more
 *    contracts asks which one,
 *  - the form has date and time boxes that show now until someone types
 *    (arrival.cjs),
 *  - what the form keeps from load to load is in one bold line beside Save.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run it after patch-main-contract-safety.mjs.
 *
 *   node scripts/patch-main-load-entry.mjs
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

const changes = []

function once(label, from, to) {
  if (main.includes(to)) {
    changes.push(`already applied: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  changes.push(`patched: ${label}`)
  main = main.replace(from, () => to)
}

const edits = [
  ['form values', 'driverId:``};function as(', 'driverId:``,date:``,timeArrived:``};function as('],
  [
    'grower chosen on this form',
    '__r0=Y(e=>e.selectedGrowerId),__i0=Y(e=>e.setSelectedGrowerId),r=__dc?',
    '[__r0,__pg]=window.HmcCass.useHarvestGrower(`hmc`),__sg=Y(e=>e.setSelectedGrowerId),__i0=e=>{__pg(e),__sg(e)},r=__dc?',
  ],
  [
    'no first grower, and the contract is asked',
    'z=r??R[0]?.id??e[0]?.id??null,B=t.filter(e=>e.growerId===z&&e.active!==!1)[0],',
    'z=R.some(e=>e.id===r)?r:null,__cs=t.filter(e=>e.growerId===z&&e.active!==!1),[__cid,__scid]=(0,J.useState)(``),[__mb,__smb]=(0,J.useState)(!0),__two=!__dc&&__cs.length>1,B=__two?__cs.find(e=>e.id===__cid):__cs[0],__at=window.HmcCass.arrival.shown(y.date,y.timeArrived),__mp=window.HmcCass.moistureProblem(y.testedMoisture,__dc?__dc.commodity:`hmc`),',
  ],
  [
    'no pay figures for an impossible moisture',
    'G?(0,X.jsxs)(`div`,{className:`results-strip`,children:[(0,X.jsxs)(`div`,{className:`result-cell`,children:[(0,X.jsx)(`div`,{className:`label`,children:G.correctedTonsLabel',
    'G&&!__mp?(0,X.jsxs)(`div`,{className:`results-strip`,children:[(0,X.jsxs)(`div`,{className:`result-cell`,children:[(0,X.jsx)(`div`,{className:`label`,children:G.correctedTonsLabel',
  ],
  [
    'checks before the save',
    'function me(){if(!ne)return;',
    'function __me(){let __stop=__mp||(__two&&!B?`Choose which contract this load belongs to. This grower has ${__cs.length} High Moisture Corn contracts.`:``)||window.HmcCass.arrival.problem(y.date,y.timeArrived);if(__stop){w(__stop),S(``);return}me()}function me(){if(!ne)return;',
  ],
  [
    'date and time saved from the boxes',
    '{ticketNumber:__tk,fieldId:y.fieldId.trim(),testedBushelWeight:',
    '{ticketNumber:__tk,...window.HmcCass.arrival.stamp(y.date,y.timeArrived),fieldId:y.fieldId.trim(),testedBushelWeight:',
  ],
  ['a past date stays for the next load', 'b(e=>({...is,nightBefore:!1,fieldId:e.fieldId,', 'b(e=>({...is,date:window.HmcCass.arrival.nextDate(e.date),nightBefore:!1,fieldId:e.fieldId,'],
  [
    'contract picker',
    'children:`New load`}),(0,X.jsxs)(`div`,{className:`field-grid cols-2`,children:[',
    'children:`New load`}),__two?(0,X.jsxs)(`div`,{className:`field`,style:{marginBottom:16},children:[(0,X.jsx)(`label`,{htmlFor:`loadContract`,children:`Contract`}),(0,X.jsxs)(`select`,{id:`loadContract`,className:`big`,value:B?.id??``,onChange:e=>{__scid(e.target.value),S(``),w(``)},style:{fontSize:`1.1rem`,fontWeight:600},children:[(0,X.jsx)(`option`,{value:``,children:`Choose a contract`}),__cs.map(e=>(0,X.jsx)(`option`,{value:e.id,children:e.name||`Contract`},e.id))]})]}):null,(0,X.jsxs)(`div`,{className:`field-grid cols-2`,children:[',
  ],
  [
    'moisture box',
    'onChange:e=>ue(`testedMoisture`,e.target.value),placeholder:`24.7 or 0.247`})]})',
    'onChange:e=>ue(`testedMoisture`,e.target.value),onFocus:()=>__smb(!1),onBlur:()=>__smb(!0),"aria-invalid":__mb&&!!__mp,placeholder:`24.7`}),__mb&&__mp&&C!==__mp?(0,X.jsx)(`div`,{className:`banner bad`,role:`alert`,"data-moisture-problem":`1`,style:{marginTop:8},children:__mp}):null]})',
  ],
  [
    'date and time boxes',
    'the office picks dock or reject on the Load audit. Docked until then.`}):null]})]})',
    'the office picks dock or reject on the Load audit. Docked until then.`}):null]})]}),(0,X.jsxs)(`div`,{className:`field-grid cols-2`,style:{marginTop:16},children:[(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{htmlFor:`loadDate`,children:`Date`}),(0,X.jsx)(`input`,{id:`loadDate`,type:`date`,value:__at.date,onChange:e=>ue(`date`,e.target.value)})]}),(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{htmlFor:`loadTime`,children:`Time arrived`}),(0,X.jsx)(`input`,{id:`loadTime`,type:`time`,value:__at.time,onChange:e=>ue(`timeArrived`,e.target.value)})]})]})',
  ],
  ['held hint', '!z||!B?(0,X.jsx)(`p`,{className:`muted`,"data-hmc-held-hint"', '!z||!B&&!__two?(0,X.jsx)(`p`,{className:`muted`,"data-hmc-held-hint"'],
  [
    'kept values beside Save',
    '(0,X.jsxs)(`div`,{className:`btn-row`,children:[(0,X.jsx)(`button`,{type:`button`,className:`btn btn-primary`,disabled:!ne,onClick:me,children:z&&B?`Save load`',
    '(0,X.jsx)(`p`,{"data-hmc-kept":`1`,style:{margin:`16px 0 0`},children:(0,X.jsxs)(`strong`,{children:[`This load: `,[z?St(e,z):`no grower`,B?.name||(__two?`contract not chosen`:``),y.fieldId&&ve(y.fieldId),St(f,y.truckingCompanyId),ce&&`truck ${ce.truckNumber}`,St(m,y.driverId),y.date&&new Date(`${y.date}T12:00`).toLocaleDateString(`en-US`,{month:`short`,day:`numeric`,year:`numeric`})].filter(Boolean).join(` · `)]})}),(0,X.jsxs)(`div`,{className:`btn-row`,children:[(0,X.jsx)(`button`,{type:`button`,className:`btn btn-primary`,disabled:!ne,onClick:__me,children:z&&(B||__two)?`Save load`',
  ],
  ['recent loads heading', 'children:e.find(e=>e.id===z)?.name??`Grower`})]}),re.length', 'children:e.find(e=>e.id===z)?.name??`All growers`})]}),re.length'],
  [
    'Load audit editor: moisture check',
    'v(`Enter moisture and bushel weight (field and tons are optional).`);return}let n=h.truckingCompanyId',
    'v(`Enter moisture and bushel weight (field and tons are optional).`);return}let __mp=window.HmcCass.moistureProblem(h.testedMoisture,`hmc`);if(__mp){v(__mp);return}let n=h.truckingCompanyId',
  ],
  [
    'Load audit editor: another grower asks for the contract',
    'function I(e){let t=r.filter(t=>t.growerId===e)[0],n=t?.fields?.[0];',
    'function I(e){let __o=r.filter(t=>t.growerId===e),t=__o.length===1?__o[0]:void 0,n=t?.fields?.[0];',
  ],
  [
    'Load audit editor: no contract shown as chosen',
    'onChange:e=>R(e.target.value),disabled:!x.length,children:x.map(e=>(0,X.jsx)(`option`,{value:e.id,children:e.name},e.id))})',
    'onChange:e=>R(e.target.value),disabled:!x.length,children:[S?null:(0,X.jsx)(`option`,{value:``,children:`Choose a contract`},`none`),...x.map(e=>(0,X.jsx)(`option`,{value:e.id,children:e.name},e.id))]})',
  ],
  ['help text', 'Confirm moisture is entered as a percent (e.g. 24.7) or decimal the same way other loads use.', 'Confirm moisture is entered as a percent, such as 24.7.'],
]

for (const [label, from, to] of edits) once(label, from, to)

fs.writeFileSync(mainPath, main)
console.log(`${mainName}\n${changes.map((line) => `  ${line}`).join('\n')}`)
