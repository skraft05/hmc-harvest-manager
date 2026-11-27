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
 *   node scripts/make-unlock-code.mjs --owner XXXX-XXXX-XXXX
 *
 * The code works on that computer only. It is checked offline. There is no
 * card form and no call to a payment service here. After the buyer pays the
 * one-time Stripe Payment Link, run this without --owner and send them the
 * code it prints. A year later, use make-renewal-code.mjs.
 *
 * --owner is for Stratton's own computer. That copy is not on a payment plan.
 * Prices live in electron/demoLicense.cjs.
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { unlockCodeForMachine, ownerCodeForMachine, lockMessage, buyOffer } = require('../electron/demoLicense.cjs')

const args = process.argv.slice(2).filter((arg) => arg !== '--owner')
const owner = process.argv.includes('--owner')
const arg = args[0]
if (!arg || arg === '--help' || arg === '-h') {
  console.log(`Usage: node scripts/make-unlock-code.mjs [--owner] <computer-code>

The computer code is on the buyer's Simple Harvest screen, under the version.
Example: node scripts/make-unlock-code.mjs ABCD-EFGH-JKMN

Without --owner, this is the one-time purchase. --owner is Stratton's own computer and is not on a payment plan.

${lockMessage()}
${buyOffer()}`)
  process.exit(arg ? 0 : 1)
}

const code = owner ? ownerCodeForMachine(arg) : unlockCodeForMachine(arg)
if (!code) {
  console.error('That computer code is not valid. It looks like XXXX-XXXX-XXXX.')
  process.exit(1)
}
console.log(code)
