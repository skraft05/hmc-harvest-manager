#!/usr/bin/env node
/**
 * Applies the five audit-finding rules to the shipped main-window files
 * (dist/assets/main-*.js and the shared jsx-runtime-*.js chunk). Same method as
 * patch-main-audit-fixes.mjs: exact-text replacements, each must match once, safe
 * to run again. Run patch-main-audit-fixes.mjs first, then this one. The rules
 * live in src/cass/hmcRules.cjs and are copied into the chunk as source text.
 *
 *   node scripts/patch-main-audit-findings.mjs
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

const START = '/*hmc-rules:start*/'
const END = '/*hmc-rules:end*/'
if (!chunk.includes(START)) throw new Error('run patch-main-audit-fixes.mjs first')
const block = `${START}${rules.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n')}${END}`
{
  const next = chunk.slice(0, chunk.indexOf(START)) + block + chunk.slice(chunk.indexOf(END) + END.length)
  changes.push(next === chunk ? 'already applied: shared rule functions' : 'patched: shared rule functions (refreshed)')
  chunk = next
}

/** Export `name` from the shared chunk and import it into main as `alias`. */
function share(name, alias) {
  if (!chunk.includes(`${name} as ${alias.replace('__', 'hmcShared_')}`)) {
    const exportAt = chunk.lastIndexOf('export{')
    const closeAt = chunk.indexOf('}', exportAt)
    if (exportAt < 0 || closeAt < 0) throw new Error('shared chunk has no export list')
    chunk = `${chunk.slice(0, closeAt)},${name} as ${alias.replace('__', 'hmcShared_')}${chunk.slice(closeAt)}`
    changes.push(`patched: chunk exports ${name}`)
  }
  if (!main.includes(`${alias.replace('__', 'hmcShared_')} as ${alias}`)) {
    const importAt = main.indexOf(`}from"./${chunkName}"`)
    if (importAt < 0) throw new Error('main import of the shared chunk not found')
    main = `${main.slice(0, importAt)},${alias.replace('__', 'hmcShared_')} as ${alias}${main.slice(importAt)}`
    changes.push(`patched: main imports ${name}`)
  }
}

const mainEdits = []
const edit = (label, from, to) => mainEdits.push([label, from, to])

/* ----------------------- rule 1: corrected bushel weight ---------------------- */

chunk = once(
  'corrected bushel weight = BW + slope x (moisture % - 15.5)',
  chunk,
  'function le(e,t,n=S){let r=t-ee;return r===0?e:e+n/r}',
  'function le(e,t,n=S){return hmcRuleCorrectedBushelWeight(e,t,n)}',
  chunkName,
)

/* ------------------------------------ write ----------------------------------- */

for (const [label, from, to] of mainEdits) main = once(label, main, from, to, mainName)
fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
