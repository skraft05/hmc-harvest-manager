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
const Closed = require('../src/cass/closedSeasons.cjs')
const M = require('../src/cass/cassMath.cjs')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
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
    if (action.name === 'setDairySettings') hmc.dairySettings = action.arg
  }
  if (plan.cassPatch) Object.assign(cass, JSON.parse(JSON.stringify(plan.cassPatch)))
  for (const key of plan.removeKeys || []) delete storage[key]
  Object.assign(storage, plan.setExtras || {})
}

const copy = (value) => JSON.parse(JSON.stringify(value))

/** Closes commodities the way the panel does and returns the archive it saved. */
function closeLive(ids, hmc, cass, { storage = {}, now } = {}) {
  const seasons = Object.fromEntries(ids.map((commodity) => [commodity, Closed.closeSeason({ commodity, hmc, cass, now })]))
  const archive = copy(core.buildArchive({ commodities: ids, seasons, hmc, cass, readExtra: (key) => storage[key] || null, label: 'Season 2026', kind: 'season' }))
  archive.manifest.id = 'sa-test-1'
  const plan = core.planClose({ commodities: ids, seasons, hmc, cass, blankCass: blankCass(), closed: Closed })
  applyPlan(plan, hmc, cass, storage)
  return { archive, seasons, plan }
}

function restore(archive, commodities, hmc, cass, { storage = {}, pricing = false } = {}) {
  const closing = commodities.filter((id) => core.closesLiveSeason(archive, id))
  if (closing.length) closeLive(closing, hmc, cass, { storage })
  const plan = core.planRestore({ archive, commodities, pricing, hmc, cass, blankCass: blankCass(), closed: Closed })
  applyPlan(plan, hmc, cass, storage)
  return plan
}

const tranche = (id, share, due) => ({ id, percentOfTons: share, payoutDueDate: due, cmePrice: 4, basis: 0.2, setPricePerBu: 0, option: 'opt2_dec_2026' })

/** Two harvests at once: HMC with one load, corn silage with two loads paid half in December and half in July. */
function twoHarvests() {
  const hmc = {
    growers: [{ id: 'g1', name: 'Test Grower A', active: true, lienHolder: 'Test Bank', lienHolderPhone: '555-0100' }],
    truckingCompanies: [],
    truckUnits: [],
    contracts: [{ id: 'c1', growerId: 'g1', name: 'HMC', contractedTons: 600, contractedBushels: 20000, fields: [], tranches: [tranche('a', 1, '2026-12-10')] }],
    loads: [{ id: 'l1', ticketNumber: '101', growerId: 'g1', contractId: 'c1', testedMoisture: 28, testedBushelWeight: 56, foreignMaterial: 1, deliveredTons: 25 }],
  }
  const cass = {
    ...blankCass(),
    contracts: [
      { id: 'cs', growerId: 'g1', commodity: 'corn_silage', active: true, name: 'silage', pricePerPayTon: 60, tranches: [tranche('a', 0.5, '2026-12-10'), tranche('b', 0.5, '2027-07-15')] },
      { id: 'al', growerId: 'g1', commodity: 'alfalfa_silage', active: true, name: 'haylage' },
    ],
    quickbooksOnline: { environment: 'sandbox', bankAccountId: '35', posted: {}, postedLoads: {}, postedInvoices: {} },
    closedSeasons: [],
    seasonIds: {},
  }
  cass.harvests.corn_silage.loads = ['7001', '7002'].map((ticketNumber) => ({ ticketNumber, customer: 'Test Grower A', arrivedAt: '2026-09-01T14:00:00.000Z', wetTons: 30, moisturePct: 70 }))
  cass.harvests.corn_silage.assign = { 7001: { contractId: 'cs' }, 7002: { contractId: 'cs' } }
  return { hmc, cass }
}

/** Records an entry as a check QuickBooks Online accepted. */
function pay(cass, entry, checkNumber, fields = {}) {
  const record = { settlementId: entry.id, realmId: 'R1', environment: 'sandbox', entryType: 'check', qboTxnId: checkNumber, postedAt: `2026-12-1${checkNumber.length}T00:00:00.000Z`, amount: entry.net, commodity: entry.commodity, role: entry.role, payeeName: entry.payeeName, loadIds: entry.loads.map((load) => load.loadId), loads: entry.loads, ...fields }
  cass.quickbooksOnline.posted = QbOnline.recordPostedSettlement(cass.quickbooksOnline.posted, record)
  cass.quickbooksOnline.postedLoads = QbOnline.recordPostedLoads(cass.quickbooksOnline.postedLoads, record)
}

