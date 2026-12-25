/**
 * Decompose and rehydrate `hmc-cass-v1` and `hmc-harvest-manager-v1` into
 * normalized collection-envelope entities for multi-station company sync.
 *
 * Strictly excludes station-local UI navigation, unlocked session flags,
 * local printer names, file paths, and machine license state.
 */
'use strict'

const crypto = require('crypto')

const CASS_STORE_KEY = 'hmc-cass-v1'
const HMC_STORE_KEY = 'hmc-harvest-manager-v1'

const CASS_COLLECTIONS = new Set([
  'cass_contracts',
  'cass_loads',
  'cass_held_loads',
  'cass_lab_samples',
  'cass_inhouse_readings',
  'fields',
  'pile_scales',
  'choppers',
  'packers',
  'track_samples',
  'track_shipments',
  'cass_sales',
  'company_settings',
])

const HMC_COLLECTIONS = new Set([
  'growers',
  'hmc_contracts',
  'hmc_loads',
  'gac_readings',
  'trucking_companies',
  'truck_units',
  'drivers',
  'resell_customers',
  'resell_deliveries',
  'season_archives',
  'company_settings',
])

const HMC_LOCAL_UI_EXACT = new Set([
  'screen',
  'selectedGrowerId',
  'selectedContractId',
  'portalPinVault',
])

const CASS_LOCAL_UI_EXACT = new Set([
  'commodity',
  'views',
  'profileFocus',
])

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isHmcLocalKey(key) {
  if (HMC_LOCAL_UI_EXACT.has(key)) return true
  if (key.endsWith('Unlocked')) return true
  if (key.startsWith('guidedTour')) return true
  return false
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  const parts = []
  for (const k of keys) {
    if (value[k] === undefined) continue
    parts.push(`${JSON.stringify(k)}:${stableStringify(value[k])}`)
  }
  return `{${parts.join(',')}}`
}

function entityMapKey(collection, entityId) {
  return `${collection}\0${entityId}`
}

function safeId(raw, fallbackPrefix, fallbackIndex) {
  const s = typeof raw === 'string' ? raw.trim() : (typeof raw === 'number' ? String(raw) : '')
  if (s && /^[A-Za-z0-9._:@-]{1,140}$/.test(s)) return s
  if (s) {
    const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)
    return `${fallbackPrefix}-${hash}`
  }
  return `${fallbackPrefix}-idx-${fallbackIndex}`
}

function addArrayCollection(map, collection, list, prefix, idExtractor) {
  if (!Array.isArray(list)) return
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    if (!isPlainObject(item)) continue
    const rawId = idExtractor ? idExtractor(item, i) : item.id
    const entityId = safeId(rawId, prefix, i)
    map.set(entityMapKey(collection, entityId), {
      collection,
      entityId,
      payload: item,
    })
  }
}

function setSettingsDoc(map, entityId, payload) {
  if (payload === undefined) return
  map.set(entityMapKey('company_settings', entityId), {
    collection: 'company_settings',
    entityId,
    payload: isPlainObject(payload) ? payload : { value: payload },
  })
}

/**
 * Decomposes `hmc-cass-v1` into a Map<`${collection}\0${entityId}`, { collection, entityId, payload }>.
 */
