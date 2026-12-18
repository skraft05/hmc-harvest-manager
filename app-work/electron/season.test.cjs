/**
 * node --test app-work/electron/season.test.cjs
 *
 * Runs the season archive / reset logic against sample data: the pure rules
 * (seasonCore), the archive files on disk (seasonArchive) and the CASS store's
 * first-run state.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const core = require('../src/season/seasonCore.cjs')
const archives = require('./seasonArchive.cjs')
const M = require('../src/cass/cassMath.cjs')
const demo = require('../src/harvest-day/demo-lines.json')

const { F } = M

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-season-'))
}

function blankCass() {
  const harvests = {}
  const pricing = {}
  for (const id of M.CASS_IDS) {
    harvests[id] = { loads: [], samples: [], holds: {}, excluded: {}, assign: {}, fileNote: '', paths: null }
    pricing[id] = M.defaultPricing(id)
  }
  return { harvests, pricing, parts: F.normalizeParts({}), programs: {} }
}

function sampleCass() {
  const state = {
    ...blankCass(),
    commodity: 'corn_silage',
    views: { pgcil: 'hmc' },
    contracts: [{ id: 'cc1', commodity: 'corn_silage', grower: 'Sample Farm' }],
    sales: [{ id: 's1', loads: [{ ticketNumber: '10632' }] }],
    fields: [{ id: 'f1', name: 'North 40', pileScaleId: 'p1' }],
    pileScales: [{ id: 'p1', name: 'Badger scale', kind: 'scale' }],
    choppers: [{ id: 'ch1', name: 'Chop Co' }],
    packers: [{ id: 'pk1', name: 'Pack Co' }],
    profileDismissals: ['x'],
    nextQuoteNumber: 1042,
    nextSaleNumber: 1007,
  }
  state.harvests.corn_silage.loads = demo.lines.slice(0, 5).map((l) => ({ ...l }))
  state.harvests.corn_silage.fileNote = 'Sample scale download'
  state.programs.corn_silage = { custom: true }
  state.pricing.corn_silage.growerPerPayTon = 61.5
  state.pricing.corn_silage.defaultChopperId = 'ch1'
  state.pricing.corn_silage.privatePacker = true
  return state
}

function sampleHmc() {
  return {
    growers: [{ id: 'g1', name: 'Sample Farm', active: true }],
    contracts: [{ id: 'c1', growerId: 'g1', name: 'Corn' }],
    loads: [
      { id: 'l1', growerId: 'g1', contractId: 'c1', ticketNumber: '1' },
      { id: 'l2', growerId: 'g1', contractId: 'c1', ticketNumber: '2' },
    ],
    selectedGrowerId: 'g1',
    selectedContractId: 'c1',
    gacReadings: [{ id: 'r1', status: 'pending' }],
    progressEmailLastSentByGrower: { g1: '2026-10-01' },
    portalPinVault: { g1: '1234' },
    lastPortalPublishedAt: '2026-10-01T00:00:00Z',
    lastSelfCheckReport: { ok: true },
    truckingCompanies: [{ id: 'tc1', name: 'Haul Co' }],
    truckUnits: [{ id: 'tu1', companyId: 'tc1', truckNumber: '7' }],
    drivers: [{ id: 'dr1', name: 'Driver' }],
    dairySettings: { feedShrinkPercent: 9, pgcil: { custom: 1 } },
    // app configuration that must survive every reset
    companyProfile: { name: 'Kraft Family Dairies' },
    adminPasswordHash: 'abc',
    adminPasswordSalt: 'salt',
    updateFeedUrl: 'https://api.github.com/repos/skraft05/hmc-harvest-manager/releases',
    guidedTourCompleted: true,
    helpRequests: [{ id: 'h1' }],
    resellCustomers: [{ id: 'rc1' }],
    seasonArchives: [{ id: 'old-workbook-archive', harvestYear: '2025' }],
    sampleLabelSettings: { defaultCommodity: 'corn' },
  }
}

const CONFIG_KEYS = [
  'companyProfile',
  'adminPasswordHash',
  'adminPasswordSalt',
  'updateFeedUrl',
  'guidedTourCompleted',
  'helpRequests',
  'resellCustomers',
  'seasonArchives',
  'sampleLabelSettings',
]

/** Applies a plan to plain objects the way the UI applies it to the stores. */
function applyPlan(plan, hmc, cass, storage = {}) {
  Object.assign(hmc, JSON.parse(JSON.stringify(plan.hmcPatch || {})))
  for (const action of plan.hmcActions || []) {
    if (action.name === 'resetDairySettings') hmc.dairySettings = { feedShrinkPercent: 0, pgcil: { default: 1 } }
    if (action.name === 'setDairySettings') hmc.dairySettings = action.arg
  }
  if (plan.cassPatch) Object.assign(cass, JSON.parse(JSON.stringify(plan.cassPatch)))
  for (const key of plan.removeKeys || []) delete storage[key]
  Object.assign(storage, plan.setExtras || {})
}