const unpaid = (hmc, cass, commodity) => Closed.closedPayments({ cass, hmc, commodities: [commodity] }).filter((payment) => payment.left > 0)
const silageEntries = (hmc, cass, trancheMode = 'tranche') =>
  QbIif.collectCommodityEntries({ commodity: 'corn_silage', growers: hmc.growers, contracts: cass.contracts, trancheMode, lines: M.presentHarvest({ commodity: 'corn_silage', harvest: cass.harvests.corn_silage, program: F.defaultSilageProgram(), pricing: cass.pricing.corn_silage, contracts: cass.contracts, growers: hmc.growers, fields: [], truckUnits: [], truckingCompanies: [], choppers: [], pileScales: [] }).lines })
const hmcEntries = (hmc) => QbIif.collectCommodityEntries({ commodity: 'hmc', growers: hmc.growers, contracts: hmc.contracts, loads: hmc.loads, settings: hmc.dairySettings, trancheMode: 'tranche' })

test('closing HMC leaves growers, lien holders, haulers, settings and every other commodity alone', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const before = copy({ hmc, cass })
  const storage = { 'hmc-selfcheck-backup-v1': '{}', 'hmc-harvest-day-v2': '{}', other: 'keep' }
  hmc.gacReadings = [{ id: 'r1' }, { id: 'r2' }]
  hmc.loads[0].gacReadingId = 'r1'
  const { plan } = closeLive(['hmc'], hmc, cass, { storage })

  assert.deepEqual([hmc.contracts, hmc.loads, hmc.lastSelfCheckReport, hmc.progressEmailLastSentByGrower], [[], [], null, {}])
  assert.deepEqual(hmc.gacReadings, [{ id: 'r2' }], 'a reading no HMC load used stays')
  for (const key of ['growers', 'truckingCompanies', 'truckUnits', 'drivers', 'dairySettings', 'portalPinVault', ...CONFIG_KEYS]) assert.deepEqual(hmc[key], before.hmc[key], key)
  assert.deepEqual(cass.harvests, before.cass.harvests)
  for (const key of ['contracts', 'sales', 'fields', 'pileScales', 'choppers', 'packers', 'pricing', 'programs', 'profileDismissals', 'nextQuoteNumber']) assert.deepEqual(cass[key], before.cass[key], key)
  assert.equal(plan.scrubDisk, true)
  assert.deepEqual(storage, { 'hmc-harvest-day-v2': '{}', other: 'keep' })
})

test('closing one CASS commodity clears only its loads and contracts', () => {
  const { hmc, cass } = twoHarvests()
  const before = copy({ hmc, cass })
  cass.harvests.alfalfa_silage.loads = [{ ticketNumber: '7001' }]
  const { plan } = closeLive(['corn_silage'], hmc, cass)
  assert.deepEqual(hmc, before.hmc)
  assert.deepEqual(cass.harvests.corn_silage, blankCass().harvests.corn_silage)
  assert.equal(cass.harvests.alfalfa_silage.loads.length, 1)
  assert.deepEqual(cass.contracts.map((contract) => contract.id), ['al'])
  assert.equal(plan.scrubDisk, false)
  assert.throws(() => core.validCommodities([]), /at least one commodity/)
})

test('closing one commodity archives only its own paid records and never clears another commodity’s', () => {
  const { hmc, cass } = twoHarvests()
  const [hmcCheck] = hmcEntries(hmc)
  const [december] = silageEntries(hmc, cass)
  pay(cass, hmcCheck, 'T1')
  pay(cass, december, 'T2')
  const before = copy(cass.quickbooksOnline)
  const own = (map, id) => Object.fromEntries(Object.entries(map).filter(([, record]) => record.commodity === id))

  const { archive } = closeLive(['corn_silage'], hmc, cass)
  assert.deepEqual(cass.quickbooksOnline.posted, own(before.posted, 'hmc'))
  assert.deepEqual(cass.quickbooksOnline.postedLoads, own(before.postedLoads, 'hmc'))
  assert.equal(cass.quickbooksOnline.bankAccountId, '35')
  assert.deepEqual(archive.data.seasons.corn_silage.posted, own(before.posted, 'corn_silage'))
  assert.deepEqual(archive.data.seasons.corn_silage.postedLoads, own(before.postedLoads, 'corn_silage'))
  assert.equal(archive.data.cass.quickbooksOnline.posted, undefined)
  assert.equal(archive.data.hmc.loads, undefined, 'the archive has no HMC loads in it')
})

