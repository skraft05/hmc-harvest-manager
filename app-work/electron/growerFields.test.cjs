const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const DIST = path.join(__dirname, '..', 'dist')
const PORTAL_ONLY_FIELDS = ['portalEnabled', 'portalAccessCode', 'portalPinSet', 'portalPinSalt']

function mainBundle() {
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8')
  const name = indexHtml.match(/assets\/(main-[\w-]+\.js)/)[1]
  return fs.readFileSync(path.join(DIST, 'assets', name), 'utf8')
}

/** Pull a small function out of the minified bundle and run it on its own. */
function extract(main, start, end) {
  const from = main.indexOf(start)
  assert.ok(from >= 0, `bundle has ${start}`)
  const to = main.indexOf(end, from)
  assert.ok(to > from, `bundle has ${end} after ${start}`)
  return main.slice(from, to)
}

test('a new grower has none of the portal fields', () => {
  const main = mainBundle()
  const source = extract(main, 'function hn(e){', 'function gn(')
  const newGrower = vm.runInNewContext(`let n = 0; const fn = (p) => p + '_' + ++n; ${source}; hn`)
  const grower = JSON.parse(JSON.stringify(newGrower('Rivera Family Farms')))
  assert.equal(grower.name, 'Rivera Family Farms')
  assert.equal(grower.active, true)
  assert.match(grower.id, /^g_/)
  assert.deepEqual(Object.keys(grower).filter((k) => /portal/i.test(k)), [])
  for (const field of PORTAL_ONLY_FIELDS) assert.ok(!(field in grower), `${field} is not on a new grower`)

  for (const field of PORTAL_ONLY_FIELDS) assert.ok(!main.includes(field), `main bundle never writes ${field}`)
})

test('existing growers keep their portal fields through the store helpers', () => {
  const main = mainBundle()
  const normalise = vm.runInNewContext(`${extract(main, 'function bn(e){', 'var Y=')}; bn`)
  const makeStore = vm.runInNewContext(`(e) => ({ ${extract(main, 'updateGrower:(t,n)=>', ',removeGrower:')} })`)
  const updateGrower = (id, patch) => (state) => {
    let result
    makeStore((apply) => {
      result = apply(state)
    }).updateGrower(id, patch)
    return JSON.parse(JSON.stringify(result))
  }

  const old = { id: 'g1', name: 'Smith Farms', email: 'smith@example.com', portalEnabled: true, portalAccessCode: 'SMITHFAR4821', portalPinSet: true, portalPinSalt: 'c2FsdA' }
  const kept = JSON.parse(JSON.stringify(normalise(old)))
  for (const field of PORTAL_ONLY_FIELDS) assert.equal(kept[field], old[field], `${field} survives loading`)
  assert.equal(kept.active, true)

  const state = { growers: [old, { id: 'g2', name: 'No Portal Farm' }] }
  const next = updateGrower('g1', { phone: '970-555-0100' })(state).growers
  assert.deepEqual(next[0], { ...old, phone: '970-555-0100' }, 'editing an old grower leaves its portal fields alone')
  assert.deepEqual(next[1], { id: 'g2', name: 'No Portal Farm' })
  const plain = updateGrower('g2', { phone: '1' })(state).growers[1]
  assert.deepEqual(Object.keys(plain).filter((k) => /portal/i.test(k)), [], 'editing a new grower does not add them')
})

test('missing portal fields read as off or empty in the archived portal code', () => {
  const portal = require('../../archive/grower-portal/app-work/src/portal/portalSecurity.cjs')
  const bare = { id: 'g9', name: 'Rivera Family Farms' }
  assert.equal(portal.hmcPortalNormCode(bare.portalAccessCode), '')
  assert.equal(portal.hmcPortalKeyFor({ g9: { v: 3, key: 'a'.repeat(64), code: '' } }, bare), null)
  assert.equal(portal.hmcPortalKeyFor({}, bare), null)
  const archived = fs.readFileSync(path.join(__dirname, '..', '..', 'archive', 'grower-portal', 'app-work', 'src', 'portal', 'portalSecurity.cjs'), 'utf8')
  assert.match(archived, /!grower \|\| !grower\.portalEnabled/, 'a grower without portalEnabled is skipped when publishing')
})