test('HMC Harvest and Load Audit are one data set; Load Audit alone keeps growers', () => {
  assert.deepEqual(core.expandModules(['hmc']), ['hmc', 'audit'])
  assert.deepEqual(core.expandModules(['audit']), ['audit'])
  assert.deepEqual(core.expandModules(['cass', 'audit']), ['cass', 'audit'])
  assert.throws(() => core.expandModules([]), /at least one module/)

  const hmc = sampleHmc()
  const plan = core.planClear({ modules: ['audit'], options: {}, hmc, cass: sampleCass(), blankCass: blankCass() })
  applyPlan(plan, hmc, sampleCass())
  assert.equal(hmc.loads.length, 0)
  assert.equal(hmc.lastSelfCheckReport, null)
  assert.equal(hmc.growers.length, 1, 'growers stay when only Load Audit is cleared')
  assert.equal(hmc.contracts.length, 1)
  assert.equal(plan.scrubDisk, false)
})

test('start new season clears season data, keeps setup and every app setting', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const storage = { 'hmc-selfcheck-backup-v1': '{}', 'hmc-harvest-day-v2': '{}', other: 'keep' }
  const plan = core.planClear({ modules: ['cass', 'hmc', 'audit'], options: {}, hmc, cass, blankCass: blankCass() })
  applyPlan(plan, hmc, cass, storage)

  assert.deepEqual([hmc.growers, hmc.contracts, hmc.loads, hmc.gacReadings], [[], [], [], []])
  assert.equal(hmc.selectedGrowerId, null)
  assert.deepEqual(hmc.portalPinVault, {})
  assert.deepEqual(hmc.progressEmailLastSentByGrower, {})
  assert.equal(M.CASS_IDS.reduce((n, id) => n + cass.harvests[id].loads.length, 0), 0)
  assert.deepEqual([cass.contracts, cass.sales, cass.fields, cass.profileDismissals], [[], [], [], []])
  assert.equal(plan.scrubDisk, true)
  assert.deepEqual(storage, { other: 'keep' })

  assert.equal(hmc.truckingCompanies.length, 1, 'CPHT kept by default')
  assert.equal(hmc.drivers.length, 1)
  assert.equal(cass.choppers.length, 1)
  assert.equal(cass.pileScales.length, 1)
  assert.equal(hmc.dairySettings.feedShrinkPercent, 9, 'PGCIL kept by default')
  assert.equal(cass.pricing.corn_silage.growerPerPayTon, 61.5)
  assert.deepEqual(cass.programs.corn_silage, { custom: true })
  assert.equal(cass.nextQuoteNumber, 1042, 'document numbers keep counting')

  const config = sampleHmc()
  for (const key of CONFIG_KEYS) assert.deepEqual(hmc[key], config[key], `${key} is app configuration`)
})

test('optional CPHT and PGCIL reset', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const plan = core.planClear({ modules: ['cass', 'hmc'], options: { cpht: true, pgcil: true }, hmc, cass, blankCass: blankCass() })
  applyPlan(plan, hmc, cass)
  assert.deepEqual([hmc.truckingCompanies, hmc.truckUnits, hmc.drivers], [[], [], []])
  assert.deepEqual([cass.choppers, cass.packers, cass.pileScales], [[], [], []])
  assert.equal(hmc.dairySettings.pgcil.default, 1)
  assert.deepEqual(cass.programs, {})
  assert.equal(cass.pricing.corn_silage.growerPerPayTon, 0)
  assert.equal(cass.pricing.corn_silage.defaultChopperId, '')
})

test('clearing CPHT alone unlinks removed companies from pricing but keeps the rates', () => {
  const cass = sampleCass()
  const plan = core.planClear({ modules: ['cass'], options: { cpht: true }, hmc: sampleHmc(), cass, blankCass: blankCass() })
  applyPlan(plan, sampleHmc(), cass)
  assert.deepEqual(cass.choppers, [])
  assert.equal(cass.pricing.corn_silage.growerPerPayTon, 61.5)
  assert.equal(cass.pricing.corn_silage.defaultChopperId, '')
  assert.equal(cass.pricing.corn_silage.privatePacker, false)
})

