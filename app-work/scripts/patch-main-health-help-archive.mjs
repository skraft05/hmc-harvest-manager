#!/usr/bin/env node
/**
 * Applies Help tutorial video path, Updates error banner state, and Harvest year
 * archive list/feedback/recall fixes to the shipped main bundle.
 *
 *   node scripts/patch-main-health-help-archive.mjs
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

// `done` is text that shows the change is in even after a later patch script rewrote it.
function once(label, text, from, to, file, done) {
  if (text.includes(to) || (done && text.includes(done))) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}

main = once(
  'load tutorial video relative to index.html under file://',
  main,
  'wn=`/tutorial/hmc-guided-tour.mp4`',
  'wn=`./tutorial/hmc-guided-tour.mp4`',
  mainName,
)

main = once(
  'track update check error state in Help dialog',
  main,
  '[_,v]=(0,J.useState)(null),[y,b]=(0,J.useState)(``),[x,S]=(0,J.useState)(!1),[C,w]=(0,J.useState)(`capability`)',
  '[_,v]=(0,J.useState)(null),[y,b]=(0,J.useState)(``),[yErr,setYErr]=(0,J.useState)(!1),[x,S]=(0,J.useState)(!1),[C,w]=(0,J.useState)(`capability`)',
  mainName,
)

main = once(
  'mark ok:false and thrown errors as update error banners',
  main,
  'async function R(){S(!0),b(``);try{if(window.hmcDesktop?.checkForUpdates){i&&window.hmcDesktop.setFeedUrl&&await window.hmcDesktop.setFeedUrl(i);let e=await window.hmcDesktop.checkForUpdates(i);if(b(e.message),e.update?.url&&confirm(`Update ${e.update.version} is available.\\n\\n${e.update.notes||``}\\n\\nDownload and install now?`)){b(`Downloading & installing update…`);let t=await window.hmcDesktop.downloadUpdate({url:e.update.url,sha256:e.update.sha256});b(t.message)}}else if(i){let e=await fetch(i,{cache:`no-store`});if(!e.ok)throw Error(`Feed returned ${e.status}`);let t=await e.json();t.version&&t.version!==`1.20.37`?(b(`Version ${t.version} available (you have ${zn}). Opening download…`),window.open(t.url,`_blank`)):b(`You\'re on the latest version (${zn}).`)}else b(`Set an Update feed URL below, then check again. Or use the desktop app for automatic updates.`)}catch(e){b(e instanceof Error?e.message:`Update check failed`)}finally{S(!1)}}',
  'async function R(){S(!0),b(``),setYErr(!1);try{if(window.hmcDesktop?.checkForUpdates){i&&window.hmcDesktop.setFeedUrl&&await window.hmcDesktop.setFeedUrl(i);let e=await window.hmcDesktop.checkForUpdates(i);if(setYErr(e?.ok===!1),b(e.message),e.update?.url&&confirm(`Update ${e.update.version} is available.\\n\\n${e.update.notes||``}\\n\\nDownload and install now?`)){setYErr(!1),b(`Downloading & installing update…`);let t=await window.hmcDesktop.downloadUpdate({url:e.update.url,sha256:e.update.sha256});setYErr(t?.ok===!1),b(t.message)}}else if(i){let e=await fetch(i,{cache:`no-store`});if(!e.ok)throw Error(`Feed returned ${e.status}`);let t=await e.json();t.version&&t.version!==`1.20.37`?(b(`Version ${t.version} available (you have ${zn}). Opening download…`),window.open(t.url,`_blank`)):b(`You\'re on the latest version (${zn}).`)}else setYErr(!0),b(`Set an Update feed URL below, then check again. Or use the desktop app for automatic updates.`)}catch(e){setYErr(!0),b(e instanceof Error?e.message:`Update check failed`)}finally{S(!1)}}',
  mainName,
  'async function R(){S(!0),b(``),setYErr(!1);',
)

main = once(
  'render Help Updates banner as bad on failure',
  main,
  'y?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:y}):null',
  'y?(0,X.jsx)(`div`,{className:yErr?`banner bad`:`banner ok`,style:{marginTop:12},children:y}):null',
  mainName,
)

main = once(
  'use standard list-item styling for Archived years list',
  main,
  'e.length?(0,X.jsx)(`ul`,{className:`grower-list`,children:e.map(e=>(0,X.jsx)(`li`,{children:(0,X.jsxs)(`button`,{type:`button`,className:x?.id===e.id?`grower-row is-active`:`grower-row`,onClick:()=>b(e.id),children:[(0,X.jsx)(`strong`,{children:e.harvestYear}),(0,X.jsxs)(`span`,{className:`muted`,children:[e.growers.length,` growers · `,e.loads.length,` loads`]})]})},e.id))}):(0,X.jsx)(`div`,{className:`empty-state`,children:`No archives yet.`})',
  'e.length?(0,X.jsx)(`div`,{className:`list`,children:e.map(e=>(0,X.jsxs)(`button`,{type:`button`,className:x?.id===e.id?`list-item is-active`:`list-item`,onClick:()=>{b(e.id),m(``)},children:[(0,X.jsx)(`div`,{className:`list-title`,children:e.harvestYear}),(0,X.jsxs)(`div`,{className:`list-meta`,children:[e.growers.length,` growers · `,e.loads.length,` loads`]})]},e.id))}):(0,X.jsx)(`div`,{className:`empty-state`,children:`No archives yet.`})',
  mainName,
  'className:x?.id===e.id?`list-item is-active`:`list-item`,onClick:()=>{b(e.id),m(``)},children:[(0,X.jsx)(`div`,{className:`list-title`,children:e.harvestYear})',
)

main = once(
  'show archive feedback banner beside detail action buttons',
  main,
  '`Delete archive`})]}),(0,X.jsx)(`h3`,{className:`section-title`,style:{marginTop:24},children:`Growers in archive`})',
  '`Delete archive`})]}),p?(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:12},children:p}):null,(0,X.jsx)(`h3`,{className:`section-title`,style:{marginTop:24},children:`Growers in archive`})',
  mainName,
  '`Delete archive`})]}),p&&__arcAt===`detail`?(0,X.jsx)(`div`,{className:`banner ok`',
)

main = once(
  'prevent duplicate recalled contracts when recalling the same archive twice',
  main,
  'for(let e of i.contracts){if(!a.has(e.growerId))continue;let t=o.get(e.growerId);if(!t)continue;let r=fn(`c`);n.push(yn({...e,id:r,growerId:t,active:!1,inactiveAt:new Date().toISOString(),harvestYear:e.harvestYear||i.harvestYear,name:`${e.name} (${i.harvestYear})`})),s+=1}',
  'for(let e of i.contracts){if(!a.has(e.growerId))continue;let t=o.get(e.growerId);if(!t)continue;let yr=e.harvestYear||i.harvestYear,nm=`${e.name} (${i.harvestYear})`;if(n.some(c=>c.growerId===t&&c.name.trim().toLowerCase()===nm.trim().toLowerCase()&&(c.harvestYear||``)===yr))continue;let r=fn(`c`);n.push(yn({...e,id:r,growerId:t,active:!1,inactiveAt:new Date().toISOString(),harvestYear:yr,name:nm})),s+=1}',
  mainName,
)

fs.writeFileSync(mainPath, main)
for (const line of changes) console.log(line)
