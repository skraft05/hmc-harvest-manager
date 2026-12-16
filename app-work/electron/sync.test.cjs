'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const syncStore = require('./syncStore.cjs')
const decompose = require('./syncDecompose.cjs')
const syncEngine = require('./syncEngine.cjs')

test('syncStore persists entities and outbox in SQLite WAL and protects pending local edits on remote pull', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-sync-store-'))
  try {
    const store = syncStore.openSyncStore(dir)
    const put1 = store.putEntity({
      collection: 'growers',
      entityId: 'g-1',
      payload: { id: 'g-1', name: 'Valley Farms' },
    })
    assert.ok(put1.opId)
    assert.equal(put1.version, 1)

    const outbox = store.listOutbox(10)
    assert.equal(outbox.length, 1)
    assert.equal(outbox[0].entityId, 'g-1')

    // Remote pull arrives for g-1 (which has a pending local edit) and g-2 (clean)
    const applied = store.applyRemoteEntities([
      {
        collection: 'growers',
        entityId: 'g-1',
        version: 2,
        syncSeq: 5,
        payload: { id: 'g-1', name: 'Stale Remote Name' },
        updatedAt: '2026-10-01T10:00:00.000Z',
      },
      {
        collection: 'growers',
        entityId: 'g-2',
        version: 1,
        syncSeq: 6,
        payload: { id: 'g-2', name: 'Hilltop Dairy' },
        updatedAt: '2026-10-01T10:01:00.000Z',
      },
    ], { nextSeq: 6, lastSeq: 6, workspaceVersion: 1 })

    assert.equal(applied.appliedCount, 1)
    assert.equal(applied.skippedPendingCount, 1)
    assert.equal(store.getEntity('growers', 'g-1').payload.name, 'Valley Farms')
    assert.equal(store.getEntity('growers', 'g-2').payload.name, 'Hilltop Dairy')
    assert.equal(store.getStats().lastPulledSeq, 6)

    // Acking outbox clears it
    store.ackOutboxOps([{ opId: put1.opId, status: 'applied', collection: 'growers', entityId: 'g-1', version: 3, syncSeq: 7 }])
    assert.equal(store.listOutbox(10).length, 0)
    assert.equal(store.getEntity('growers', 'g-1').syncSeq, 7)

    // Reopen from disk preserves state
    store.close()
    const reopened = syncStore.openSyncStore(dir)
    assert.equal(reopened.getStats().entityCount, 2)
    assert.equal(reopened.getStats().lastPulledSeq, 6)
    reopened.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('syncDecompose decomposes and rehydrates hmc-cass-v1 and hmc-harvest-manager-v1 while preserving station-local UI state', () => {
  const cassInput = {
    version: 1,
    commodity: 'alfalfa_haylage',
    views: { pgcil: 'cass', pricing: 'cass' },
    profileFocus: 'p-99',
    contracts: [{ id: 'cc-1', grower: 'Smith', rate: 52 }],
    fields: [{ id: 'fld-1', name: 'North 80' }],
    pileScales: [{ id: 'ps-1', name: 'Main Scale', kind: 'scale' }],
    choppers: [{ id: 'chp-1', name: 'Claas 970' }],
    packers: [{ id: 'pkr-1', name: 'Blade 1' }],
    sales: [{ id: 'sale-1', buyer: 'West Dairy', tons: 400 }],
    harvests: {
      corn_silage: {
        loads: [{ id: 'ld-1', ticketNumber: '1042', netLbs: 48200 }],
        held: [{ id: 'hld-1', ticketNumber: '1043' }],
        samples: [{ id: 'smp-1', moisture: 64.5 }],
        readings: [{ id: 'rdg-1', moisture: 65.1 }],
        holds: { '1043': true },
        excluded: {},
        assign: { '1042': 'cc-1' },
        fileNote: 'Day 1',
        paths: { scale: '/Users/stationA/tickets.xlsx' },
        moistureChoice: { '1042': 'lab' },
        readingLog: [],
      },
    },
    track: {
      samples: [{ id: 'ts-1', code: 'ST-261015-A001' }],
      shipments: [{ id: 'tsh-1', code: 'SH-261015-A01' }],
      seq: 12,
      labSeq: 4,
      manifestContact: 'Lab Desk',
    },
    programs: { corn_silage: { target: 65 } },
    pricing: { corn_silage: { growerPerPayTon: 45 } },
  }

  const cassMap = decompose.decomposeCassState(cassInput)
  const cassEntities = [...cassMap.values()]
  const cassRehydrated = decompose.rehydrateCassState(cassEntities, {
    commodity: 'dry_corn',
    views: { pgcil: 'hmc' },
    profileFocus: 'local-focus',
    harvests: {
      corn_silage: { paths: { scale: 'C:\\StationB\\tickets.xlsx' } },
    },
  })

  // Shared entities synced across stations
  assert.equal(cassRehydrated.contracts.length, 1)
  assert.equal(cassRehydrated.contracts[0].rate, 52)
  assert.equal(cassRehydrated.harvests.corn_silage.loads[0].ticketNumber, '1042')
  assert.equal(cassRehydrated.harvests.corn_silage.held[0].ticketNumber, '1043')
  assert.equal(cassRehydrated.harvests.corn_silage.samples[0].moisture, 64.5)
  assert.equal(cassRehydrated.harvests.corn_silage.readings[0].moisture, 65.1)
  assert.equal(cassRehydrated.track.samples[0].code, 'ST-261015-A001')
  assert.equal(cassRehydrated.track.seq, 12)

  // Station-local UI & paths stayed strictly local
  assert.equal(cassRehydrated.commodity, 'dry_corn')
  assert.deepEqual(cassRehydrated.views, { pgcil: 'hmc' })
  assert.equal(cassRehydrated.profileFocus, 'local-focus')
  assert.equal(cassRehydrated.harvests.corn_silage.paths.scale, 'C:\\StationB\\tickets.xlsx')

  // HMC Zustand wrapped store decomposition
  const hmcWrapped = {
    version: 20,
    state: {
      screen: 'loads',
      selectedGrowerId: 'g-1',
      adminUnlocked: true,
      guidedTourStep: 3,
      portalPinVault: { g1: '1234' },
      growers: [{ id: 'g-1', name: 'Alpha Grower' }],
      loads: [{ id: 'hl-1', ticket: '5001', netLbs: 51000 }],
      gacReadings: [{ id: 'gac-1', moisture: 26.4 }],
      sampleLabelSettings: { printerName: 'Star_Station_A', copies: 2 },
      dairySettings: { baseMoisture: 28 },
    },
  }
  const hmcEntities = [...decompose.decomposeHmcState(hmcWrapped).values()]
  const hmcRehydrated = decompose.rehydrateHmcState(hmcEntities, {
    version: 20,
    state: {
      screen: 'dashboard',
      selectedGrowerId: 'g-other',
      adminUnlocked: false,
      sampleLabelSettings: { printerName: 'Star_Station_B' },
    },
  })

  assert.equal(hmcRehydrated.version, 20)
  assert.equal(hmcRehydrated.state.growers[0].name, 'Alpha Grower')
  assert.equal(hmcRehydrated.state.loads[0].ticket, '5001')
  assert.equal(hmcRehydrated.state.gacReadings[0].moisture, 26.4)
  assert.equal(hmcRehydrated.state.dairySettings.baseMoisture, 28)
  assert.equal(hmcRehydrated.state.sampleLabelSettings.copies, 2)
  // Station-local keys preserved
  assert.equal(hmcRehydrated.state.screen, 'dashboard')
  assert.equal(hmcRehydrated.state.selectedGrowerId, 'g-other')
  assert.equal(hmcRehydrated.state.adminUnlocked, false)
  assert.equal(hmcRehydrated.state.sampleLabelSettings.printerName, 'Star_Station_B')
  assert.equal(hmcRehydrated.state.portalPinVault, undefined)

  // Station-scoped ID formatting avoids collisions
  const codeA = decompose.stationCodeFromSeatId('seat-alpha')
  const codeB = decompose.stationCodeFromSeatId('seat-beta')
  assert.match(codeA, /^[A-Z]$/)
  assert.match(codeB, /^[A-Z]$/)
  assert.equal(decompose.formatStationSeqId('ST', '261015', 7, 'B'), 'ST-261015-B007')
})

test('end-to-end two-station sync engine seeds, joins (replace & merge), syncs deltas, and pauses on seat revocation', async () => {
  const siteDir = path.resolve(__dirname, '..', '..', 'site')
  const serverMod = await import(pathToFileURL(path.join(siteDir, 'server.mjs')).href)
  const storeMod = await import(pathToFileURL(path.join(siteDir, 'store.mjs')).href)
  const licenseMod = await import(pathToFileURL(path.join(siteDir, 'license.mjs')).href)

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-e2e-sync-'))
  const siteDataPath = path.join(tmpRoot, 'site.json')
  const stationADir = path.join(tmpRoot, 'station-a')
  const stationBDir = path.join(tmpRoot, 'station-b')
  const stationCDir = path.join(tmpRoot, 'station-c')

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const serverStore = storeMod.openStore({ storage: 'file', dataPath: siteDataPath })
  const licenseKey = 'SHM-E2E1-SYNC-2026'
  const ownerToken = 'owner-e2e-sync-token-000000000001'
  await serverStore.createCompany({
    id: 'co-e2e',
    name: 'Prairie Silage Co',
    ownerEmail: 'owner@prairie.test',
    licenseKeyHash: licenseMod.hashSecret(licenseKey),
    ownerTokenHash: licenseMod.hashSecret(ownerToken),
    maxSeats: 4,
    billingStatus: 'active',
  })

  const handler = serverMod.createHandler({
    store: serverStore,
    licenseSigningPrivateKey: () => privateKey,
    licenseSigningPublicKey: () => publicKey,
    mail: async () => ({ sent: true }),
  })
  const srv = http.createServer(handler)
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const apiBaseUrl = `http://127.0.0.1:${srv.address().port}`

  let engineA
  let engineB
  let engineC
  try {
    const activateSeat = async (fpSeed, code, label) => {
      const fp = crypto.createHash('sha256').update(fpSeed).digest('hex')
      const res = await fetch(`${apiBaseUrl}/api/license/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey, machineFingerprintHash: fp, machineCode: code, stationLabel: label }),
      })
      assert.equal(res.status, 200)
      return res.json()
    }

    const seatA = await activateSeat('mac:station-a', 'AAAA-0001-0001', 'Scale House')
    const seatB = await activateSeat('win:station-b', 'BBBB-0002-0002', 'Office PC')
    const seatC = await activateSeat('win:station-c', 'CCCC-0003-0003', 'Lab Bench')

    let remoteEventsB = 0
    engineA = syncEngine.createSyncEngine({
      userDataDir: stationADir,
      apiBaseUrl,
      getCredentials: () => ({ ok: true, seatToken: seatA.seatToken, companyId: 'co-e2e', seatId: seatA.seatId, apiBaseUrl }),
    })
    engineB = syncEngine.createSyncEngine({
      userDataDir: stationBDir,
      apiBaseUrl,
      getCredentials: () => ({ ok: true, seatToken: seatB.seatToken, companyId: 'co-e2e', seatId: seatB.seatId, apiBaseUrl }),
      onRemoteChange: () => { remoteEventsB += 1 },
    })
    engineC = syncEngine.createSyncEngine({
      userDataDir: stationCDir,
      apiBaseUrl,
      getCredentials: () => ({ ok: true, seatToken: seatC.seatToken, companyId: 'co-e2e', seatId: seatC.seatId, apiBaseUrl }),
    })

    // 1. Station A seeds workspace (must save backup first)
    const seedRes = await engineA.seedWorkspace({
      stores: {
        'hmc-cass-v1': {
          version: 1,
          commodity: 'corn_silage',
          contracts: [{ id: 'cc-1', grower: 'River Valley', rate: 50 }],
          harvests: {
            corn_silage: { loads: [{ id: 'ld-100', ticketNumber: '100', netLbs: 49500 }] },
          },
        },
        'hmc-harvest-manager-v1': {
          version: 20,
          state: {
            screen: 'loads',
            growers: [{ id: 'g-1', name: 'River Valley' }],
            sampleLabelSettings: { printerName: 'Scale_Printer_A', copies: 1 },
          },
        },
      },
    })
    assert.equal(seedRes.ok, true)
    assert.ok(fs.existsSync(seedRes.backupPath))
    // Primary seeded station sends scheduled emails by default
    assert.equal(engineA.getEmailSenderEnabled(), true)
    assert.equal(engineA.getStatus().sendsScheduledEmails, true)

    // 2. Station B joins workspace in `replace` mode
    const joinB = await engineB.joinWorkspace({
      mode: 'replace',
      stores: {
        'hmc-harvest-manager-v1': {
          version: 20,
          state: {
            screen: 'dashboard',
            sampleLabelSettings: { printerName: 'Office_Printer_B' },
          },
        },
      },
    })
    assert.equal(joinB.ok, true)
    assert.ok(fs.existsSync(joinB.backupPath))
    // Joined station defaults to NOT sending scheduled emails
    assert.equal(engineB.getEmailSenderEnabled(), false)
    assert.equal(engineB.getStatus().sendsScheduledEmails, false)
    // Can be explicitly toggled on/off locally
    engineB.setEmailSenderEnabled(true)
    assert.equal(engineB.getEmailSenderEnabled(), true)
    engineB.setEmailSenderEnabled(false)
    assert.equal(engineB.getEmailSenderEnabled(), false)
    assert.equal(joinB.rehydratedStores['hmc-cass-v1'].contracts[0].grower, 'River Valley')
    assert.equal(joinB.rehydratedStores['hmc-cass-v1'].harvests.corn_silage.loads[0].ticketNumber, '100')
    assert.equal(joinB.rehydratedStores['hmc-harvest-manager-v1'].state.growers[0].name, 'River Valley')
    assert.equal(joinB.rehydratedStores['hmc-harvest-manager-v1'].state.sampleLabelSettings.printerName, 'Office_Printer_B')
    assert.ok(remoteEventsB >= 1)

    // 3. Station B adds a second load locally and syncs; Station A pulls it
    const updatedCassB = structuredClone(joinB.rehydratedStores['hmc-cass-v1'])
    updatedCassB.harvests.corn_silage.loads.push({ id: 'ld-101', ticketNumber: '101', netLbs: 51200 })
    const ingestB = engineB.ingestLocalSnapshot('hmc-cass-v1', updatedCassB, { triggerSync: false })
    assert.equal(ingestB.upserts, 1)
    assert.equal(ingestB.deletes, 0)
    const syncB = await engineB.syncNow()
    assert.equal(syncB.ok, true)
    assert.equal(syncB.pushedCount, 1)

    const syncA = await engineA.syncNow()
    assert.equal(syncA.ok, true)
    assert.equal(syncA.pulledCount, 1)
    const pulledCassA = engineA.pullLocalSnapshot('hmc-cass-v1', { commodity: 'alfalfa_haylage' })
    assert.equal(pulledCassA.harvests.corn_silage.loads.length, 2)
    assert.equal(pulledCassA.commodity, 'alfalfa_haylage')

    // 4. Station C joins in `merge` mode with an offline lab sample; it merges without overwriting Station A/B loads
    const joinC = await engineC.joinWorkspace({
      mode: 'merge',
      stores: {
        'hmc-cass-v1': {
          version: 1,
          harvests: {
            corn_silage: { samples: [{ id: 'smp-c1', moisture: 66.2 }] },
          },
        },
      },
    })
    assert.equal(joinC.ok, true)
    assert.equal(joinC.rehydratedStores['hmc-cass-v1'].harvests.corn_silage.loads.length, 2)
    assert.equal(joinC.rehydratedStores['hmc-cass-v1'].harvests.corn_silage.samples.length, 1)

    // 5. Revoking Station B pauses its sync engine cleanly
    const revokeRes = await fetch(`${apiBaseUrl}/api/license/owner-reset`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ seatId: seatB.seatId }),
    })
    assert.equal(revokeRes.status, 200)

    const revokedSyncB = await engineB.syncNow()
    assert.equal(revokedSyncB.ok, false)
    assert.equal(revokedSyncB.paused, true)
    assert.equal(revokedSyncB.reason, 'seat_revoked')
  } finally {
    if (engineA) engineA.close()
    if (engineB) engineB.close()
    if (engineC) engineC.close()
    await new Promise((resolve) => srv.close(resolve))
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})
