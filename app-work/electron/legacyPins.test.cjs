const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')

const seasonArchive = require('./seasonArchive.cjs')
const legacyPins = require('./legacyPins.cjs')

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')

function writeArchive(root, id, data, { manifest = {}, raw } = {}) {
  const dir = path.join(root, 'season-archives', id)
  fs.mkdirSync(dir, { recursive: true })
  const dataText = raw ?? JSON.stringify(data)
  fs.writeFileSync(path.join(dir, 'data.json'), dataText)
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ format: seasonArchive.FORMAT, formatVersion: 1, id, label: `Archive ${id}`, createdAt: '2025-11-01T00:00:00.000Z', bytes: dataText.length, sha256: sha(dataText), ...manifest }, null, 2),
  )
  return dir
}

const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]))

const OLD_HMC = {
  growers: [{ id: 'g1', name: 'Smith Farms', portalEnabled: true, portalAccessCode: 'SMITHFAR4821', portalPinSet: true, portalPinSalt: 'c2FsdA' }],
  contracts: [{ id: 'c1', growerId: 'g1', name: '2025 HMC', acres: 40 }],
  loads: [{ id: 'l1', contractId: 'c1', netLbs: 52000 }],
  portalPinVault: { g1: '4821', g2: '0007' },
  portalKeyVault: { g1: { v: 3, salt: 'c2FsdA', key: 'ab'.repeat(32) } },
  lastPortalPublishedAt: '2025-10-01T00:00:00.000Z',
}

test('season archives: only the plain-text PIN vault is removed, once', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-pins-'))
  const oldDir = writeArchive(root, 'sa-old0001-aaaa', { hmc: OLD_HMC, cass: { harvests: { h1: { loads: [] } } }, extras: { 'hmc-selfcheck-backup-v1': '{"growers":[]}' } })
  const auditDir = writeArchive(root, 'sa-old0002-bbbb', { audit: { loads: [], portalPinVault: { g3: '1111' } } })
  const cleanDir = writeArchive(root, 'sa-new0003-cccc', { hmc: { growers: [], portalPinVault: {} } })
  const brokenDir = writeArchive(root, 'sa-bad0004-dddd', null, { raw: '{"hmc":{"portalPinVault":{"g1":"4821"' })
  const damagedDir = writeArchive(root, 'sa-bad0005-eeee', { hmc: { portalPinVault: { g1: '4821' } } }, { manifest: { sha256: 'f'.repeat(64) } })
  const noManifest = path.join(root, 'season-archives', 'sa-bad0006-ffff')
  fs.mkdirSync(noManifest)
  fs.writeFileSync(path.join(noManifest, 'data.json'), JSON.stringify({ hmc: { portalPinVault: { g1: '4821' } } }))
  fs.mkdirSync(path.join(root, 'season-archives', 'not-an-archive'))
  const untouched = [cleanDir, brokenDir, damagedDir, noManifest].map((d) => [d, snapshot(d)])
  const oldManifest = JSON.parse(fs.readFileSync(path.join(oldDir, 'manifest.json'), 'utf8'))

  const logs = []
  const result = legacyPins.cleanArchives(root, (line) => logs.push(line))
  assert.equal(result.removed, 3)
  assert.equal(result.checked, 6)
  assert.deepEqual(result.archives, [{ id: 'sa-old0001-aaaa', removed: 2 }, { id: 'sa-old0002-bbbb', removed: 1 }])
  assert.deepEqual(result.skipped.map((s) => s.id), ['sa-bad0004-dddd', 'sa-bad0005-eeee', 'sa-bad0006-ffff'])
  assert.equal(logs[0], '[legacy-pins] season archives: removed 3 PIN(s) from 2 of 6 archive(s)')
  assert.match(logs[1], /left archive sa-bad0004-dddd as is: data\.json is missing or not valid JSON/)
  assert.match(logs[2], /left archive sa-bad0005-eeee as is: checksum does not match/)
  assert.match(logs[3], /left archive sa-bad0006-ffff as is: manifest\.json is missing/)

  const { manifest, data } = seasonArchive.readArchive(root, 'sa-old0001-aaaa')
  const { portalPinVault: _gone, ...rest } = OLD_HMC
  assert.deepEqual(data.hmc, rest, 'everything but the PIN vault is kept, portalKeyVault included')
  assert.deepEqual(data.cass, { harvests: { h1: { loads: [] } } })
  assert.deepEqual(data.extras, { 'hmc-selfcheck-backup-v1': '{"growers":[]}' })
  assert.doesNotMatch(fs.readFileSync(path.join(oldDir, 'data.json'), 'utf8'), /"4821"|"0007"|portalPinVault/)
  for (const key of ['format', 'formatVersion', 'id', 'label', 'createdAt']) assert.equal(manifest[key], oldManifest[key])
  assert.ok(manifest.legacyPinsRemovedAt)
  assert.deepEqual(seasonArchive.readArchive(root, 'sa-old0002-bbbb').data, { audit: { loads: [] } })
  assert.equal(seasonArchive.listArchives(root).length, 5, 'every readable archive still lists')
  for (const [dir, before] of untouched) assert.deepEqual(snapshot(dir), before, `${path.basename(dir)} left as is`)

  const cleaned = [oldDir, auditDir].map((d) => [d, snapshot(d)])
  const again = legacyPins.cleanArchives(root, () => {})
  assert.equal(again.removed, 0)
  assert.deepEqual(again.archives, [])
  for (const [dir, before] of cleaned) assert.deepEqual(snapshot(dir), before, 'second run changes nothing')
})