test('one module at a time leaves the others alone', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const plan = core.planClear({ modules: ['cass'], options: {}, hmc, cass, blankCass: blankCass() })
  applyPlan(plan, hmc, cass)
  assert.equal(hmc.loads.length, 2)
  assert.equal(hmc.growers.length, 1)
  assert.equal(cass.harvests.corn_silage.loads.length, 0)
  assert.equal(plan.scrubDisk, false)
})

test('archive then restore brings back everything, even after a full wipe', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const storage = { 'hmc-selfcheck-backup-v1': '{"growers":1}', 'hmc-harvest-day-v2': '{"holds":1}' }
  const before = JSON.parse(JSON.stringify({ hmc, cass }))
  const { manifest, data } = core.buildArchive({
    modules: ['cass', 'hmc'],
    hmc,
    cass,
    readExtra: (key) => storage[key] || null,
    label: 'Season 2026',
    kind: 'season',
    appVersion: '1.20.64',
    cleared: { cpht: true, pgcil: true },
  })
  assert.deepEqual(manifest.modules, ['cass', 'hmc', 'audit'])
  assert.equal(manifest.counts.hmc.loads, 2)
  assert.equal(manifest.counts.cass.loads, 5)
  assert.equal(data.hmc.companyProfile, undefined, 'app settings are never archived')
  assert.equal(data.hmc.adminPasswordHash, undefined)
  assert.equal(Object.keys(data.extras).length, 2)

  const wipe = core.planClear({ modules: ['cass', 'hmc'], options: { cpht: true, pgcil: true }, hmc, cass, blankCass: blankCass() })
  applyPlan(wipe, hmc, cass, storage)
  assert.equal(hmc.loads.length, 0)

  const restore = core.planRestore({
    archive: { manifest, data },
    selection: { modules: ['cass', 'hmc'], season: true, cpht: true, pgcil: true },
    blankCass: blankCass(),
  })
  applyPlan(restore, hmc, cass, storage)
  assert.deepEqual(hmc.growers, before.hmc.growers)
  assert.deepEqual(hmc.loads, before.hmc.loads)
  assert.deepEqual(hmc.truckingCompanies, before.hmc.truckingCompanies)
  assert.deepEqual(hmc.dairySettings, before.hmc.dairySettings)
  assert.deepEqual(cass.harvests.corn_silage.loads, before.cass.harvests.corn_silage.loads)
  assert.deepEqual(cass.choppers, before.cass.choppers)
  assert.deepEqual(cass.pricing.corn_silage, before.cass.pricing.corn_silage)
  assert.equal(storage['hmc-selfcheck-backup-v1'], '{"growers":1}')
  for (const key of CONFIG_KEYS) assert.deepEqual(hmc[key], before.hmc[key])
})

test('restore can pick parts: season only, or just Load Audit loads', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const archive = core.buildArchive({ modules: ['hmc'], hmc, cass, label: 'x' })
  const parts = core.archiveParts(archive)
  assert.equal(parts.hmc, true)
  assert.equal(parts.audit, true)
  assert.equal(parts.cass, false)

  const live = sampleHmc()
  live.loads = []
  live.growers = []
  live.truckingCompanies = []
  const seasonOnly = core.planRestore({ archive, selection: { modules: ['hmc'], season: true }, blankCass: blankCass() })
  applyPlan(seasonOnly, live, {})
  assert.equal(live.growers.length, 1)
  assert.equal(live.truckingCompanies.length, 0, 'CPHT not restored unless chosen')

  const auditOnly = sampleHmc()
  auditOnly.loads = []
  auditOnly.growers = []
  const plan = core.planRestore({ archive, selection: { modules: ['audit'], season: true }, blankCass: blankCass() })
  applyPlan(plan, auditOnly, {})
  assert.equal(auditOnly.loads.length, 2)
  assert.equal(auditOnly.growers.length, 0)
  assert.equal(plan.scrubDisk, false)
})