function decomposeCassState(cassState) {
  const map = new Map()
  if (!isPlainObject(cassState)) return map

  addArrayCollection(map, 'cass_contracts', cassState.contracts, 'cc')
  addArrayCollection(map, 'fields', cassState.fields, 'fld')
  addArrayCollection(map, 'pile_scales', cassState.pileScales, 'ps')
  addArrayCollection(map, 'choppers', cassState.choppers, 'chp')
  addArrayCollection(map, 'packers', cassState.packers, 'pkr')
  addArrayCollection(map, 'cass_sales', cassState.sales, 'sale')

  if (isPlainObject(cassState.track)) {
    addArrayCollection(map, 'track_samples', cassState.track.samples, 'ts', (s) => s.id || s.code)
    addArrayCollection(map, 'track_shipments', cassState.track.shipments, 'tsh', (s) => s.id || s.code)
  }
  setSettingsDoc(map, 'cass:track_meta', {
    seq: isPlainObject(cassState.track) ? (cassState.track.seq ?? 0) : 0,
    labSeq: isPlainObject(cassState.track) ? (cassState.track.labSeq ?? 0) : 0,
    manifestContact: isPlainObject(cassState.track) ? (cassState.track.manifestContact ?? null) : null,
  })

  if (isPlainObject(cassState.harvests)) {
    for (const [commodity, hv] of Object.entries(cassState.harvests)) {
      if (!isPlainObject(hv)) continue
      const safeCommodity = safeId(commodity, 'crop', 0)
      if (Array.isArray(hv.loads)) {
        for (let i = 0; i < hv.loads.length; i += 1) {
          const item = hv.loads[i]
          if (!isPlainObject(item)) continue
          const id = `${safeCommodity}:${safeId(item.id || item.ticketNumber, 'ld', i)}`
          map.set(entityMapKey('cass_loads', id), {
            collection: 'cass_loads',
            entityId: id,
            payload: { ...item, _commodity: commodity },
          })
        }
      }
      if (Array.isArray(hv.held)) {
        for (let i = 0; i < hv.held.length; i += 1) {
          const item = hv.held[i]
          if (!isPlainObject(item)) continue
          const id = `${safeCommodity}:${safeId(item.id, 'hld', i)}`
          map.set(entityMapKey('cass_held_loads', id), {
            collection: 'cass_held_loads',
            entityId: id,
            payload: { ...item, _commodity: commodity },
          })
        }
      }
      if (Array.isArray(hv.samples)) {
        for (let i = 0; i < hv.samples.length; i += 1) {
          const item = hv.samples[i]
          if (!isPlainObject(item)) continue
          const id = `${safeCommodity}:${safeId(item.id || item.sampleId, 'smp', i)}`
          map.set(entityMapKey('cass_lab_samples', id), {
            collection: 'cass_lab_samples',
            entityId: id,
            payload: { ...item, _commodity: commodity },
          })
        }
      }
      if (Array.isArray(hv.readings)) {
        for (let i = 0; i < hv.readings.length; i += 1) {
          const item = hv.readings[i]
          if (!isPlainObject(item)) continue
          const id = `${safeCommodity}:${safeId(item.id, 'rdg', i)}`
          map.set(entityMapKey('cass_inhouse_readings', id), {
            collection: 'cass_inhouse_readings',
            entityId: id,
            payload: { ...item, _commodity: commodity },
          })
        }
      }
      // Harvest metadata (excluding local `paths`)
      setSettingsDoc(map, `cass:harvest_meta:${safeCommodity}`, {
        _commodity: commodity,
        holds: isPlainObject(hv.holds) ? hv.holds : {},
        excluded: isPlainObject(hv.excluded) ? hv.excluded : {},
        assign: isPlainObject(hv.assign) ? hv.assign : {},
        fileNote: typeof hv.fileNote === 'string' ? hv.fileNote : '',
        moistureChoice: isPlainObject(hv.moistureChoice) ? hv.moistureChoice : {},
        readingLog: Array.isArray(hv.readingLog) ? hv.readingLog : [],
      })
    }
  }

  setSettingsDoc(map, 'cass:programs', isPlainObject(cassState.programs) ? cassState.programs : {})
  setSettingsDoc(map, 'cass:pricing', isPlainObject(cassState.pricing) ? cassState.pricing : {})
  setSettingsDoc(map, 'cass:parts', isPlainObject(cassState.parts) ? cassState.parts : {})
  setSettingsDoc(map, 'cass:home_location', isPlainObject(cassState.homeLocation) ? cassState.homeLocation : { name: '', lat: null, lng: null })
  setSettingsDoc(map, 'cass:rfv', isPlainObject(cassState.rfv) ? cassState.rfv : {})
  setSettingsDoc(map, 'cass:cme_market', isPlainObject(cassState.cmeMarket) ? cassState.cmeMarket : {})
  if (isPlainObject(cassState.quickbooksIif)) setSettingsDoc(map, 'cass:quickbooks_iif', cassState.quickbooksIif)
  if (isPlainObject(cassState.quickbooksOnline)) setSettingsDoc(map, 'cass:quickbooks_online', cassState.quickbooksOnline)

  // One document per closed season, so two stations closing different commodities both keep theirs.
  for (const season of Array.isArray(cassState.closedSeasons) ? cassState.closedSeasons : []) {
    if (isPlainObject(season) && season.id) setSettingsDoc(map, `cass:closed_season:${season.id}`, season)
  }
  if (isPlainObject(cassState.seasonIds) && Object.keys(cassState.seasonIds).length) setSettingsDoc(map, 'cass:season_ids', cassState.seasonIds)

  setSettingsDoc(map, 'cass:lab_review', {
    items: Array.isArray(cassState.labReview) ? cassState.labReview : [],
    names: isPlainObject(cassState.labNames) ? cassState.labNames : {},
  })

  setSettingsDoc(map, 'cass:math', {
    mathOverrides: isPlainObject(cassState.mathOverrides) ? cassState.mathOverrides : {},
    mathLog: Array.isArray(cassState.mathLog) ? cassState.mathLog : [],
    mathReports: Array.isArray(cassState.mathReports) ? cassState.mathReports : [],
    mathReportTo: typeof cassState.mathReportTo === 'string' ? cassState.mathReportTo : '',
    mathChecks: Array.isArray(cassState.mathChecks) ? cassState.mathChecks : [],
  })

  setSettingsDoc(map, 'cass:misc', {
    version: cassState.version ?? 1,
    importHistory: isPlainObject(cassState.importHistory) ? cassState.importHistory : {},
    profileDismissals: Array.isArray(cassState.profileDismissals) ? cassState.profileDismissals : [],
    nextQuoteNumber: cassState.nextQuoteNumber ?? 1001,
    nextSaleNumber: cassState.nextSaleNumber ?? 1001,
    seededDemo: Boolean(cassState.seededDemo),
    exampleTrucksApplied: Boolean(cassState.exampleTrucksApplied),
  })

  return map
}

