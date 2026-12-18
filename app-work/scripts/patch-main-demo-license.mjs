#!/usr/bin/env node
/**
 * Shows the demo days left under the sidebar version, and locks
 * the working screens when the demo has ended. The price and the lock sentence
 * come from electron/demoLicense.cjs (the desktop bridge), not from this file.
 *
 * Safe to run more than once (idempotent no-op once applied).
 * Usage: node scripts/patch-main-demo-license.mjs
 */
import { spawnSync } from 'node:child_process'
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

const HELPERS = `function __hmcPayLine(items,renewal){let list=(items||[]).filter(item=>renewal||!item.renewal);if(!list.length)return null;let bits=[];list.forEach((item,i)=>{if(i===1)bits.push(\`, or \`);else if(i>1)bits.push(\`. Then \`);if(item.url)bits.push((0,X.jsx)(\`button\`,{type:\`button\`,onClick:()=>{let desk=window.hmcDesktop;if(desk&&desk.openPaymentLink)desk.openPaymentLink(item.url)},style:{background:\`none\`,border:\`0\`,padding:0,margin:0,color:\`inherit\`,font:\`inherit\`,textDecoration:\`underline\`,cursor:\`pointer\`},children:item.label},item.key||i));else bits.push(item.label)});bits.push(\`.\`);return(0,X.jsxs)(\`span\`,{children:bits})}function __hmcDemoFoot(s){if(!s||s.pending||s.unlocked||!s.machineCode)return null;let n=s.daysLeft,days=s.demo&&n>0?(n===1?\`1 day left\`:\`\${n} days left\`):null;return(0,X.jsxs)(X.Fragment,{children:[days?\` · \${days}\`:null,\` · Computer \${s.machineCode}\`,(s.demo&&s.payLinks)?\` · \`:null,(s.demo&&s.payLinks)?__hmcPayLine(s.payLinks,!1):null]})}`
  + `function __hmcDemoLock({s,setDemo}){let[code,setCode]=(0,J.useState)(\`\`),[msg,setMsg]=(0,J.useState)(\`\`),[busy,setBusy]=(0,J.useState)(!1);async function submit(e){e.preventDefault();let desk=window.hmcDesktop;if(!desk||!desk.demoLicenseUnlock){setMsg(\`Could not check that code.\`);return}setBusy(!0),setMsg(\`\`);try{let r=await desk.demoLicenseUnlock(code);if(r&&r.ok&&r.status){setDemo(r.status);return}setMsg(r&&r.message||\`That code does not match this computer.\`)}catch(err){setMsg(err&&err.message||\`That code does not match this computer.\`)}finally{setBusy(!1)}}return(0,X.jsx)(\`div\`,{className:\`page\`,children:(0,X.jsxs)(\`section\`,{className:\`panel panel-pad\`,children:[(0,X.jsx)(\`p\`,{children:s.lockMessage}),s.payLinks?(0,X.jsx)(\`p\`,{children:__hmcPayLine(s.payLinks,!0)}):null,(0,X.jsxs)(\`p\`,{className:\`muted\`,children:[\`This computer: \`,s.machineCode]}),(0,X.jsx)(\`p\`,{className:\`muted\`,children:\`Import company data here if you moved from another computer. The license does not come with it.\`}),(0,X.jsxs)(\`form\`,{onSubmit:submit,children:[(0,X.jsxs)(\`label\`,{className:\`field\`,children:[\`Company license key\`,(0,X.jsx)(\`input\`,{value:code,onChange:e=>setCode(e.target.value),autoComplete:\`off\`,spellCheck:!1,disabled:busy})]}),(0,X.jsx)(\`button\`,{type:\`submit\`,className:\`btn btn-primary\`,disabled:busy,children:busy?\`Checking…\`:\`Unlock\`}),msg?(0,X.jsx)(\`p\`,{className:\`banner warn\`,style:{marginTop:12},children:msg}):null]})]})})}`
  + `function __hmcUseDemo(){let desk=typeof window<\`u\`?window.hmcDesktop:null,live=!!(desk&&desk.demoLicenseStatus),[s,set]=(0,J.useState)(live?{pending:!0}:null);(0,J.useEffect)(()=>{if(!live)return;let alive=!0;desk.demoLicenseStatus().then(r=>{alive&&set(r)}).catch(()=>{alive&&set({locked:!1,pending:!1})});return()=>{alive=!1}},[]);return[s,set]}`

