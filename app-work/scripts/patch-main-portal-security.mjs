#!/usr/bin/env node
/**
 * Grower Portal security:
 *  - nothing is published to filebin.net (or anywhere on the internet);
 *  - the feed has no readable grower list (no names, access codes, contracts);
 *  - portal passwords are 8+ characters, turned into a key with PBKDF2-SHA256
 *    (600,000 rounds, per-grower salt) from access code + password;
 *  - the office computer keeps only that key record, never the password, and
 *    moves old plain-text PINs over once (4-digit PINs must be reset);
 *  - the grower page signs in through the LAN server (salt, proof, lockout)
 *    instead of downloading every grower's ciphertext.
 *
 * The credential and feed code lives in src/portal/portalSecurity.cjs and is
 * copied into the shared chunk between /*hmc-portal:start*\/ and
 * /*hmc-portal:end*\/ (refreshed on every run). Same method as the other patch
 * scripts: exact-text replacements, each must match once, safe to run again.
 *
 *   node scripts/patch-main-portal-security.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')
const require = createRequire(import.meta.url)
const portal = require('../src/portal/portalSecurity.cjs')

const indexPath = path.join(dist, 'index.html')
const growerHtmlPath = path.join(dist, 'grower.html')
let indexHtml = fs.readFileSync(indexPath, 'utf8')
let growerHtml = fs.readFileSync(growerHtmlPath, 'utf8')

const mainName = indexHtml.match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const growerName = growerHtml.match(/assets\/(grower-[\w-]+\.js)/)?.[1]
if (!growerName) throw new Error('grower.html has no grower bundle')
const mainPath = path.join(dist, 'assets', mainName)
const growerPath = path.join(dist, 'assets', growerName)
let main = fs.readFileSync(mainPath, 'utf8')
let grower = fs.readFileSync(growerPath, 'utf8')
const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
if (!chunkName) throw new Error('main bundle does not import the shared chunk')
if (!grower.includes(`from"./${chunkName}"`)) throw new Error('grower bundle does not import the same shared chunk')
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

/** Replace text[start .. end) where both markers must be unique; `done` marks it applied. */
function between(label, text, start, end, to, done, file) {
  if (text.includes(done)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const a = text.indexOf(start)
  if (a < 0 || text.indexOf(start, a + 1) >= 0) throw new Error(`${label}: start marker must match once in ${file}`)
  const b = text.indexOf(end, a)
  if (b < 0) throw new Error(`${label}: end marker not found in ${file}`)
  changes.push(`patched: ${label}`)
  return text.slice(0, a) + to + text.slice(b)
}

/** Remove `from` (must match once, or be gone already). */
function remove(label, text, from, file) {
  const count = text.split(from).length - 1
  if (!count) {
    changes.push(`already applied: ${label}`)
    return text
  }
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, '')
}

/** Replace every occurrence (at least one) of `from`. */
function every(label, text, from, to, file) {
  const count = text.split(from).length - 1
  if (!count) {
    if (text.includes(to)) {
      changes.push(`already applied: ${label}`)
      return text
    }
    throw new Error(`${label}: no match in ${file}`)
  }
  changes.push(`patched: ${label} (${count}x)`)
  return text.split(from).join(to)
}

// ---------------------------------------------------------------- shared chunk

const START = '/*hmc-portal:start*/'
const END = '/*hmc-portal:end*/'
{
  const block = `${START}${portal.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n')}${END}`
  if (chunk.includes(START)) {
    const next = chunk.slice(0, chunk.indexOf(START)) + block + chunk.slice(chunk.indexOf(END) + END.length)
    changes.push(next === chunk ? 'already applied: portal security functions' : 'patched: portal security functions (refreshed)')
    chunk = next
  } else {
    chunk = once('portal security functions', chunk, 'var An=c({buildGrowerSnapshot:', `${block}var An=c({buildGrowerSnapshot:`, chunkName)
  }
}