/**
 * Unwraps Zustand persist envelope `{ state, version }` if present.
 */
function unwrapHmcStore(raw) {
  if (!isPlainObject(raw)) return { state: null, version: 20, wrapped: false }
  if (isPlainObject(raw.state)) {
    return { state: raw.state, version: raw.version ?? 20, wrapped: true }
  }
  return { state: raw, version: 20, wrapped: false }
}

/**
 * Decomposes `hmc-harvest-manager-v1` into entity map.
 */
function decomposeHmcState(rawHmc) {
  const map = new Map()
  const { state } = unwrapHmcStore(rawHmc)
  if (!isPlainObject(state)) return map

  addArrayCollection(map, 'growers', state.growers, 'grw')
  addArrayCollection(map, 'hmc_contracts', state.contracts, 'hc')
  addArrayCollection(map, 'hmc_loads', state.loads, 'hl')
  addArrayCollection(map, 'gac_readings', state.gacReadings, 'gac')
  addArrayCollection(map, 'trucking_companies', state.truckingCompanies, 'tco')
  addArrayCollection(map, 'truck_units', state.truckUnits, 'tu')
  addArrayCollection(map, 'drivers', state.drivers, 'drv')
  addArrayCollection(map, 'resell_customers', state.resellCustomers, 'rc')
  addArrayCollection(map, 'resell_deliveries', state.resellDeliveries, 'rd')
  addArrayCollection(map, 'season_archives', state.seasonArchives, 'sa')

  if (isPlainObject(state.dairySettings)) setSettingsDoc(map, 'hmc:dairy_settings', state.dairySettings)
  if (isPlainObject(state.resellSettings)) setSettingsDoc(map, 'hmc:resell_settings', state.resellSettings)
  if (isPlainObject(state.companyProfile)) setSettingsDoc(map, 'hmc:company_profile', state.companyProfile)
  if (isPlainObject(state.carfPurchaser)) setSettingsDoc(map, 'hmc:carf_purchaser', state.carfPurchaser)

  if (isPlainObject(state.sampleLabelSettings)) {
    // Strip station-local `printerName` so each computer keeps its own thermal printer
    const shared = { ...state.sampleLabelSettings }
    delete shared.printerName
    setSettingsDoc(map, 'hmc:label_settings_shared', shared)
  }

  const sharedExtras = {}
  const handled = new Set([
    'growers', 'contracts', 'loads', 'gacReadings', 'truckingCompanies', 'truckUnits',
    'drivers', 'resellCustomers', 'resellDeliveries', 'seasonArchives',
    'dairySettings', 'resellSettings', 'companyProfile', 'carfPurchaser', 'sampleLabelSettings',
  ])
  for (const [key, value] of Object.entries(state)) {
    if (handled.has(key) || isHmcLocalKey(key)) continue
    sharedExtras[key] = value
  }
  if (Object.keys(sharedExtras).length > 0) {
    setSettingsDoc(map, 'hmc:shared_extras', sharedExtras)
  }

  return map
}

