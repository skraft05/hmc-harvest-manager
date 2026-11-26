// Adds Audit all to the built main window: the sidebar entry, scale-house access,
// the route to the CASS screen, and the HMC load math handed to CASS at install.
// Safe to run more than once. Usage: node scripts/patch-main-audit-all.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8')
const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)?.[1]
if (!entry) throw new Error('dist/index.html does not load a main-*.js bundle')
const file = path.join(root, 'dist/assets', entry)
let code = readFileSync(file, 'utf8')
const before = code

function once(label, done, pattern, replace) {
  if (done.test(code)) return console.log(`${label}: already patched`)
  if (!pattern.test(code)) throw new Error(`${label}: anchor not found in ${entry}`)
  code = code.replace(pattern, replace)
  console.log(`${label}: patched`)
}

once('sidebar', /\{id:`auditall`/, /\{id:`audit`,label:`Load audit`\}/, '$&,{id:`auditall`,label:`Audit all`}')
once('scale-house access', /Te=\[[^\]]*`auditall`/, /(Te=\[[^\]]*`audit`)(?=[,\]])/, '$1,`auditall`')
once('route', /e===`auditall`/, /e===`audit`\?\(0,X\.jsx\)\(\w+,\{\}\):null,/, 'e===`auditall`&&__cass&&__cass.AuditAll?(0,X.jsx)(__cass.AuditAll,{}):null,$&')

// The Load audit row calls calculateLoad({ testedBushelWeight, ... }) and prices on tranches[0].
const calc = code.match(/(\w+)\(\{testedBushelWeight:n\.testedBushelWeight,testedMoisture:n\.testedMoisture/)?.[1]
const price = code.match(/\?(\w+)\(i\.tranches\[0\]\):0,c0?=/)?.[1]
if (!calc || !price) throw new Error('could not find the Load audit HMC math in the main bundle')
once('HMC math', /window\.HmcCass\.install\(\{[^}]*calculateLoad:/, /(window\.HmcCass\.install\(\{[^}]*)\}\)/, `$1,calculateLoad:${calc},tranchePrice:${price}})`)

if (code !== before) writeFileSync(file, code)
