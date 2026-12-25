'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { DatabaseSync } = require('node:sqlite')

const syncStore = require('./syncStore.cjs')
const decompose = require('./syncDecompose.cjs')
const syncEngine = require('./syncEngine.cjs')
const { merge, putAt } = require('./syncMerge.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')

const HMC = 'hmc-harvest-manager-v1'
const CASS = 'hmc-cass-v1'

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

test('merge keeps both changes, reports a field both changed, and never lets a blank win without a common start', () => {
  const base = { price: 40, fee: 1, note: '', list: [{ id: 'a', v: 1 }] }
  const both = merge(base, { ...base, price: 41 }, { ...base, fee: 2, list: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] })
  assert.deepEqual(both.value, { price: 41, fee: 2, note: '', list: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] })
  assert.deepEqual(both.conflicts, [])

  const clash = merge(base, { ...base, price: 41 }, { ...base, price: 42 })
  assert.equal(clash.value.price, 42)
  assert.deepEqual(clash.conflicts, [{ path: ['price'], mine: 41, theirs: 42 }])
  assert.equal(putAt(clash.value, ['price'], 41).price, 41)

  assert.equal(merge(undefined, { price: 40 }, { price: 0 }).value.price, 40)
  assert.equal(merge(undefined, { price: 0 }, { price: 40 }).value.price, 40)
  assert.equal(merge({ price: 40 }, { price: 40 }, { price: 0 }, { keepReal: true }).value.price, 40)

  // A price table has no ids. Without a common start it is never glued together from two versions.
  const tiers = merge(undefined, { tiers: [{ max: 24, price: 5 }] }, { tiers: [{ max: 24, price: 6 }] })
  assert.deepEqual(tiers.value.tiers, [{ max: 24, price: 6 }])
  assert.equal(tiers.conflicts.length, 1)
})

