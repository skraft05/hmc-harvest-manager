#!/usr/bin/env node
/**
 * Make a Simple Harvest purchase code for one computer.
 *
 * The buyer reads the computer code in the sidebar, under the version
 * (Computer XXXX-XXXX-XXXX), or on the demo-ended screen
 * (This computer: XXXX-XXXX-XXXX).
 *
 * From the app-work folder:
 *   node scripts/make-unlock-code.mjs XXXX-XXXX-XXXX
 *
 * The code works on that computer only. It is checked offline. There is no
 * card form and no call to a payment service here. After the buyer pays the
 * Stripe Payment Link, run this and send them the code it prints.
 *
 * The price is PURCHASE_PRICE_USD in electron/demoLicense.cjs.
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { unlockCodeForMachine, lockMessage } = require('../electron/demoLicense.cjs')

const arg = process.argv[2]
if (!arg || arg === '--help' || arg === '-h') {
  console.log(`Usage: node scripts/make-unlock-code.mjs <computer-code>

The computer code is on the buyer's Simple Harvest screen, under the version.
Example: node scripts/make-unlock-code.mjs ABCD-EFGH-JKMN

${lockMessage()}`)
  process.exit(arg ? 0 : 1)
}

const code = unlockCodeForMachine(arg)
if (!code) {
  console.error('That computer code is not valid. It looks like XXXX-XXXX-XXXX.')
  process.exit(1)
}
console.log(code)