chunk = between(
  'feed builder writes the v3 feed (no names, codes or contract labels)',
  chunk,
  'async function Vn(e){',
  'function Hn(e,t){',
  'async function Vn(e){let t=e.moistureBands??wt.moistureBands;return hmcPortalBuildFeed(e,i=>Nn(i,e.contracts,e.loads,e.company,t,e.gacTempByTicket??{},e.fees||{}))}',
  'hmcPortalBuildFeed(e,i=>Nn(i,',
  chunkName,
)
chunk = between(
  'new access codes are random (no grower name inside)',
  chunk,
  'function Ln(e){',
  'async function Rn(e,t){',
  'function Ln(e){return hmcPortalGenerateAccessCode()}',
  'function Ln(e){return hmcPortalGenerateAccessCode()}',
  chunkName,
)
chunk = between(
  'reset email says password and escapes names',
  chunk,
  'function Dn(e){return{subject:`[HMC] New Grower Portal PIN',
  'function On(e){',
  'function Dn(e){return hmcPortalPasswordEmail(e)}',
  'function Dn(e){return hmcPortalPasswordEmail(e)}',
  chunkName,
)
chunk = once(
  'email helper passes attach:false through',
  chunk,
  'filename:e.filename||`HMC_Reset.html`,send:!1})',
  'filename:e.filename||`HMC_Reset.html`,attach:e.attach,send:!1})',
  chunkName,
)
chunk = once(
  'shared chunk exports the portal functions',
  chunk,
  'hmcRuleAllInLines as hmcShared_hrAllIn}',
  `hmcRuleAllInLines as hmcShared_hrAllIn,${portal.EXPORTED.join(',')}}`,
  chunkName,
)

// ---------------------------------------------------------------- grower page