const MOVE = `function __hmcMoveButtons({demo:pd,setDemo:psd}={}){let[ld]=(0,__hmcUseDemo)(),d=pd??ld,sd=psd,[msg,setMsg]=(0,J.useState)(\`\`),[busy,setBusy]=(0,J.useState)(!1);async function exp(){let desk=window.hmcDesktop;if(!desk||!desk.companyExport){setMsg(\`Export is only in the desktop app.\`);return}let stores={},keys=[\`hmc-harvest-manager-v1\`,\`hmc-cass-v1\`,\`hmc-harvest-day-v2\`,\`hmc-selfcheck-backup-v1\`];for(let k of keys){let raw=localStorage.getItem(k);if(!raw)continue;try{stores[k]=JSON.parse(raw)}catch{stores[k]=raw}}try{let r=await desk.companyExport(stores);setMsg(r&&r.ok?\`Saved company data.\`:(r&&r.cancelled?\`\`:(r&&r.message)||\`Could not export.\`))}catch(e){setMsg(e&&e.message||\`Could not export.\`)}}async function imp(){let desk=window.hmcDesktop;if(!desk||!desk.companyImport){setMsg(\`Import is only in the desktop app.\`);return}try{let r=await desk.companyImport();if(!r||!r.ok){setMsg(r&&r.cancelled?\`\`:(r&&r.message)||\`Could not import.\`);return}let stores=r.stores||{};for(let k of Object.keys(stores)){let v=stores[k];localStorage.setItem(k,typeof v===\`string\`?v:JSON.stringify(v))}location.reload()}catch(e){setMsg(e&&e.message||\`Could not import.\`)}}async function deact(){let desk=window.hmcDesktop;if(!desk||!desk.demoLicenseDeactivate){setMsg(\`Deactivation is only in the desktop app.\`);return}let steps=[\`Step 1 of 3 — Deactivate this computer?\\n\\nThis will remove this computer’s active license seat and lock Simple Harvest on this machine so another computer can use the seat.\\n\\nClick OK to continue, or Cancel to stop.\`,\`Step 2 of 3 — Export company data first?\\n\\nDeactivating locks this computer until a license key is entered again. Make sure you have exported your company data if you are moving to another computer.\\n\\nClick OK to continue, or Cancel to stop.\`,\`Step 3 of 3 — Final confirmation\\n\\nAre you sure you want to deactivate this computer now? This will immediately release this seat and lock the app on this computer.\\n\\nClick OK to deactivate, or Cancel to keep this computer active.\`];for(let step of steps){if(!confirm(step))return}setBusy(!0),setMsg(\`\`);try{let r=await desk.demoLicenseDeactivate();if(r&&r.ok&&r.status){sd?sd(r.status):location.reload();return}setMsg(r&&r.message||\`Could not deactivate this computer.\`)}catch(e){setMsg(e&&e.message||\`Could not deactivate this computer.\`)}finally{setBusy(!1)}}return(0,X.jsxs)(\`section\`,{className:\`panel panel-pad\`,style:{marginTop:16},children:[(0,X.jsx)(\`h2\`,{className:\`section-title\`,children:\`Company data & device\`}),(0,X.jsx)(\`p\`,{className:\`muted\`,children:\`Move company data between computers or release this computer’s license seat.\`}),(0,X.jsxs)(\`div\`,{className:\`btn-row\`,style:{marginTop:12,gap:8},children:[(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary\`,onClick:exp,disabled:busy,children:\`Export company data\`}),(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary\`,onClick:imp,disabled:busy,children:\`Import company data\`}),d&&d.canDeactivate?(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary\`,onClick:deact,disabled:busy,children:busy?\`Deactivating…\`:\`Deactivate this computer\`}):null]}),msg?(0,X.jsx)(\`p\`,{className:\`muted\`,style:{marginTop:10,marginBottom:0},children:msg}):null]})}`