test('what is still unpaid stays payable after closing, with grower, lien holder, due date and amount', () => {
  const { hmc, cass } = twoHarvests()
  const [december, july] = silageEntries(hmc, cass)
  pay(cass, december, 'T2')
  const { seasons } = closeLive(['corn_silage'], hmc, cass)
  assert.deepEqual([seasons.corn_silage.summary.count, seasons.corn_silage.summary.total], [1, july.net])
  assert.deepEqual(seasons.corn_silage.summary.byDate, [{ dueDate: '2027-07-15', count: 1, total: july.net }])

  const [payment, ...others] = unpaid(hmc, cass, 'corn_silage')
  assert.equal(others.length, 0, 'the December check is never offered again')
  assert.deepEqual([payment.payeeName, payment.lien.name, payment.dueDate, payment.left, payment.missingPayee], ['Test Grower A', 'Test Bank', '2027-07-15', july.net, null])
  assert.deepEqual(payment.tickets, ['7001', '7002'])

  pay(cass, payment, 'T33')
  assert.deepEqual(unpaid(hmc, cass, 'corn_silage'), [])
})

test('a ticket number used again next season is not mixed up with the closed one', () => {
  const { hmc, cass } = twoHarvests()
  const next = copy({ loads: cass.harvests.corn_silage.loads, assign: cass.harvests.corn_silage.assign, contract: cass.contracts[0] })
  closeLive(['corn_silage'], hmc, cass)
  Object.assign(cass.harvests.corn_silage, { loads: next.loads, assign: next.assign })
  cass.contracts.push(next.contract)
  for (const payment of unpaid(hmc, cass, 'corn_silage')) pay(cass, payment, 'T9')
  const { posted, postedLoads } = cass.quickbooksOnline
  const left = silageEntries(hmc, cass).map((entry) => QbOnline.buildEntryFromSelectedLoads(entry, null, postedLoads, 'R1', posted)?.net)
  assert.deepEqual(left, silageEntries(hmc, cass).map((entry) => entry.net), 'the new season is still owed in full')

  const second = closeLive(['corn_silage'], hmc, cass)
  assert.equal(second.seasons.corn_silage.summary.count, 2, 'the new season owes its own two payments')
})

test('mark paid takes a payment off the list, and undo puts it back', () => {
  const { hmc, cass } = twoHarvests()
  closeLive(['corn_silage'], hmc, cass)
  const ledger = copy(cass.quickbooksOnline)
  const [payment] = unpaid(hmc, cass, 'corn_silage')
  cass.quickbooksOnline = Closed.markPaid(cass.quickbooksOnline, payment)
  assert.equal(unpaid(hmc, cass, 'corn_silage').length, 1)
  const marked = Closed.closedPayments({ cass, hmc, commodities: ['corn_silage'] }).find((item) => item.id === payment.id)
  assert.equal(marked.paidByHand, true)
  cass.quickbooksOnline = Closed.undoMarkPaid(cass.quickbooksOnline, marked)
  assert.deepEqual(cass.quickbooksOnline, ledger)
})