test('archives on disk: create, list, read, export, import, delete', () => {
  const dir = tmpDir()
  const { manifest, data } = core.buildArchive({ modules: ['cass', 'hmc'], hmc: sampleHmc(), cass: sampleCass(), label: 'Season 2026' })
  const stored = archives.createArchive(dir, { manifest, data })
  assert.match(stored.id, /^sa-/)
  assert.ok(stored.bytes > 0 && stored.sha256.length === 64)

  const second = archives.createArchive(dir, { manifest: { ...manifest, label: 'Later', createdAt: '2099-01-01T00:00:00.000Z' }, data })
  assert.deepEqual(archives.listArchives(dir).map((m) => m.id), [second.id, stored.id], 'newest first')

  const read = archives.readArchive(dir, stored.id)
  assert.deepEqual(read.data, JSON.parse(JSON.stringify(data)))

  const text = archives.exportArchiveText(dir, stored.id)
  const other = tmpDir()
  const imported = archives.importArchiveText(other, text)
  assert.notEqual(imported.id, stored.id)
  assert.deepEqual(archives.readArchive(other, imported.id).data, read.data)
  assert.equal(imported.label, 'Season 2026')

  archives.deleteArchive(dir, stored.id)
  assert.deepEqual(archives.listArchives(dir).map((m) => m.id), [second.id])
})

test('archives refuse tampering, bad files and path tricks', () => {
  const dir = tmpDir()
  const stored = archives.createArchive(dir, { manifest: { label: 'a' }, data: { hmc: { loads: [] } } })
  fs.appendFileSync(path.join(dir, 'season-archives', stored.id, 'data.json'), ' ')
  assert.throws(() => archives.readArchive(dir, stored.id), /checksum/)

  assert.throws(() => archives.readArchive(dir, '../../etc'), /Invalid archive id/)
  assert.throws(() => archives.deleteArchive(dir, '..'), /Invalid archive id/)
  assert.throws(() => archives.importArchiveText(dir, 'not json'), /not a season archive/)
  assert.throws(() => archives.importArchiveText(dir, '{"format":"other"}'), /not an HMC season archive/)
  assert.throws(() => archives.createArchive(dir, { manifest: { label: 'x' } }), /data is missing/)
  assert.equal(archives.listArchives(tmpDir()).length, 0)
})

test('disk scrub removes the grower files, keeps the email schedule, never touches the token or settings', () => {
  const dir = tmpDir()
  const keep = {
    'github-token.txt': 'ghp_secret\n',
    'update-feed-url.txt': 'https://api.github.com/repos/x/y/releases',
    'hmc-note.txt': 'other app data',
  }
  for (const [name, body] of Object.entries(keep)) fs.writeFileSync(path.join(dir, name), body)
  fs.writeFileSync(path.join(dir, 'grower-portal-feed.json'), '{"growers":[1]}')
  fs.writeFileSync(
    path.join(dir, 'progress-email-state.json'),
    JSON.stringify({ mode: 'always', sendTime: '16:30', packages: [{ growerId: 'g1' }], lastSent: { g1: 'x' } }),
  )

  const result = archives.scrubHarvestDiskData(dir)
  assert.deepEqual(result.portalFeedRemoved, true)
  assert.equal(fs.existsSync(path.join(dir, 'grower-portal-feed.json')), false)
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'progress-email-state.json'), 'utf8'))
  assert.deepEqual([state.mode, state.sendTime, state.packages, state.lastSent], ['always', '16:30', [], {}])
  for (const [name, body] of Object.entries(keep)) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), body)

  assert.doesNotThrow(() => archives.scrubHarvestDiskData(tmpDir()), 'works on a fresh install with no files')
})

