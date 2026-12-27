'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const companyMove = require('./companyMove.cjs')
const { createRecordVault } = require('./recordVault.cjs')

const HMC = 'hmc-harvest-manager-v1'
const CASS = 'hmc-cass-v1'

const hmc = (growers = 3) => JSON.stringify({ version: 20, state: { growers: Array.from({ length: growers }, (_, i) => ({ id: `g${i}`, name: `Test Grower ${i}` })), contracts: [], loads: [] } })
const cass = (loads = 2) => JSON.stringify({ contracts: [], harvests: { corn_silage: { loads: Array.from({ length: loads }, (_, i) => ({ ticketNumber: String(i) })) } } })

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-vault-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const clock = { now: new Date(2026, 8, 10, 7, 0) }
  const open = () => createRecordVault({ userDataDir: dir, now: () => clock.now })
  return { dir, clock, open, files: (name) => (fs.existsSync(path.join(dir, name)) ? fs.readdirSync(path.join(dir, name)).sort() : []) }
}

test('a first run with nothing saved opens, and makes no backup of nothing', (t) => {
  const { open, files } = setup(t)
  assert.equal(open().check({ [HMC]: null, [CASS]: null }).ok, true)
  assert.deepEqual(files('record-backups'), [])
})

test('one dated copy a day is kept as that day started, and the newest save is kept beside it', (t) => {
  const { open, files, clock, dir } = setup(t)
  assert.equal(open().check({ [HMC]: hmc(3), [CASS]: cass() }).ok, true)
  const vault = open()
  vault.save(HMC, hmc(5))
  vault.flush()
  open().check({ [HMC]: hmc(5), [CASS]: cass() })
  assert.deepEqual(files('record-backups'), ['latest.json', 'records-2026-09-10.json'])
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, 'record-backups', name), 'utf8')).stores[HMC].state.growers.length
  assert.equal(read('records-2026-09-10.json'), 3)
  assert.equal(read('latest.json'), 5)
  for (let day = 11; day < 50; day += 1) {
    clock.now = new Date(2026, 8, day, 7, 0)
    open().check({ [HMC]: hmc(5), [CASS]: cass() })
    fs.utimesSync(path.join(dir, 'record-backups', files('record-backups').at(-1)), clock.now, clock.now)
  }
  assert.equal(files('record-backups').filter((name) => name.startsWith('records-')).length, 30)
})

for (const [reason, raw] of [['unreadable', hmc(3).slice(0, 60)], ['unreadable', 'null'], ['missing', null], ['blank', hmc(0)]]) {
  test(`saved records that are ${reason} (${String(raw).slice(0, 12)}) are kept and a backup is offered`, (t) => {
    const { open, files, dir } = setup(t)
    open().check({ [HMC]: hmc(3), [CASS]: cass() })
    const vault = open()
    const found = vault.check({ [HMC]: raw, [CASS]: cass() })
    assert.equal(found.ok, false)
    assert.deepEqual(found.damaged.map((item) => [item.key, item.reason]), [[HMC, reason]])
    if (raw !== null) {
      assert.equal(fs.readFileSync(found.damaged[0].savedCopy, 'utf8'), raw)
      open().check({ [HMC]: raw, [CASS]: cass() })
      assert.equal(files('damaged-records').length, 1, 'opening again keeps one copy')
    }
    assert.equal(found.backups[0].counts.growers, 3)
    assert.equal(found.backups[0].counts.loads, 0, 'counts only what was damaged')

    const stores = vault.open(found.backups[0].id)
    vault.settle([HMC], stores)
    assert.equal(open().check({ [HMC]: JSON.stringify(stores[HMC]), [CASS]: cass() }).ok, true)
    assert.ok(fs.existsSync(path.join(dir, 'record-backups', 'latest.json')))
  })
}

test('opening without the records is remembered, and the backups stay', (t) => {
  const { open } = setup(t)
  open().check({ [HMC]: hmc(3), [CASS]: cass() })
  open().settle([HMC])
  const vault = open()
  assert.equal(vault.check({ [HMC]: null, [CASS]: cass() }).ok, true)
  assert.ok(vault.list([HMC]).length >= 2)
})

test('a blank save is refused; an allowed one is backed up first', (t) => {
  const { open, files } = setup(t)
  const vault = open()
  vault.check({ [HMC]: hmc(3), [CASS]: cass() })
  assert.deepEqual(vault.save(HMC, hmc(0)), { ok: false, reason: 'blank' })
  assert.deepEqual(vault.save(HMC, '{'), { ok: false, reason: 'unreadable' })
  assert.equal(vault.save(HMC, hmc(0), { allowBlank: true }).ok, true)
  assert.equal(files('record-backups').filter((name) => name.startsWith('before-clearing')).length, 1)
})

