const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('hmcDesktop', {
  isDesktop: true,
  getVersion: () => ipcRenderer.invoke('hmc:get-version'),
  demoLicenseStatus: () => ipcRenderer.invoke('hmc:demo-license-status'),
  demoLicenseUnlock: (code) => ipcRenderer.invoke('hmc:demo-license-unlock', code),
  demoLicenseActivate: (licenseKey, stationLabel) => ipcRenderer.invoke('hmc:demo-license-activate', licenseKey, stationLabel),
  demoLicenseRefresh: (force) => ipcRenderer.invoke('hmc:demo-license-refresh', force),
  demoLicenseDeactivate: () => ipcRenderer.invoke('hmc:demo-license-deactivate'),
  openPaymentLink: (url) => ipcRenderer.invoke('hmc:open-payment-link', url),
  companyExport: (stores) => ipcRenderer.invoke('hmc:company-export', stores),
  companyImport: () => ipcRenderer.invoke('hmc:company-import'),
  syncStatus: () => ipcRenderer.invoke('hmc:sync-status'),
  syncRemoteStatus: () => ipcRenderer.invoke('hmc:sync-remote-status'),
  syncNow: () => ipcRenderer.invoke('hmc:sync-now'),
  syncLocalSnapshot: (storeKey, snapshot) => ipcRenderer.invoke('hmc:sync-local-snapshot', storeKey, snapshot),
  syncPullSnapshot: (storeKey, localState) => ipcRenderer.invoke('hmc:sync-pull-snapshot', storeKey, localState),
  syncSeedWorkspace: (payload) => ipcRenderer.invoke('hmc:sync-seed-workspace', payload),
  syncJoinWorkspace: (payload) => ipcRenderer.invoke('hmc:sync-join-workspace', payload),
  syncSetEmailSender: (enabled) => ipcRenderer.invoke('hmc:sync-set-email-sender', enabled),
  securityStatus: () => ipcRenderer.invoke('hmc:security-status'),
  sendReport: (report) => ipcRenderer.invoke('hmc:report-send', report),
  getFeedUrl: () => ipcRenderer.invoke('hmc:get-feed-url'),
  setFeedUrl: (url) => ipcRenderer.invoke('hmc:set-feed-url', url),
  githubTokenStatus: () => ipcRenderer.invoke('hmc:github-token-status'),
  setGithubToken: (token) => ipcRenderer.invoke('hmc:set-github-token', token),
  checkForUpdates: (feedUrl) =>
    ipcRenderer.invoke('hmc:check-for-updates', feedUrl),
  downloadUpdate: (urlOrPayload) =>
    ipcRenderer.invoke('hmc:download-update', urlOrPayload),
  openTrialPage: () => ipcRenderer.invoke('hmc:open-trial-page'),
  exportToFolder: (files) => ipcRenderer.invoke('hmc:export-to-folder', files),
  getGacStatus: () => ipcRenderer.invoke('hmc:gac-status'),
  restartGacBridge: () => ipcRenderer.invoke('hmc:gac-restart-bridge'),
  importGacCsv: () => ipcRenderer.invoke('hmc:gac-import-csv'),
  revealGacFolder: () => ipcRenderer.invoke('hmc:gac-reveal-folder'),
  /** Parse a lab moisture CSV path (or open dialog if omitted). Silage foundation — does not alter HMC/GAC. */
  parseLabMoisture: (pathOrPayload) =>
    ipcRenderer.invoke('hmc:lab-moisture-parse', pathOrPayload),
  pickHarvestFile: (kind) => ipcRenderer.invoke('hmc:harvest-day-pick', kind),
  buildHarvestDay: (payload) => ipcRenderer.invoke('hmc:harvest-day-build', payload),
  buildMixedHarvestDays: (payload) => ipcRenderer.invoke('hmc:harvest-day-build-mixed', payload),
  routeMiles: (from, to) => ipcRenderer.invoke('hmc:route-miles', { from, to }),
  readScaleTickets: () => ipcRenderer.invoke('hmc:scale-tickets-read'),
  fillSilageContract: (model) => ipcRenderer.invoke('hmc:silage-contract-docx', model),
  readScannedPdf: (base64) => ipcRenderer.invoke('hmc:read-scanned-pdf', base64),
  emailHtml: (payload) => ipcRenderer.invoke('hmc:email-html', payload),
  paymentCalendarPreview: (payload) =>
    ipcRenderer.invoke('hmc:payment-calendar-preview', payload),
  paymentCalendarEmail: (payload) =>
    ipcRenderer.invoke('hmc:payment-calendar-email', payload),
  paymentCalendarExport: (payload) =>
    ipcRenderer.invoke('hmc:payment-calendar-export', payload),
  syncProgressEmailState: (state) =>
    ipcRenderer.invoke('hmc:sync-progress-email-state', state),
  getProgressEmailState: () => ipcRenderer.invoke('hmc:get-progress-email-state'),
  setProgressEmailSchedule: (payload) =>
    ipcRenderer.invoke('hmc:set-progress-email-schedule', payload),
  pythonStatus: () => ipcRenderer.invoke('hmc:python-status'),
  pythonUpdate: () => ipcRenderer.invoke('hmc:python-update'),
  printHtmlSilent: (payload) => ipcRenderer.invoke('hmc:print-html', payload),
  listPrinters: () => ipcRenderer.invoke('hmc:list-printers'),
  setupLabelPrinter: () => ipcRenderer.invoke('hmc:setup-label-printer'),
  geocode: (query) => ipcRenderer.invoke('hmc:geocode', query),
  getCmeQuoteSettings: () => ipcRenderer.invoke('hmc:cme-quote-settings-get'),
  setCmeQuoteSettings: (payload) => ipcRenderer.invoke('hmc:cme-quote-settings-set', payload),
  fetchCmeCornQuote: (payload) => ipcRenderer.invoke('hmc:cme-quote-fetch', payload),
  openTempFile: (payload) => ipcRenderer.invoke('hmc:open-temp-file', payload),
  readContractTemplate: () => ipcRenderer.invoke('hmc:read-contract-template'),
  seasonArchiveCreate: (payload) => ipcRenderer.invoke('hmc:season-archive-create', payload),
  seasonArchiveList: () => ipcRenderer.invoke('hmc:season-archive-list'),
  seasonArchiveRead: (id) => ipcRenderer.invoke('hmc:season-archive-read', id),
  seasonArchiveDelete: (id) => ipcRenderer.invoke('hmc:season-archive-delete', id),
  seasonArchiveExport: (id) => ipcRenderer.invoke('hmc:season-archive-export', id),
  seasonArchiveImport: () => ipcRenderer.invoke('hmc:season-archive-import'),
  seasonClearDisk: () => ipcRenderer.invoke('hmc:season-clear-disk'),
  qboStatus: () => ipcRenderer.invoke('hmc:qbo-status'),
  qboSaveCredentials: (payload) => ipcRenderer.invoke('hmc:qbo-save-credentials', payload),
  qboClearCredentials: () => ipcRenderer.invoke('hmc:qbo-clear-credentials'),
  qboConnect: (payload) => ipcRenderer.invoke('hmc:qbo-connect', payload),
  qboDisconnect: () => ipcRenderer.invoke('hmc:qbo-disconnect'),
  qboFetchLists: () => ipcRenderer.invoke('hmc:qbo-fetch-lists'),
  qboNextInvoiceNumber: (payload) => ipcRenderer.invoke('hmc:qbo-next-invoice-number', payload),
  qboSyncSettlements: (payload) => ipcRenderer.invoke('hmc:qbo-sync-settlements', payload),
  qboSyncResellInvoices: (payload) => ipcRenderer.invoke('hmc:qbo-sync-resell-invoices', payload),
  onSeasonOpen: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('hmc:season-open', handler)
    return () => ipcRenderer.removeListener('hmc:season-open', handler)
  },
  onGacReading: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('hmc:gac-reading', handler)
    return () => ipcRenderer.removeListener('hmc:gac-reading', handler)
  },
  onUpdateAvailable: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('hmc:update-available', handler)
    return () => ipcRenderer.removeListener('hmc:update-available', handler)
  },
  onUpdateProgress: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('hmc:update-progress', handler)
    return () => ipcRenderer.removeListener('hmc:update-progress', handler)
  },
  onSyncUpdated: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('hmc:sync-updated', handler)
    return () => ipcRenderer.removeListener('hmc:sync-updated', handler)
  },
})