test('a bill still waiting for its payment is carried, and so are the later due dates of its loads', () => {
  for (const trancheMode of ['tranche', 'full']) {
    const { hmc, cass } = twoHarvests()
    const [entry] = silageEntries(hmc, cass, trancheMode)
    const total = silageEntries(hmc, cass).reduce((sum, item) => sum + item.net, 0)
    pay(cass, entry, 'B1', { entryType: 'bill', qboBillId: 'B1', qboBillPaymentId: '', partial: true })
    const { archive } = closeLive(['corn_silage'], hmc, cass)
    const owed = unpaid(hmc, cass, 'corn_silage')
    assert.equal(owed.reduce((sum, payment) => sum + payment.left, 0), total, trancheMode)
    const bill = owed.find((payment) => payment.id.endsWith(':bill-B1'))
    assert.equal(bill.left, entry.net)
    const plan = QbOnline.prepareQboSyncPlan({ entries: [bill.unpaid], qboVendors: [], qboAccounts: [], qboConfig: cass.quickbooksOnline, entryType: 'bill', realmId: 'R1', autoCreateVendors: true })
    assert.equal(JSON.stringify(plan).includes('B1'), true, 'it finishes the bill that is there')
    cass.quickbooksOnline = Closed.markPaid(cass.quickbooksOnline, bill)
    assert.equal(unpaid(hmc, cass, 'corn_silage').reduce((sum, payment) => sum + payment.left, 0), Math.round((total - entry.net) * 100) / 100)
    restore(archive, ['corn_silage'], hmc, cass)
    const { posted, postedLoads } = cass.quickbooksOnline
    const left = silageEntries(hmc, cass).reduce((sum, item) => sum + (QbOnline.buildEntryFromSelectedLoads(item, null, postedLoads, 'R1', posted)?.net || 0), 0)
    assert.equal(left, Math.round((total - entry.net) * 100) / 100)
  }
})

test('restore brings a season back with the payments made since it was closed', () => {
  const { hmc, cass } = twoHarvests()
  const [december, july] = silageEntries(hmc, cass)
  pay(cass, december, 'T2')
  const before = copy(cass)
  const { archive } = closeLive(['corn_silage'], hmc, cass)
  const [payment] = unpaid(hmc, cass, 'corn_silage')
  pay(cass, payment, 'T33')
  hmc.growers[0].lienHolder = 'New Bank'

  restore(archive, ['corn_silage'], hmc, cass)
  assert.deepEqual(cass.harvests.corn_silage, before.harvests.corn_silage)
  assert.deepEqual(cass.contracts.map((contract) => contract.id).sort(), ['al', 'cs'])
  assert.equal(hmc.growers[0].lienHolder, 'New Bank', 'shared setup is not overwritten')
  assert.deepEqual(cass.closedSeasons, [])
  for (const entry of [december, july]) {
    const balance = QbOnline.computeSettlementBalance(cass.quickbooksOnline.posted, entry, 'R1')
    assert.equal(balance.toPost, 0, `${entry.dueDate} is still paid`)
  }
  assert.equal(closeLive(['corn_silage'], hmc, cass).seasons.corn_silage.summary.count, 0)
})

test('restoring over a live season keeps that season’s unpaid money', () => {
  const { hmc, cass } = twoHarvests()
  const first = closeLive(['corn_silage'], hmc, cass)
  cass.contracts.push({ id: 'cs2', growerId: 'g1', commodity: 'corn_silage', active: true, name: 'new', pricePerPayTon: 60 })
  cass.harvests.corn_silage.loads = [{ ticketNumber: '8001', customer: 'Test Grower A', arrivedAt: '2027-09-01T14:00:00.000Z', wetTons: 30, moisturePct: 70 }]
  cass.harvests.corn_silage.assign = { 8001: { contractId: 'cs2' } }
  restore(first.archive, ['corn_silage'], hmc, cass)
  assert.deepEqual(cass.harvests.corn_silage.loads.map((load) => load.ticketNumber), ['7001', '7002'])
  assert.deepEqual(unpaid(hmc, cass, 'corn_silage').map((payment) => payment.tickets), [['8001']])
})

test('a grower removed since the archive comes back under the same id', () => {
  const { hmc, cass } = twoHarvests()
  const { archive } = closeLive(['hmc'], hmc, cass)
  hmc.growers = []
  assert.deepEqual(Closed.closedPayments({ cass, hmc, commodities: ['hmc'] })[0].missingPayee, { role: 'grower', tickets: ['101'] })
  restore(archive, ['hmc'], hmc, cass)
  assert.equal(hmc.growers[0].id, 'g1')
  assert.equal(hmc.loads[0].growerId, 'g1')
})