grower = once(
  'grower page imports the portal sign-in',
  grower,
  `yt as d}from"./${chunkName}"`,
  `yt as d,hmcPortalNormCode,hmcPortalSignIn,hmcPortalRefresh,hmcPortalResetMail}from"./${chunkName}"`,
  growerName,
)
grower = once(
  'grower page accepts only the v3 feed',
  grower,
  'if(!n||n.version!==1||!Array.isArray(n.growers))throw Error(`Portal feed format is not recognized.`);return n}',
  'if(!n||n.version!==3)throw Error(n&&n.version===1?`This portal link is from an older version of the dairy app. Ask the dairy office to update HMC Harvest Manager and publish again.`:`Portal feed format is not recognized.`);return n}',
  growerName,
)
grower = once('access code is typed, not picked from a list', grower, '[d,p]=(0,f.useState)(null)', '[d,p]=(0,f.useState)(``)', growerName)
grower = once(
  'signed-in session state',
  grower,
  '[B,V]=(0,f.useState)(``),H=',
  '[B,V]=(0,f.useState)(``),[hpS,hpSet]=(0,f.useState)(null),H=',
  growerName,
)
grower = once(
  'connected message does not count growers',
  grower,
  'k(`Loaded ${t.operationName} — ${t.growers.length} grower${t.growers.length===1?``:`s`} with portal access.`)',
  'k(`Connected to ${t.operationName||`the dairy`}. Sign in with your access code and password.`)',
  growerName,
)
grower = once(
  'no saved off-site feed URL fallback',
  grower,
  'e&&H(e)})()},[])',
  'D(`Open the Grower Portal link from your dairy while you are on the farm Wi-Fi.`)})()},[])',
  growerName,
)
grower = once(
  'refresh re-unlocks through the LAN server',
  grower,
  '(0,f.useEffect)(()=>{if(!w||!e)return;let t=window.setInterval(async()=>{try{let t=await b(e);u(t);let n=r(t,d?.accessCode||``)||t.growers.find(e=>e.displayName===w.growerName);if(!n||!S)return;let i=await c(S,n.salt,n.iv,n.ciphertext);T(i),k(`Updated ${new Date(i.publishedAt).toLocaleTimeString()}`)}catch{}},2e4);return()=>window.clearInterval(t)},[w,e,d,S])',
  '(0,f.useEffect)(()=>{if(!w||!hpS)return;let t=window.setInterval(async()=>{try{let i=await hmcPortalRefresh(hpS);if(!i.ok){G(),D(i.message);return}T(i.snapshot),k(`Updated ${new Date(i.snapshot.publishedAt).toLocaleTimeString()}`)}catch{}},2e4);return()=>window.clearInterval(t)},[w,hpS])',
  growerName,
)
grower = once(
  'no grower list to filter',
  grower,
  'let U=(0,f.useMemo)(()=>{if(!l)return[];let e=P.trim().toUpperCase();return e?l.growers.filter(t=>t.displayName.toUpperCase().includes(e)||t.accessCode.includes(e)||t.contractLabels.some(t=>t.toUpperCase().includes(e))):l.growers},[l,P]);',
  'let U=[];',
  growerName,
)
grower = between(
  'sign in with access code + password',
  grower,
  'async function W(){',
  'function G(){',
  'async function W(){if(!l){D(`Not connected to the dairy computer yet.`);return}if(!hmcPortalNormCode(d)){D(`Enter the access code from your dairy.`);return}if(!S){D(`Enter your portal password.`);return}j(!0),D(``),k(``);try{let t=await hmcPortalSignIn({feedUrl:`${window.location.origin}/api/feed`,code:d,password:S});if(!t.ok){D(t.message),T(null);return}hpSet(t.session),T(t.snapshot),C(``),k(`Signed in — view only. Data refreshes automatically.`)}catch{D(`Could not reach the dairy computer. Check you are on the farm Wi-Fi and try again.`)}finally{j(!1)}}',
  'hmcPortalSignIn({feedUrl:',
  growerName,
)
grower = once(
  'sign out forgets the key',
  grower,
  'function G(){T(null),C(``),p(null),sessionStorage.removeItem(v)}',
  'function G(){T(null),C(``),hpSet(null),sessionStorage.removeItem(v)}',
  growerName,
)
grower = between(
  'forgot password emails the dairy with the typed access code',
  grower,
  'async function K(){',
  'let q=(0,f.useMemo)(',
  'async function K(){V(``),D(``);if(!l){D(`Not connected to the dairy computer yet.`);return}let n=hmcPortalNormCode(d);if(!n){D(`Enter your access code first so the dairy knows who is asking.`);return}if(!t(R)){D(`Enter your email address so the dairy can check it against the one on file.`);return}let e=String(l.recoveryEmail||``).trim();if(!t(e)){D(`The dairy has no reset email set up. Call the dairy office to reset your password.`);return}window.location.href=hmcPortalResetMail({companyEmail:e,growerEmail:R,accessCode:n,operationName:l.operationName}),V(`Opened a mail draft to the dairy (${e}). They send a new password only to the email they have on file for you.`)}',
  'hmcPortalResetMail({companyEmail:e',
  growerName,
)
grower = once(
  'print window can be written to (noopener made window.open return null)',
  grower,
  'window.open(``,`_blank`,`noopener,noreferrer`)',
  'window.open(``,`_blank`)',
  growerName,
)
grower = between(
  'sign-in card replaces the grower list and PIN pad',
  grower,
  '(0,m.jsxs)(`section`,{className:`gp-card`,children:[(0,m.jsx)(`h2`,{children:`1. Connect to your dairy`})',
  '(0,p.createRoot)',
  '(0,m.jsxs)(`section`,{className:`gp-card`,children:[(0,m.jsx)(`h2`,{children:`Sign in`}),' +
    '(0,m.jsx)(`p`,{className:`gp-muted`,children:l?`${l.operationName||`Your dairy`} — view-only portal for your own contracts.`:A?`Connecting to the dairy computer…`:`Not connected to the dairy computer yet.`}),' +
    'l?(0,m.jsxs)(m.Fragment,{children:[' +
    '(0,m.jsxs)(`div`,{className:`gp-field`,children:[(0,m.jsx)(`label`,{htmlFor:`access`,children:`Access code`}),(0,m.jsx)(`input`,{id:`access`,value:d,autoComplete:`username`,autoCapitalize:`characters`,spellCheck:!1,placeholder:`From your dairy, e.g. K7QM-R2XD`,onChange:e=>p(e.target.value)})]}),' +
    '(0,m.jsxs)(`div`,{className:`gp-field`,children:[(0,m.jsx)(`label`,{htmlFor:`pin`,children:`Password`}),(0,m.jsx)(`input`,{id:`pin`,type:`password`,autoComplete:`current-password`,value:S,onChange:e=>C(e.target.value),onKeyDown:e=>{e.key===`Enter`&&W()}})]}),' +
    '(0,m.jsxs)(`div`,{className:`gp-btn-row`,children:[(0,m.jsx)(`button`,{type:`button`,className:`gp-btn accent`,disabled:A,onClick:()=>void W(),children:A?`Signing in…`:`Open my portal`}),(0,m.jsx)(`button`,{type:`button`,className:`gp-btn secondary`,onClick:()=>{L(e=>!e),V(``),D(``)},children:`Forgot password…`})]}),' +
    'I?(0,m.jsxs)(`div`,{style:{marginTop:14},children:[(0,m.jsx)(`p`,{className:`gp-muted`,children:`Type your access code above and your email below. This opens an email to the dairy office; they send a new password only to the email they have on file for you.`}),(0,m.jsxs)(`div`,{className:`gp-field`,children:[(0,m.jsx)(`label`,{htmlFor:`forgot-email`,children:`Your email`}),(0,m.jsx)(`input`,{id:`forgot-email`,type:`email`,autoComplete:`email`,value:R,onChange:e=>z(e.target.value),placeholder:`you@farm.com`})]}),(0,m.jsx)(`div`,{className:`gp-btn-row`,children:(0,m.jsx)(`button`,{type:`button`,className:`gp-btn`,onClick:()=>void K(),children:`Email reset request to dairy`})}),B?(0,m.jsx)(`div`,{className:`gp-banner ok`,children:B}):null]}):null' +
    ']}):(0,m.jsx)(`div`,{className:`gp-btn-row`,children:(0,m.jsx)(`button`,{type:`button`,className:`gp-btn`,disabled:A,onClick:()=>void H(`${window.location.origin}/api/feed`),children:A?`Connecting…`:`Try again`})}),' +
    'O?(0,m.jsx)(`div`,{className:`gp-banner ok`,children:O}):null,E?(0,m.jsx)(`div`,{className:`gp-banner bad`,children:E}):null,' +
    "(0,m.jsx)(`p`,{className:`gp-muted`,style:{marginTop:12},children:`This page runs on the dairy's local network (plain HTTP). Your password is never sent: your loads are encrypted with a key made from your access code and password, and wrong tries are locked out.`})" +
    ']})]})}',
  '(0,m.jsx)(`h2`,{children:`Sign in`})',
  growerName,
)