/**
 * Older builds kept Grower Portal PINs in plain text in the saved app data.
 * Empty that vault before the app loads it; everything else is left as is.
 * Sandboxed preloads can't require local files, so this lives here
 * (main-process side: legacyPins.cjs).
 */
const SAVED_STORE_KEY = 'hmc-harvest-manager-v1'

function removeLegacyPins() {
  let report = { removed: 0 }
  try {
    const raw = window.localStorage.getItem(SAVED_STORE_KEY)
    let saved = null
    if (raw) {
      try {
        saved = JSON.parse(raw)
      } catch {
        report = { removed: 0, skipped: 'it is not valid JSON' }
      }
    }
    const vault = saved && saved.state && saved.state.portalPinVault
    const removed = vault && typeof vault === 'object' && !Array.isArray(vault) ? Object.keys(vault).length : 0
    if (removed) {
      saved.state.portalPinVault = {}
      window.localStorage.setItem(SAVED_STORE_KEY, JSON.stringify(saved))
      report = { removed }
    }
  } catch (error) {
    report = { removed: 0, skipped: String((error && error.message) || error) }
  }
  ipcRenderer.send('hmc:legacy-pins-removed', report)
}

removeLegacyPins()

/**
 * Live sync bridge for `hmc-harvest-manager-v1` (Zustand persist store).
 * Forwards local writes to main-process SQLite outbox and applies remote deltas
 * while preserving station-local UI state and printer settings.
 */