test('the season code never names the GitHub token or update settings', () => {
  for (const file of ['../electron/seasonArchive.cjs', '../electron/seasonIpc.cjs', '../src/season/seasonCore.cjs', '../src/season/ui.js', '../src/season/index.js']) {
    const body = fs
      .readFileSync(path.join(__dirname, file), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//') && !line.trim().startsWith('/*'))
      .join('\n')
    assert.doesNotMatch(body, /github-token|githubToken|update-feed-url|updateFeedUrl/, file)
  }
})

async function freshCassStore(storage) {
  const keys = new Map(Object.entries(storage || {}))
  globalThis.localStorage = {
    getItem: (k) => (keys.has(k) ? keys.get(k) : null),
    setItem: (k, v) => keys.set(k, String(v)),
    removeItem: (k) => keys.delete(k),
  }
  const url = pathToFileURL(path.join(__dirname, '../src/cass/store.js'))
  url.searchParams.set('fresh', `${Date.now()}-${Math.random()}`)
  return { store: await import(url.href), keys }
}

test('a fresh install shows empty CASS: no preloaded loads, growers, CPHT or PGCIL', async () => {
  const { store } = await freshCassStore({})
  store.settleExamples()
  const s = store.getCass()
  const loads = Object.values(s.harvests).reduce((n, h) => n + h.loads.length, 0)
  assert.equal(loads, 0)
  assert.equal(Object.values(s.harvests).reduce((n, h) => n + h.samples.length, 0), 0)
  for (const key of ['contracts', 'sales', 'fields', 'choppers', 'packers', 'pileScales']) assert.deepEqual(s[key], [], key)
  assert.deepEqual(s.programs, {})
  assert.equal(s.pricing.corn_silage.growerPerPayTon, 0)
  assert.equal(s.pricing.corn_silage.defaultChopperId, '')
  assert.equal(s.harvests.corn_silage.fileNote, '')
})

test('an existing install keeps its loads and gets no new example data', async () => {
  const saved = sampleCass()
  saved.seededDemo = true
  saved.exampleTrucksApplied = true
  const { store } = await freshCassStore({ 'hmc-cass-v1': JSON.stringify(saved) })
  store.settleExamples()
  assert.equal(store.getCass().harvests.corn_silage.loads.length, 5)
  assert.equal(store.getCass().nextQuoteNumber, 1042)
})

test('an older install that never recorded the one-time truck fill still gets it', async () => {
  const saved = sampleCass()
  saved.seededDemo = true
  const { store } = await freshCassStore({ 'hmc-cass-v1': JSON.stringify(saved) })
  store.settleExamples()
  assert.equal(store.getCass().exampleTrucksApplied, true)
  assert.equal(store.getCass().harvests.corn_silage.loads.length, 5)
})

test('the real CASS blank state matches what a reset restores', async () => {
  const { store } = await freshCassStore({})
  const blank = store.blankState()
  const plan = core.planClear({ modules: ['cass'], options: { cpht: true, pgcil: true }, hmc: {}, cass: sampleCass(), blankCass: blank })
  const cass = sampleCass()
  applyPlan(plan, {}, cass)
  for (const key of ['harvests', 'contracts', 'sales', 'fields', 'choppers', 'packers', 'pileScales', 'programs', 'pricing', 'parts']) {
    assert.deepEqual(cass[key], blank[key], key)
  }
})

test('seasonIpc exportFileName collapses repeated hyphens and trailing duplicate date', () => {
  const { exportFileName } = require('./seasonIpc.cjs')
  assert.equal(
    exportFileName('Season 2026 - archived 2026-11-26', '2026-11-26'),
    'HMC-Season-2026-archived-2026-11-26.hmcseason.json',
  )
  assert.equal(
    exportFileName('Manual Snapshot', '2026-11-26'),
    'HMC-Manual-Snapshot-2026-11-26.hmcseason.json',
  )
})

test('QuickBooks Online posting ledgers are archived, cleared on new season, and restored while mappings survive', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  cass.quickbooksIif = {
    bankAccount: 'Checking',
    expenseAccounts: { grower: 'Feed Purchases', hauler: 'Hauling Expense' },
  }
  cass.quickbooksOnline = {
    mode: 'check',
    bankAccountId: '35',
    bankAccountName: 'Checking',
    expenseAccountIds: { grower: '64', hauler: '65', chopper: '66' },
    resellItemIds: { corn_silage: '19' },
    vendorMap: { 'hauler:Haul Co': 'v-10' },
    customerMap: { 'resell:rc1': 'c-20' },
    posted: {
      '934145:hauler:Haul Co': {
        settlementId: 'hauler:Haul Co',
        realmId: '934145',
        postedTotal: 5137.3,
        transactions: [{ kind: 'check', qboId: '201', docNumber: '145', amount: 5137.3 }],
      },
    },
    postedInvoices: {
      '934145:sale:s1': {
        invoiceId: 'sale:s1',
        realmId: '934145',
        qboId: '301',
        docNumber: 'INV-1001',
        amount: 2400,
      },
    },
  }
  const beforePosted = JSON.parse(JSON.stringify(cass.quickbooksOnline.posted))
  const beforePostedInvoices = JSON.parse(JSON.stringify(cass.quickbooksOnline.postedInvoices))
  const beforeIif = JSON.parse(JSON.stringify(cass.quickbooksIif))

  const { manifest, data } = core.buildArchive({
    modules: ['cass', 'hmc'],
    hmc,
    cass,
    label: 'Season 2026',
  })
  assert.deepEqual(data.cass.quickbooksOnline.posted, beforePosted, 'archive includes posted ledger')
  assert.deepEqual(data.cass.quickbooksOnline.postedInvoices, beforePostedInvoices, 'archive includes postedInvoices ledger')
  assert.equal(data.cass.quickbooksOnline.bankAccountId, undefined, 'QBO setup mappings are not archived as season data')
  assert.equal(data.cass.quickbooksIif, undefined, 'quickbooksIif setup is not archived as season data')

  const clearPlan = core.planClear({
    modules: ['cass', 'hmc'],
    options: {},
    hmc,
    cass,
    blankCass: blankCass(),
  })
  applyPlan(clearPlan, hmc, cass)

  assert.deepEqual(cass.quickbooksOnline.posted, {}, 'new season clears posted ledger')
  assert.deepEqual(cass.quickbooksOnline.postedInvoices, {}, 'new season clears postedInvoices ledger')
  assert.equal(cass.quickbooksOnline.bankAccountId, '35', 'QBO bank account mapping survives new season')
  assert.deepEqual(cass.quickbooksOnline.expenseAccountIds, { grower: '64', hauler: '65', chopper: '66' }, 'QBO expense account mappings survive')
  assert.deepEqual(cass.quickbooksOnline.resellItemIds, { corn_silage: '19' }, 'QBO item mappings survive')
  assert.deepEqual(cass.quickbooksOnline.vendorMap, { 'hauler:Haul Co': 'v-10' }, 'QBO vendor mappings survive')
  assert.deepEqual(cass.quickbooksOnline.customerMap, { 'resell:rc1': 'c-20' }, 'QBO customer mappings survive')
  assert.deepEqual(cass.quickbooksIif, beforeIif, 'quickbooksIif setup survives new season')

  const restorePlan = core.planRestore({
    archive: { manifest, data },
    selection: { modules: ['cass'], season: true },
    blankCass: blankCass(),
    cass,
  })
  applyPlan(restorePlan, hmc, cass)

  assert.deepEqual(cass.quickbooksOnline.posted, beforePosted, 'restore brings back posted ledger')
  assert.deepEqual(cass.quickbooksOnline.postedInvoices, beforePostedInvoices, 'restore brings back postedInvoices ledger')
  assert.equal(cass.quickbooksOnline.bankAccountId, '35', 'restore preserves live QBO mappings')
  assert.deepEqual(cass.quickbooksOnline.customerMap, { 'resell:rc1': 'c-20' }, 'restore preserves live QBO customer mappings')
  assert.deepEqual(cass.quickbooksIif, beforeIif, 'restore preserves quickbooksIif setup')
})

