#!/usr/bin/env node
/**
 * Applies HMC harvest form, Word contract escaping, scale import header
 * matching, and contract PDF upload filter fixes to the shipped main bundle.
 *
 *   node scripts/patch-main-health-hmc.mjs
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
  'decode XML entities in Word contract runs before re-encoding',
  main,
  'function mr(e){let t=[],n=``;rr.lastIndex=0;let r;for(;r=rr.exec(e);)t.push({openAttrs:r[1]||``,text:r[2],index:r.index,matchLen:r[0].length}),n+=r[2];return{runs:t,full:n}}',
  'function mr(e){let t=[],n=``,o=e=>e.replace(/&(?:lt|gt|quot|apos|amp);/g,e=>e===`&lt;`?`<`:e===`&gt;`?`>`:e===`&quot;`?`"`:e===`&apos;`?`\'`:`&`);rr.lastIndex=0;let r;for(;r=rr.exec(e);){let e=o(r[2]);t.push({openAttrs:r[1]||``,text:e,index:r.index,matchLen:r[0].length}),n+=e}return{runs:t,full:n}}',
  mainName,
)

main = once(
  'clear stale fieldId on HMC Harvest when grower or contract changes',
  main,
  'le=(0,J.useMemo)(()=>Dt(m,{companyId:y.truckingCompanyId,truckUnitId:y.truckUnitId,truck:ce}).map(e=>({id:e.id,label:e.name})),[m,y.truckingCompanyId,y.truckUnitId,ce]);(0,J.useEffect)(()=>{let e=window.hmcDesktop;',
  'le=(0,J.useMemo)(()=>Dt(m,{companyId:y.truckingCompanyId,truckUnitId:y.truckUnitId,truck:ce}).map(e=>({id:e.id,label:e.name})),[m,y.truckingCompanyId,y.truckUnitId,ce]);let _hmcScope=(0,J.useRef)(`${z||``}:${B?.id||``}`);(0,J.useEffect)(()=>{let e=`${z||``}:${B?.id||``}`;_hmcScope.current!==e&&(_hmcScope.current=e,b(e=>({...e,fieldId:``})),S(``),w(``))},[z,B?.id]);(0,J.useEffect)(()=>{let e=window.hmcDesktop;',
  mainName,
)

main = once(
  'show blended Contract $/bu in HMC Harvest Results strip',
  main,
  'children:`Contract $/bu`}),(0,X.jsx)(`div`,{className:`value`,children:q(ee)})',
  'children:`Contract $/bu`}),(0,X.jsx)(`div`,{className:`value`,children:q(B?.tranches?.length?G.blendedPricePerBu:ee)})',
  mainName,
  ':q(B?.tranches?.length?G.blendedPricePerBu:ee)})',
)

main = once(
  'recognize plain Net, Gross, Quantity, and Units headers in HMC scale import',
  main,
  'function VS(e){let t={};return e.forEach((e,n)=>{let r=RS(e).toLowerCase();r&&(/ticket|ticket\\s*#|ticket\\s*no|ticket\\s*number/.test(r)?t.ticket=n:/commodity|product|crop|material|item|description/.test(r)?t.commodity=n:/^tons$|net\\s*tons|delivered\\s*tons|tonnage/.test(r)?t.tons=n:/net\\s*(wt|weight|lbs|pounds)|netlbs/.test(r)?t.netLbs=n:/gross/.test(r)&&/lb|pound|wt|weight/.test(r)?t.grossLbs=n:/tare/.test(r)?t.tareLbs=n:/^date$|ticket\\s*date|weigh\\s*date/.test(r)&&(t.date=n))}),t}',
  'function VS(e){let t={};return e.forEach((e,n)=>{let r=RS(e).toLowerCase();r&&(/ticket|ticket\\s*#|ticket\\s*no|ticket\\s*number/.test(r)?t.ticket=n:/commodity|product|crop|material|item|description/.test(r)?t.commodity=n:/^tons$|net\\s*tons|delivered\\s*tons|tonnage/.test(r)?t.tons=n:/^net$|net\\s*(wt|weight|lbs|pounds)|netlbs/.test(r)?t.netLbs=n:/^gross$/.test(r)||/gross/.test(r)&&/lb|pound|wt|weight/.test(r)?t.grossLbs=n:/tare/.test(r)?t.tareLbs=n:/^qty$|^quantity$/.test(r)?t.quantity=n:/^unit$|^units$/.test(r)?t.units=n:/^date$|ticket\\s*date|weigh\\s*date/.test(r)&&(t.date=n))}),t}',
  mainName,
  '/^qty$|^quantity$/.test(r)?t.quantity=n:/^unit$|^units$/.test(r)',
)

main = once(
  'accept Quantity column in HMC scale header detection',
  main,
  'if(t.ticket!=null&&(t.tons!=null||t.netLbs!=null||t.commodity!=null)){c=e,l=t;break}',
  'if(t.ticket!=null&&(t.tons!=null||t.netLbs!=null||t.quantity!=null||t.commodity!=null)){c=e,l=t;break}',
  mainName,
)

main = once(
  'fall back to Quantity + Units when computing tons in HMC scale import',
  main,
  'let u=l.tons==null?0:zS(t[l.tons]),d=l.netLbs==null?0:zS(t[l.netLbs]),f=l.grossLbs==null?0:zS(t[l.grossLbs]),p=l.tareLbs==null?0:zS(t[l.tareLbs]);!(u>0)&&d>0&&(u=d/2e3),!(u>0)&&f>0&&p>=0&&(u=(f-p)/2e3)',
  'let u=l.tons==null?0:zS(t[l.tons]),d=l.netLbs==null?0:zS(t[l.netLbs]),f=l.grossLbs==null?0:zS(t[l.grossLbs]),p=l.tareLbs==null?0:zS(t[l.tareLbs]),y=l.quantity==null?0:zS(t[l.quantity]),g=l.units==null?``:RS(t[l.units]).toLowerCase();!(u>0)&&y>0&&(/\\bton/.test(g)?u=y:/\\b(lb|pound)/.test(g)&&!(d>0)&&(d=y)),!(u>0)&&d>0&&(u=d/2e3),!(u>0)&&f>0&&p>=0&&(u=(f-p)/2e3)',
  mainName,
)

main = once(
  'drop duplicate empty-rows warning banner in HMC scale import',
  main,
  'return r.length||n.push(`No HMC / High Moisture Corn tickets with tons found. Check that the scale file labels HMC loads.`),{hmcRows:r,skippedNonHmc:i,totalRows:a,warnings:n}',
  'return{hmcRows:r,skippedNonHmc:i,totalRows:a,warnings:n}',
  mainName,
)

main = once(
  'allow PDF selection in HMC Growers contract upload input',
  main,
  'accept:`.docx,.png,.jpg,.jpeg,.webp,.txt,image/*`,hidden:!0,disabled:C,onChange:e=>ge(e.target.files?.[0])',
  'accept:`.docx,.pdf,.png,.jpg,.jpeg,.webp,.txt,application/pdf,image/*`,hidden:!0,disabled:C,onChange:e=>ge(e.target.files?.[0])',
  mainName,
)

fs.writeFileSync(mainPath, main)
for (const line of changes) console.log(line)
