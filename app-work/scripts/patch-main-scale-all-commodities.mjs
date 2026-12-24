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
  'title:`Scale Import — every commodity`,body:`Open the scale CSV, XLS, or XLSX file. One Save stores every selected load, each in its own commodity. HMC tickets fill tons on loads you already saved on Harvest Day, or wait there for moisture and bushel weight.`,bullets:[`Check where products such as plain Silage go before you save`,`After saving, add or match missing haulers, growers, fields, and trucks`,`Re-import after more tickets land`]',
)
once(
  'the how-to says every commodity is kept',
  'title:`Fill delivered tons from the scale`,summary:`Import scale tickets later and match them to saved loads by ticket number.`',
  'title:`Import loads from the scale`,summary:`One scale file and one Save bring in every commodity. HMC tickets fill tons on saved loads by ticket number, or wait on Harvest Day.`',
)
once(
  'the how-to steps cover every commodity',
  'steps:[`Save the load on Harvest Day with the ticket number even if tons are blank.`,`Open Scale Import from the left menu.`,`Import the scale file / workbook for that day.`,`Confirm ticket numbers match what you saved on Harvest Day.`,`Apply matches — delivered tons update on those loads without changing moisture or bushel weight.`]',
  'steps:[`Open Scale Import from the left menu and drop in the CSV, XLS, or XLSX file.`,`Check where products that do not name a commodity go. Plain Silage starts on Corn Silage.`,`Untick any loads you do not want, then click Save. Nothing is saved before that.`,`Open each commodity from the counts, or answer the missing haulers, growers, fields, and trucks.`,`HMC tickets with no Harvest Day load wait on Harvest Day. Enter moisture and bushel weight there, then Assign.`]',
)
once(
  'the Load audit says how many scale tickets are waiting',
  'e===`audit`?(0,X.jsx)(Xr,{}):null',
  'e===`audit`?(0,X.jsxs)(X.Fragment,{children:[__cass&&__cass.HmcWaiting?(0,X.jsx)(__cass.HmcWaiting,{}):null,(0,X.jsx)(Xr,{})]}):null',
)

fs.writeFileSync(mainPath, main)
