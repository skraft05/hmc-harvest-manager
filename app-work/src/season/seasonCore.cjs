/**
 * Season archive / reset rules. Pure functions only (no DOM, no Electron, no
 * storage), so the same code runs in the app and in the node tests.
 *
 * What counts as season data and what counts as app setup:
 *
 *   CASS          season: harvests (loads, samples, holds, assignments), CASS
 *                         contracts, resell sales, fields / scouting points
 *                 setup:  CPHT  = chopper + packer companies, scales and pits
 *                         PGCIL = programs, pricing rules, equipment parts
 *   HMC Harvest   season: growers, contracts, loads, GAC readings,
 *                         progress-email sent log (+ the grower files kept in
 *                         app data: portal feed, progress-email packages)
 *                 Grower Portal passwords are never archived: clearing the
 *                 season wipes them (SECRET_KEYS) and a restored grower needs
 *                 a new portal password.
 *                 setup:  CPHT  = trucking companies, trucks, drivers
 *                         PGCIL = dairy settings (PGCIL math, fees, moisture bands)
 *   Load Audit    season: loads and the last self-check report. Load Audit is a
 *                         view of the HMC Harvest loads, so clearing HMC Harvest
 *                         clears these too; clearing only Load Audit keeps the
 *                         growers and contracts.
 *
 * Never touched: company profile, admin and sales passwords, update feed and
 * GitHub token, guided tour, label printer / portal / email settings, self-check
 * settings, help requests, Resell customers / deliveries, and the older
 * "Season Archive" workbook archives already stored inside HMC Harvest.
 */
'use strict'

const MODULES = [
  { id: 'cass', label: 'CASS' },
  { id: 'hmc', label: 'HMC Harvest' },
  { id: 'audit', label: 'Load Audit' },
]

const KEYS = {
  hmc: {
    season: [
      'growers',
      'contracts',
      'loads',
      'selectedGrowerId',
      'selectedContractId',
      'gacReadings',
      'progressEmailLastSentByGrower',
      'lastPortalPublishedAt',
      'lastSelfCheckReport',
      'resellCustomers',
    ],
    cpht: ['truckingCompanies', 'truckUnits', 'drivers'],
    pgcil: ['dairySettings'],
  },
  audit: {
    season: ['loads', 'lastSelfCheckReport'],
    cpht: [],
    pgcil: [],
  },
  cass: {
    season: [
      'harvests',
      'contracts',
      'sales',
      'fields',
      'profileDismissals',
      'importHistory',
      'labReview',
      'labNames',
      'quickbooksOnline.posted',
      'quickbooksOnline.postedLoads',
      'quickbooksOnline.postedInvoices',
    ],
    cpht: ['choppers', 'packers', 'pileScales'],
    pgcil: ['programs', 'pricing', 'parts'],
  },
}

/** Grower Portal secrets: wiped with the season, never written into an archive. */
const SECRET_KEYS = ['portalPinVault', 'portalKeyVault']

/** localStorage keys outside the two main stores that hold season copies. */
const EXTRA_KEYS = {
  hmc: ['hmc-selfcheck-backup-v1'],
  audit: ['hmc-selfcheck-backup-v1'],
  cass: ['hmc-harvest-day-v2'],
}

const HMC_SEASON_BLANK = {
  growers: [],
  contracts: [],
  loads: [],
  selectedGrowerId: null,
  selectedContractId: null,
  gacReadings: [],
  progressEmailLastSentByGrower: {},
  portalPinVault: {},
  portalKeyVault: {},
  lastPortalPublishedAt: '',
  lastSelfCheckReport: null,
}

/**
 * QuickBooks payment records. They are all kept in the CASS store, but the ones
 * for High Moisture Corn go with the HMC loads they paid for.
 */
const LEDGERS = ['posted', 'postedLoads']

function isHmcPayment(key, record) {
  return (record && record.commodity === 'hmc') || /(^|:)hmc:(grower|landowner|hauler|chopper):/.test(key)
}

function splitLedger(ledger) {
  const out = { hmc: {}, cass: {} }
  for (const [key, record] of Object.entries(ledger || {})) out[isHmcPayment(key, record) ? 'hmc' : 'cass'][key] = clone(record)
  return out
}