function isEntityInStoreScope(storeKey, collection, entityId) {
  if (storeKey === CASS_STORE_KEY) {
    if (collection === 'company_settings') return String(entityId).startsWith('cass:')
    return CASS_COLLECTIONS.has(collection)
  }
  if (storeKey === HMC_STORE_KEY) {
    if (collection === 'company_settings') return String(entityId).startsWith('hmc:')
    return HMC_COLLECTIONS.has(collection)
  }
  return false
}

/**
 * Diffs a previous entity Map against a next entity Map.
 * Returns `{ upserts: [{ collection, entityId, payload }], deletes: [{ collection, entityId }] }`.
 */
function diffEntityMaps(prevMap, nextMap) {
  const upserts = []
  const deletes = []

  for (const [key, nextEnt] of nextMap.entries()) {
    const prevEnt = prevMap.get(key)
    if (!prevEnt || stableStringify(prevEnt.payload) !== stableStringify(nextEnt.payload)) {
      upserts.push(nextEnt)
    }
  }
  for (const [key, prevEnt] of prevMap.entries()) {
    if (!nextMap.has(key)) {
      deletes.push({ collection: prevEnt.collection, entityId: prevEnt.entityId })
    }
  }
  return { upserts, deletes }
}

function stripCommodityMeta(payload) {
  const copy = { ...payload }
  delete copy._commodity
  return copy
}

/**
 * Rehydrates `hmc-cass-v1` from synced entities while preserving local UI state & file paths.
 */
