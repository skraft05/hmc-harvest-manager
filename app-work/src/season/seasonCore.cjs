/**
 * Season close / restore rules. Pure functions only (no DOM, no Electron, no
 * storage), so the same code runs in the app and in the node tests.
 *
 * Harvests end at different times, so each commodity closes on its own:
 *
 *   Season data   archived and cleared: the commodity's loads, waiting tickets,
 *                 samples and contracts, and its QuickBooks payment records.
 *                 HMC adds the last self-check report, the progress-email sent
 *                 log, moisture-meter readings its loads used, and the grower
 *                 files kept in app data (portal feed, progress-email packages).
 *   Kept live     everything commodities share: growers and lien holders,
 *                 haulers, trucks, drivers, choppers, packers, scales, fields,
 *                 pricing rules, Resell sales. An archive has a copy, so a
 *                 restore can bring back one that was removed since.
 *   Still unpaid  carried over as fixed payments (src/cass/closedSeasons.cjs,
 *                 passed in as `closed`).
 *
 * Grower Portal passwords are never archived (SECRET_KEYS). Never touched:
 * company profile, admin and sales passwords, update feed and GitHub token,
 * guided tour, label printer / portal / email settings, help requests, and the
 * older workbook archives stored inside HMC Harvest.
 *
 * Archives made before commodities closed on their own held whole modules
 * (CASS, HMC Harvest, Load Audit). They restore by commodity too.
 */
'use strict'

const { COMMODITIES: ALL_COMMODITIES } = require('../cass/commodities.cjs')
const { localDay } = require('../harvest-day/figuring.cjs')

const COMMODITIES = ALL_COMMODITIES.map(({ id, label }) => ({ id, label }))
const IDS = COMMODITIES.map((item) => item.id)

/** Lists every commodity shares: the archive has a copy, closing leaves them alone, restoring adds what is missing. */
const SHARED_LISTS = {
  hmc: ['growers', 'truckingCompanies', 'truckUnits', 'drivers', 'resellCustomers'],
  cass: ['choppers', 'packers', 'pileScales', 'fields', 'sales'],
}
const HMC_SEASON = ['contracts', 'loads', 'gacReadings', 'progressEmailLastSentByGrower', 'lastPortalPublishedAt', 'lastSelfCheckReport']
const SELF_CHECK_BACKUP = 'hmc-selfcheck-backup-v1'

/** Grower Portal secrets: never written into an archive. */
const SECRET_KEYS = ['portalPinVault', 'portalKeyVault']

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const list = (value) => (Array.isArray(value) ? value : [])

function validCommodities(value) {
  const picked = IDS.filter((id) => list(value).includes(id))
  if (!picked.length) throw new Error('Choose at least one commodity.')
  return picked
}

function commodityLabel(id) {
  return COMMODITIES.find((item) => item.id === id)?.label || id
}

function pick(source, keys) {
  return Object.fromEntries(keys.filter((key) => source && source[key] !== undefined).map((key) => [key, clone(source[key])]))
}

/** Copy of archive data with every Grower Portal secret removed. */
function stripSecrets(data) {
  const out = clone(data) || {}
  for (const part of ['hmc', 'audit']) {
    if (out[part] && typeof out[part] === 'object') {
      for (const key of SECRET_KEYS) delete out[part][key]
    }
  }
  return out
}

const contractsOf = (id, cass) => list(cass?.contracts).filter((contract) => contract?.commodity === id)
const isLabRowOf = (id) => (row) => (row?.result?.commodity || row?.commodity) === id

function countsFor(id, hmc, cass) {
  const harvest = cass?.harvests?.[id]
  return {
    loads: list(id === 'hmc' ? hmc?.loads : harvest?.loads).length,
    waiting: list(harvest?.held).length,
    contracts: (id === 'hmc' ? list(hmc?.contracts) : contractsOf(id, cass)).length,
  }
}

function liveCounts(hmc, cass) {
  return Object.fromEntries(IDS.map((id) => [id, countsFor(id, hmc, cass)]))
}

function describeCounts(counts) {
  const c = counts || {}
  const part = (n, word) => `${n || 0} ${word}${n === 1 ? '' : 's'}`
  return `${part(c.loads, 'load')}, ${part(c.contracts, 'contract')}${c.waiting ? `, ${part(c.waiting, 'waiting ticket')}` : ''}`
}

