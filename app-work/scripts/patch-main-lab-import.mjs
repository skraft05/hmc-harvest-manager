#!/usr/bin/env node
/**
 * Adds the Lab Import tab to the built main window, after Scale import and open
 * to the same roles. The screen is src/cass/labImport.jsx; the main bundle hands
 * it the SheetJS copy it already carries.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-lab-import.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist')
const mainName = fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')

function once(label, done, from, to) {
  if (main.includes(done)) {
    console.log(`already applied: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  main = main.replace(from, () => to)
  console.log(`patched: ${label}`)
}

once('sidebar', '{id:`labimport`', '{id:`import`,label:`Scale import`},', '{id:`import`,label:`Scale import`},{id:`labimport`,label:`Lab import`},')
once('access', '`settlements`,`import`,`labimport`', '`rfv`,`settlements`,`import`,', '`rfv`,`settlements`,`import`,`labimport`,')
once('route', 'e===`labimport`&&', 'e===`import`&&__cass&&__cass.ScaleImport?', 'e===`labimport`&&__cass&&__cass.LabImport?(0,X.jsx)(__cass.LabImport,{xlsx:{read:_S,utils:LS}}):null,e===`import`&&__cass&&__cass.ScaleImport?')

fs.writeFileSync(mainPath, main)
