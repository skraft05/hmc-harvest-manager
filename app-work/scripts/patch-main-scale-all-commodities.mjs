#!/usr/bin/env node
/**
 * Scale Import reads every commodity. The screen is src/cass/scaleImport.jsx;
 * the main bundle hands it the SheetJS copy it already carries, and its Help
 * text says where each commodity goes. The HMC-only screen in the main bundle
 * is only drawn when the CASS bundle did not load.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-scale-all-commodities.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist')
const mainName = fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')

function once(label, from, to) {
  if (main.includes(to)) {
    console.log(`already applied: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  main = main.replace(from, () => to)
  console.log(`patched: ${label}`)
}

once('Scale Import gets the workbook reader', '(0,X.jsx)(__cass.ScaleImport,{Hmc:US})', '(0,X.jsx)(__cass.ScaleImport,{xlsx:{read:_S,utils:LS}})')
once(
  'the tour says every commodity is kept',
  'title:`Scale Import — fill delivered tons`,body:`Import the scale XLS/XLSX export. The app keeps High Moisture Corn / HMC rows and matches ticket numbers to loads you already saved on Harvest Day.`,bullets:[`Enter tickets on Harvest Day first (tons can be blank)`,`Re-import after more tickets land`,`Unmatched scale tickets stay unmatched until you create the load`]',
  'title:`Scale Import — every commodity`,body:`Import the scale XLS/XLSX export. Each load goes to the commodity its product names. HMC tickets fill tons on loads you already saved on Harvest Day; every other commodity is added to its own load list.`,bullets:[`Enter HMC tickets on Harvest Day first (tons can be blank)`,`Choose a commodity for products such as plain Silage`,`Re-import after more tickets land`]',
)
once(
  'the how-to says every commodity is kept',
  'title:`Fill delivered tons from the scale`,summary:`Import scale tickets later and match them to saved loads by ticket number.`',
  'title:`Import loads from the scale`,summary:`One scale file brings in every commodity. HMC tickets fill tons on saved loads by ticket number.`',
)
once(
  'the how-to steps cover every commodity',
  'steps:[`Save the load on Harvest Day with the ticket number even if tons are blank.`,`Open Scale Import from the left menu.`,`Import the scale file / workbook for that day.`,`Confirm ticket numbers match what you saved on Harvest Day.`,`Apply matches — delivered tons update on those loads without changing moisture or bushel weight.`]',
  'steps:[`For HMC, save the load on Harvest Day with the ticket number even if tons are blank.`,`Open Scale Import from the left menu.`,`Select the scale file. The loads are listed by commodity.`,`Choose a commodity for any product that does not name one, such as plain Silage.`,`Click Import — HMC tons fill on the matching Harvest Day loads, and every other commodity is added to its own load list.`]',
)

fs.writeFileSync(mainPath, main)