/**
 * Snapshot the chosen commodities, the setup they share, and each one's payments.
 * `seasons` is the closeSeason() result for each commodity.
 */
function buildArchive({ commodities, hmc, cass, seasons, readExtra, label, kind, appVersion }) {
  const ids = validCommodities(commodities)
  const harvests = {}
  const contracts = []
  for (const id of ids) {
    if (cass?.harvests?.[id]) harvests[id] = clone(cass.harvests[id])
    if (id !== 'hmc') contracts.push(...clone(contractsOf(id, cass)))
  }
  const contractIds = new Set(contracts.map((contract) => contract.id))
  const data = {
    hmc: pick(hmc, [...SHARED_LISTS.hmc, 'dairySettings', ...(ids.includes('hmc') ? HMC_SEASON : [])]),
    cass: {
      ...pick(cass, [...SHARED_LISTS.cass, 'programs', 'pricing', 'parts', 'homeLocation', 'labNames']),
      harvests,
      contracts,
      importHistory: Object.fromEntries(Object.entries(clone(cass?.importHistory) || {}).filter(([id]) => contractIds.has(id))),
      labReview: clone(list(cass?.labReview).filter((row) => ids.some((id) => isLabRowOf(id)(row)))),
      quickbooksOnline: pick(cass?.quickbooksOnline, ['postedInvoices']),
    },
    seasons: Object.fromEntries(ids.map((id) => [id, clone(seasons[id].season)])),
  }
  const backup = ids.includes('hmc') && readExtra ? readExtra(SELF_CHECK_BACKUP) : null
  if (backup) data.extras = { [SELF_CHECK_BACKUP]: backup }

  return {
    manifest: {
      label: String(label || '').trim() || `Season archive ${localDay()}`,
      kind: kind || 'season',
      commodities: ids,
      // What the screens that read past seasons look for.
      modules: [...(ids.some((id) => id !== 'hmc') ? ['cass'] : []), ...(ids.includes('hmc') ? ['hmc', 'audit'] : [])],
      appVersion: appVersion || '',
      counts: Object.fromEntries(ids.map((id) => [id, { ...countsFor(id, hmc, cass), unpaid: seasons[id].summary.count, unpaidTotal: seasons[id].summary.total }])),
      createdAt: new Date().toISOString(),
    },
    data: stripSecrets(data),
  }
}

/**
 * What closing the chosen commodities changes, without changing anything:
 * { hmcPatch, cassPatch, removeKeys, scrubDisk }.
 */
function planClose({ commodities, hmc, cass, blankCass, seasons, closed }) {
  const ids = validCommodities(commodities)
  const plan = { hmcPatch: {}, hmcActions: [], cassPatch: {}, removeKeys: [], scrubDisk: false }
  const harvests = { ...clone(cass.harvests) }
  const seasonIds = { ...cass.seasonIds }
  let quickbooksOnline = clone(cass.quickbooksOnline)
  const closing = new Set()

  for (const id of ids) {
    harvests[id] = clone(blankCass.harvests[id])
    delete seasonIds[id]
    if (id !== 'hmc') for (const contract of contractsOf(id, cass)) closing.add(contract.id)
    if (quickbooksOnline) {
      const ledger = closed.splitLedger(quickbooksOnline, id)
      quickbooksOnline = { ...quickbooksOnline, posted: ledger.otherPosted, postedLoads: ledger.otherPostedLoads }
      Object.assign(quickbooksOnline.posted, clone(seasons[id].pendingBills.posted))
      Object.assign(quickbooksOnline.postedLoads, clone(seasons[id].pendingBills.postedLoads))
    }
  }

  plan.cassPatch = {
    harvests,
    contracts: clone(list(cass.contracts).filter((contract) => !closing.has(contract?.id))),
    importHistory: Object.fromEntries(Object.entries(clone(cass.importHistory) || {}).filter(([id]) => !closing.has(id))),
    labReview: clone(list(cass.labReview).filter((row) => !ids.some((id) => isLabRowOf(id)(row)))),
    profileFocus: null,
    seasonIds,
    closedSeasons: [
      ...clone(list(cass.closedSeasons)).filter((item) => !ids.some((id) => seasons[id].season.id === item.id)),
      ...ids.map((id) => clone(seasons[id].season)).filter((season) => season.payments.length || Object.keys(season.posted).length || Object.keys(season.postedLoads).length || closed.hasHandPaid(season)),
    ],
    ...(quickbooksOnline ? { quickbooksOnline } : {}),
  }

  if (ids.includes('hmc')) {
    const used = new Set(list(hmc.loads).map((load) => load?.gacReadingId).filter(Boolean))
    Object.assign(plan.hmcPatch, {
      contracts: [],
      loads: [],
      selectedContractId: null,
      gacReadings: clone(list(hmc.gacReadings).filter((reading) => !used.has(reading?.id))),
      progressEmailLastSentByGrower: {},
      lastPortalPublishedAt: '',
      lastSelfCheckReport: null,
    })
    plan.removeKeys.push(SELF_CHECK_BACKUP)
    plan.scrubDisk = true
  }
  return plan
}

