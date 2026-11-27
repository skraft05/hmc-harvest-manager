#!/usr/bin/env node
/**
 * Make a monthly-plan code for one computer.
 *
 * From the app-work folder, after each paid month:
 *   node scripts/make-monthly-code.mjs XXXX-XXXX-XXXX 3
 *
 * The number is how many months are paid, counting from the first one.
 * The code works on that computer only. It is checked offline. There is no
 * card form here. When a month is not paid, the working screens lock until
 * a code covers the current month. After every month in the plan is paid,
 * use make-renewal-code.mjs for the yearly update payment.
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { monthlyCodeForMachine, monthlyLapseMessage, MONTHLY_MONTHS } = require('../electron/demoLicense.cjs')

const [computer, months] = process.argv.slice(2)
if (!computer || computer === '--help' || computer === '-h' || !months) {
  console.log(`Usage: node scripts/make-monthly-code.mjs <computer-code> <months-paid>

<months-paid> is 1 through ${MONTHLY_MONTHS}, the number of months paid so far.
Example: node scripts/make-monthly-code.mjs ABCD-EFGH-JKMN 1

${monthlyLapseMessage()}`)
  process.exit(computer ? 0 : 1)
}

const code = monthlyCodeForMachine(computer, Number(months))
if (!code) {
  console.error(`That needs a computer code like XXXX-XXXX-XXXX and a month count from 1 to ${MONTHLY_MONTHS}.`)
  process.exit(1)
}
console.log(code)