/** The HMC payment records of a CASS state, or null when there are none. */
function hmcLedger(cass) {
  const qbo = (cass && cass.quickbooksOnline) || {}
  const out = Object.fromEntries(LEDGERS.map((name) => [name, splitLedger(qbo[name]).hmc]))
  return LEDGERS.some((name) => Object.keys(out[name]).length) ? out : null
}

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

function validModules(list) {
  const ids = new Set(MODULES.map((m) => m.id))
  const picked = [...new Set((Array.isArray(list) ? list : []).filter((id) => ids.has(id)))]
  if (!picked.length) throw new Error('Choose at least one module.')
  return picked
}

/** HMC Harvest includes Load Audit's data, so the audit part is implied. */
function expandModules(list) {
  const picked = new Set(validModules(list))
  if (picked.has('hmc')) picked.add('audit')
  return MODULES.map((m) => m.id).filter((id) => picked.has(id))
}

function pick(source, keys) {
  const out = {}
  for (const key of keys) {
    if (!source || typeof source !== 'object') continue
    if (!key.includes('.')) {
      if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = clone(source[key])
      continue
    }
    const parts = key.split('.')
    let cur = source
    let found = true
    for (const part of parts) {
      if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, part)) {
        cur = cur[part]
      } else {
        found = false
        break
      }
    }
    if (!found) continue
    let dest = out
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]
      if (!dest[part] || typeof dest[part] !== 'object') dest[part] = {}
      dest = dest[part]
    }
    dest[parts[parts.length - 1]] = clone(cur)
  }
  return out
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

function cassLoadCount(cass) {
  return Object.values((cass && cass.harvests) || {}).reduce((n, h) => n + ((h && h.loads) || []).length + ((h && h.held) || []).length, 0)
}

function liveCounts(hmc, cass) {
  const h = hmc || {}
  const c = cass || {}
  const len = (v) => (Array.isArray(v) ? v.length : 0)
  return {
    cass: {
      loads: cassLoadCount(c),
      contracts: len(c.contracts),
      sales: len(c.sales),
      fields: len(c.fields),
      cpht: len(c.choppers) + len(c.packers) + len(c.pileScales),
    },
    hmc: {
      growers: len(h.growers),
      contracts: len(h.contracts),
      loads: len(h.loads),
      gacReadings: len(h.gacReadings),
      cpht: len(h.truckingCompanies) + len(h.truckUnits) + len(h.drivers),
    },
    audit: { loads: len(h.loads) },
  }
}

/**
 * Snapshot every part of the chosen modules (season data AND setup), so a
 * restore can bring back whatever was cleared.
 * `readExtra(key)` returns the raw localStorage string for an extra key.
 */
function buildArchive({ modules, hmc, cass, readExtra, label, kind, appVersion, cleared, note }) {
  const scope = expandModules(modules)
  const data = {}
  if (scope.includes('hmc')) {
    data.hmc = pick(hmc, [...KEYS.hmc.season, ...KEYS.hmc.cpht, ...KEYS.hmc.pgcil])
  } else if (scope.includes('audit')) {
    data.audit = pick(hmc, KEYS.audit.season)
  }
  if (scope.includes('cass')) {
    data.cass = pick(cass, [...KEYS.cass.season, ...KEYS.cass.cpht, ...KEYS.cass.pgcil])
  }
  if (scope.includes('audit')) {
    const ledger = hmcLedger(cass)
    if (ledger) data.hmcLedger = ledger
  }
  const extras = {}
  for (const id of scope) {
    for (const key of EXTRA_KEYS[id]) {
      const raw = readExtra ? readExtra(key) : null
      if (typeof raw === 'string' && raw) extras[key] = raw
    }
  }
  if (Object.keys(extras).length) data.extras = extras
  if (data.hmc) for (const key of SECRET_KEYS) delete data.hmc[key]

  const counts = liveCounts(hmc, cass)
  const manifest = {
    label: String(label || '').trim() || `Season archive ${new Date().toISOString().slice(0, 10)}`,
    kind: kind || 'season',
    note: String(note || ''),
    modules: scope,
    requestedModules: validModules(modules),
    appVersion: appVersion || '',
    cleared: { cpht: !!(cleared && cleared.cpht), pgcil: !!(cleared && cleared.pgcil) },
    counts: Object.fromEntries(scope.map((id) => [id, counts[id]])),
    createdAt: new Date().toISOString(),
  }
  return { manifest, data }
}