// ---------------------------------------------------------------- main window

main = once(
  'main imports the portal functions',
  main,
  `hmcShared_hrAllIn as __hrAllIn}from"./${chunkName}"`,
  `hmcShared_hrAllIn as __hrAllIn,hmcPortalNormCode,hmcPortalPasswordProblem,hmcPortalGeneratePassword,hmcPortalKeyFor,hmcPortalUpgradeVault,hmcPortalMakeRecord}from"./${chunkName}"`,
  mainName,
)
main = once(
  'store keeps key records, never passwords',
  main,
  'portalPinVault:{},setPortalPin:(t,n)=>e(e=>({portalPinVault:{...e.portalPinVault,[t]:n},growers:e.growers.map(e=>e.id===t?{...e,portalPinSet:!!String(n||``).trim(),portalPinSalt:e.portalPinSalt||le()}:e)})),clearPortalPin:t=>e(e=>{let n={...e.portalPinVault};return delete n[t],{portalPinVault:n,growers:e.growers.map(e=>e.id===t?{...e,portalPinSet:!1}:e)}}),',
  'portalPinVault:{},portalKeyVault:{},setPortalPin:async(t,pw,code)=>{let g=n().growers.find(e=>e.id===t),rec=await hmcPortalMakeRecord(code??g?.portalAccessCode,pw);return e(e=>{let v={...e.portalPinVault};return delete v[t],{portalPinVault:v,portalKeyVault:{...e.portalKeyVault,[t]:rec},growers:e.growers.map(e=>e.id===t?{...e,portalPinSet:!0}:e)}}),rec},clearPortalPin:t=>e(e=>{let n={...e.portalPinVault},k={...e.portalKeyVault};return delete n[t],delete k[t],{portalPinVault:n,portalKeyVault:k,growers:e.growers.map(e=>e.id===t?{...e,portalPinSet:!1}:e)}}),upgradePortalVault:async()=>{let r=await hmcPortalUpgradeVault(n());return r.changed&&e(e=>({portalPinVault:{},portalKeyVault:{...e.portalKeyVault,...r.added},portalFeedUrl:r.clearFeedUrl?``:e.portalFeedUrl})),r},',
  mainName,
)
main = once(
  'old plain-text PINs are moved over (or flagged for reset) after load',
  main,
  'e.contracts=(e.contracts??[]).map(yn),e.seasonArchives=e.seasonArchives??[])}',
  'e.contracts=(e.contracts??[]).map(yn),e.seasonArchives=e.seasonArchives??[],setTimeout(()=>{Y.getState().upgradePortalVault().then(r=>{if(!r.resetIds.length)return;let n=Y.getState().growers.filter(e=>r.resetIds.includes(e.id)).map(e=>e.name);window.alert(`Grower Portal security update\\n\\n${n.length} grower(s) had a short PIN that is no longer allowed: ${n.join(`, `)}.\\n\\nTheir portal sign-in is paused until you set a new password (at least 8 characters) on Growers → Grower Portal, then publish the portal again. Nothing else changed.`)}).catch(e=>console.error(`[portal] upgrade failed`,e))},0))}',
  mainName,
)