test('season archives: no archive folder is fine', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-pins-'))
  assert.deepEqual(seasonArchive.removeLegacyPins(root), { checked: 0, removed: 0, archives: [], skipped: [] })
})

function runPreload(storage) {
  const sent = []
  const writes = []
  const localStorage = {
    getItem: (k) => (k in storage ? storage[k] : null),
    setItem: (k, v) => {
      writes.push(k)
      storage[k] = String(v)
    },
  }
  const electron = { contextBridge: { exposeInMainWorld() {} }, ipcRenderer: { invoke() {}, on() {}, removeListener() {}, send: (ch, data) => sent.push([ch, JSON.parse(JSON.stringify(data))]) } }
  const code = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8')
  vm.runInNewContext(code, { require: (m) => (m === 'electron' ? electron : assert.fail(`preload requires ${m}`)), window: { localStorage } })
  return { sent, writes }
}

test('saved app data: preload empties only the PIN vault, once', () => {
  const state = { ...OLD_HMC, adminPasswordHash: 'h', companyProfile: { name: 'Kraft Family Dairies' }, portalFeedUrl: 'https://example.com/feed.json' }
  const storage = { 'hmc-harvest-manager-v1': JSON.stringify({ state, version: 7 }), 'hmc-selfcheck-backup-v1': '{"growers":[1]}' }

  const first = runPreload(storage)
  assert.deepEqual(first.sent, [['hmc:legacy-pins-removed', { removed: 2 }]])
  assert.deepEqual(first.writes, ['hmc-harvest-manager-v1'])
  const saved = JSON.parse(storage['hmc-harvest-manager-v1'])
  assert.deepEqual(saved, { state: { ...state, portalPinVault: {} }, version: 7 })
  assert.equal(storage['hmc-selfcheck-backup-v1'], '{"growers":[1]}')

  const second = runPreload(storage)
  assert.deepEqual(second.sent, [['hmc:legacy-pins-removed', { removed: 0 }]])
  assert.deepEqual(second.writes, [], 'second run writes nothing')
})

test('saved app data: unreadable or missing data is left alone', () => {
  const broken = { 'hmc-harvest-manager-v1': '{"state":{"portalPinVault":{"g1":"4821"' }
  const r = runPreload(broken)
  assert.deepEqual(r.writes, [])
  assert.deepEqual(r.sent, [['hmc:legacy-pins-removed', { removed: 0, skipped: 'it is not valid JSON' }]])
  assert.equal(broken['hmc-harvest-manager-v1'], '{"state":{"portalPinVault":{"g1":"4821"')

  const empty = runPreload({})
  assert.deepEqual(empty.sent, [['hmc:legacy-pins-removed', { removed: 0 }]])
  assert.deepEqual(empty.writes, [])
})

test('main process logs the preload count only from the app window', () => {
  let listener
  const logs = []
  const win = { webContents: {}, isDestroyed: () => false }
  legacyPins.register({ ipcMain: { on: (ch, fn) => { assert.equal(ch, 'hmc:legacy-pins-removed'); listener = fn } }, getWindow: () => win, log: (l) => logs.push(l) })
  listener({ sender: {} }, { removed: 5 })
  listener({ sender: win.webContents }, { removed: 2 })
  listener({ sender: win.webContents }, { removed: 0, skipped: 'it is not valid JSON' })
  assert.deepEqual(logs, ['[legacy-pins] saved app data: removed 2 PIN(s)', '[legacy-pins] saved app data left as is: it is not valid JSON'])
})
