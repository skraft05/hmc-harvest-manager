const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const crypto = require('node:crypto')
const companyMove = require('./companyMove.cjs')
const license = require('./demoLicense.cjs')
const seasonArchive = require('./seasonArchive.cjs')

const START = new Date('2026-01-01T00:00:00.000Z')
const OLD = 'mac:OLD-COMPUTER'
const NEXT = 'win:NEW-COMPUTER'
const TEST_KEYS = crypto.generateKeyPairSync('ed25519')
const TEST_PRIVATE_PEM = TEST_KEYS.privateKey.export({ type: 'pkcs8', format: 'pem' })
const TEST_PUBLIC_PEM = TEST_KEYS.publicKey.export({ type: 'spki', format: 'pem' })

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-move-'))
}

function opts(machineId) {
  return {
    now: START,
    machineId,
    publicKey: TEST_PUBLIC_PEM,
    readPlatformId: () => { throw new Error('platform id should not be read') },
  }
}

function makeLease(machineId, now = START) {
  const payload = {
    v: 1,
    companyId: 'co_test',
    companyName: 'Kraft Harvest',
    seatId: `seat_${machineId}`,
    machineFingerprintHash: license.machineFingerprintHash(machineId),
    machineCode: license.machineCodeFromId(machineId),
    issuedAt: now.toISOString(),
    leaseExpiresAt: new Date(now.getTime() + 21 * license.DAY_MS).toISOString(),
    billingStatus: 'active',
    maxSeats: 4,
  }
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = crypto.sign(null, Buffer.from(`shl1.${b64}`, 'utf8'), crypto.createPrivateKey(TEST_PRIVATE_PEM)).toString('base64url')
  return `shl1.${b64}.${sig}`
}

test('export keeps company data and leaves the license and token behind', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(OLD))
  const lease = makeLease(OLD)
  assert.equal(license.unlock(dir, lease, opts(OLD)).ok, true)
  fs.writeFileSync(path.join(dir, 'github-token.txt'), 'ghp_secret_token\n')
  fs.writeFileSync(path.join(dir, 'update-feed-url.txt'), 'https://example.invalid/feed\n')
  fs.writeFileSync(path.join(dir, 'cme-quote-settings.json'), JSON.stringify({ source: 'manual' }))
  seasonArchive.createArchive(dir, {
    id: 'sa-abcdef-1234',
    manifest: { label: '2026 corn' },
    data: { hmc: { growers: [{ name: 'Smith' }], loads: [{ id: 'l1', ticket: '100' }] }, cass: { contracts: [{ id: 'c1' }] } },
  })
  const stores = {
    'hmc-harvest-manager-v1': { state: { growers: [{ name: 'Smith' }], loads: [{ id: 'l1' }], companyProfile: { legalName: 'Kraft' } }, version: 7 },
    'hmc-cass-v1': { harvests: { corn_silage: { loads: [{ id: 's1' }] } }, contracts: [{ id: 'c1' }] },
    'hmc-harvest-day-v2': { lines: [{ field: 'North' }] },
    'not-company-data': { secret: 'nope' },
    'demo-license.json': { unlockCode: 'SHOULD-NOT-EXPORT' },
  }
  const payload = companyMove.buildExport({ stores, disk: companyMove.collectDisk(dir) })
  const text = JSON.stringify(payload)
  assert.equal(payload.format, 'simple-harvest-company-data')
  assert.deepEqual(payload.stores['hmc-harvest-manager-v1'].state.growers, [{ name: 'Smith' }])
  assert.deepEqual(payload.stores['hmc-cass-v1'].contracts, [{ id: 'c1' }])
  assert.deepEqual(payload.stores['hmc-harvest-day-v2'].lines, [{ field: 'North' }])
  assert.equal(payload.stores['not-company-data'], undefined)
  assert.equal(payload.stores['demo-license.json'], undefined)
  assert.equal(payload.files['cme-quote-settings.json'].source, 'manual')
  assert.equal(payload.archives.length, 1)
  assert.equal(payload.archives[0].data.hmc.loads[0].ticket, '100')
  assert.doesNotMatch(text, /ghp_secret_token|SHOULD-NOT-EXPORT|update-feed-url/)
  assert.equal(fs.readFileSync(path.join(dir, 'github-token.txt'), 'utf8'), 'ghp_secret_token\n')
  assert.equal(license.readStatus(dir, opts(OLD)).unlocked, true)
})