// Auto-publish: LAN only, key records
main = once('auto-publish reads key records', main, 'o=Y(e=>e.portalPinVault),s=Y(e=>e.portalAutoPublish)', 'o=Y(e=>e.portalKeyVault),s=Y(e=>e.portalAutoPublish)', mainName)
main = once(
  'auto-publish needs a valid key record',
  main,
  'e.filter(e=>e.portalEnabled&&e.portalAccessCode&&o[e.id]).length',
  'e.filter(e=>e.portalEnabled&&hmcPortalKeyFor(o,e)).length',
  mainName,
)
main = once('auto-publish passes key records', main, 'pinsByGrowerId:o}),f=window.hmcDesktop;', 'keysByGrowerId:o}),f=window.hmcDesktop;', mainName)
main = once(
  'auto-publish no longer uploads to filebin',
  main,
  'if((await f.writePortalFeed(d)).ok&&c&&f.ensurePortalServer&&await f.ensurePortalServer(!0),f.publishPortalFeed){let e=await f.publishPortalFeed(d);e.ok&&e.url&&l(e.url)}u(d.publishedAt)',
  '(await f.writePortalFeed(d)).ok&&c&&f.ensurePortalServer&&await f.ensurePortalServer(!0),u(d.publishedAt)',
  mainName,
)