function replaceIfPresent(label, from, to) {
  if (main.includes(to)) {
    changes.push(`already applied: ${label}`)
    return
  }
  if (!main.includes(from)) {
    changes.push(`not needed: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  main = main.replace(from, () => to)
  changes.push(`patched: ${label}`)
}

replaceIfPresent(
  'quiet prices during the demo',
  'children:`Computer ${s.machineCode}`})]})}',
  'children:`Computer ${s.machineCode}`}),(s.demo&&s.demoOffer)?(0,X.jsx)(`br`,{}):null,(s.demo&&s.demoOffer)?(0,X.jsx)(`span`,{className:`nav-version`,children:s.demoOffer}):null]})}',
)

replaceIfPresent(
  'two ways to buy on the lock screen',
  'children:[(0,X.jsx)(`p`,{children:s.lockMessage}),(0,X.jsxs)(`p`,{className:`muted`,children:[`This computer: `,s.machineCode]})',
  'children:[(0,X.jsx)(`p`,{children:s.lockMessage}),s.buyOffer?(0,X.jsx)(`p`,{children:s.buyOffer}):null,(0,X.jsxs)(`p`,{className:`muted`,children:[`This computer: `,s.machineCode]})',
)

replaceIfPresent(
  'payment link buttons',
  '(s.demo&&s.demoOffer)?(0,X.jsx)(`br`,{}):null,(s.demo&&s.demoOffer)?(0,X.jsx)(`span`,{className:`nav-version`,children:s.demoOffer}):null',
  '(s.demo&&s.payLinks)?(0,X.jsx)(`br`,{}):null,(s.demo&&s.payLinks)?(0,X.jsx)(`span`,{className:`nav-version`,children:__hmcPayLine(s.payLinks,!1)}):null',
)

replaceIfPresent(
  'payment link buttons on the lock screen',
  's.buyOffer?(0,X.jsx)(`p`,{children:s.buyOffer}):null',
  's.payLinks?(0,X.jsx)(`p`,{children:__hmcPayLine(s.payLinks,!0)}):null',
)

replaceIfPresent(
  'payment link line helper',
  'function __hmcDemoFoot',
  'function __hmcPayLine(items,renewal){let list=(items||[]).filter(item=>renewal||!item.renewal);if(!list.length)return null;let bits=[];list.forEach((item,i)=>{if(i===1)bits.push(`, or `);else if(i>1)bits.push(`. Then `);if(item.url)bits.push((0,X.jsx)(`button`,{type:`button`,onClick:()=>{let desk=window.hmcDesktop;if(desk&&desk.openPaymentLink)desk.openPaymentLink(item.url)},style:{background:`none`,border:`0`,padding:0,margin:0,color:`inherit`,font:`inherit`,textDecoration:`underline`,cursor:`pointer`},children:item.label},item.key||i));else bits.push(item.label)});bits.push(`.`);return(0,X.jsxs)(`span`,{children:bits})}function __hmcDemoFoot',
)

replaceIfPresent(
  'deactivate computer button in sidebar',
  `function __hmcMoveButtons(){let[msg,setMsg]=(0,J.useState)(\`\`);async function exp(){let desk=window.hmcDesktop;if(!desk||!desk.companyExport){setMsg(\`Export is only in the desktop app.\`);return}let stores={},keys=[\`hmc-harvest-manager-v1\`,\`hmc-cass-v1\`,\`hmc-harvest-day-v2\`,\`hmc-selfcheck-backup-v1\`];for(let k of keys){let raw=localStorage.getItem(k);if(!raw)continue;try{stores[k]=JSON.parse(raw)}catch{stores[k]=raw}}try{let r=await desk.companyExport(stores);setMsg(r&&r.ok?\`Saved company data.\`:(r&&r.cancelled?\`\`:(r&&r.message)||\`Could not export.\`))}catch(e){setMsg(e&&e.message||\`Could not export.\`)}}async function imp(){let desk=window.hmcDesktop;if(!desk||!desk.companyImport){setMsg(\`Import is only in the desktop app.\`);return}try{let r=await desk.companyImport();if(!r||!r.ok){setMsg(r&&r.cancelled?\`\`:(r&&r.message)||\`Could not import.\`);return}let stores=r.stores||{};for(let k of Object.keys(stores)){let v=stores[k];localStorage.setItem(k,typeof v===\`string\`?v:JSON.stringify(v))}location.reload()}catch(e){setMsg(e&&e.message||\`Could not import.\`)}}return(0,X.jsxs)(\`div\`,{className:\`btn-row\`,style:{margin:\`0 12px 8px\`,gap:8},children:[(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary btn-sm\`,style:{width:\`100%\`},onClick:exp,children:\`Export company data\`}),(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary btn-sm\`,style:{width:\`100%\`},onClick:imp,children:\`Import company data\`}),msg?(0,X.jsx)(\`p\`,{className:\`muted\`,style:{fontSize:11,margin:0},children:msg}):null]})}`,
  MOVE,
)

replaceIfPresent(
  'upgrade sidebar move buttons to Company & Access panel',
  `function __hmcMoveButtons({demo:d,setDemo:sd}={}){let[msg,setMsg]=(0,J.useState)(\`\`),[busy,setBusy]=(0,J.useState)(!1);async function exp(){let desk=window.hmcDesktop;if(!desk||!desk.companyExport){setMsg(\`Export is only in the desktop app.\`);return}let stores={},keys=[\`hmc-harvest-manager-v1\`,\`hmc-cass-v1\`,\`hmc-harvest-day-v2\`,\`hmc-selfcheck-backup-v1\`];for(let k of keys){let raw=localStorage.getItem(k);if(!raw)continue;try{stores[k]=JSON.parse(raw)}catch{stores[k]=raw}}try{let r=await desk.companyExport(stores);setMsg(r&&r.ok?\`Saved company data.\`:(r&&r.cancelled?\`\`:(r&&r.message)||\`Could not export.\`))}catch(e){setMsg(e&&e.message||\`Could not export.\`)}}async function imp(){let desk=window.hmcDesktop;if(!desk||!desk.companyImport){setMsg(\`Import is only in the desktop app.\`);return}try{let r=await desk.companyImport();if(!r||!r.ok){setMsg(r&&r.cancelled?\`\`:(r&&r.message)||\`Could not import.\`);return}let stores=r.stores||{};for(let k of Object.keys(stores)){let v=stores[k];localStorage.setItem(k,typeof v===\`string\`?v:JSON.stringify(v))}location.reload()}catch(e){setMsg(e&&e.message||\`Could not import.\`)}}async function deact(){let desk=window.hmcDesktop;if(!desk||!desk.demoLicenseDeactivate){setMsg(\`Deactivation is only in the desktop app.\`);return}if(!confirm(\`Deactivate this computer so another computer can use this seat?\`))return;setBusy(!0),setMsg(\`\`);try{let r=await desk.demoLicenseDeactivate();if(r&&r.ok&&r.status){sd?sd(r.status):location.reload();return}setMsg(r&&r.message||\`Could not deactivate this computer.\`)}catch(e){setMsg(e&&e.message||\`Could not deactivate this computer.\`)}finally{setBusy(!1)}}return(0,X.jsxs)(\`div\`,{className:\`btn-row\`,style:{margin:\`0 12px 8px\`,gap:8},children:[(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary btn-sm\`,style:{width:\`100%\`},onClick:exp,disabled:busy,children:\`Export company data\`}),(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary btn-sm\`,style:{width:\`100%\`},onClick:imp,disabled:busy,children:\`Import company data\`}),d&&d.canDeactivate?(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-secondary btn-sm\`,style:{width:\`100%\`},onClick:deact,disabled:busy,children:busy?\`Deactivating…\`:\`Deactivate this computer\`}):null,msg?(0,X.jsx)(\`p\`,{className:\`muted\`,style:{fontSize:11,margin:0},children:msg}):null]})}`,
  MOVE,
)

replaceIfPresent(
  'remove move buttons from left sidebar',
  '(0,X.jsx)(`button`,{type:`button`,className:`nav-btn help-nav-btn`,onClick:()=>f(!0),children:`Help`}),(0,X.jsx)(__hmcMoveButtons,{demo:__hmcDemo,setDemo:__hmcSetDemo})]})',
  '(0,X.jsx)(`button`,{type:`button`,className:`nav-btn help-nav-btn`,onClick:()=>f(!0),children:`Help`})]})',
)

replaceIfPresent(
  'remove legacy move buttons from left sidebar',
  '(0,X.jsx)(`button`,{type:`button`,className:`nav-btn help-nav-btn`,onClick:()=>f(!0),children:`Help`}),(0,X.jsx)(__hmcMoveButtons,{})]})',
  '(0,X.jsx)(`button`,{type:`button`,className:`nav-btn help-nav-btn`,onClick:()=>f(!0),children:`Help`})]})',
)

replaceIfPresent(
  'place move buttons at bottom of Company & Access tab',
  '__cass&&__cass.CmeSettings?(0,X.jsx)(__cass.CmeSettings,{compact:!0}):null]})})',
  '__cass&&__cass.CmeSettings?(0,X.jsx)(__cass.CmeSettings,{compact:!0}):null,(0,X.jsx)(__hmcMoveButtons,{})]})})',
)

replaceIfPresent(
  'license key label on lock screen',
  'children:[`Purchase code`,(0,X.jsx)(`input`',
  'children:[`Company license key`,(0,X.jsx)(`input`',
)

replaceIfPresent(
  'render __hmcDemoLock as a React component (signature)',
  'function __hmcDemoLock(s,setDemo){',
  'function __hmcDemoLock({s,setDemo}){',
)

replaceIfPresent(
  'render __hmcDemoLock as a React component (call site)',
  '__hmcDemo.locked?__hmcDemoLock(__hmcDemo,__hmcSetDemo):null',
  '__hmcDemo.locked?(0,X.jsx)(__hmcDemoLock,{s:__hmcDemo,setDemo:__hmcSetDemo}):null',
)

function once(label, from, to) {
  if (main.includes(to)) {
    changes.push(`already applied: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  main = main.replace(from, () => to)
  changes.push(`patched: ${label}`)
}

once(
  'demo helpers and shell state',
  'function Pr({children:e}){let t=Y(e=>e.screen)',
  `${HELPERS}${MOVE}function Pr({children:e}){let __hmcDemoState=(0,__hmcUseDemo)(),__hmcDemo=__hmcDemoState[0],__hmcSetDemo=__hmcDemoState[1],t=Y(e=>e.screen)`,
)

const daysUnderVersion =
  main.includes('className:`page-status-line`') ||
  main.includes('children:[`v`,zn]}),__hmcDemoFoot(__hmcDemo)') ||
  main.includes('children:[`v`,zn]}),(0,X.jsx)(`br`,{}),(0,X.jsx)(`span`,{className:`nav-version`,children:Nn}),__hmcDemoFoot(__hmcDemo)')
if (daysUnderVersion) {
  changes.push('already applied: days left on the page status line')
} else {
  once(
    'days left under the version and locked working screens',
    'children:Nn})]})]}),(0,X.jsx)(`main`,{className:`main`,children:e})',
    'children:Nn}),__hmcDemoFoot(__hmcDemo)]})]}),(0,X.jsx)(`main`,{className:`main`,children:(__hmcDemo&&(__hmcDemo.pending||__hmcDemo.locked))?(__hmcDemo.locked?(0,X.jsx)(__hmcDemoLock,{s:__hmcDemo,setDemo:__hmcSetDemo}):null):e})',
  )
}

once(
  'welcome tour stays behind the lock',
  '(0,X.jsx)(Tn,{offerWelcome:h&&!l&&!u,onDismissWelcome:()=>g(!1)})',
  '(0,X.jsx)(Tn,{offerWelcome:h&&!l&&!u&&!(__hmcDemo&&(__hmcDemo.locked||__hmcDemo.pending)),onDismissWelcome:()=>g(!1)})',
)

once(
  'company data move controls',
  'function Pr({children:e}){let __hmcDemoState=',
  `${MOVE}function Pr({children:e}){let __hmcDemoState=`,
)

if (main.includes('__hmcMoveButtons')) {
  changes.push('already applied: export and import in the sidebar')
} else {
  once(
    'export and import in the sidebar',
    '(0,X.jsx)(`button`,{type:`button`,className:`nav-btn help-nav-btn`,onClick:()=>f(!0),children:`Help`}),(0,X.jsxs)(`div`,{className:`nav-foot`',
    '(0,X.jsx)(`button`,{type:`button`,className:`nav-btn help-nav-btn`,onClick:()=>f(!0),children:`Help`}),(0,X.jsx)(__hmcMoveButtons,{}),(0,X.jsxs)(`div`,{className:`nav-foot`',
  )
}

once(
  'import hint on the lock screen',
  'children:[`This computer: `,s.machineCode]}),(0,X.jsxs)(`form`',
  'children:[`This computer: `,s.machineCode]}),(0,X.jsx)(`p`,{className:`muted`,children:`Import company data here if you moved from another computer. The license does not come with it.`}),(0,X.jsxs)(`form`',
)

if (
  !main.includes('className:`page-status-line`') &&
  !main.includes('children:[`v`,zn]}),__hmcDemoFoot(__hmcDemo)') &&
  !main.includes('children:[`v`,zn]}),(0,X.jsx)(`br`,{}),(0,X.jsx)(`span`,{className:`nav-version`,children:Nn}),__hmcDemoFoot(__hmcDemo)')
) {
  throw new Error('days left is not on the page status line')
}
if (!main.includes('s.lockMessage') || !main.includes('This computer: ') || !main.includes('demoLicenseStatus') || !main.includes('demoLicenseUnlock')) {
  throw new Error('lock screen is missing the purchase message or the unlock call')
}
if (!main.includes('function __hmcDemoLock({s,setDemo}){') || !main.includes('(0,X.jsx)(__hmcDemoLock,{s:__hmcDemo,setDemo:__hmcSetDemo})')) {
  throw new Error('__hmcDemoLock must be mounted as a React component via X.jsx')
}
if (main.includes('$4,000') || main.includes('Purchase Simple Harvest for $')) {
  throw new Error('the bundle must not hardcode the price; it comes from PURCHASE_PRICE_USD')
}

const checked = spawnSync(process.execPath, ['--check', mainPath], { encoding: 'utf8' })
if (main !== fs.readFileSync(mainPath, 'utf8')) {
  fs.writeFileSync(mainPath, main)
  const again = spawnSync(process.execPath, ['--check', mainPath], { encoding: 'utf8' })
  if (again.status !== 0) throw new Error(again.stderr || 'patched bundle failed node --check')
} else if (checked.status !== 0) {
  throw new Error(checked.stderr || 'bundle failed node --check')
}

for (const line of changes) console.log(line)