test('import restores company data and locks the new computer', () => {
  const source = freshDir()
  license.readStatus(source, opts(OLD))
  const oldLease = makeLease(OLD)
  license.unlock(source, oldLease, opts(OLD))
  fs.writeFileSync(path.join(source, 'progress-email-state.json'), JSON.stringify({ lastSent: { smith: '2026-10-01' } }))
  seasonArchive.createArchive(source, {
    id: 'sa-abcdef-1234',
    manifest: { label: '2026 corn' },
    data: { hmc: { growers: [{ name: 'Smith' }], loads: [{ id: 'l1' }] } },
  })
  const payload = companyMove.buildExport({
    stores: {
      'hmc-harvest-manager-v1': { state: { growers: [{ name: 'Smith', phone: '555' }], contracts: [{ id: 'c1', name: 'North' }], loads: [{ id: 'l1', tons: 12 }] }, version: 7 },
      'hmc-cass-v1': { contracts: [{ id: 'c9', name: 'Silage' }], harvests: { corn_silage: { loads: [{ id: 's1' }] } } },
    },
    disk: companyMove.collectDisk(source),
  })
  const sourceLicense = fs.readFileSync(path.join(source, license.LICENSE_FILE))

  const dest = freshDir()
  fs.writeFileSync(path.join(dest, 'github-token.txt'), 'dest-token\n')
  license.readStatus(dest, opts(NEXT))
  assert.equal(license.readStatus(dest, opts(NEXT)).demo, true)

  const applied = companyMove.applyImport(dest, payload, opts(NEXT))
  assert.equal(applied.status.locked, true)
  assert.equal(applied.status.unlocked, false)
  assert.equal(applied.status.demo, false)
  assert.equal(applied.status.lockMessage, license.moveLockMessage())
  assert.deepEqual(applied.stores['hmc-harvest-manager-v1'].state.loads, [{ id: 'l1', tons: 12 }])
  assert.equal(applied.stores['hmc-harvest-manager-v1'].state.growers[0].phone, '555')
  assert.equal(JSON.parse(fs.readFileSync(path.join(dest, 'progress-email-state.json'), 'utf8')).lastSent.smith, '2026-10-01')
  assert.equal(seasonArchive.readArchive(dest, 'sa-abcdef-1234').data.hmc.growers[0].name, 'Smith')
  assert.equal(fs.readFileSync(path.join(dest, 'github-token.txt'), 'utf8'), 'dest-token\n')
  assert.equal(fs.readFileSync(path.join(source, license.LICENSE_FILE)).equals(sourceLicense), true)
  assert.equal(license.unlock(dest, oldLease, opts(NEXT)).ok, false)
  assert.equal(license.readStatus(dest, opts(NEXT)).locked, true)

  const newLease = makeLease(NEXT)
  const opened = license.unlock(dest, newLease, opts(NEXT))
  assert.equal(opened.ok, true)
  assert.equal(opened.status.unlocked, true)
  assert.equal(seasonArchive.readArchive(dest, 'sa-abcdef-1234').data.hmc.loads[0].id, 'l1')
  assert.equal(license.readStatus(source, opts(OLD)).unlocked, true)
})

test('import onto a computer that already has its own unlock keeps that unlock', () => {
  const dest = freshDir()
  license.readStatus(dest, opts(NEXT))
  const lease = makeLease(NEXT)
  license.unlock(dest, lease, opts(NEXT))
  const payload = companyMove.buildExport({
    stores: { 'hmc-harvest-manager-v1': { state: { growers: [{ name: 'Ada' }] }, version: 1 } },
    disk: { files: {}, archives: [] },
  })
  const applied = companyMove.applyImport(dest, payload, opts(NEXT))
  assert.equal(applied.status.unlocked, true)
  assert.equal(applied.stores['hmc-harvest-manager-v1'].state.growers[0].name, 'Ada')
})

test('a license file is not a company import', () => {
  const dest = freshDir()
  fs.writeFileSync(path.join(dest, 'github-token.txt'), 'stay\n')
  assert.throws(
    () => companyMove.applyImport(dest, { byMachine: { [OLD]: { unlockCode: 'X' } } }, opts(NEXT)),
    /not a Simple Harvest company export/,
  )
  assert.equal(fs.readFileSync(path.join(dest, 'github-token.txt'), 'utf8'), 'stay\n')
  assert.equal(fs.existsSync(path.join(dest, license.LICENSE_FILE)), false)
})