// Company & Access → Grower Portal
main = once('publish panel reads key records', main, 'P=Y(e=>e.portalPinVault),F=Y(e=>e.dairySettings.moistureBands)', 'P=Y(e=>e.portalKeyVault),F=Y(e=>e.dairySettings.moistureBands)', mainName)
main = once(
  'publish panel explains sign-in',
  main,
  'They match their name to their contracts and unlock with a PIN. They cannot edit anything.',
  'They sign in with their own access code and portal password. They cannot edit anything.',
  mainName,
)
main = once(
  'auto-publish label says LAN',
  main,
  '`Auto-publish portal feed when loads change (growers with PIN set)`',
  '`Auto-update the LAN portal when loads change (growers with a portal password)`',
  mainName,
)
main = once(
  'cloud feed field replaced by the hosted-portal notice',
  main,
  '(0,X.jsxs)(`div`,{className:`field`,style:{marginTop:12},children:[(0,X.jsx)(`label`,{children:`Cloud feed URL (remote growers)`}),(0,X.jsx)(`input`,{value:w,onChange:e=>T(e.target.value),placeholder:`Published automatically to filebin…`})]})',
  '(0,X.jsx)(`div`,{className:`banner warn`,style:{marginTop:12},children:`Internet access for growers is coming with the hosted grower portal. Nothing is published to the internet now: growers use the LAN link below while on the farm Wi-Fi. The LAN link is plain HTTP on your local network — loads stay encrypted, but only use it on a network you trust.`})',
  mainName,
)
main = once(
  'publish button: LAN only, says who was skipped',
  main,
  'pinsByGrowerId:P});if(!r.growers.length){p(`No portal-enabled growers with a saved PIN. Enable portal + Save PIN on Growers.`);return}await window.hmcDesktop?.writePortalFeed?.(r);let i=await window.hmcDesktop?.publishPortalFeed?.(r);i?.ok&&i.url&&T(i.url),L(r.publishedAt);let a=await window.hmcDesktop?.ensurePortalServer?.(!0);a?.lanUrl&&U(a.lanUrl),p(i?.ok?`Published ${r.growers.length} grower(s). Share the Grower Portal link + feed URL.`:i?.message||`Saved local feed for ${r.growers.length} grower(s).`)',
  'keysByGrowerId:P});let sk=j.filter(e=>e.portalEnabled&&!hmcPortalKeyFor(P,e)).length;if(!r.growers.length){p(`No portal-enabled growers with a portal password.${sk?` ${sk} grower(s) need a new password (old 4-digit PINs no longer work).`:``} Set one on Growers → Grower Portal.`);return}let i=await window.hmcDesktop?.writePortalFeed?.(r);L(r.publishedAt);let a=await window.hmcDesktop?.ensurePortalServer?.(!0);a?.lanUrl&&U(a.lanUrl),p(i?.ok===!1?i.message:`Published ${r.growers.length} grower(s) to the LAN portal on this computer.${sk?` ${sk} grower(s) skipped: they need a new portal password.`:``} Give each grower the LAN link plus their own access code and password.`)',
  mainName,
)
main = remove(
  'copy cloud feed button removed',
  main,
  ',(0,X.jsx)(`button`,{type:`button`,className:`btn btn-secondary`,disabled:!w,onClick:()=>{w&&navigator.clipboard?.writeText(w),p(w?`Copied cloud feed: ${w}`:`Publish first`)},children:`Copy cloud feed URL`})',
  mainName,
)
main = once(
  'copy LAN link reports clipboard failures',
  main,
  'onClick:()=>{H&&navigator.clipboard?.writeText(H),p(H?`Copied LAN link: ${H}`:`No LAN URL yet`)}',
  'onClick:()=>{H?navigator.clipboard.writeText(H).then(()=>p(`Copied LAN link: ${H}`),()=>p(`Could not copy. The LAN link is: ${H}`)):p(`No LAN URL yet — publish first.`)}',
  mainName,
)
main = once(
  'publish panel footer: LAN sign-in, plain HTTP',
  main,
  '`Growers open `,(0,X.jsx)(`strong`,{children:`grower.html`}),` from the app package (or the LAN link), paste the cloud feed URL if off-site, pick their name, enter PIN. On a phone: browser menu → Add to Home Screen.`',
  '`Growers open `,(0,X.jsx)(`strong`,{children:`the LAN portal link`}),` on the farm Wi-Fi and sign in with their own access code and password. 5 wrong tries pause sign-in for that code for 15 minutes. On a phone: browser menu → Add to Home Screen.`',
  mainName,
)
main = every(
  'LAN status shows server errors',
  main,
  'te(e.running?`LAN portal running — ${e.lanUrl}`:`LAN portal server is stopped`)',
  'te(e.running?`LAN portal running — ${e.lanUrl} (plain HTTP, farm network only)`:e.message||`LAN portal server is stopped`)',
  mainName,
)

