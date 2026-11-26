#!/usr/bin/env node
/**
 * HMC Scale Import picks the ticket column by name, not by column order: a
 * "Ticket Time" or "Ticket Date" column is never read as the ticket number,
 * and "Ticket Number" / "Ticket #" / "Ticket No" wins over a plain "Ticket".
 * Before, the last header containing "ticket" won, so a file with Ticket
 * Number before Ticket Time (or with a Ticket Date column) imported the time
 * or date digits as ticket numbers and matched no loads.
 *
 * Money shows $0.00, never -$0.00, for an amount that rounds to zero (the CCA
 * of an unpriced contract row is -0).
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run after patch-main-health-hmc.mjs.
 *
 *   node scripts/patch-main-scale-ticket-money.mjs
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

main = once(
  'HMC scale import: ticket column by name, never Ticket Time or Ticket Date',
  main,
  'r&&(/ticket|ticket\\s*#|ticket\\s*no|ticket\\s*number/.test(r)?t.ticket=n:/commodity|product|crop|material|item|description/.test(r)?t.commodity=n:/^tons$|net\\s*tons|delivered\\s*tons|tonnage/.test(r)?t.tons=n:/^net$|net\\s*(wt|weight|lbs|pounds)|netlbs/.test(r)?t.netLbs=n:/^gross$/.test(r)||/gross/.test(r)&&/lb|pound|wt|weight/.test(r)?t.grossLbs=n:/tare/.test(r)?t.tareLbs=n:/^qty$|^quantity$/.test(r)?t.quantity=n:/^unit$|^units$/.test(r)?t.units=n:/^date$|ticket\\s*date|weigh\\s*date/.test(r)&&(t.date=n))',
  'r&&(/^date$|ticket\\s*date|weigh\\s*date/.test(r)?t.date=n:/ticket\\s*time|^time$/.test(r)?0:/ticket|ticket\\s*#|ticket\\s*no|ticket\\s*number/.test(r)?(t.ticket==null||/ticket\\s*(#|no\\b|num)/.test(r))&&(t.ticket=n):/commodity|product|crop|material|item|description/.test(r)?t.commodity=n:/^tons$|net\\s*tons|delivered\\s*tons|tonnage/.test(r)?t.tons=n:/^net$|net\\s*(wt|weight|lbs|pounds)|netlbs/.test(r)?t.netLbs=n:/^gross$/.test(r)||/gross/.test(r)&&/lb|pound|wt|weight/.test(r)?t.grossLbs=n:/tare/.test(r)?t.tareLbs=n:/^qty$|^quantity$/.test(r)?t.quantity=n:/^unit$|^units$/.test(r)&&(t.units=n))',
  mainName,
)

chunk = once(
  'money that rounds to zero shows $0.00, not -$0.00',
  chunk,
  'function T(e){let t=Number(e);return Number.isFinite(t)?t.toLocaleString(`en-US`,{style:`currency`,currency:`USD`})',
  'function T(e){let t=Number(e);return Math.abs(t)<.005&&(t=0),Number.isFinite(t)?t.toLocaleString(`en-US`,{style:`currency`,currency:`USD`})',
  chunkName,
)

fs.writeFileSync(mainPath, main)
fs.writeFileSync(chunkPath, chunk)
for (const line of changes) console.log(line)