function rehydrateCassState(entities, localCassState = {}) {
  const local = isPlainObject(localCassState) ? localCassState : {}
  const next = {
    version: 1,
    commodity: local.commodity || 'corn_silage',
    views: isPlainObject(local.views)
      ? { ...local.views }
      : { pgcil: 'hmc', pricing: 'hmc', growers: 'hmc', dairy: 'all', resell: 'all', settlements: 'hmc' },
    profileFocus: local.profileFocus ?? null,
    programs: {},
    pricing: {},
    parts: {},
    fields: [],
    pileScales: [],
    homeLocation: { name: '', lat: null, lng: null },
    choppers: [],
    packers: [],
    contracts: [],
    importHistory: {},
    labReview: [],
    labNames: {},
    harvests: {},
    sales: [],
    profileDismissals: [],
    nextQuoteNumber: 1001,
    nextSaleNumber: 1001,
    rfv: {},
    cmeMarket: {},
    mathOverrides: {},
    mathLog: [],
    mathReports: [],
    mathReportTo: '',
    mathChecks: [],
    track: { samples: [], seq: 0, shipments: [], labSeq: 0, manifestContact: null },
    seededDemo: true,
    exampleTrucksApplied: true,
    closedSeasons: [],
    seasonIds: {},
  }

  const ensureHarvest = (commodity) => {
    if (!next.harvests[commodity]) {
      const localHv = isPlainObject(local.harvests) && isPlainObject(local.harvests[commodity])
        ? local.harvests[commodity]
        : null
      next.harvests[commodity] = {
        loads: [],
        samples: [],
        holds: {},
        excluded: {},
        assign: {},
        fileNote: '',
        paths: localHv ? (localHv.paths ?? null) : null,
        readings: [],
        moistureChoice: {},
        readingLog: [],
        held: [],
      }
    }
    return next.harvests[commodity]
  }

  // Carry over existing local harvest keys so empty crops keep their local paths
  if (isPlainObject(local.harvests)) {
    for (const commodity of Object.keys(local.harvests)) {
      ensureHarvest(commodity)
    }
  }

  for (const ent of Array.isArray(entities) ? entities : []) {
    if (!ent || ent.deletedAt) continue
    const p = isPlainObject(ent.payload) ? ent.payload : {}
    switch (ent.collection) {
      case 'cass_contracts':
        next.contracts.push(p)
        break
      case 'fields':
        next.fields.push(p)
        break
      case 'pile_scales':
        next.pileScales.push(p)
        break
      case 'choppers':
        next.choppers.push(p)
        break
      case 'packers':
        next.packers.push(p)
        break
      case 'cass_sales':
        next.sales.push(p)
        break
      case 'track_samples':
        next.track.samples.push(p)
        break
      case 'track_shipments':
        next.track.shipments.push(p)
        break
      case 'cass_loads': {
        const crop = typeof p._commodity === 'string' ? p._commodity : String(ent.entityId).split(':')[0]
        ensureHarvest(crop).loads.push(stripCommodityMeta(p))
        break
      }
      case 'cass_held_loads': {
        const crop = typeof p._commodity === 'string' ? p._commodity : String(ent.entityId).split(':')[0]
        ensureHarvest(crop).held.push(stripCommodityMeta(p))
        break
      }
      case 'cass_lab_samples': {
        const crop = typeof p._commodity === 'string' ? p._commodity : String(ent.entityId).split(':')[0]
        ensureHarvest(crop).samples.push(stripCommodityMeta(p))
        break
      }
      case 'cass_inhouse_readings': {
        const crop = typeof p._commodity === 'string' ? p._commodity : String(ent.entityId).split(':')[0]
        ensureHarvest(crop).readings.push(stripCommodityMeta(p))
        break
      }
      case 'company_settings': {
        if (ent.entityId === 'cass:programs') next.programs = { ...p }
        else if (ent.entityId === 'cass:pricing') next.pricing = { ...p }
        else if (ent.entityId === 'cass:parts') next.parts = { ...p }
        else if (ent.entityId === 'cass:home_location') next.homeLocation = { ...p }
        else if (ent.entityId === 'cass:rfv') next.rfv = { ...p }
        else if (ent.entityId === 'cass:cme_market') next.cmeMarket = { ...p }
        else if (ent.entityId === 'cass:lab_review') {
          next.labReview = Array.isArray(p.items) ? p.items : []
          next.labNames = isPlainObject(p.names) ? p.names : {}
        }
        else if (ent.entityId === 'cass:math') {
          next.mathOverrides = isPlainObject(p.mathOverrides) ? p.mathOverrides : {}
          next.mathLog = Array.isArray(p.mathLog) ? p.mathLog : []
          next.mathReports = Array.isArray(p.mathReports) ? p.mathReports : []
          next.mathReportTo = typeof p.mathReportTo === 'string' ? p.mathReportTo : ''
          next.mathChecks = Array.isArray(p.mathChecks) ? p.mathChecks : []
        } else if (ent.entityId === 'cass:track_meta') {
          next.track.seq = p.seq ?? next.track.seq
          next.track.labSeq = p.labSeq ?? next.track.labSeq
          next.track.manifestContact = p.manifestContact ?? next.track.manifestContact
        } else if (ent.entityId === 'cass:quickbooks_iif') {
          next.quickbooksIif = p
        } else if (ent.entityId === 'cass:quickbooks_online') {
          next.quickbooksOnline = p
        } else if (ent.entityId === 'cass:season_ids') {
          next.seasonIds = { ...p }
        } else if (ent.entityId.startsWith('cass:closed_season:')) {
          next.closedSeasons.push(p)
        } else if (ent.entityId === 'cass:misc') {
          next.version = p.version ?? 1
          next.importHistory = isPlainObject(p.importHistory) ? p.importHistory : {}
          next.profileDismissals = Array.isArray(p.profileDismissals) ? p.profileDismissals : []
          next.nextQuoteNumber = p.nextQuoteNumber ?? 1001
          next.nextSaleNumber = p.nextSaleNumber ?? 1001
          next.seededDemo = Boolean(p.seededDemo)
          next.exampleTrucksApplied = Boolean(p.exampleTrucksApplied)
        } else if (ent.entityId.startsWith('cass:harvest_meta:')) {
          const crop = typeof p._commodity === 'string'
            ? p._commodity
            : ent.entityId.slice('cass:harvest_meta:'.length)
          const hv = ensureHarvest(crop)
          hv.holds = isPlainObject(p.holds) ? p.holds : {}
          hv.excluded = isPlainObject(p.excluded) ? p.excluded : {}
          hv.assign = isPlainObject(p.assign) ? p.assign : {}
          hv.fileNote = typeof p.fileNote === 'string' ? p.fileNote : ''
          hv.moistureChoice = isPlainObject(p.moistureChoice) ? p.moistureChoice : {}
          hv.readingLog = Array.isArray(p.readingLog) ? p.readingLog : []
        }
        break
      }
      default:
        break
    }
  }

  // Ensure station-local UI fields always come from local
  for (const key of CASS_LOCAL_UI_EXACT) {
    if (key in local) next[key] = local[key]
  }
  return next
}