// Growers → Grower Portal
main = once('growers screen reads key records', main, 'h=Y(e=>e.setPortalPin),g=Y(e=>e.portalPinVault)', 'h=Y(e=>e.setPortalPin),g=Y(e=>e.portalKeyVault)', mainName)
main = once(
  'password label shows set / needs a new password',
  main,
  '(0,X.jsxs)(`label`,{children:[`Portal PIN`,` `,g[H.id]||H.portalPinSet?`(set)`:`(required to publish)`]})',
  '(0,X.jsxs)(`label`,{children:[`Portal password`,` `,hmcPortalKeyFor(g,H)?`(set)`:H.portalPinSet?`(needs a new password)`:`(required to publish)`]})',
  mainName,
)
main = once(
  'password field (8+ characters)',
  main,
  '(0,X.jsx)(`input`,{type:`password`,value:P,placeholder:`Set or change PIN`,onChange:e=>F(e.target.value)})',
  '(0,X.jsx)(`input`,{type:`text`,autoComplete:`off`,spellCheck:!1,value:P,placeholder:`At least 8 characters`,onChange:e=>F(e.target.value)})',
  mainName,
)
main = once(
  'new access code warns the password must be set again; suggest strong password',
  main,
  'onClick:()=>{c(H.id,{portalAccessCode:A(H.name)})},children:`New access code`})',
  'onClick:()=>{c(H.id,{portalAccessCode:A(H.name)}),L(`New access code made. Set a new portal password too: the old one stops working with a new code.`)},children:`New access code`}),(0,X.jsx)(`button`,{type:`button`,className:`btn btn-secondary btn-sm`,onClick:()=>{F(hmcPortalGeneratePassword()),L(``)},children:`Suggest strong password`})',
  mainName,
)
main = once(
  'save password enforces the rules and keeps only a key record',
  main,
  'disabled:P.trim().length<4,onClick:()=>{h(H.id,P.trim()),F(``),L(`PIN saved on this computer.`)},children:`Save PIN`',
  'disabled:!P.trim(),onClick:()=>{(async()=>{let t=P.trim(),n=hmcPortalPasswordProblem(t);if(n){L(n);return}if(!hmcPortalNormCode(H.portalAccessCode)){L(`Set an access code first.`);return}try{await h(H.id,t,H.portalAccessCode),F(``),L(`Saved. Give ${H.name} access code ${H.portalAccessCode} and password ${t} now — the password is not kept on this computer and cannot be shown again. Then publish the portal.`)}catch(e){L(e instanceof Error?e.message:`Could not save the password.`)}})()},children:`Save password`',
  mainName,
)
main = once(
  'emailed reset uses a strong password, text-only email',
  main,
  'let e=re(),t=String(H.portalAccessCode||``).trim()||A(H.name);H.portalAccessCode||c(H.id,{portalAccessCode:t}),h(H.id,e);let n=z({companyName:_.shortName||_.legalName||`HMC`,growerName:H.name,pin:e,accessCode:t}),r=await ye({to:H.email,subject:n.subject,bodyText:n.bodyText,html:n.html,filename:`HMC_Portal_PIN.html`});L(r.ok?`New PIN emailed to ${he(H.email)}. Re-publish the Grower Portal feed so phones get the new encryption.`:r.message),F(``)',
  'let e=hmcPortalGeneratePassword(),t=String(H.portalAccessCode||``).trim()||A(H.name);H.portalAccessCode||c(H.id,{portalAccessCode:t}),await h(H.id,e,t);let n=z({companyName:_.shortName||_.legalName||`HMC`,growerName:H.name,password:e,accessCode:t}),r=await ye({to:H.email,subject:n.subject,bodyText:n.bodyText,html:n.html,attach:!1,filename:`HMC_Portal_Password.html`});L(r.ok?`New password set and a mail draft opened to ${he(H.email)}. Send it, then publish the Grower Portal so the new password works.`:r.message),F(``)',
  mainName,
)
main = once('reset button says password', main, 'children:R?`Emailing…`:`Email new PIN (reset)`', 'children:R?`Emailing…`:`Email new password (reset)`', mainName)
main = once(
  'grower portal help text says password',
  main,
  '`Give the grower their access code + PIN. Forgot PIN: grower verifies their email in the portal (request goes to the dairy), then use `,(0,X.jsx)(`strong`,{children:`Email new PIN`}),',
  '`Give the grower their access code + portal password (at least 8 characters). Forgot password: the grower sends a reset request from the portal; check it came from the email on file, then use `,(0,X.jsx)(`strong`,{children:`Email new password`}),',
  mainName,
)
main = once('publish again after a password change', main, '`. Re-publish the portal after any PIN change.`', '`. Publish the portal again after any password change.`', mainName)
main = once(
  'grower that needs a new password gets a banner',
  main,
  'I?(0,X.jsx)(`div`,{className:`banner ok`,style:{gridColumn:`1 / -1`},children:I}):null]}):null]})',
  'I?(0,X.jsx)(`div`,{className:`banner ok`,style:{gridColumn:`1 / -1`},children:I}):null,H.portalPinSet&&!hmcPortalKeyFor(g,H)?(0,X.jsx)(`div`,{className:`banner warn`,style:{gridColumn:`1 / -1`},children:`This grower needs a new portal password. Old 4-digit PINs no longer work, and a password stops working when the access code changes. Set one above (at least 8 characters), then publish the portal.`}):null]}):null]})',
  mainName,
)