test('a working copy from an older version, or a damaged one, starts over instead of sending what it held', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-sync-store-'))
  try {
    const file = path.join(dir, syncStore.DB_FILENAME)
    const old = new DatabaseSync(file)
    old.exec("CREATE TABLE entities (id TEXT); CREATE TABLE outbox_ops (id TEXT); INSERT INTO outbox_ops VALUES ('blank'); CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO sync_meta VALUES ('last_pulled_seq', '90'), ('sends_scheduled_emails', 'false')")
    old.close()
    const store = syncStore.openSyncStore(dir)
    assert.equal(store.getStats().pendingOutboxCount, 0)
    assert.equal(store.getMeta('last_pulled_seq'), null)
    assert.equal(store.getMeta('sends_scheduled_emails'), 'false')
    store.queue('growers', 'g1', { id: 'g1', name: 'One' })
    store.queue('growers', 'g1', { id: 'g1', name: 'Two' })
    assert.deepEqual(store.nextOps(9).map((op) => op.payload.name), ['Two'])
    store.markSent(store.nextOps(9).map((op) => op.opId))
    store.queue('growers', 'g1', { id: 'g1', name: 'Three' })
    assert.deepEqual(store.nextOps(9).map((op) => op.payload.name), ['Two'], 'the one that may have arrived goes again first')
    store.close()

    fs.writeFileSync(file, 'this is not a database file at all, just text that landed here'.repeat(40))
    for (const suffix of ['-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true })
    const fresh = syncStore.openSyncStore(dir)
    assert.equal(fresh.getStats().entityCount, 0)
    assert.ok(fs.readdirSync(dir).some((name) => name.includes('.damaged-')))
    fresh.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// --- Several computers against the real server ---------------------------------

const blankHmc = () => ({ version: 20, state: { screen: 'home', growers: [], contracts: [], loads: [], dairySettings: { hmcPrice: 0, fee: 5 }, companyProfile: { name: '' } } })
const blankCrop = () => ({ loads: [], samples: [], holds: {}, excluded: {}, assign: {}, fileNote: '', paths: null, readings: [], moistureChoice: {}, readingLog: [], held: [] })
const blankCass = () => ({ version: 1, commodity: 'corn_silage', contracts: [], fields: [], sales: [], harvests: { corn_silage: blankCrop() }, pricing: { corn_silage: { growerPerPayTon: 0 } }, programs: {}, quickbooksOnline: { enabled: false, posted: {}, postedLoads: {}, postedInvoices: {} } })

function realHmc() {
  const store = blankHmc()
  Object.assign(store.state, {
    growers: [{ id: 'g1', name: 'Test Grower One' }, { id: 'g2', name: 'Test Grower Two' }],
    contracts: [{ id: 'c1', growerId: 'g1', pricePerBu: 4.1 }],
    loads: Array.from({ length: 250 }, (_, i) => ({ id: `l${i}`, growerId: 'g1', ticketNumber: String(1000 + i), deliveredTons: 20 + (i % 7) })),
    dairySettings: { hmcPrice: 182, fee: 5 },
    companyProfile: { name: 'Example Feed Co' },
  })
  return store
}

function realCass() {
  const store = blankCass()
  store.contracts = [{ id: 'cc1', grower: 'Test Grower One', rate: 52 }, { id: 'cc2', grower: 'Test Grower Two', rate: 53 }]
  store.pricing.corn_silage.growerPerPayTon = 47.5
  store.harvests.corn_silage.loads = [
    { ticketNumber: '5001', arrivedAt: '2026-09-10T08:00', wetTons: 24, customer: 'Test Grower One' },
    { ticketNumber: '5002', arrivedAt: '2026-09-10T08:20', wetTons: 25, customer: 'Test Grower Two' },
  ]
  store.harvests.corn_silage.assign = { 5001: { contractId: 'cc1' } }
  return store
}

async function company(t, { maxSeats = 4 } = {}) {
  const site = path.resolve(__dirname, '..', '..', 'site')
  const load = (name) => import(pathToFileURL(path.join(site, name)).href)
  const [serverMod, storeMod, licenseMod] = await Promise.all(['server.mjs', 'store.mjs', 'license.mjs'].map(load))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-computers-'))
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const store = storeMod.openStore({ storage: 'file', dataPath: path.join(root, 'site.json') })
  const licenseKey = 'SHM-TEST-SYNC-2026'
  const ownerToken = 'owner-test-sync-token-000000000001'
  await store.createCompany({
    id: 'co-test', name: 'Example Feed Co', ownerEmail: 'owner@example.test', maxSeats, billingStatus: 'active',
    licenseKeyHash: licenseMod.hashSecret(licenseKey), ownerTokenHash: licenseMod.hashSecret(ownerToken),
  })
  const server = http.createServer(serverMod.createHandler({
    store, licenseSigningPrivateKey: () => privateKey, licenseSigningPublicKey: () => publicKey, mail: async () => ({ sent: true }),
  }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const apiBaseUrl = `http://127.0.0.1:${server.address().port}`
  const computers = []
  t.after(async () => {
    for (const computer of computers) computer.engine.close()
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(root, { recursive: true, force: true })
  })

  const post = async (url, body, token) => {
    const res = await fetch(`${apiBaseUrl}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })
    return { status: res.status, data: await res.json() }
  }

  /** One computer: its engine, and the two stores its window has. */
  async function computer(name, stores = {}) {
    // The site sells at most 4 seats today. Sharing itself has no limit, so a fifth computer borrows a seat here.
    const seat = computers.length >= 4 ? { status: 200, data: computers[0].seat } : await post('/api/license/activate', { licenseKey, machineFingerprintHash: crypto.createHash('sha256').update(name).digest('hex'), machineCode: `AAAA-${crypto.createHash('sha256').update(name).digest('hex').slice(0, 4).toUpperCase()}-0001`, stationLabel: name })
    assert.equal(seat.status, 200, JSON.stringify(seat.data))
    const c = { name, seat: seat.data, sent: [], loseReply: false, online: true, companyId: 'co-test' }
    c.stores = { [HMC]: stores.hmc || blankHmc(), [CASS]: stores.cass || blankCass() }
    c.dir = path.join(root, name)
    c.engine = syncEngine.createSyncEngine({
      userDataDir: c.dir,
      getCredentials: () => ({ ok: true, seatToken: c.seat.seatToken, companyId: c.companyId, seatId: c.seat.seatId, apiBaseUrl }),
      fetchImpl: async (url, options) => {
        if (!c.online) throw new Error('offline')
        const reply = await fetch(url, options)
        if (options.method === 'POST') {
          c.sent.push(...JSON.parse(options.body).ops)
          if (c.loseReply) {
            c.loseReply = false
            throw new Error('the reply was lost')
          }
        }
        return reply
      },
    })
    c.show = () => {
      for (const [key, blank] of [[HMC, blankHmc()], [CASS, blankCass()]]) {
        const got = c.engine.pullLocalSnapshot(key, structuredClone(c.stores[key]), blank)
        if (!got.merged) continue
        c.stores[key] = JSON.parse(JSON.stringify(got.merged))
        c.engine.shownInWindow(key, got.token, c.stores[key])
      }
    }
    c.save = (key, change, options) => {
      const next = structuredClone(c.stores[key])
      change(key === HMC ? next.state : next)
      c.stores[key] = next
      return c.engine.ingestLocalSnapshot(key, next, options)
    }
    c.sync = async () => {
      const first = await c.engine.syncNow()
      c.show()
      const second = await c.engine.syncNow()
      c.show()
      return first.ok ? second : first
    }
    Object.defineProperty(c, 'hmc', { get: () => c.stores[HMC].state })
    Object.defineProperty(c, 'cass', { get: () => c.stores[CASS] })
    c.conflicts = () => c.engine.getStatus().conflicts
    computers.push(c)
    return c
  }
  const settle = async (list = computers) => {
    for (let n = 0; n < 3; n += 1) for (const c of list) await c.sync()
  }
  /** What a computer on an older version sends: no `_sync`, and the last one wins. */
  const oldSend = (c, ops) => post('/api/sync/push', { ops: ops.map((op) => ({ opId: crypto.randomUUID(), payload: {}, deleted: false, baseVersion: null, conflictPolicy: 'lww', ...op })) }, c.seat.seatToken)
  return { computer, settle, oldSend, post, ownerToken, store }
}

const byKey = (list, key) => [...list].sort((a, b) => String(a[key]).localeCompare(String(b[key])))
function sameRecords(a, b) {
  for (const list of ['growers', 'contracts', 'loads']) assert.deepEqual(byKey(b.hmc[list], 'id'), byKey(a.hmc[list], 'id'), `${b.name} ${list}`)
  assert.deepEqual(b.hmc.dairySettings, a.hmc.dairySettings)
  assert.deepEqual(byKey(b.cass.contracts, 'id'), byKey(a.cass.contracts, 'id'))
  assert.deepEqual(b.cass.pricing, a.cass.pricing)
  assert.deepEqual(byKey(b.cass.harvests.corn_silage.loads, 'ticketNumber'), byKey(a.cass.harvests.corn_silage.loads, 'ticketNumber'))
  assert.deepEqual(b.cass.harvests.corn_silage.assign, a.cass.harvests.corn_silage.assign)
  assert.deepEqual(b.cass.quickbooksOnline, a.cass.quickbooksOnline)
}

test('four more computers join a company: everything arrives, nothing blank is sent, and the first one is backed up', async (t) => {
  const { computer, settle } = await company(t)
  const first = await computer('first', { hmc: realHmc(), cass: realCass() })
  await first.sync()
  assert.equal(first.hmc.loads.length, 250)
  const backups = fs.readdirSync(path.join(first.dir, 'record-backups')).filter((name) => name.startsWith('before-first-sync'))
  assert.equal(backups.length, 2, 'one per store')
  assert.equal(first.engine.getEmailSenderEnabled(), true)

  const others = []
  for (const name of ['second', 'third', 'fourth', 'fifth']) {
    const c = await computer(name)
    c.save(HMC, () => {})
    assert.equal(c.engine.getStatus().downloading, true)
    assert.deepEqual(c.engine.pullLocalSnapshot(HMC, c.stores[HMC], blankHmc()), { pending: true, reason: 'download' })
    await c.sync()
    assert.deepEqual(c.sent, [], `${name} has nothing of its own to send`)
    assert.equal(c.engine.getEmailSenderEnabled(), false)
    others.push(c)
  }
  await settle()
  for (const c of others) sameRecords(first, c)
  assert.equal(first.hmc.dairySettings.hmcPrice, 182)
  assert.equal(first.cass.pricing.corn_silage.growerPerPayTon, 47.5)
  assert.equal(others[3].hmc.screen, 'home', 'each window keeps its own screen')
})

test('a computer that can not finish the download sends nothing, even with records of its own', async (t) => {
  const { computer } = await company(t)
  const c = await computer('one', { hmc: realHmc() })
  c.online = false
  await c.sync()
  c.save(HMC, (d) => { d.growers.push({ id: 'g3', name: 'Test Grower Three' }) })
  assert.equal(c.engine.getStatus().pendingOutboxCount, 0)
  assert.equal(c.hmc.growers.length, 3)
  c.online = true
  await c.sync()
  assert.equal(c.sent.filter((op) => op.collection === 'growers').length, 3)
})

test('five computers change different loads and payments at once and every change is kept', async (t) => {
  const { computer, settle } = await company(t)
  const list = [await computer('c0', { hmc: realHmc(), cass: realCass() })]
  for (let n = 1; n < 5; n += 1) list.push(await computer(`c${n}`))
  await settle()

  list.forEach((c, n) => {
    c.save(HMC, (d) => {
      d.loads[n].deliveredTons = 100 + n
      d.loads.push({ id: `new${n}`, growerId: 'g2', ticketNumber: `90${n}`, deliveredTons: 30 + n })
    })
    c.save(CASS, (d) => {
      d.quickbooksOnline.posted[`settlement-${n}`] = { id: String(700 + n), amount: 1000 + n }
      d.harvests.corn_silage.loads.push({ ticketNumber: `600${n}`, arrivedAt: `2026-09-11T0${n}:00`, wetTons: 20 + n, customer: 'Test Grower One' })
    })
  })
  list[1].save(HMC, (d) => { d.loads[10].note = 'gate 2' })
  list[2].save(HMC, (d) => { d.loads[10].deliveredTons = 55 })
  await Promise.all(list.map((c) => c.engine.syncNow()))
  await settle()

  for (const c of list) {
    sameRecords(list[0], c)
    const loads = new Map(c.hmc.loads.map((item) => [item.id, item]))
    assert.equal(c.hmc.loads.length, 255)
    for (let n = 0; n < 5; n += 1) {
      assert.equal(loads.get(`l${n}`).deliveredTons, 100 + n)
      assert.equal(loads.get(`new${n}`).deliveredTons, 30 + n)
      assert.equal(c.cass.quickbooksOnline.posted[`settlement-${n}`].amount, 1000 + n)
    }
    assert.equal(loads.get('l10').note, 'gate 2')
    assert.equal(loads.get('l10').deliveredTons, 55)
    assert.equal(c.cass.harvests.corn_silage.loads.length, 7)
    assert.deepEqual(c.conflicts(), [])
  }
})

test('payments two computers made on one load and one settlement are all kept, and are not asked about', async (t) => {
  const { computer, settle } = await company(t)
  const list = []
  for (const name of ['a', 'b', 'c']) list.push(await computer(name, name === 'a' ? { hmc: realHmc(), cass: realCass() } : {}))
  await settle()
  const pay = (c, n, extra = {}) => c.save(CASS, (d) => {
    const record = {
      settlementId: 'hmc:grower:g1', commodity: 'hmc', role: 'grower', realmId: 'r1', entryType: 'check', qboTxnId: `t${n}`,
      postedAt: `2026-10-0${n}T10:00:00Z`, txnDate: `2026-10-0${n}`, net: 100 * n, amount: 100 * n, loads: [{ loadId: 'l0', net: 100 * n }], ...extra,
    }
    const qbo = QbOnline.normalizeQbOnlineState(d.quickbooksOnline)
    d.quickbooksOnline = { ...qbo, posted: QbOnline.recordPostedSettlement(qbo.posted, record), postedLoads: QbOnline.recordPostedLoads(qbo.postedLoads, record) }
  })
  const check = (paid, ids) => {
    for (const c of list) {
      sameRecords(list[0], c)
      const { posted, postedLoads } = c.cass.quickbooksOnline
      const load = postedLoads['r1:hmc:grower:l0']
      const settlement = posted['r1:hmc:grower:g1']
      assert.deepEqual(load.payments.map((item) => item.qboTxnId), ids)
      assert.equal(load.net, paid)
      assert.deepEqual(settlement.transactions.map((item) => item.qboTxnId), ids)
      assert.equal(settlement.postedTotal, paid)
      assert.deepEqual(c.conflicts(), [])
    }
  }
  // The first payment ever on the load, from two computers at once, then one more from each.
  pay(list[0], 1)
  pay(list[1], 2)
  await Promise.all(list.map((c) => c.engine.syncNow()))
  await settle()
  check(300, ['t1', 't2'])
  pay(list[1], 3)
  pay(list[2], 4)
  await Promise.all(list.map((c) => c.engine.syncNow()))
  await settle()
  check(1000, ['t1', 't2', 't3', 't4'])
})

test('two computers change the same field: the shared value stands, the other is reported, and it can be put back', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  const c = await computer('c')
  await settle()
  a.save(HMC, (d) => { d.loads[0].deliveredTons = 61 })
  b.save(HMC, (d) => { d.loads[0].deliveredTons = 62 })
  await a.sync()
  await b.sync()
  assert.equal(b.hmc.loads[0].deliveredTons, 61)
  const [conflict] = b.conflicts()
  assert.deepEqual([conflict.title, conflict.path, conflict.mine, conflict.theirs], ['Load 1000', ['deliveredTons'], 62, 61])
  b.engine.resolveConflict(conflict.id, 'mine')
  assert.deepEqual(b.conflicts(), [])
  b.show()
  await settle()
  for (const one of [a, b, c]) assert.equal(one.hmc.loads[0].deliveredTons, 62)
})

test('a delete reaches every computer, except where the record was changed meanwhile', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  const c = await computer('c')
  await settle()
  a.save(HMC, (d) => { d.loads = d.loads.filter((item) => !['l5', 'l6'].includes(item.id)) })
  b.save(HMC, (d) => { d.loads.find((item) => item.id === 'l6').deliveredTons = 77 })
  await a.sync()
  await settle()
  for (const one of [a, b, c]) {
    assert.equal(one.hmc.loads.some((item) => item.id === 'l5'), false)
    assert.equal(one.hmc.loads.find((item) => item.id === 'l6').deliveredTons, 77)
  }
  assert.deepEqual(b.conflicts().map((item) => item.kind), ['kept'])
})

test('a blank save is refused unless it was asked for, and then every computer follows', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  await settle()
  assert.deepEqual(a.engine.ingestLocalSnapshot(HMC, blankHmc()), { ok: false, reason: 'blank' })
  await a.engine.syncNow()
  await b.sync()
  assert.equal(b.hmc.loads.length, 250)
  a.save(HMC, (d) => Object.assign(d, { growers: [], contracts: [], loads: [] }), { allowBlank: true })
  await settle()
  assert.equal(b.hmc.loads.length, 0)
  assert.equal(b.hmc.dairySettings.hmcPrice, 182)
})

test('blank settings and deletes from an older version never replace real records', async (t) => {
  const { computer, settle, oldSend } = await company(t)
  const old = await computer('old')
  await oldSend(old, [
    { collection: 'company_settings', entityId: 'hmc:dairy_settings', payload: { hmcPrice: 0, fee: 5 } },
    { collection: 'company_settings', entityId: 'cass:pricing', payload: { corn_silage: { growerPerPayTon: 0 } } },
    { collection: 'company_settings', entityId: 'cass:quickbooks_online', payload: { enabled: true, posted: { early: { id: '9', amount: 12 } } } },
  ])
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  const list = [a, b]
  await settle(list)
  for (const c of list) {
    assert.equal(c.hmc.dairySettings.hmcPrice, 182)
    assert.equal(c.cass.pricing.corn_silage.growerPerPayTon, 47.5)
    assert.equal(c.cass.quickbooksOnline.posted.early.amount, 12)
  }
  await oldSend(old, [
    { collection: 'company_settings', entityId: 'hmc:dairy_settings', payload: { hmcPrice: 0, fee: 6 } },
    { collection: 'hmc_loads', entityId: 'l0', deleted: true },
    { collection: 'cass_contracts', entityId: 'cc1', payload: { id: 'cc1', grower: '', rate: 54 } },
  ])
  await settle(list)
  for (const c of list) {
    assert.deepEqual(c.hmc.dairySettings, { hmcPrice: 182, fee: 6 })
    assert.ok(c.hmc.loads.some((item) => item.id === 'l0'))
    assert.deepEqual(c.cass.contracts.find((item) => item.id === 'cc1'), { id: 'cc1', grower: 'Test Grower One', rate: 54 })
  }
})

test('chopper percentages entered on two computers are kept, and an older version does not drop them', async (t) => {
  const { computer, settle, oldSend } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  const old = await computer('old')
  const list = [a, b]
  await settle(list)
  const split = (first, second) => ({ mode: 'percent', shares: [{ chopperId: 'n', percent: first }, { chopperId: 'w', percent: second }] })
  const enter = (c, key, value) => c.save(CASS, (d) => { d.harvests.corn_silage.chopperSplit = { ...d.harvests.corn_silage.chopperSplit, [key]: value } })
  const both = { 'field:f1': split(60, 40), 'field:f2': split(30, 70) }
  enter(a, 'field:f1', both['field:f1'])
  enter(b, 'field:f2', both['field:f2'])
  await settle(list)
  for (const c of list) {
    assert.deepEqual(c.cass.harvests.corn_silage.chopperSplit, both)
    assert.deepEqual(c.conflicts(), [])
  }
  const { loads, samples, held, readings, paths, chopperSplit, ...meta } = a.cass.harvests.corn_silage
  await oldSend(old, [{ collection: 'company_settings', entityId: 'cass:harvest_meta:corn_silage', payload: { ...meta, commodity: 'corn_silage', fileNote: 'from an older version' } }])
  await settle(list)
  for (const c of list) assert.deepEqual(c.cass.harvests.corn_silage.chopperSplit, both)

  enter(a, 'field:f1', split(55, 45))
  enter(b, 'field:f1', split(50, 50))
  await settle(list)
  const shares = a.cass.harvests.corn_silage.chopperSplit['field:f1'].shares
  assert.equal(shares.reduce((sum, row) => sum + row.percent, 0), 100, 'two versions are never mixed')
  assert.deepEqual(b.cass.harvests.corn_silage.chopperSplit['field:f1'].shares, shares)
  assert.equal(list.flatMap((c) => c.conflicts()).length, 1, 'the office is asked which one is right')
})

test('an older backup put back on one computer brings back what is missing and undoes nothing newer', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  await settle()
  const backup = structuredClone(b.stores)
  backup[HMC].state.growers.push({ id: 'g9', name: 'Only In The Backup' })
  a.save(HMC, (d) => {
    d.loads[0].deliveredTons = 88
    d.loads = d.loads.filter((item) => item.id !== 'l3')
    d.loads.push({ id: 'later', ticketNumber: '4444', deliveredTons: 12 })
  })
  await settle()
  b.stores = backup
  b.engine.forgetJoin([HMC, CASS])
  await settle()
  for (const c of [a, b]) {
    assert.equal(c.hmc.loads.find((item) => item.id === 'l0').deliveredTons, 88)
    assert.equal(c.hmc.loads.some((item) => item.id === 'l3'), false)
    assert.ok(c.hmc.loads.some((item) => item.id === 'later'))
    assert.ok(c.hmc.growers.some((item) => item.id === 'g9'))
  }
  assert.deepEqual(b.conflicts(), [])
})

test('two different silage loads under one ticket both stay, each with its own contract', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  const c = await computer('c')
  await settle()
  const add = (hour, wetTons, contractId) => (d) => {
    d.harvests.corn_silage.loads.push({ ticketNumber: '7000', arrivedAt: `2026-09-12T${hour}:00`, wetTons, customer: 'Test Grower One' })
    d.harvests.corn_silage.assign['7000'] = { contractId }
  }
  a.save(CASS, add('08', 21, 'cc1'))
  b.save(CASS, add('09', 26, 'cc2'))
  await settle()
  for (const one of [a, b, c]) {
    const crop = one.cass.harvests.corn_silage
    const tons = Object.fromEntries(crop.loads.map((item) => [item.ticketNumber, item.wetTons]))
    assert.equal(tons['7000'], 21)
    assert.equal(tons['7000 (restarted)'], 26)
    assert.equal(crop.assign['7000'].contractId, 'cc1')
    assert.equal(crop.assign['7000 (restarted)'].contractId, 'cc2')
  }
  assert.deepEqual(b.conflicts().map((item) => [item.kind, item.newTicket]), [['renamed', '7000 (restarted)']])
})

test('pricing options are never added up from two versions of one contract', () => {
  const row = (id, share, price = 4.5) => ({ id, percentOfTons: share, cmePrice: price })
  const mix = (base, mine, theirs) => {
    const { value, conflicts } = merge(base && { tranches: base }, { tranches: mine }, { tranches: theirs })
    return [value.tranches.map((item) => [item.id, item.percentOfTons, item.cmePrice]), conflicts.length]
  }
  assert.deepEqual(mix(undefined, [row('m', 1)], [row('t', 1)]), [[['t', 1, 4.5]], 0], 'one row with two ids')
  assert.deepEqual(mix(undefined, [row('m', 1, 4.7)], [row('t', 1)]), [[['t', 1, 4.5]], 1], 'another price: the shared one stands and it is asked about')
  assert.deepEqual(mix([row('a', 0.5)], [row('a', 0.5), row('m', 0.5, 5)], [row('a', 0.5), row('t', 0.5, 6)]), [[['a', 0.5, 4.5], ['t', 0.5, 6]], 1])
  assert.deepEqual(mix([row('a', 0.5), row('b', 0.5)], [row('a', 0.5, 5), row('b', 0.5)], [row('a', 0.5), row('b', 0.5, 6)]), [[['a', 0.5, 5], ['b', 0.5, 6]], 0], 'prices on different rows both count')
})

test('first rows the app made on each computer are one row, and loads follow their field', async (t) => {
  const { computer, settle } = await company(t)
  const all = []
  for (const name of ['a', 'b', 'c']) {
    const hmc = realHmc()
    for (const contract of hmc.state.contracts) {
      contract.tranches = [{ id: `t_${name}_${contract.id}`, percentOfTons: 1, cmePrice: 4.5 }]
      contract.fields = [{ id: `f_${name}_${contract.id}`, name: 'Field 1', location: name === 'b' ? 'County Road 1' : '', active: true }]
    }
    const [contract] = hmc.state.contracts
    hmc.state.loads.push({ id: `own-${name}`, ticketNumber: `own-${name}`, contractId: contract.id, growerId: contract.growerId, fieldId: contract.fields[0].id })
    all.push(await computer(name, { hmc, cass: realCass() }))
  }
  await settle()
  await settle()
  for (const c of all) {
    for (const contract of c.hmc.contracts) {
      assert.deepEqual(contract.tranches.map((item) => item.percentOfTons), [1])
      assert.deepEqual(contract.fields.map((item) => item.location), ['County Road 1'])
    }
    const [contract] = c.hmc.contracts
    const own = c.hmc.loads.filter((item) => item.id.startsWith('own-'))
    assert.deepEqual(own.map((item) => item.fieldId), Array(3).fill(contract.fields[0].id))
    assert.deepEqual(c.conflicts(), [])
  }
  sameRecords(all[0], all[1])
  sameRecords(all[1], all[2])
})

test('two computers with records of their own join one company and keep both sets', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const own = realCass()
  own.harvests.corn_silage.loads[0] = { ticketNumber: '5001', arrivedAt: '2026-09-15T10:00', wetTons: 31, customer: 'Test Grower Two' }
  own.harvests.corn_silage.assign = { 5001: { contractId: 'cc2' } }
  const hmc = blankHmc()
  hmc.state.growers = [{ id: 'g7', name: 'Test Grower Seven' }, { id: 'g8', name: 'Test Grower Eight' }]
  const b = await computer('b', { cass: own, hmc })
  await settle()
  sameRecords(a, b)
  assert.equal(a.hmc.growers.length, 4)
  assert.equal(a.hmc.dairySettings.hmcPrice, 182)
  const crop = a.cass.harvests.corn_silage
  assert.deepEqual(crop.loads.map((item) => item.ticketNumber).sort(), ['5001', '5001 (restarted)', '5002'])
  assert.equal(crop.assign['5001'].contractId, 'cc1')
  assert.equal(crop.assign['5001 (restarted)'].contractId, 'cc2')
})

test('a lost reply sends nothing twice and later edits still go through', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  await settle()
  a.save(HMC, (d) => { d.loads[0].deliveredTons = 40 })
  a.loseReply = true
  assert.equal((await a.engine.syncNow()).ok, false)
  a.save(HMC, (d) => { d.loads[0].deliveredTons = 41 })
  await settle()
  assert.equal(a.hmc.loads[0].deliveredTons, 41)
  assert.equal(b.hmc.loads[0].deliveredTons, 41)
  assert.deepEqual(a.conflicts(), [])
})

test('a record too large to share is set aside and does not hold up the others', async (t) => {
  const { computer, settle } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  const b = await computer('b')
  await settle()
  a.save(HMC, (d) => { d.growers.push({ id: 'big', name: 'Big', scan: 'x'.repeat(600 * 1024) }, { id: 'ok', name: 'Fine' }) })
  await settle()
  assert.ok(b.hmc.growers.some((item) => item.id === 'ok'))
  assert.deepEqual(a.engine.getStatus().notShared.map((item) => item.title), ['Big'])
})

test('a revoked computer stops sharing, and another company never gets these records', async (t) => {
  const { computer, post, ownerToken } = await company(t)
  const a = await computer('a', { hmc: realHmc(), cass: realCass() })
  await a.sync()
  a.companyId = 'co-other'
  assert.equal((await a.engine.syncNow()).reason, 'other_company')
  a.companyId = 'co-test'
  assert.equal((await a.engine.syncNow()).ok, true)
  assert.equal((await post('/api/license/owner-reset', { seatId: a.seat.seatId }, ownerToken)).status, 200)
  assert.equal((await a.engine.syncNow()).reason, 'seat_revoked')
  assert.equal(a.hmc.loads.length, 250)
})