/** Which modules / parts an archive can restore. */
function archiveParts(archive) {
  const data = (archive && archive.data) || {}
  return {
    cass: !!data.cass,
    hmc: !!data.hmc,
    audit: !!(data.audit || (data.hmc && Array.isArray(data.hmc.loads))),
    cpht: {
      cass: !!(data.cass && data.cass.choppers),
      hmc: !!(data.hmc && data.hmc.truckingCompanies),
    },
    pgcil: {
      cass: !!(data.cass && data.cass.programs),
      hmc: !!(data.hmc && data.hmc.dairySettings),
    },
  }
}

/**
 * Work out what clearing the chosen modules does.
 * Returns { hmcPatch, hmcActions, cassPatch, removeKeys, scrubDisk } without
 * changing anything. `blankCass` is the CASS store's blank state.
 */
function planClear({ modules, options, hmc, cass, blankCass }) {
  const scope = expandModules(modules)
  const opts = { cpht: !!(options && options.cpht), pgcil: !!(options && options.pgcil) }
  const plan = { hmcPatch: {}, hmcActions: [], cassPatch: null, removeKeys: [], scrubDisk: false }

  if (scope.includes('hmc')) {
    Object.assign(plan.hmcPatch, clone(HMC_SEASON_BLANK))
    plan.scrubDisk = true
    if (opts.cpht) Object.assign(plan.hmcPatch, { truckingCompanies: [], truckUnits: [], drivers: [] })
    if (opts.pgcil) plan.hmcActions.push({ name: 'resetDairySettings' })
  } else if (scope.includes('audit')) {
    Object.assign(plan.hmcPatch, { loads: [], lastSelfCheckReport: null })
  }

  if (scope.includes('cass')) {
    if (!blankCass) throw new Error('CASS blank state is missing.')
    const blank = clone(blankCass)
    const patch = {
      harvests: blank.harvests,
      contracts: [],
      sales: [],
      fields: [],
      profileDismissals: [],
      profileFocus: null,
      importHistory: {},
      labReview: [],
      labNames: {},
    }
    const liveQbo = cass && cass.quickbooksOnline && typeof cass.quickbooksOnline === 'object'
      ? cass.quickbooksOnline
      : blank.quickbooksOnline && typeof blank.quickbooksOnline === 'object'
        ? blank.quickbooksOnline
        : null
    if (liveQbo) {
      patch.quickbooksOnline = {
        ...clone(liveQbo),
        ...Object.fromEntries(LEDGERS.map((name) => [name, splitLedger(liveQbo[name]).hmc])),
        postedInvoices: {},
      }
    }
    if (opts.cpht) Object.assign(patch, { choppers: [], packers: [], pileScales: [] })
    if (opts.pgcil) Object.assign(patch, { programs: {}, pricing: blank.pricing, parts: blank.parts })
    else if (opts.cpht) {
      const pricing = clone((cass && cass.pricing) || blank.pricing)
      for (const id of Object.keys(pricing)) {
        pricing[id].defaultChopperId = ''
        pricing[id].defaultTruckingCompanyId = ''
        pricing[id].privatePacker = false
      }
      patch.pricing = pricing
    }
    plan.cassPatch = patch
  }

  if (scope.includes('audit') && hmcLedger(cass)) {
    const qbo = (plan.cassPatch && plan.cassPatch.quickbooksOnline) || clone(cass.quickbooksOnline)
    for (const name of LEDGERS) qbo[name] = splitLedger(qbo[name]).cass
    plan.cassPatch = { ...plan.cassPatch, quickbooksOnline: qbo }
  }

  const extras = new Set()
  for (const id of scope) for (const key of EXTRA_KEYS[id]) extras.add(key)
  plan.removeKeys = [...extras]
  return plan
}

/**
 * Work out what restoring an archive does. `selection`:
 *   { modules: ['cass','hmc','audit'], season: true, cpht: bool, pgcil: bool }
 * Restoring replaces the chosen parts of the live data with the archived ones.
 */