// App health
main = once(
  'self-check counts growers without a valid portal password',
  main,
  'let t=e.growers.filter(t=>t.portalEnabled&&!String(e.portalPinVault[t.id]||``).trim()&&!t.portalPinSet).length',
  'let t=e.growers.filter(t=>t.portalEnabled&&!hmcPortalKeyFor(e.portalKeyVault||{},t)).length',
  mainName,
)
for (const v of ['i', 'e', 'r']) {
  main = once(`self-check caller (${v}) passes key records`, main, `portalPinVault:${v}.portalPinVault}`, `portalKeyVault:${v}.portalKeyVault}`, mainName)
}
main = once(
  'self-check finding wording',
  main,
  '`${e} grower(s) have the portal enabled but no PIN — set a PIN before publishing so feed snapshots stay encrypted.`',
  '`${e} grower(s) have the portal enabled but no valid portal password (old 4-digit PINs must be reset) — set one on Growers before publishing.`',
  mainName,
)
main = once('self-check ok wording', main, '`Grower Portal PINs are set for enabled growers (or portal unused).`', '`Grower Portal passwords are set for enabled growers (or portal unused).`', mainName)
main = once('hardening finding names GitHub', main, 'update allowlist (filebin HTTPS).', 'update allowlist (GitHub HTTPS only).', mainName)
main = every('help says portal passwords', main, 'portal PINs', 'portal passwords', mainName)

// Help topics
main = once(
  'help: save a portal password',
  main,
  '`Set an access code (or generate one) and Save a PIN (4+ characters). Give both to that grower only.`',
  '`Set an access code (or generate one) and save a portal password (at least 8 characters — Suggest strong password makes one). Give both to that grower only.`',
  mainName,
)
main = once('help: no cloud feed', main, ' Off-site: share the cloud feed URL.`', ' Internet access is coming with the hosted grower portal.`', mainName)
main = once(
  'help: grower signs in',
  main,
  '`Grower opens the Grower Portal page, loads the feed, picks their name/contract, enters PIN.`',
  '`Grower opens the LAN link and signs in with their access code and password. 5 wrong tries pause sign-in for 15 minutes.`',
  mainName,
)
main = once(
  'help: strong password per grower',
  main,
  '`Give each Grower Portal user a unique PIN — snapshots are AES-encrypted with that PIN.`',
  '`Give each Grower Portal user their own access code and a strong password (8+ characters) — their loads are AES-encrypted with a key made from both.`',
  mainName,
)
main = once('help: passwords still matter', main, 'the PC and grower PINs still matter.', 'the PC and grower passwords still matter.', mainName)

// ---------------------------------------------------------------- HTML CSPs

indexHtml = remove(
  'desktop CSP drops public file hosts',
  indexHtml,
  ' https://filebin.net https://litter.catbox.moe https://files.catbox.moe https://gofile.io https://*.gofile.io',
  'index.html',
)
growerHtml = once(
  'grower page CSP: self only, no inline script',
  growerHtml,
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' https://filebin.net; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'",
  'grower.html',
)

for (const [file, text] of [
  [chunkPath, chunk],
  [growerPath, grower],
  [mainPath, main],
  [indexPath, indexHtml],
  [growerHtmlPath, growerHtml],
]) {
  if (fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text)
}
for (const line of changes) console.log(line)
