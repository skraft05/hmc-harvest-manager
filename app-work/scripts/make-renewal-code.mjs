#!/usr/bin/env node
/**
 * Make a yearly update code for one computer.
 *
 * From the app-work folder, after the anniversary payment:
 *   node scripts/make-renewal-code.mjs XXXX-XXXX-XXXX 1
 *
 * Year 1 is the first anniversary after the purchase is paid in full.
 * Year 2 is the next one. The code works on that computer only. It is
 * checked offline. There is no card form here. If the anniversary is not
 * paid, the working screens lock until a code covers that year.
 *
 * Stratton's own computer is not on a payment plan. This code does not
 * apply to it.
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { renewalCodeForMachine, renewalLapseMessage } = require('../electron/demoLicense.cjs')

const [computer, year] = process.argv.slice(2)
if (!computer || computer === '--help' || computer === '-h' || !year) {
  console.log(`Usage: node scripts/make-renewal-code.mjs <computer-code> <year>

<year> is 1 for the first anniversary, 2 for the next, and so on.
Example: node scripts/make-renewal-code.mjs ABCD-EFGH-JKMN 1

${renewalLapseMessage()}`)
  process.exit(computer ? 0 : 1)
}

const code = renewalCodeForMachine(computer, Number(year))
if (!code) {
  console.error('That needs a computer code like XXXX-XXXX-XXXX and a year number.')
  process.exit(1)
}
console.log(code)