test('archives from earlier versions restore by commodity, with their paid records', () => {
  const { hmc, cass } = twoHarvests()
  const [hmcCheck] = hmcEntries(hmc)
  const [december] = silageEntries(hmc, cass)
  pay(cass, hmcCheck, 'T1')
  pay(cass, december, 'T2')
  const old = copy({ manifest: { id: 'sa-old1-abcd', label: 'old', modules: ['cass'], counts: {} }, data: { cass: { ...cass, quickbooksOnline: { posted: cass.quickbooksOnline.posted } } } })
  assert.deepEqual(core.archiveCommodities(old).map((item) => item.id), ['corn_silage', 'alfalfa_silage'])
  // What the earlier version did: every commodity's paid records went with CASS.
  Object.assign(cass, { harvests: blankCass().harvests, contracts: [] })
  cass.quickbooksOnline = { environment: 'sandbox', posted: {}, postedLoads: {} }

  const oldHmc = copy({ manifest: { id: 'sa-old2-abcd', modules: ['hmc', 'audit'] }, data: { hmc } })
  const later = copy({ hmc, cass })
  restore(old, ['corn_silage'], later.hmc, later.cass)
  const hmcLeft = (at) => QbOnline.buildEntryFromSelectedLoads(hmcEntries(at.hmc)[0], null, at.cass.quickbooksOnline.postedLoads, 'R1', at.cass.quickbooksOnline.posted)
  assert.equal(hmcLeft(later), null, 'HMC still going: its loads are not offered again')

  Object.assign(hmc, { contracts: [], loads: [] })
  restore(old, ['corn_silage'], hmc, cass)
  assert.equal(cass.harvests.corn_silage.loads.length, 2)
  assert.equal(QbOnline.computeSettlementBalance(cass.quickbooksOnline.posted, december, 'R1').toPost, 0)
  assert.equal(QbOnline.computeSettlementBalance(cass.quickbooksOnline.posted, hmcCheck, 'R1').toPost, 0, 'the HMC records it took come back')

  Object.assign(hmc, { growers: [] })
  restore(oldHmc, ['hmc'], hmc, cass)
  assert.equal(hmc.loads.length, 1)
  assert.equal(QbOnline.computeSettlementBalance(cass.quickbooksOnline.posted, hmcCheck, 'R1').toPost, 0, 'an HMC archive with no paid records does not make them payable again')

  assert.equal(hmcLeft({ hmc, cass }), null)

  const audit = copy({ manifest: { id: 'sa-old3-abcd', modules: ['audit'] }, data: { audit: { loads: [{ id: 'l9', ticketNumber: '900' }] } } })
  restore(audit, ['hmc'], hmc, cass)
  assert.deepEqual(hmc.loads.map((load) => load.id), ['l1', 'l9'], 'Load Audit loads join the live ones')
  assert.equal(hmc.contracts.length, 1)
})

test('prices come back only when asked', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  const { archive } = closeLive(['hmc', 'corn_silage'], hmc, cass)
  cass.pricing.corn_silage.growerPerPayTon = 70
  hmc.dairySettings = { feedShrinkPercent: 5 }
  assert.equal(core.pricingDiffers(archive, ['corn_silage'], { hmc, cass }), true)
  restore(archive, ['hmc', 'corn_silage'], hmc, cass)
  assert.deepEqual([cass.pricing.corn_silage.growerPerPayTon, hmc.dairySettings.feedShrinkPercent], [70, 5])
  restore(archive, ['hmc', 'corn_silage'], hmc, cass, { pricing: true })
  assert.deepEqual([cass.pricing.corn_silage.growerPerPayTon, hmc.dairySettings.feedShrinkPercent], [61.5, 9])
})

test('a payment with no matching grower is stopped in both QuickBooks routes, naming its loads', () => {
  const { hmc, cass } = twoHarvests()
  hmc.growers = []
  const entries = silageEntries(hmc, cass)
  const plan = QbOnline.prepareQboSyncPlan({ entries, qboVendors: [], qboAccounts: [], qboConfig: cass.quickbooksOnline, entryType: 'check', realmId: 'R1', autoCreateVendors: true })
  assert.equal(plan.ok, false)
  assert.match(plan.errors[0], /no matching grower on file\. Tickets: 7001, 7002\./)
  assert.deepEqual(plan.vendorsToCreate, [])
  const file = QbIif.generateIif({ entries, config: {}, entryType: 'check', txnDate: '2026-12-10' })
  assert.equal(file.ok, false)
  assert.match(file.errors[0], /Tickets: 7001, 7002\./)
})