/**
 * Rehydrates `hmc-harvest-manager-v1` while preserving local UI state and `sampleLabelSettings.printerName`.
 */
function rehydrateHmcState(entities, localHmcRaw = {}) {
  const { state: localState, version, wrapped } = unwrapHmcStore(localHmcRaw)
  const local = isPlainObject(localState) ? localState : {}

  const nextState = {
    growers: [],
    contracts: [],
    loads: [],
    gacReadings: [],
    truckingCompanies: [],
    truckUnits: [],
    drivers: [],
    resellCustomers: [],
    resellDeliveries: [],
    seasonArchives: [],
  }

  // Preserve station-local UI keys first
  for (const [key, value] of Object.entries(local)) {
    if (isHmcLocalKey(key)) nextState[key] = value
  }
  const localPrinterName = isPlainObject(local.sampleLabelSettings)
    ? local.sampleLabelSettings.printerName
    : undefined

  for (const ent of Array.isArray(entities) ? entities : []) {
    if (!ent || ent.deletedAt) continue
    const p = isPlainObject(ent.payload) ? ent.payload : {}
    switch (ent.collection) {
      case 'growers':
        nextState.growers.push(p)
        break
      case 'hmc_contracts':
        nextState.contracts.push(p)
        break
      case 'hmc_loads':
        nextState.loads.push(p)
        break
      case 'gac_readings':
        nextState.gacReadings.push(p)
        break
      case 'trucking_companies':
        nextState.truckingCompanies.push(p)
        break
      case 'truck_units':
        nextState.truckUnits.push(p)
        break
      case 'drivers':
        nextState.drivers.push(p)
        break
      case 'resell_customers':
        nextState.resellCustomers.push(p)
        break
      case 'resell_deliveries':
        nextState.resellDeliveries.push(p)
        break
      case 'season_archives':
        nextState.seasonArchives.push(p)
        break
      case 'company_settings': {
        if (ent.entityId === 'hmc:dairy_settings') nextState.dairySettings = { ...p }
        else if (ent.entityId === 'hmc:resell_settings') nextState.resellSettings = { ...p }
        else if (ent.entityId === 'hmc:company_profile') nextState.companyProfile = { ...p }
        else if (ent.entityId === 'hmc:carf_purchaser') nextState.carfPurchaser = { ...p }
        else if (ent.entityId === 'hmc:label_settings_shared') {
          nextState.sampleLabelSettings = { ...p }
          if (localPrinterName !== undefined) {
            nextState.sampleLabelSettings.printerName = localPrinterName
          }
        } else if (ent.entityId === 'hmc:shared_extras') {
          for (const [k, v] of Object.entries(p)) {
            if (!isHmcLocalKey(k)) nextState[k] = v
          }
        }
        break
      }
      default:
        break
    }
  }

  if (localPrinterName !== undefined && !isPlainObject(nextState.sampleLabelSettings)) {
    nextState.sampleLabelSettings = { printerName: localPrinterName }
  }

  return wrapped ? { state: nextState, version } : nextState
}

/**
 * Deterministic 1-character station code (A-Z) from seatId/machineCode so
 * offline sequential IDs (e.g. ST-261015-A001 vs B001) never collide across stations.
 */
function stationCodeFromSeatId(seatId) {
  const raw = String(seatId || '').trim()
  if (!raw) return 'A'
  const hash = crypto.createHash('sha256').update(raw).digest()
  return String.fromCharCode(65 + (hash[0] % 26))
}

function formatStationSeqId(prefix, dateCode, seq, stationCode = 'A', width = 3) {
  const code = /^[A-Z]$/.test(String(stationCode || '').toUpperCase())
    ? String(stationCode).toUpperCase()
    : 'A'
  const num = String(Math.max(1, Math.floor(Number(seq) || 1))).padStart(width, '0')
  return `${prefix}-${dateCode}-${code}${num}`
}

module.exports = {
  CASS_STORE_KEY,
  HMC_STORE_KEY,
  CASS_COLLECTIONS,
  HMC_COLLECTIONS,
  entityMapKey,
  stableStringify,
  decomposeCassState,
  decomposeHmcState,
  isEntityInStoreScope,
  diffEntityMaps,
  rehydrateCassState,
  rehydrateHmcState,
  stationCodeFromSeatId,
  formatStationSeqId,
}