;(function installHmcSyncBridge() {
  const HMC_COLLECTIONS = new Set([
    'growers', 'hmc_contracts', 'hmc_loads', 'gac_readings',
    'trucking_companies', 'truck_units', 'drivers',
    'resell_customers', 'resell_deliveries', 'season_archives', 'company_settings',
  ])
  let applyingRemoteHmc = false
  let pushTimer = null

  try {
    const origSetItem = Storage.prototype.setItem
    Storage.prototype.setItem = function patchedSetItem(key, value) {
      origSetItem.call(this, key, value)
      if (this === window.localStorage && key === SAVED_STORE_KEY && !applyingRemoteHmc) {
        clearTimeout(pushTimer)
        pushTimer = setTimeout(() => {
          try {
            const parsed = JSON.parse(String(value || 'null'))
            if (parsed && typeof parsed === 'object') {
              ipcRenderer.invoke('hmc:sync-local-snapshot', SAVED_STORE_KEY, parsed).catch(() => {})
            }
          } catch {
            // ignore non-JSON writes
          }
        }, 150)
      }
    }

    ipcRenderer.on('hmc:sync-updated', (_event, info) => {
      const cols = Array.isArray(info && info.changedCollections) ? info.changedCollections : []
      if (cols.length > 0 && !cols.some((c) => HMC_COLLECTIONS.has(c))) return
      let localParsed = {}
      try {
        localParsed = JSON.parse(window.localStorage.getItem(SAVED_STORE_KEY) || 'null') || {}
      } catch {
        localParsed = {}
      }
      ipcRenderer.invoke('hmc:sync-pull-snapshot', SAVED_STORE_KEY, localParsed)
        .then((merged) => {
          if (!merged || typeof merged !== 'object') return
          const serialized = JSON.stringify(merged)
          const prev = window.localStorage.getItem(SAVED_STORE_KEY)
          if (serialized === prev) return
          applyingRemoteHmc = true
          try {
            origSetItem.call(window.localStorage, SAVED_STORE_KEY, serialized)
            window.dispatchEvent(new StorageEvent('storage', {
              key: SAVED_STORE_KEY,
              oldValue: prev,
              newValue: serialized,
              storageArea: window.localStorage,
            }))
          } finally {
            applyingRemoteHmc = false
          }
        })
        .catch(() => {})
    })
  } catch {
    // non-browser / restricted context
  }
})()