test('closed seasons sync between stations as one document each', () => {
  const { decomposeCassState, rehydrateCassState } = require('./syncDecompose.cjs')
  const { hmc, cass } = twoHarvests()
  closeLive(['corn_silage'], hmc, cass)
  closeLive(['hmc'], hmc, cass)
  cass.seasonIds = { hmc: 'season-x-hmc' }
  const back = rehydrateCassState([...decomposeCassState(copy(cass)).values()])
  assert.deepEqual(back.closedSeasons.map((item) => item.commodity).sort(), ['corn_silage', 'hmc'])
  assert.deepEqual(back.seasonIds, cass.seasonIds)
})

test('Recall contracts reconnects to the grower on file and never adds an inactive copy', () => {
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const main = fs.readFileSync(path.join(__dirname, '../dist/assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const start = main.indexOf('recallArchiveContracts:') + 'recallArchiveContracts:'.length
  const source = main.slice(start, main.indexOf(',companyProfile:', start))
  let state
  let serial = 0
  const recall = new Function('n', 'e', 'fn', 'bn', 'yn', `return ${source}`)(() => state, (update) => Object.assign(state, update(state)), (prefix) => `${prefix}new${(serial += 1)}`, (x) => x, (x) => x)
  const archive = { id: 'a', harvestYear: '2025', growers: [{ id: 'g1', name: 'Old Name' }, { id: 'g9', name: 'Test Grower B' }, { id: 'g3', name: 'Gone' }], contracts: ['g1', 'g9', 'g3'].map((growerId) => ({ id: `c-${growerId}`, growerId, name: 'Corn' })) }
  state = { seasonArchives: [archive], contracts: [], growers: [{ id: 'g1', name: 'Test Grower A', active: true }, { id: 'gx', name: 'Test Grower B', active: false }, { id: 'g2', name: 'Test Grower B', active: true }] }
  assert.equal(recall('a'), 3)
  assert.deepEqual(state.contracts.map((contract) => contract.growerId), ['g1', 'g2', 'g3'])
  assert.deepEqual(state.growers.map((grower) => [grower.id, grower.active]), [['g1', true], ['gx', false], ['g2', true], ['g3', true]])
})

test('archives on disk: create, list, read, export, import, delete', () => {
  const dir = tmpDir()
  const { manifest, data } = closeLive(['hmc', 'corn_silage'], sampleHmc(), sampleCass()).archive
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

test('the real CASS blank state matches what a close leaves', async () => {
  const { store } = await freshCassStore({})
  const blank = store.blankState()
  const cass = sampleCass()
  const seasons = { corn_silage: Closed.closeSeason({ commodity: 'corn_silage', hmc: {}, cass }) }
  applyPlan(core.planClose({ commodities: ['corn_silage'], seasons, hmc: {}, cass, blankCass: blank, closed: Closed }), {}, cass)
  assert.deepEqual(cass.harvests.corn_silage, blank.harvests.corn_silage)
  assert.deepEqual([blank.closedSeasons, blank.seasonIds], [[], {}])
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

test('Resell buyers, sales and invoices stay live and are in the archive', () => {
  const hmc = sampleHmc()
  const cass = sampleCass()
  cass.quickbooksOnline = { posted: {}, postedLoads: {}, postedInvoices: { 'R1:s1': { invoiceId: 's1' } } }
  const before = copy({ hmc, cass })
  const { archive } = closeLive(['corn_silage'], hmc, cass)
  assert.deepEqual([hmc.resellCustomers, cass.sales, cass.quickbooksOnline.postedInvoices], [before.hmc.resellCustomers, before.cass.sales, before.cass.quickbooksOnline.postedInvoices])
  Object.assign(hmc, { resellCustomers: [] })
  Object.assign(cass, { sales: [] })
  restore(archive, ['corn_silage'], hmc, cass)
  assert.deepEqual([hmc.resellCustomers, cass.sales], [before.hmc.resellCustomers, before.cass.sales])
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