function planRestore({ archive, selection, blankCass, cass }) {
  const data = (archive && archive.data) || {}
  const parts = archiveParts(archive)
  const scope = validModules(selection && selection.modules)
  const wantSeason = !selection || selection.season !== false
  const wantCpht = !!(selection && selection.cpht)
  const wantPgcil = !!(selection && selection.pgcil)
  const plan = { hmcPatch: {}, hmcActions: [], cassPatch: null, setExtras: {}, scrubDisk: false }

  const hmcSource = data.hmc || data.audit || null
  if (scope.includes('hmc') && parts.hmc && wantSeason) {
    Object.assign(plan.hmcPatch, pick(data.hmc, KEYS.hmc.season))
    plan.scrubDisk = true
  } else if (scope.includes('audit') && parts.audit && wantSeason) {
    Object.assign(plan.hmcPatch, pick(hmcSource, KEYS.audit.season))
  }
  if (scope.includes('hmc') && parts.hmc) {
    if (wantCpht && parts.cpht.hmc) Object.assign(plan.hmcPatch, pick(data.hmc, KEYS.hmc.cpht))
    if (wantPgcil && parts.pgcil.hmc) plan.hmcActions.push({ name: 'setDairySettings', arg: clone(data.hmc.dairySettings) })
  }

  if (scope.includes('cass') && parts.cass) {
    if (!blankCass) throw new Error('CASS blank state is missing.')
    const patch = {}
    if (wantSeason) {
      const harvests = clone(blankCass.harvests)
      for (const id of Object.keys(harvests)) {
        harvests[id] = { ...harvests[id], ...clone((data.cass.harvests || {})[id] || {}) }
      }
      Object.assign(patch, pick(data.cass, ['contracts', 'sales', 'fields', 'profileDismissals', 'importHistory', 'labReview', 'labNames']), { harvests })
      const archivedQbo = pick(data.cass, ['quickbooksOnline.posted', 'quickbooksOnline.postedLoads', 'quickbooksOnline.postedInvoices']).quickbooksOnline
      if (archivedQbo && Object.keys(archivedQbo).length) {
        const baseQbo = (cass && cass.quickbooksOnline && typeof cass.quickbooksOnline === 'object')
          ? cass.quickbooksOnline
          : (blankCass.quickbooksOnline && typeof blankCass.quickbooksOnline === 'object')
            ? blankCass.quickbooksOnline
            : {}
        // The HMC loads stay as they are, so what was paid on them stays too.
        for (const name of LEDGERS) if (archivedQbo[name]) archivedQbo[name] = { ...archivedQbo[name], ...splitLedger(baseQbo[name]).hmc }
        patch.quickbooksOnline = {
          ...clone(baseQbo),
          ...archivedQbo,
        }
      }
    }
    if (wantCpht && parts.cpht.cass) Object.assign(patch, pick(data.cass, KEYS.cass.cpht))
    if (wantPgcil && parts.pgcil.cass) Object.assign(patch, pick(data.cass, KEYS.cass.pgcil))
    plan.cassPatch = Object.keys(patch).length ? patch : null
  }

  const restoresHmcLoads = wantSeason && ((scope.includes('hmc') && parts.hmc) || (scope.includes('audit') && parts.audit))
  if (restoresHmcLoads && data.hmcLedger && (cass || blankCass)) {
    const qbo = (plan.cassPatch && plan.cassPatch.quickbooksOnline) || clone((cass || blankCass).quickbooksOnline) || {}
    for (const name of LEDGERS) qbo[name] = { ...splitLedger(qbo[name]).cass, ...clone(data.hmcLedger[name]) }
    plan.cassPatch = { ...plan.cassPatch, quickbooksOnline: qbo }
  }

  if (wantSeason && data.extras) {
    for (const [key, raw] of Object.entries(data.extras)) {
      const owner = Object.keys(EXTRA_KEYS).find((id) => EXTRA_KEYS[id].includes(key) && scope.includes(id))
      if (owner) plan.setExtras[key] = raw
    }
  }
  return plan
}

function describeCounts(moduleId, counts) {
  const c = counts || {}
  if (moduleId === 'cass') return `${c.loads || 0} loads, ${c.contracts || 0} contracts, ${c.fields || 0} fields, ${c.sales || 0} sales`
  if (moduleId === 'hmc') return `${c.growers || 0} growers, ${c.contracts || 0} contracts, ${c.loads || 0} loads`
  return `${c.loads || 0} loads`
}

module.exports = {
  MODULES,
  KEYS,
  SECRET_KEYS,
  EXTRA_KEYS,
  stripSecrets,
  validModules,
  expandModules,
  liveCounts,
  buildArchive,
  archiveParts,
  planClear,
  planRestore,
  describeCounts,
}
