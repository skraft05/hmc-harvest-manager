#!/usr/bin/env node
/**
 * High Moisture Corn contract safety, in the parts that live only in the main
 * bundle and its shared chunk:
 *
 *  - a grower or contract with finalized or paid loads cannot be deleted, and the
 *    message names the paid tickets,
 *  - an imported contract is reviewed (src/cass/hmcImportReview.jsx) before
 *    anything is written to the grower or the contract,
 *  - "Sync from company" leaves the grower's address, phone and email alone,
 *  - adding or switching a pricing option asks before it replaces others and
 *    never takes the options over 100%,
 *  - the information premium is part of each option's price (hmcRules.cjs) and is
 *    named wherever CME and basis are listed,
 *  - App health reports a load on a missing contract; it does not pick another.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run patch-main-audit-fixes.mjs first: it copies
 * the shared rules into the chunk.
 *
 *   node scripts/patch-main-contract-safety.mjs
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

if (!chunk.includes('function hmcRuleOptionPlan(')) throw new Error('run patch-main-audit-fixes.mjs first: the shared chunk has no hmcRuleOptionPlan')

const chunkEdits = [
  ['shared chunk exports', ',hmcRuleQuality as hmcRuleQual,', ',hmcRuleDeleteBlock as hmcRuleDelBlock,hmcRuleOptionPlan as hmcRuleOptPlan,hmcRuleQuality as hmcRuleQual,'],
  [
    'one price per bushel for every screen',
    'function xe(e){return e.option===`opt7_set_offer`?e.setPricePerBu||0:(e.cmePrice||0)+(e.basis||0)}',
    'function xe(e){return hmcRuleTranchePrice(e)}',
  ],
  [
    'settlement sheet: the premium is in the basis column',
    'basis:hmcRuleTranchePriced(e.tranche)&&e.tranche.option!==`opt7_set_offer`?e.tranche.basis:0',
    'basis:hmcRuleTranchePriced(e.tranche)?(e.tranche.option!==`opt7_set_offer`?Number(e.tranche.basis)||0:0)+(Number(e.tranche.infoPremium)||0):0',
  ],
  ['settlement sheet: $/bu heading', 'pe=b?`Average Basis Price ($/bu)`:`Basis Price ($/bu)`', '__ip=d.some(e=>Number(e.tranche.infoPremium)>0)?` + Info Premium`:``,pe=(b?`Average Basis Price`:`Basis Price`)+__ip+` ($/bu)`'],
  ['settlement sheet: $/ton heading', 'ge=b?`Average Basis Price ($/Ton)`:`Basis Price ($/Ton)`', 'ge=(b?`Average Basis Price`:`Basis Price`)+__ip+` ($/Ton)`'],
  [
    'Dairy Analytics names the premium on the row',
    'Te=e.label||(e.option===`opt7_set_offer`?`Set offer`:e.option.replace(/_/g,` `))',
    'Te=(e.label||(e.option===`opt7_set_offer`?`Set offer`:e.option.replace(/_/g,` `)))+(Number(e.infoPremium)>0?` + $${e.infoPremium} info premium`:``)',
  ],
]
for (const [label, from, to] of chunkEdits) chunk = once(label, chunk, from, to, chunkName)

const ON_GROWER = '(e,t,n)=>{let r=new Set(t.filter(t=>t.growerId===e).map(e=>e.id));return[...n.filter(t=>t.growerId===e||r.has(t.contractId)),...globalThis.HmcCass?.settledForGrower?.(e)??[]]}'

const edits = [
  ['main imports', ',hmcRuleQual as __hrQual,', ',hmcRuleDelBlock as __hrDelBlock,hmcRuleOptPlan as __hrOptPlan,hmcRuleQual as __hrQual,'],
  [
    'delete grower: refused with settled loads',
    'removeGrower:t=>e(e=>{',
    'removeGrower:t=>{let r=n(),i=__hrDelBlock(r.growers.find(e=>e.id===t)?.name||`This grower`,__onGrower(t,r.contracts,r.loads));if(i){typeof alert==`function`&&alert(i);return}e(e=>{',
  ],
  [
    'delete grower: end of the guard',
    'r.find(e=>e.growerId===a)?.id??null}}),setGrowerActive:',
    'r.find(e=>e.growerId===a)?.id??null}})},setGrowerActive:',
  ],
  [
    'delete contract: refused with settled loads',
    'removeContract:t=>e(e=>{',
    'removeContract:t=>{let r=n(),i=__hrDelBlock(r.contracts.find(e=>e.id===t)?.name||`This contract`,r.loads.filter(e=>e.contractId===t));if(i){typeof alert==`function`&&alert(i);return}e(e=>{',
  ],
  [
    'delete contract: end of the guard',
    '?n.find(t=>t.growerId===e.selectedGrowerId)?.id??null:e.selectedContractId}}),setContractActive:',
    '?n.find(t=>t.growerId===e.selectedGrowerId)?.id??null:e.selectedContractId}})},setContractActive:',
  ],
  ['the loads a grower delete would take', 'function Ur({itemLabel:e,', `var __onGrower=${ON_GROWER};function Ur({blocked:__b,itemLabel:e,`],
  ['delete button: says why instead of asking', 'function m(){s||(i?Hr(e,t)&&a()', 'function m(){if(!s&&__b){window.alert(__b);return}s||(i?Hr(e,t)&&a()'],
  [
    'why a grower or contract cannot be deleted',
    'function se(e){let t=n.filter(t=>t.contractId===e).length;',
    'function __bg(r){return __hrDelBlock(r.name,__onGrower(r.id,t,n))}function __bc(e){return __hrDelBlock(e.name,n.filter(t=>t.contractId===e.id))}function se(e){let t=n.filter(t=>t.contractId===e).length;',
  ],
  ['grower list delete', '(0,X.jsx)(Ur,{itemLabel:`grower “${e.name}”`,', '(0,X.jsx)(Ur,{blocked:__bg(e),itemLabel:`grower “${e.name}”`,'],
  ['grower page delete', '(0,X.jsx)(Ur,{itemLabel:`grower “${H.name}”`,', '(0,X.jsx)(Ur,{blocked:__bg(H),itemLabel:`grower “${H.name}”`,'],
  ['contract delete', 'title:U.length<=1?`Add another contract before', 'blocked:__bc(W),title:U.length<=1?`Add another contract before'],

  [
    'add an option: ask before replacing, take what is left',
    'if(!t.combinable){ce({tranches:[wrap(mn({option:e,label:t.shortLabel,percentOfTons:1,payoutDueDate:t.defaultDue}))]});return}let n=W.tranches.filter(e=>e.option!==`opt6_average`&&e.option!==`opt7_set_offer`);ce({tranches:[...n,wrap(mn({option:e,label:t.shortLabel,percentOfTons:n.length?.25:1,payoutDueDate:t.defaultDue}))]})}',
    'let r=__hrOptPlan(W.tranches,e,t.shortLabel);if(r.full){window.alert(r.full);return}if(r.ask&&!window.confirm(r.ask))return;ce({tranches:[...W.tranches.filter(e=>!r.removed.includes(e)),wrap(mn({option:e,label:t.shortLabel,percentOfTons:r.share,payoutDueDate:t.defaultDue}))]})}',
  ],
  [
    'switch an option: ask before replacing',
    'let n=t.target.value,r=fe.find(e=>e.id===n),patch=',
    'let n=t.target.value,r=fe.find(e=>e.id===n),__p=__hrOptPlan(W.tranches,n,r.shortLabel,e.id);if(__p.ask&&!window.confirm(__p.ask))return;let patch=',
  ],
  [
    'switch an option: replace what was agreed to',
    ':{option:n,label:r.shortLabel,payoutDueDate:e.payoutDueDate||r.defaultDue};le(e.id,patch)}',
    ':{option:n,label:r.shortLabel,payoutDueDate:e.payoutDueDate||r.defaultDue};if(__p.removed.length){ce({tranches:W.tranches.filter(e=>!__p.removed.includes(e)).map(t=>t.id===e.id?{...t,...patch,percentOfTons:__p.share}:t)});return}le(e.id,patch)}',
  ],
  ['option price names the premium', 'children:[`= `,q(n),`/bu ·`,', 'children:[`= `,q(n),e.infoPremium>0?`/bu with the $${e.infoPremium} info premium ·`:`/bu ·`,'],

  ['import: keep which contract the scan is for', 'let t=es(await ts(e));j(t),', 'let t=es(await ts(e));j({...t,contractId:W.id}),'],
  [
    'import: write only what was ticked',
    'function _e(){if(!D||!H||!W)return;c(H.id,ns(D));let e=[...W.fields?.length?W.fields:[pn(`Field 1`)]];D.fieldLocation&&(e[0]={...e[0],location:D.fieldLocation,name:e[0].name||`Field 1`}),ce({acres:D.acres||W.acres,contractedTons:(D.acres||W.acres)*me,contractedBushels:(D.acres||W.acres)*me*ue,varieties:D.varieties||W.varieties,fields:e,infoPremiumAddon:D.infoPremiumAddon,specialRecitals:D.specialRecitals||W.specialRecitals,fieldLocation:D.fieldLocation}),E(`Applied scanned values into grower + contract.`),j(null)}',
    'function _e(e){if(!D||!H||!W||D.contractId!==W.id)return;let t=window.HmcCass.saveRecord(()=>{Object.keys(e.growerPatch).length&&c(H.id,e.growerPatch),Object.keys(e.contractPatch).length&&ce(e.contractPatch)});if(!t.ok){E(t.message);return}E(`Applied ${e.labels.length} change${e.labels.length===1?``:`s`} from the contract: ${e.labels.join(`, `)}.`),j(null)}',
  ],
  [
    'import: no patch of everything the reader found',
    'function ns(e){return{name:e.growerName||void 0,contactName:e.contactName||void 0,phone:e.phone||void 0,address:e.address||void 0,cityStateZip:e.cityStateZip||void 0,contractDate:e.contractDate||void 0,lienHolder:e.lienHolder||void 0,lienHolderPhone:e.lienHolderPhone||void 0,lienHolderAddress:e.lienHolderAddress||void 0,landownerSplit:e.landownerSplit,landownerName:e.landownerName||void 0,landownerPhone:e.landownerPhone||void 0,landownerAddress:e.landownerAddress||void 0}}function rs(){',
    '/*hmc-import-review*/function rs(){',
  ],
  [
    'import: the review replaces the apply button',
    'D?(0,X.jsx)(`button`,{type:`button`,className:`btn btn-primary`,onClick:_e,children:`Apply extracted values`}):null]}),T?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:T}):null,D?.rawText?',
    ']}),T?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:T}):null,D&&D.contractId===W.id&&window.HmcCass?.HmcImportReview?(0,X.jsx)(window.HmcCass.HmcImportReview,{key:D.rawText,scan:D,grower:H,contract:W,onApply:_e,onCancel:()=>{j(null),E(`Import cancelled. Nothing was changed.`)}}):null,D?.rawText&&D.contractId===W.id?',
  ],

  [
    'import: the same file can be uploaded again',
    'hidden:!0,disabled:C,onChange:e=>ge(e.target.files?.[0])',
    'hidden:!0,disabled:C,onChange:e=>{let t=e.target.files?.[0];e.target.value=``,ge(t)}',
  ],

  [
    'sync from company leaves the grower alone',
    'onClick:()=>{c(H.id,{address:H.address||_.mailingAddress,cityStateZip:H.cityStateZip||_.cityStateZip,phone:H.phone||_.phone,email:H.email||_.email});let e=[W.contractAdditions',
    'onClick:()=>{let e=[W.contractAdditions',
  ],
  [
    'sync from company says what it did',
    'Synced blank grower fields from company profile and refreshed contract operations notes. Edit dock schedule under Pricing Rules.',
    'Filled in the contract operations notes where they were blank. The grower’s address, phone and email were not changed. Edit dock schedule under Pricing Rules.',
  ],

  [
    'App health never picks a contract for a load',
    'let i=s.find(e=>e.growerId===t.growerId);i?(r.push({id:`load-contract-fix-${e.id}`,severity:`warn`,area:`Loads`,message:`Load ticket ${t.ticketNumber||e.id} pointed at a missing contract.`,repaired:n,repairNote:n?`Relinked to “${i.name}”.`:`Would relink to grower’s first contract.`}),n&&(t={...t,contractId:i.id},a+=1)):r.push({id:`load-no-contract-${e.id}`,severity:`warn`,area:`Loads`,message:`Load ticket ${t.ticketNumber||e.id} has no contract (kept).`})}',
    'r.push({id:`load-no-contract-${e.id}`,severity:`error`,area:`Loads`,message:`Load ticket ${t.ticketNumber||e.id} is on a contract that is no longer on file, so it is unpriced. Pick its contract in Load audit; the app does not choose one.`})}',
  ],
  [
    'App health says what it never does',
    'Safe repairs only fix broken links or invalid numbers — they never delete growers, contracts, or loads.',
    'Safe repairs only fix broken grower links or invalid numbers — they never pick a contract for a load, and never delete growers, contracts, or loads.',
  ],
  [
    'Help says what repairs do',
    'Repairs may restore missing field/pricing rows or relink loads — they never delete tickets.',
    'Repairs may restore missing field/pricing rows or a load’s grower — they never pick a contract for a load and never delete tickets.',
  ],
  [
    'info premium: record the return/sign-off date beside the tick',
    '(0,X.jsx)(`input`,{type:`checkbox`,checked:W.infoPremiumAddon,onChange:e=>ce({infoPremiumAddon:e.target.checked})}),`Info premium +$0.066/bu (form returned)`',
    '(0,X.jsx)(`input`,{type:`checkbox`,checked:W.infoPremiumAddon,onChange:e=>ce({infoPremiumAddon:e.target.checked})}),`Info premium +$0.066/bu (form returned and signed off by Apr 15): `,(0,X.jsx)(`input`,{type:`date`,"data-info-premium-date":!0,title:`Date the Information Premium HMC Form was returned and signed off. The $0.066/bu premium is paid only when this date is April 15 or earlier in the contract year.`,value:W.infoPremiumReturnedOn||``,onChange:e=>ce({infoPremiumReturnedOn:e.target.value})})',
  ],
]
for (const [label, from, to] of edits) main = once(label, main, from, to, mainName)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