test('a chosen company export opens, and only a listed name is ever read from the backup folder', (t) => {
  const { open, dir } = setup(t)
  const file = path.join(dir, 'export.json')
  fs.writeFileSync(file, JSON.stringify(companyMove.buildExport({ stores: { [HMC]: JSON.parse(hmc(4)) } })))
  assert.equal(open().open(file, { chosen: true })[HMC].state.growers.length, 4)
  assert.equal(open().open('../export.json'), null)
  assert.equal(open().open(file), null)
})

const readBack = (vault, raws = { [HMC]: null, [CASS]: null }, marks = {}) => vault.check(raws, marks)

test('a save that is ok is on the disk: another start finds it although the window kept nothing', (t) => {
  const { open } = setup(t)
  open().check({ [HMC]: hmc(3), [CASS]: cass() })
  const vault = open()
  assert.equal(vault.save(HMC, hmc(4), { seq: 1 }).ok, true)
  const lagging = readBack(open(), { [HMC]: hmc(3), [CASS]: cass() })
  assert.equal(lagging.texts[HMC], hmc(4))
  assert.equal(lagging.seqs[HMC], 1)
  assert.deepEqual(readBack(open()).damaged.map((item) => [item.key, item.reason]), [[CASS, 'missing']], 'the store with no file is still reported missing')
})

test('the window copy opens when it is as new as the file, and the file when the window copy is older or damaged', (t) => {
  const { open } = setup(t)
  open().save(HMC, hmc(4), { seq: 7 })
  assert.equal(readBack(open(), { [HMC]: hmc(5) }, { [HMC]: 8 }).texts[HMC], undefined)
  assert.equal(readBack(open(), { [HMC]: hmc(5) }, { [HMC]: 6 }).texts[HMC], hmc(4))
  assert.equal(readBack(open(), { [HMC]: hmc(5).slice(0, 40) }, { [HMC]: 9 }).texts[HMC], hmc(4))
})

test('a save the disk refuses is not ok, says why, and leaves the one before it', (t) => {
  const { open } = setup(t)
  const vault = open()
  vault.save(HMC, hmc(4), { seq: 1 })
  t.mock.method(fs, 'fsyncSync', () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) })
  t.mock.method(console, 'error', () => {})
  assert.deepEqual(vault.save(HMC, hmc(5), { seq: 2 }), { ok: false, reason: 'disk', code: 'ENOSPC' })
  assert.equal(vault.isBehind(), true)
  assert.equal(vault.stores()[HMC].state.growers.length, 4, 'what was not saved is not shared or backed up')
  t.mock.restoreAll()
  assert.equal(readBack(open()).texts[HMC], hmc(4))
  assert.equal(vault.save(HMC, hmc(5), { seq: 3 }).ok, true)
  assert.equal(vault.isBehind(), false)
  assert.equal(readBack(open()).texts[HMC], hmc(5))
})

test('two damaged record files are kept, offer the backups, and a restored backup opens over an older window copy', (t) => {
  const { open, files, dir } = setup(t)
  const vault = open()
  vault.check({ [HMC]: hmc(3), [CASS]: cass() })
  vault.save(HMC, hmc(4), { seq: 1 })
  vault.save(HMC, hmc(4), { seq: 2 })
  vault.flush()
  for (const name of files('records')) fs.writeFileSync(path.join(dir, 'records', name), `broken ${name}`)
  const found = readBack(open(), { [HMC]: null, [CASS]: cass() })
  assert.deepEqual(found.damaged.map((item) => [item.key, item.reason]), [[HMC, 'unreadable']])
  assert.match(fs.readFileSync(found.damaged[0].savedCopy, 'utf8'), /^broken/)
  assert.equal(files('damaged-records').length, 2)

  const chosen = open()
  readBack(chosen, { [HMC]: null, [CASS]: cass() })
  const stores = chosen.open('latest.json')
  stores[HMC].state.portalPinVault = { g0: 'test' }
  chosen.settle([HMC], stores)
  const after = JSON.parse(readBack(open(), { [HMC]: hmc(3), [CASS]: cass() }, { [HMC]: 0 }).texts[HMC])
  assert.equal(after.state.growers.length, 4)
  assert.deepEqual(after.state.portalPinVault, {}, 'an old backup brings no portal PINs back')
})