/** The live data as it will be once a plan is applied. */
function afterPlan(plan, { hmc, cass }) {
  return { hmc: { ...hmc, ...clone(plan.hmcPatch) }, cass: { ...cass, ...clone(plan.cassPatch) } }
}

/** One plan that does `first`, then `second`. */
function joinPlans(first, second) {
  return {
    hmcPatch: { ...first.hmcPatch, ...second.hmcPatch },
    hmcActions: [...first.hmcActions, ...second.hmcActions],
    cassPatch: { ...first.cassPatch, ...second.cassPatch },
    removeKeys: first.removeKeys,
    setExtras: second.setExtras,
    scrubDisk: first.scrubDisk || second.scrubDisk,
  }
}

/** The commodities an archive can restore, with their counts. Reads archives of every version. */
function archiveCommodities(archive) {
  const data = archive?.data || {}
  const hmc = data.hmc?.loads ? data.hmc : data.audit
  return COMMODITIES.map(({ id, label }) => ({ id, label, counts: countsFor(id, hmc, data.cass) })).filter(
    ({ id, counts }) => archive?.manifest?.commodities?.includes(id) || counts.loads || counts.waiting || counts.contracts,
  )
}

/** The rates this archive was paid at are not the ones in use now. */
function pricingDiffers(archive, commodities, { hmc, cass }) {
  const same = (a, b) => a === undefined || JSON.stringify(a) === JSON.stringify(b)
  const data = archive?.data || {}
  return commodities.some((id) =>
    id === 'hmc'
      ? !same(data.hmc?.dairySettings, hmc?.dairySettings)
      : !same(data.cass?.pricing?.[id], cass?.pricing?.[id]) || !same(data.cass?.programs?.[id], cass?.programs?.[id]),
  )
}

function addMissing(live, archived) {
  const have = new Set(list(live).map((item) => item?.id))
  return [...clone(list(live)), ...clone(list(archived)).filter((item) => item && !have.has(item.id))]
}

/**
 * What restoring the chosen commodities does. The live season of each one must
 * be closed first (planClose), which saves it and carries over its unpaid money.
 * Shared lists only gain what is missing, and payments made since the archive
 * was saved are kept.
 */