test('hmc.resellCustomers is archived and restorable but kept on Start New Season', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const originalCustomers = [{ id: 'rc1', name: 'Valley Dairy' }, { id: 'rc2', name: 'Ridge Feed' }]
  hmc.resellCustomers = JSON.parse(JSON.stringify(originalCustomers))

  const { manifest, data } = core.buildArchive({
    modules: ['hmc'],
    hmc,
    cass,
    label: 'Season 2026',
  })
  assert.deepEqual(data.hmc.resellCustomers, originalCustomers, 'archive includes resellCustomers')

  const clearPlan = core.planClear({
    modules: ['cass', 'hmc'],
    options: {},
    hmc,
    cass,
    blankCass: blankCass(),
  })
  applyPlan(clearPlan, hmc, cass)
  assert.deepEqual(hmc.resellCustomers, originalCustomers, 'Start New Season keeps resellCustomers in live state')

  hmc.resellCustomers = []
  const restorePlan = core.planRestore({
    archive: { manifest, data },
    selection: { modules: ['hmc'], season: true },
    blankCass: blankCass(),
  })
  applyPlan(restorePlan, hmc, cass)
  assert.deepEqual(hmc.resellCustomers, originalCustomers, 'restore brings back archived resellCustomers')
})

test('Help tutorial video path, Updates error banner, and Archive UI/recall fixes are active', () => {
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
  const main = fs.readFileSync(path.join(__dirname, '../dist/assets', mainName), 'utf8')
  assert.match(main, /wn=`\.\/tutorial\/hmc-guided-tour\.mp4`/)
  assert.equal(main.includes('wn=`/tutorial/hmc-guided-tour.mp4`'), false)
  assert.match(main, /yErr\?`banner bad`:`banner ok`/)
  assert.equal(main.includes('grower-list'), false)
  assert.match(main, /list-item is-active/)
  assert.match(main, /n\.some\(c=>c\.growerId===t&&c\.name\.trim\(\)\.toLowerCase\(\)===nm\.trim\(\)\.toLowerCase\(\)/)
})