function planRestore({ archive, commodities, pricing, hmc, cass, blankCass, closed }) {
  const data = archive?.data || {}
  const available = archiveCommodities(archive).map((item) => item.id)
  const ids = validCommodities(commodities).filter((id) => available.includes(id))
  const plan = { hmcPatch: {}, hmcActions: [], cassPatch: {}, setExtras: {}, scrubDisk: false }
  const from = data.cass || {}

  for (const key of SHARED_LISTS.hmc) if (list(data.hmc?.[key]).length) plan.hmcPatch[key] = addMissing(hmc[key], data.hmc[key])
  for (const key of SHARED_LISTS.cass) if (list(from[key]).length) plan.cassPatch[key] = addMissing(cass[key], from[key])
  if (list(from.profileDismissals).length) plan.cassPatch.profileDismissals = [...new Set([...list(cass.profileDismissals), ...from.profileDismissals])]
  if (from.labNames) plan.cassPatch.labNames = { ...clone(from.labNames), ...clone(cass.labNames) }

  const harvests = { ...clone(cass.harvests) }
  const seasonIds = { ...cass.seasonIds }
  let closedSeasons = clone(list(cass.closedSeasons))
  let quickbooksOnline = clone(cass.quickbooksOnline || blankCass.quickbooksOnline)
  const invoices = clone(from.quickbooksOnline?.postedInvoices)
  if (quickbooksOnline && invoices) quickbooksOnline.postedInvoices = { ...invoices, ...quickbooksOnline.postedInvoices }
  const contracts = []

  for (const id of ids) {
    if (!closesLiveSeason(archive, id)) continue
    const saved = data.seasons?.[id]
    // An older archive has no season id. Its own id gives the same one every time it is restored.
    const seasonId = saved?.id || `season-${String(archive.manifest?.id || 'sa-older').replace(/^sa-/, '')}-${id}`
    harvests[id] = { ...clone(blankCass.harvests[id]), ...clone(from.harvests?.[id]) }
    seasonIds[id] = seasonId
    if (id !== 'hmc') contracts.push(...clone(contractsOf(id, from)))
    if (quickbooksOnline) {
      const archived = saved || closed.olderLedger({ archived: from.quickbooksOnline, hmcLedger: data.hmcLedger, live: cass, commodity: id, hmc: data.hmc })
      const closedSeason = closedSeasons.find((item) => item.id === seasonId)
      quickbooksOnline = closed.reopenLedger(quickbooksOnline, { commodity: id, seasonId, archived, closedSeason })
    }
    closedSeasons = closedSeasons.filter((item) => item.id !== seasonId)
  }
  if (quickbooksOnline && !data.seasons && !ids.includes('hmc')) quickbooksOnline = closed.returnClearedRecords(quickbooksOnline, from.quickbooksOnline, hmc)

  const contractIds = new Set(contracts.map((contract) => contract.id))
  Object.assign(plan.cassPatch, {
    harvests,
    seasonIds,
    closedSeasons,
    contracts: [...clone(list(cass.contracts)).filter((contract) => !contractIds.has(contract?.id)), ...contracts],
    importHistory: { ...clone(cass.importHistory), ...Object.fromEntries(Object.entries(clone(from.importHistory) || {}).filter(([id]) => contractIds.has(id))) },
    labReview: [...clone(list(cass.labReview)), ...clone(list(from.labReview)).filter((row) => ids.some((id) => isLabRowOf(id)(row)))],
    ...(quickbooksOnline ? { quickbooksOnline } : {}),
  })

  if (ids.includes('hmc')) {
    const source = data.hmc?.loads ? data.hmc : data.audit || {}
    // A Load Audit archive from an older version has the loads only: the contracts stay as they are.
    if (source.contracts) Object.assign(plan.hmcPatch, pick(source, HMC_SEASON), { gacReadings: addMissing(hmc.gacReadings, source.gacReadings) })
    else plan.hmcPatch.loads = addMissing(hmc.loads, source.loads)
    plan.scrubDisk = Boolean(source.contracts)
    const backup = data.extras?.[SELF_CHECK_BACKUP]
    if (backup) plan.setExtras[SELF_CHECK_BACKUP] = backup
  }

  if (pricing) {
    if (ids.includes('hmc') && data.hmc?.dairySettings) plan.hmcActions.push({ name: 'setDairySettings', arg: clone(data.hmc.dairySettings) })
    for (const key of ['pricing', 'programs']) {
      const saved = Object.fromEntries(ids.filter((id) => from[key]?.[id]).map((id) => [id, clone(from[key][id])]))
      if (Object.keys(saved).length) plan.cassPatch[key] = { ...clone(cass[key]), ...saved }
    }
  }
  return plan
}

/** An older Load Audit archive brings back loads next to the live contracts, so the live season stays open for it. */
function closesLiveSeason(archive, commodity) {
  return commodity !== 'hmc' || !archive?.data?.audit || Boolean(archive.data.hmc?.loads)
}

module.exports = {
  COMMODITIES,
  SECRET_KEYS,
  stripSecrets,
  validCommodities,
  commodityLabel,
  liveCounts,
  describeCounts,
  buildArchive,
  planClose,
  afterPlan,
  joinPlans,
  archiveCommodities,
  pricingDiffers,
  closesLiveSeason,
  planRestore,
}
