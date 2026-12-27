const {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  dialog,
  Menu,
  safeStorage,
} = require('electron')
const path = require('path')
const fs = require('fs')
const https = require('https')
const http = require('http')
const { execFile, execFileSync, spawn } = require('child_process')
const os = require('os')
const {
  resolvePython,
  ensurePyserial,
  getPythonStatus,
  updateEmbeddedPython,
} = require('./embeddedPython.cjs')
const progressEmailSchedule = require('./progressEmailSchedule.cjs')
const paymentCalendar = require('./paymentCalendar.cjs')
const security = require('./security.cjs')
const githubReleases = require('./githubReleases.cjs')
const macUpdate = require('./macUpdate.cjs')
const labMoisture = require('./labMoisture.cjs')
const harvestProfiles = require('./harvestProfiles.cjs')
const { SHEET_DIALOG_FILTERS } = require('./sheetFile.cjs')
const { buildHarvestDay, buildMixedHarvestDays } = require('./harvestDayBuild.cjs')
const { parseScaleXls } = require('./scaleTickets.cjs')
const { fillSilageContractDocx } = require('./silageContractDocx.cjs')
const { readScannedPdf } = require('./scanContract.cjs')
const seasonIpc = require('./seasonIpc.cjs')
const cmeQuotes = require('./cmeQuotes.cjs')
const reportSend = require('./reportSend.cjs')
const { osrmRouteUrl, milesFromOsrm } = require('../src/harvest-day/figuring.cjs')
const legacyPins = require('./legacyPins.cjs')
const labelPrint = require('./labelPrint.cjs')
const demoLicense = require('./demoLicense.cjs')
const companyMove = require('./companyMove.cjs')
const syncEngine = require('./syncEngine.cjs')
const recordVault = require('./recordVault.cjs')
const quickbooksOnlineIpc = require('./quickbooksOnlineIpc.cjs')

security.enableAppSandbox()

const APP_VERSION = require('../package.json').version
const APP_DISPLAY_NAME = 'Simple Harvest'
// Existing installs keep their data (saved settings, GitHub token, archives) under this
// folder name. Pin it so renaming the app can never move or hide that data.
const USER_DATA_DIR_NAME = 'hmc-harvest-manager'
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), USER_DATA_DIR_NAME))
}
app.setName(APP_DISPLAY_NAME)
app.setAboutPanelOptions({
  applicationName: APP_DISPLAY_NAME,
  copyright: '© 2026 Stratton Kraft',
})
const IS_EMAIL_WORKER = process.argv.includes('--progress-email-worker')

// Two open copies would each save over the other's records. The scheduled email run opens no window.
if (!IS_EMAIL_WORKER && !app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => {
  if (!mainWindow) {
    if (app.isReady()) createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})

/** @type {BrowserWindow | null} */
let mainWindow = null

function feedPath() {
  return path.join(app.getPath('userData'), 'update-feed-url.txt')
}

/** Private-repo GitHub token for Help → Updates (never commit this file). */
function githubTokenPath() {
  return path.join(app.getPath('userData'), 'github-token.txt')
}

function readGithubToken() {
  const envToken = String(
    process.env.HMC_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '',
  ).trim()
  if (envToken) return envToken
  try {
    const saved = fs.readFileSync(githubTokenPath(), 'utf8').trim()
    if (saved) return saved
  } catch {
    /* none */
  }
  return ''
}

function writeGithubToken(token) {
  const next = String(token || '').trim()
  if (!next) {
    try {
      fs.unlinkSync(githubTokenPath())
    } catch {
      /* ignore */
    }
    return
  }
  if (!security.isPlausibleGithubToken(next)) {
    throw new Error('That does not look like a GitHub token (one line of letters, digits and _).')
  }
  fs.writeFileSync(githubTokenPath(), `${next}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(githubTokenPath(), 0o600)
  } catch {
    /* ignore */
  }
}

/**
 * Stable release feed — Simple Harvest site update endpoint.
 * Retired Filebin bins (hmc-kfd-updates, hmc-kraft-kfd) and direct GitHub
 * Releases feeds are migrated to the site endpoint.
 */
const SITE_UPDATE_FEED_URL = 'https://simpleharvestmanager.com/api/version'
const SITE_TRIAL_URL = 'https://simpleharvestmanager.com/trial.html'
const DEFAULT_FEED_URL = SITE_UPDATE_FEED_URL

function shouldMigrateFeed(saved) {
  const s = String(saved || '')
  if (!s) return true
  if (s.includes('litter.catbox.moe') || s.includes('hmc-feed-v')) return true
  if (s.includes('hmc-kraft-kfd') || s.includes('hmc-kfd-updates')) return true
  if (githubReleases.isRetiredFilebinFeed(s)) return true
  if (githubReleases.isGitHubReleasesFeed(s)) return true
  if (!security.isAllowedUpdateUrl(s)) return true
  return false
}

function readFeedUrl() {
  try {
    const saved = fs.readFileSync(feedPath(), 'utf8').trim()
    if (saved) {
      if (shouldMigrateFeed(saved)) {
        try {
          writeFeedUrl(DEFAULT_FEED_URL)
        } catch {
          /* keep default in memory */
        }
        return DEFAULT_FEED_URL
      }
      return saved
    }
  } catch {
    /* none saved yet */
  }
  const envFeed = process.env.HMC_UPDATE_FEED || ''
  if (envFeed && security.isAllowedUpdateUrl(envFeed)) return envFeed
  return DEFAULT_FEED_URL
}

function writeFeedUrl(url) {
  const next = String(url || '').trim()
  if (next && !security.isAllowedUpdateUrl(next)) {
    throw new Error(
      'Update feed URL blocked — use GitHub Releases (api.github.com/…/releases) or an allowlisted HTTPS host.',
    )
  }
  fs.writeFileSync(feedPath(), next, 'utf8')
}


/**
 * filebin.net returns an HTML page to browser User-Agents, but a 302 → JSON
 * file to curl-like agents. Always request feeds/downloads as a downloader.
 */
/** Node http(s) → fetch-like Response for githubReleases. */
function nodeFetch(url, options = {}) {
  const extraHeaders =
    options.headers && typeof options.headers === 'object' ? options.headers : {}
  return httpGetWithHeaders(url, extraHeaders).then(({ res, url: finalUrl }) => {
    const status = res.statusCode || 0
    const headers = res.headers || {}
    return {
      ok: status >= 200 && status < 300,
      status,
      url: finalUrl,
      headers: {
        get(name) {
          const v = headers[String(name).toLowerCase()]
          return Array.isArray(v) ? v[0] : v
        },
      },
      async json() {
        const chunks = []
        for await (const c of res) chunks.push(c)
        const text = Buffer.concat(chunks).toString('utf8').trim()
        if (!text || text.startsWith('<')) {
          throw new Error(`GitHub Releases returned a non-JSON body (${finalUrl})`)
        }
        return JSON.parse(text)
      },
      async text() {
        const chunks = []
        for await (const c of res) chunks.push(c)
        return Buffer.concat(chunks).toString('utf8')
      },
    }
  })
}

/**
 * Load update metadata from GitHub Releases or a legacy JSON feed URL.
 */
async function loadUpdateFeed(feedUrl) {
  const feed = String(feedUrl || readFeedUrl() || '').trim()
  if (!feed) {
    throw new Error(
      'No update feed URL set. Help → Updates uses GitHub Releases for skraft05/hmc-harvest-manager.',
    )
  }
  if (!security.isAllowedUpdateUrl(feed)) {
    throw new Error(
      'Update feed URL blocked — only allowlisted HTTPS hosts (GitHub Releases / legacy mirrors).',
    )
  }
  if (githubReleases.isGitHubReleasesFeed(feed)) {
    return githubReleases.fetchLatestReleaseFeed({
      fetchImpl: nodeFetch,
      token: readGithubToken(),
    })
  }
  return fetchJson(feed)
}

const DOWNLOAD_HEADERS = {
  'User-Agent': 'curl/8.5.0 HMC-Harvest-Manager',
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
}

/** Auth + Accept for private GitHub release asset downloads. */
function githubDownloadHeaders(url) {
  try {
    const host = new URL(String(url)).hostname
    if (!githubReleases.isGitHubDownloadHost(host)) return {}
  } catch {
    return {}
  }
  const token = readGithubToken()
  const headers = { ...githubReleases.githubAuthHeaders(token) }
  if (String(url).includes('/releases/assets/')) {
    headers.Accept = 'application/octet-stream'
  }
  return headers
}

/** License proof headers for gated Simple Harvest site downloads (paid/unlocked installs only). */
function siteDownloadHeaders(url) {
  try {
    const parsed = new URL(String(url))
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== 'simpleharvestmanager.com' ||
      parsed.pathname !== '/api/download'
    ) {
      return {}
    }
  } catch {
    return {}
  }
  const proof = demoLicense.readDownloadProof(app.getPath('userData'))
  if (!proof.ok) return {}
  if (proof.kind === 'lease' && proof.lease) {
    return {
      'X-Simple-Harvest-Client': 'hmc-desktop',
      'X-Simple-Harvest-Machine': proof.machineCode || '',
      'X-Simple-Harvest-Lease': proof.lease,
    }
  }
  return {
    'X-Simple-Harvest-Client': 'hmc-desktop',
    'X-Simple-Harvest-Machine': proof.machineCode,
    'X-Simple-Harvest-License': proof.unlockCode,
  }
}

function httpGetWithHeaders(url, extraHeaders = {}, redirectCount = 0, allowUrl = null) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 8) {
      reject(new Error('Too many redirects'))
      return
    }
    if (allowUrl && !allowUrl(url)) {
      reject(new Error(`Download blocked — ${new URL(url).host} is not an allowed update host.`))
      return
    }
    const lib = String(url).startsWith('https') ? https : http
    const headers = {
      ...DOWNLOAD_HEADERS,
      ...githubDownloadHeaders(url),
      ...siteDownloadHeaders(url),
      ...extraHeaders,
    }
    const req = lib.get(url, { headers }, (res) => {
      const code = res.statusCode || 0
      if (code >= 300 && code < 400 && res.headers.location) {
        const next = new URL(res.headers.location, url).href
        res.resume()
        if (!security.isSafeRedirect(url, next)) {
          reject(new Error('Blocked a redirect from HTTPS to an insecure address.'))
          return
        }
        httpGetWithHeaders(
          next,
          security.headersForRedirect(extraHeaders, url, next),
          redirectCount + 1,
          allowUrl,
        ).then(
          resolve,
          reject,
        )
        return
      }
      resolve({ res, url })
    })
    req.on('error', reject)
  })
}

function httpGet(url, redirectCount = 0) {
  return httpGetWithHeaders(url, {}, redirectCount)
}

function fetchJson(url) {
  return httpGet(url).then(({ res, url: finalUrl }) => {
    if (res.statusCode !== 200) {
      const code = res.statusCode
      return new Promise((resolve, reject) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8').trim()
          if (
            code === 403 &&
            /requested too many times/i.test(body)
          ) {
            reject(
              new Error(
                'Update feed rate-limited by the host. In Help, paste the latest feed URL, or download the newest desktop zip and reinstall.',
              ),
            )
            return
          }
          reject(
            new Error(
              body
                ? `Feed HTTP ${code}: ${body.slice(0, 120)}`
                : `Feed HTTP ${code}`,
            ),
          )
        })
        res.on('error', () =>
          reject(new Error(`Feed HTTP ${code}`)),
        )
      })
    }
    return new Promise((resolve, reject) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        if (!text || text.startsWith('<') || text.startsWith('<!')) {
          reject(
            new Error(
              `Update feed returned a web page instead of JSON (${finalUrl}). Try again, or reinstall from the latest desktop zip.`,
            ),
          )
          return
        }
        try {
          resolve(JSON.parse(text))
        } catch (e) {
          reject(
            new Error(
              e instanceof Error
                ? `Invalid update feed JSON: ${e.message}`
                : 'Invalid update feed JSON',
            ),
          )
        }
      })
      res.on('error', reject)
    })
  })
}

function downloadFile(url, dest) {
  return httpGetWithHeaders(url, {}, 0, security.isAllowedUpdateUrl).then(({ res }) => {
    if (res.statusCode !== 200) {
      res.resume()
      return Promise.reject(new Error(`Download HTTP ${res.statusCode}`))
    }
    return new Promise((resolve, reject) => {
      const file = fs.createWriteStream(dest)
      res.pipe(file)
      file.on('finish', () => file.close(() => resolve(dest)))
      file.on('error', (err) => {
        fs.unlink(dest, () => {})
        reject(err)
      })
      res.on('error', (err) => {
        fs.unlink(dest, () => {})
        reject(err)
      })
    })
  })
}

function installAppMenu() {
  const template = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: APP_DISPLAY_NAME,
            submenu: [
              { role: 'about', label: `About ${APP_DISPLAY_NAME}` },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide', label: `Hide ${APP_DISPLAY_NAME}` },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: `Quit ${APP_DISPLAY_NAME}` },
            ],
          },
        ]
      : []),
    { role: 'editMenu' },
    { role: 'viewMenu' },
    seasonIpc.seasonMenu(() => mainWindow),
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  const buildDir = path.join(__dirname, '..', 'build')
  const appIcon = path.join(buildDir, 'icon.png')
  const dockIcon = path.join(buildDir, 'icon.icns')
  if (process.platform === 'darwin' && app.dock && !app.isPackaged && fs.existsSync(dockIcon)) {
    app.dock.setIcon(dockIcon)
  }
  mainWindow = new BrowserWindow({
    width: 1280,
    icon: appIcon,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: APP_DISPLAY_NAME,
    webPreferences: security.secureWebPreferences({
      preload: path.join(__dirname, 'preload.cjs'),
    }),
  })
  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault()
    mainWindow.setTitle(APP_DISPLAY_NAME)
  })

  // Scale Import holds the window open while a file's loads are not saved, and so do records that did not reach the disk.
  // Without this the close button would do nothing.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const behind = vault.isBehind()
    const leave = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Go back', 'Close without saving'],
      defaultId: 0,
      cancelId: 0,
      message: behind ? 'Some loads or changes are not saved.' : 'The loads on Scale Import are not saved yet.',
      detail: behind ? 'This computer’s disk did not take them. Go back and free up some space to keep them.' : 'Go back and click Save to keep them.',
    })
    if (leave === 1) event.preventDefault()
  })

  // Packaged / built app always loads dist over file:// — never depend on Vite.
  const distIndex = path.join(__dirname, '..', 'dist', 'index.html')
  if (app.isPackaged || fs.existsSync(distIndex)) {
    if (!fs.existsSync(distIndex)) {
      dialog.showErrorBox(
        APP_DISPLAY_NAME,
        `Missing app files:\n${distIndex}\n\nReinstall from the desktop zip.`,
      )
      app.quit()
      return
    }
    mainWindow.loadFile(distIndex)
  } else {
    // Dev only: electron without a prior build
    mainWindow.loadURL('http://127.0.0.1:5173')
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(async () => {
  if (IS_EMAIL_WORKER) {
    try {
      const result = await runProgressEmailWorker()
      console.log('[progress-email-worker]', result.message)
    } catch (e) {
      console.error(
        '[progress-email-worker]',
        e instanceof Error ? e.message : e,
      )
    }
    app.quit()
    return
  }

  security.applySessionHardening()
  installAppMenu()
  createWindow()
  startGacCsvWatcher()
  void startGacBridgeProcess()
  try {
    legacyPins.cleanArchives(app.getPath('userData'))
  } catch (e) {
    console.error('[legacy-pins]', e instanceof Error ? e.message : e)
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  if (process.argv.includes(macUpdate.UPDATE_FAILED_ARG)) {
    dialog.showErrorBox(
      'Update was not installed',
      `macOS did not let the update replace ${APP_DISPLAY_NAME}, so this is still ${APP_VERSION}.\n\nDetails: ${macUpdateLogPath()}`,
    )
    return
  }

  // Auto-check (and offer install) shortly after launch
  setTimeout(() => {
    void autoCheckAndOfferUpdate()
  }, 5000)
})

app.on('before-quit', () => {
  stopGacBridgeProcess()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

ipcMain.handle('hmc:get-version', () => APP_VERSION)

seasonIpc.register({ app, ipcMain, dialog, getWindow: () => mainWindow })
quickbooksOnlineIpc.register({ app, ipcMain, shell, safeStorage })
legacyPins.register({ ipcMain, getWindow: () => mainWindow })
demoLicense.register({
  ipcMain,
  userDataDir: () => app.getPath('userData'),
  openExternal: (url) => shell.openExternal(url),
})
const vault = recordVault.createRecordVault({ userDataDir: () => app.getPath('userData') })
const companySync = syncEngine.register({
  ipcMain,
  userDataDir: () => app.getPath('userData'),
  vault,
  getWindows: () => BrowserWindow.getAllWindows(),
  onDisableEmailSender: () => progressEmailSchedule.setProgressEmailSchedule('off', '17:00'),
})
recordVault.register({
  ipcMain,
  dialog,
  vault,
  getWindow: () => mainWindow,
  isShared: () => companySync.getStatus().enabled,
  onReplaced: (keys) => companySync.forgetJoin(keys),
})
companyMove.register({
  ipcMain,
  dialog,
  userDataDir: () => app.getPath('userData'),
  beforeImport: () => vault.backupBefore('import'),
  afterImport: () => companySync.forgetJoin(),
})
app.on('before-quit', () => {
  try {
    vault.flush()
  } catch (error) {
    console.error('[record-vault] could not write the backup', error)
  }
  try {
    companySync.close()
  } catch {
    // ignore close error on quit
  }
})

ipcMain.handle('hmc:security-status', () => security.securityStatus())
reportSend.register({ ipcMain, getVersion: () => APP_VERSION })

/**
 * Geocode via Photon (primary) + Nominatim (app UA — Chromium UA is blocked).
 * Used by Resell delivery / pile address lookup.
 */
ipcMain.handle('hmc:geocode', async (_e, rawQuery) => {
  const q = String(rawQuery || '').trim()
  if (!q) {
    return { ok: false, hits: [], message: 'Empty query' }
  }
  const hits = []
  const push = (lat, lon, displayName, source) => {
    const la = Number(lat)
    const lo = Number(lon)
    if (!Number.isFinite(la) || !Number.isFinite(lo)) return
    hits.push({ lat: la, lon: lo, displayName: String(displayName || q), source })
  }

  // Photon (Komoot) — works well for County Road / Highway queries
  try {
    const photonUrl =
      'https://photon.komoot.io/api/?limit=5&lang=en&q=' +
      encodeURIComponent(q)
    const data = await fetchJson(photonUrl)
    for (const f of data.features || []) {
      const coords = f.geometry && f.geometry.coordinates
      if (!coords || coords.length < 2) continue
      const props = f.properties || {}
      const cc = String(props.countrycode || '').toLowerCase()
      if (cc && cc !== 'us') continue
      const name = [
        props.housenumber,
        props.street || props.name,
        props.city || props.town || props.village || props.county,
        props.state,
        props.country,
      ]
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .join(', ')
      push(coords[1], coords[0], name || props.name || q, 'photon')
    }
  } catch {
    /* try Nominatim */
  }

  // Nominatim with non-browser UA (Electron renderer gets 403)
  if (hits.length < 3) {
    try {
      const nomUrl =
        'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5' +
        '&addressdetails=1&countrycodes=us&q=' +
        encodeURIComponent(q)
      const rows = await new Promise((resolve, reject) => {
        const req = https.get(
          nomUrl,
          {
            headers: {
              'User-Agent': `HMC-Harvest-Manager/${APP_VERSION} (desktop geocode)`,
              Accept: 'application/json',
            },
          },
          (res) => {
            const chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => {
              if (res.statusCode !== 200) {
                reject(new Error(`Nominatim HTTP ${res.statusCode}`))
                return
              }
              try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
              } catch (e) {
                reject(e)
              }
            })
          },
        )
        req.on('error', reject)
        req.setTimeout(15000, () => {
          req.destroy()
          reject(new Error('Nominatim timeout'))
        })
      })
      for (const r of rows || []) {
        push(r.lat, r.lon, r.display_name || q, 'nominatim')
      }
    } catch {
      /* ignore */
    }
  }

  // Dedupe
  const seen = new Set()
  const unique = []
  for (const h of hits) {
    const key = `${h.lat.toFixed(5)},${h.lon.toFixed(5)}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(h)
  }

  return {
    ok: unique.length > 0,
    hits: unique.slice(0, 8),
    message: unique.length
      ? `Found ${unique.length}`
      : 'No match from Photon/Nominatim',
  }
})

ipcMain.handle('hmc:get-feed-url', () => readFeedUrl())

ipcMain.handle('hmc:set-feed-url', (_e, url) => {
  try {
    let next = String(url || '').trim()
    if (next && shouldMigrateFeed(next)) next = DEFAULT_FEED_URL
    writeFeedUrl(next)
    return { ok: true, url: readFeedUrl() }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Invalid feed URL',
      url: readFeedUrl(),
    }
  }
})

ipcMain.handle('hmc:open-trial-page', async () => {
  return security.openExternalSafe(SITE_TRIAL_URL)
})

ipcMain.handle('hmc:github-token-status', () => ({
  ok: true,
  configured: Boolean(readGithubToken()),
  path: githubTokenPath(),
}))

ipcMain.handle('hmc:set-github-token', (_e, token) => {
  try {
    writeGithubToken(String(token || '').trim())
    return { ok: true, configured: Boolean(readGithubToken()) }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not save GitHub token',
      configured: Boolean(readGithubToken()),
    }
  }
})

ipcMain.handle('hmc:check-for-updates', async (_e, feedUrlFromUi) => {
  let feed = String(feedUrlFromUi || readFeedUrl() || '').trim()
  if (feed && shouldMigrateFeed(feed)) {
    feed = DEFAULT_FEED_URL
  }
  if (feed && !security.isAllowedUpdateUrl(feed)) {
    return {
      ok: false,
      message:
        'Update feed URL blocked — only allowlisted HTTPS hosts are allowed.',
    }
  }
  if (feed) {
    try {
      writeFeedUrl(feed)
    } catch (e) {
      return {
        ok: false,
        message: e instanceof Error ? e.message : 'Invalid feed URL',
      }
    }
  }
  if (!feed) {
    feed = DEFAULT_FEED_URL
  }
  try {
    const data = await loadUpdateFeed(feed)
    const updateUrl = pickUpdateUrl(data)
    if (!data?.version || !updateUrl) {
      return {
        ok: false,
        message:
          'Update feed is missing version or a download url for this computer (Mac/Windows).',
      }
    }
    if (!security.isAllowedUpdateUrl(updateUrl)) {
      return {
        ok: false,
        message:
          'Update download URL blocked — zip host is not on the allowlist.',
      }
    }
    if (githubReleases.compareVersions(data.version, APP_VERSION) <= 0) {
      return {
        ok: true,
        message: `You're on the latest version (${APP_VERSION}).`,
      }
    }
    const license = demoLicense.readStatus(app.getPath('userData'))
    const updateInfo = {
      version: data.version,
      currentVersion: APP_VERSION,
      url: updateUrl,
      notes: data.notes || '',
      publishedAt: data.publishedAt || '',
      trialUrl: data.trialUrl || SITE_TRIAL_URL,
      sha256: security.expectedUpdateHash(data) || undefined,
      unlocked: Boolean(license && license.unlocked),
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hmc:update-available', updateInfo)
    }
    return {
      ok: true,
      message: `Update ${data.version} is available (you have ${APP_VERSION}).`,
      update: updateInfo,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Update check failed',
    }
  }
})

ipcMain.handle('hmc:download-update', async (_e, urlOrPayload) => {
  const proof = demoLicense.readDownloadProof(app.getPath('userData'))
  if (!proof.ok) {
    await security.openExternalSafe(SITE_TRIAL_URL)
    return {
      ok: false,
      requiresSubscription: true,
      openedTrial: true,
      trialUrl: SITE_TRIAL_URL,
      message:
        'Updates require an active Simple Harvest subscription. Opened simpleharvestmanager.com/trial.html in your browser.',
    }
  }
  let url = ''
  /** @type {object | null} */
  let feedData = null
  if (urlOrPayload && typeof urlOrPayload === 'object') {
    url = String(urlOrPayload.url || '')
    if (urlOrPayload.sha256 || urlOrPayload.hashes) {
      feedData = urlOrPayload
    }
  } else {
    url = String(urlOrPayload || '')
  }
  if (!feedData) {
    try {
      feedData = await loadUpdateFeed(readFeedUrl())
    } catch {
      feedData = null
    }
  }
  return applyDesktopUpdate(url, feedData)
})

/** Prefer platform-specific zip from feed.urls when present. */
function pickUpdateUrl(data) {
  if (!data) return ''
  const urls = data.urls && typeof data.urls === 'object' ? data.urls : {}
  if (process.platform === 'win32' && urls.win32) return String(urls.win32)
  if (process.platform === 'darwin' && urls.darwin) return String(urls.darwin)
  return String(data.url || '')
}

function winPsQuote(s) {
  return security.psQuote(s)
}

async function extractZip(zipPath, destDir) {
  if (process.platform === 'win32') {
    await execFilePromise('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath ${winPsQuote(zipPath)} -DestinationPath ${winPsQuote(destDir)} -Force`,
    ])
    return
  }
  await execFilePromise('unzip', ['-oq', zipPath, '-d', destDir])
}

/**
 * Download the desktop zip, replace this app, and relaunch.
 * macOS: replaces .app bundle. Windows: replaces install folder.
 * Falls back to opening the zip in Downloads if apply fails.
 */
async function applyDesktopUpdate(url, feedData) {
  if (!url) {
    return { ok: false, message: 'Missing update download URL.' }
  }
  if (!security.isAllowedUpdateUrl(url)) {
    return {
      ok: false,
      message:
        'Update download blocked — zip host is not on the allowlist.',
    }
  }
  const tmpRoot = path.join(
    app.getPath('temp'),
    `hmc-update-${Date.now()}`,
  )
  const zipPath = path.join(tmpRoot, 'HMC_Harvest_Manager_Update.zip')
  try {
    fs.mkdirSync(tmpRoot, { recursive: true })
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hmc:update-progress', {
        message: 'Downloading update…',
      })
    }
    await downloadFile(url, zipPath)

    const expected = security.expectedUpdateHash(feedData)
    const integrity = security.verifyUpdateFile(zipPath, expected)
    if (!integrity.ok) {
      try {
        fs.unlinkSync(zipPath)
      } catch {
        /* ignore */
      }
      return integrity
    }
    if (expected && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hmc:update-progress', {
        message: 'Update integrity verified (SHA-256).',
      })
    }

    // Prefer in-place install on macOS packaged app
    if (process.platform === 'darwin' && app.isPackaged) {
      await extractZip(zipPath, tmpRoot)
      // The zip folder stays HMC_Harvest_Manager_Desktop. The app file is
      // Simple Harvest.app. Older copies look for the previous file name
      // first, then any .app, so they can still install this one.
      const preferred = path.join(
        tmpRoot,
        'HMC_Harvest_Manager_Desktop',
        'Simple Harvest.app',
      )
      let newApp = preferred
      if (!fs.existsSync(newApp)) {
        newApp = findFileRecursive(tmpRoot, (name) =>
          name.endsWith('.app'),
        )
      }
      if (!newApp || !fs.existsSync(newApp)) {
        throw new Error('Update zip did not contain a macOS .app')
      }

      // …/AppName.app/Contents/MacOS/Executable → AppName.app
      const currentApp = path.resolve(process.execPath, '..', '..', '..')
      if (!currentApp.endsWith('.app')) {
        throw new Error(`Unexpected app path: ${currentApp}`)
      }
      macUpdate.assertAppReplaceable(currentApp)

      const installer = path.join(tmpRoot, 'install-hmc-update.sh')
      const script = macUpdate.buildInstallScript({
        appDst: currentApp,
        appSrc: newApp,
        pid: process.pid,
        logFile: macUpdateLogPath(),
        tmpRoot,
      })
      fs.writeFileSync(installer, script, 'utf8')
      fs.chmodSync(installer, 0o755)

      const { response } = await dialog.showMessageBox({
        type: 'info',
        buttons: ['Install & restart', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update ready',
        message: `Update downloaded. Install and restart ${APP_DISPLAY_NAME}?`,
        detail: `Current: ${APP_VERSION}\nThe app will quit briefly, replace itself, and reopen.`,
      })
      if (response !== 0) {
        return { ok: false, cancelled: true, message: 'Update cancelled.' }
      }

      stopGacBridgeProcess()
      const child = spawn('/bin/bash', [installer], {
        detached: true,
        stdio: 'ignore',
      })
      child.unref()
      setTimeout(() => app.exit(0), 300)
      return {
        ok: true,
        message: 'Installing update and restarting…',
      }
    }

    // Windows packaged app: replace install folder, relaunch .exe
    if (process.platform === 'win32' && app.isPackaged) {
      await extractZip(zipPath, tmpRoot)
      const preferredExe = findFileRecursive(
        tmpRoot,
        (name) => name === 'HMC Harvest Manager.exe',
      )
      if (!preferredExe || !fs.existsSync(preferredExe)) {
        throw new Error(
          'Update zip did not contain HMC Harvest Manager.exe (Windows build).',
        )
      }
      const newDir = path.dirname(preferredExe)
      const currentDir = path.dirname(process.execPath)
      const exeName = path.basename(process.execPath)
      const installer = path.join(tmpRoot, 'install-hmc-update.bat')
      const bat = `@echo off
setlocal
timeout /t 2 /nobreak >nul
set "SRC=${newDir.replace(/"/g, '')}"
set "DST=${currentDir.replace(/"/g, '')}"
robocopy "%SRC%" "%DST%" /E /IS /IT /R:2 /W:1 >nul
set "ERR=%ERRORLEVEL%"
if %ERR% GEQ 8 exit /b %ERR%
start "" "%DST%\\${exeName.replace(/"/g, '')}"
`
      fs.writeFileSync(installer, bat, 'utf8')

      const { response } = await dialog.showMessageBox({
        type: 'info',
        buttons: ['Install & restart', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update ready',
        message: `Update downloaded. Install and restart ${APP_DISPLAY_NAME}?`,
        detail: `Current: ${APP_VERSION}\nThe app will quit briefly, replace itself, and reopen.`,
      })
      if (response !== 0) {
        return { ok: false, cancelled: true, message: 'Update cancelled.' }
      }

      stopGacBridgeProcess()
      const child = spawn('cmd.exe', ['/c', installer], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      child.unref()
      setTimeout(() => app.exit(0), 300)
      return {
        ok: true,
        message: 'Installing update and restarting…',
      }
    }

    // Non-packaged / other OS fallback: save to Downloads
    const dest = path.join(
      app.getPath('downloads'),
      `HMC_Harvest_Manager_Update_${Date.now()}.zip`,
    )
    fs.copyFileSync(zipPath, dest)
    shell.showItemInFolder(dest)
    return {
      ok: true,
      message: `Downloaded to ${dest}. Unzip and replace the app, then reopen.`,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Update failed',
    }
  }
}

function macUpdateLogPath() {
  return path.join(app.getPath('logs'), 'update.log')
}

function execFilePromise(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message))
      else resolve(stdout)
    })
  })
}

function findFileRecursive(root, pred) {
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (pred(ent.name, full)) return full
        // Don't descend into .app bundles when searching for .app
        if (!ent.name.endsWith('.app')) stack.push(full)
      } else if (pred(ent.name, full)) {
        return full
      }
    }
  }
  return null
}

async function autoCheckAndOfferUpdate() {
  const feed = readFeedUrl()
  if (!feed || !mainWindow || mainWindow.isDestroyed()) return
  if (!security.isAllowedUpdateUrl(feed)) return
  try {
    const data = await loadUpdateFeed(feed)
    const updateUrl = pickUpdateUrl(data)
    if (
      !data?.version ||
      !updateUrl ||
      githubReleases.compareVersions(data.version, APP_VERSION) <= 0
    ) {
      return
    }
    if (!security.isAllowedUpdateUrl(updateUrl)) return
    const license = demoLicense.readStatus(app.getPath('userData'))
    mainWindow.webContents.send('hmc:update-available', {
      version: data.version,
      currentVersion: APP_VERSION,
      url: updateUrl,
      notes: data.notes || '',
      publishedAt: data.publishedAt || '',
      trialUrl: data.trialUrl || SITE_TRIAL_URL,
      sha256: security.expectedUpdateHash(data) || undefined,
      unlocked: Boolean(license && license.unlocked),
    })
  } catch {
    /* quiet on launch */
  }
}

/**
 * Compose (or send) an email with an HTML Progress Sheet attachment.
 * macOS → Apple Mail. Windows → Outlook if installed, else default mail + file.
 */
async function sendEmailHtml(payload) {
  const to = String(payload?.to || '').trim()
  const subject = String(payload?.subject || 'HMC Progress Sheet')
  const bodyText = String(payload?.bodyText || '')
  const html = String(payload?.html || '')
  const filename = String(payload?.filename || 'HMC_Progress_Sheet.html').replace(
    /[^\w.\-]+/g,
    '_',
  )
  const send = Boolean(payload?.send)
  // Emails that carry a password are sent as text only, so no copy is left in temp.
  const attach = payload?.attach !== false

  if (!to || !to.includes('@')) {
    return { ok: false, message: 'Grower email address is missing.' }
  }
  if (attach && !html.trim()) {
    return { ok: false, message: 'Progress Sheet HTML is empty.' }
  }

  const outDir = path.join(app.getPath('temp'), 'hmc-progress-email')
  const filePath = attach ? path.join(outDir, filename) : ''
  if (attach) {
    fs.mkdirSync(outDir, { recursive: true })
    fs.writeFileSync(filePath, html, 'utf8')
  }

  if (process.platform === 'win32') {
    try {
      const ps = `
$ol = New-Object -ComObject Outlook.Application
$mail = $ol.CreateItem(0)
$mail.To = ${winPsQuote(to)}
$mail.Subject = ${winPsQuote(subject)}
$mail.Body = ${winPsQuote(bodyText)}
${attach ? `$mail.Attachments.Add(${winPsQuote(filePath)}) | Out-Null` : ''}
${send ? '$mail.Send()' : '$mail.Display()'}
`
      await execFilePromise('powershell.exe', ['-NoProfile', '-Command', ps])
      return {
        ok: true,
        message: send
          ? `Sent Progress Sheet to ${to} (Outlook)`
          : `Opened Outlook draft for ${to}`,
        path: filePath,
      }
    } catch {
      const mailto =
        `mailto:${encodeURIComponent(to)}` +
        `?subject=${encodeURIComponent(subject)}` +
        `&body=${encodeURIComponent(
          attach ? `${bodyText}\n\n(Progress Sheet saved at: ${filePath} — attach that file)` : bodyText,
        )}`
      await security.openExternalSafe(mailto)
      if (attach) shell.showItemInFolder(filePath)
      return {
        ok: true,
        message: attach ? `Opened mail draft. Attach the Progress Sheet from ${filePath}` : `Opened mail draft for ${to}`,
        path: filePath,
      }
    }
  }

  if (process.platform !== 'darwin') {
    const mailto =
      `mailto:${encodeURIComponent(to)}` +
      `?subject=${encodeURIComponent(subject)}` +
      `&body=${encodeURIComponent(
        attach ? bodyText + '\n\n(Open attached Progress Sheet from: ' + filePath + ')' : bodyText,
      )}`
    await security.openExternalSafe(mailto)
    return {
      ok: true,
      message: attach ? `Opened mail draft. Attachment saved at ${filePath}` : `Opened mail draft for ${to}`,
      path: filePath,
    }
  }

  const esc = (s) =>
    String(s)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')

  const script = `
tell application "Mail"
  activate
  set newMessage to make new outgoing message with properties {subject:"${esc(subject)}", content:"${esc(bodyText)}", visible:${send ? 'false' : 'true'}}
  tell newMessage
    make new to recipient at end of to recipients with properties {address:"${esc(to)}"}
    ${attach ? `try
      make new attachment with properties {file name:POSIX file "${esc(filePath)}"} at after the last paragraph
    end try` : ''}
  end tell
  ${send ? 'delay 1\nsend newMessage' : ''}
end tell
`
  await new Promise((resolve, reject) => {
    execFile('osascript', ['-e', script], (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message))
      else resolve(stdout)
    })
  })

  return {
    ok: true,
    message: send
      ? `Sent Progress Sheet to ${to}`
      : `Opened Mail draft for ${to}`,
    path: filePath,
  }
}

ipcMain.handle('hmc:email-html', async (_e, payload) => {
  try {
    return await sendEmailHtml(payload)
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Email failed',
    }
  }
})

/**
 * Payment calendar invites: preview / email (.ics) / export folder.
 * Payload: { growers, contracts, companyProfile, growerId? }
 */
ipcMain.handle('hmc:payment-calendar-preview', (_e, payload) => {
  try {
    const built = paymentCalendar.buildPaymentInvites(payload || {})
    return {
      ok: true,
      inviteCount: built.inviteCount,
      growerCount: built.growerCount,
      recipients: built.recipients,
      summary: built.summary,
      invites: built.invites.map((inv) => ({
        title: inv.title,
        eventDate: inv.eventDate,
        payoutDueDate: inv.payoutDueDate,
        growerName: inv.growerName,
        contractName: inv.contractName,
        optionLabel: inv.optionLabel,
        filename: inv.filename,
      })),
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Preview failed',
    }
  }
})

/** Max individual .ics attachments (beyond this, attach a zip instead). */
const PAYMENT_CALENDAR_MAX_DIRECT_ATTACH = 12

function appleScriptEscape(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
}

/** AppleScript string with real line breaks via `return` (avoid JS-style \\n). */
function appleScriptStringWithReturns(s) {
  return String(s || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => `"${appleScriptEscape(line)}"`)
    .join(' & return & ')
}

function runOsascriptFile(scriptPath, timeoutMs = 60000, extraArgs = []) {
  return new Promise((resolve, reject) => {
    execFile(
      'osascript',
      [...extraArgs, scriptPath],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = String(stderr || err.message || 'osascript failed').trim()
          reject(new Error(msg || 'Mail automation failed'))
        } else resolve(stdout)
      },
    )
  })
}

function paymentCalendarDurableDir(stamp) {
  const tryRoots = [
    path.join(app.getPath('desktop'), 'HMC Payment Calendar Invites'),
    path.join(app.getPath('userData'), 'payment-calendar'),
  ]
  for (const root of tryRoots) {
    try {
      fs.mkdirSync(root, { recursive: true })
      const outDir = path.join(root, stamp)
      fs.mkdirSync(outDir, { recursive: true })
      return outDir
    } catch {
      /* try next */
    }
  }
  const fallback = path.join(app.getPath('temp'), 'hmc-payment-calendar', stamp)
  fs.mkdirSync(fallback, { recursive: true })
  return fallback
}

function buildPaymentCalendarBody(built, outDir, { attachKind, attached = false }) {
  const preview = built.invites.slice(0, 8).map(
    (inv) =>
      `- ${inv.eventDate}: ${inv.growerName} / ${inv.optionLabel} (due ${inv.payoutDueDate})`,
  )
  const more =
    built.inviteCount > preview.length
      ? `- ...and ${built.inviteCount - preview.length} more (see folder / zip)`
      : null
  let attachNote
  if (attached && attachKind === 'ics') {
    attachNote =
      'Attached: individual .ics reminders (10 days before each payout due date).'
  } else if (attachKind === 'zip') {
    attachNote =
      'Attach from Finder: HMC_Payment_Calendar_Invites.zip. Unzip, then double-click / drop into Calendar.'
  } else if (attachKind === 'ics') {
    attachNote =
      'Attach the .ics file(s) from Finder (folder opened). Reminders are 10 days before each payout due date.'
  } else {
    attachNote = `No attachments in this draft — .ics files are here:\n${outDir}`
  }
  return [
    built.summary,
    '',
    attachNote,
    'Reminder only — no dollar amounts.',
    '',
    ...preview,
    ...(more ? [more] : []),
    '',
    `Folder: ${outDir}`,
  ].join('\n')
}

/** Short body for mailto: (URL length limits). */
function buildPaymentCalendarMailtoBody(built, outDir, { attachKind, fileNames }) {
  const label =
    attachKind === 'zip'
      ? 'HMC_Payment_Calendar_Invites.zip'
      : (fileNames || []).slice(0, 4).join(', ') || '.ics file(s)'
  return [
    built.summary,
    '',
    `Attach from Finder: ${label}`,
    'Reminder only — no dollar amounts.',
    '',
    `Files: ${outDir}`,
  ].join('\n')
}

async function openPaymentCalendarMailto(to, subject, bodyText) {
  const mailto =
    `mailto:${encodeURIComponent(to)}` +
    `?subject=${encodeURIComponent(subject)}` +
    `&body=${encodeURIComponent(bodyText)}`
  const opened = await security.openExternalSafe(mailto)
  if (!opened?.ok) {
    throw new Error(opened?.message || 'Could not open mailto draft')
  }
}

async function openAutomationPrivacySettings() {
  if (process.platform !== 'darwin') return
  const urls = [
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Automation',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  ]
  for (const url of urls) {
    try {
      await shell.openExternal(url)
      return
    } catch {
      /* try next */
    }
  }
}

/**
 * Visible Mail draft via AppleScript.
 * Always creates a visible outgoing message first. Attachments are optional and
 * wrapped in `with timeout` so zip/ics attach cannot hang the app forever.
 * Returns stdout: "attached" | "skipped" | "failed:…".
 *
 * Note: NSSharingService (JXA) was removed as the primary path — from Electron,
 * performWithItems often returns success without ever showing a compose window.
 */
function writePaymentCalendarMailAppleScript(
  outDir,
  { recipients, subject, bodyText, attachPaths, send, attemptAttach },
) {
  const esc = appleScriptEscape
  const bodyExpr = appleScriptStringWithReturns(bodyText)
  const recipientScript = (recipients || [])
    .map(
      (email) =>
        `    make new to recipient at end of to recipients with properties {address:"${esc(email)}"}`,
    )
    .join('\n')
  const paths = attemptAttach ? attachPaths || [] : []
  const attachInner = paths
    .map(
      (fp) =>
        `        set attFile to (POSIX file "${esc(fp)}") as alias\n        make new attachment with properties {file name:attFile} at after the last paragraph`,
    )
    .join('\n')
  const attachBlock =
    paths.length > 0
      ? `  set attachStatus to "attached"
  try
    with timeout of 12 seconds
      tell newMessage
${attachInner}
      end tell
    end timeout
  on error errMsg number errNum
    set attachStatus to "failed:" & errNum & ":" & errMsg
  end try`
      : `  set attachStatus to "skipped"`
  const script = `tell application "Mail"
  activate
  set msgBody to ${bodyExpr}
  set newMessage to make new outgoing message with properties {subject:"${esc(subject)}", content:msgBody, visible:true}
  tell newMessage
${recipientScript}
  end tell
${attachBlock}
  ${send ? 'delay 1\nsend newMessage' : ''}
  return attachStatus
end tell
`
  const scriptPath = path.join(outDir, '_compose_mail.applescript')
  fs.writeFileSync(scriptPath, script, 'utf8')
  return scriptPath
}

async function revealPaymentCalendarFiles(outDir, filePaths, attachPaths, attachKind) {
  try {
    const reveal =
      attachKind === 'zip' && attachPaths?.[0]
        ? attachPaths[0]
        : filePaths?.[0] || null
    if (reveal) shell.showItemInFolder(reveal)
    else await shell.openPath(outDir)
  } catch {
    try {
      await shell.openPath(outDir)
    } catch {
      /* ignore */
    }
  }
}

async function alertPaymentCalendar({
  type = 'info',
  message,
  detail = '',
  buttons = ['OK'],
  defaultId = 0,
}) {
  try {
    const win =
      mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
    const result = await dialog.showMessageBox(win, {
      type,
      buttons: buttons.length ? buttons : ['OK'],
      defaultId,
      cancelId: 0,
      title: 'Payment calendar invites',
      message: String(message || 'Payment calendar'),
      detail: String(detail || ''),
    })
    return result
  } catch {
    /* ignore — never let dialog failure hide the IPC result */
    return { response: 0 }
  }
}

async function zipPaymentCalendarFiles(outDir, filePaths) {
  const zipPath = path.join(outDir, 'HMC_Payment_Calendar_Invites.zip')
  try {
    if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)
  } catch {
    /* ignore */
  }
  if (process.platform === 'win32') {
    // Compress only the .ics files (not the zip itself / helper scripts).
    const list = filePaths.map((fp) => winPsQuote(fp)).join(', ')
    const ps = `
$files = @(${list})
Compress-Archive -LiteralPath $files -DestinationPath ${winPsQuote(zipPath)} -Force
`
    await new Promise((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-Command', ps],
        { timeout: 90000 },
        (err, _stdout, stderr) => {
          if (err) reject(new Error(stderr || err.message || 'zip failed'))
          else resolve()
        },
      )
    })
    return zipPath
  }
  // zip from inside outDir so the archive only contains the .ics basenames.
  const names = filePaths.map((fp) => path.basename(fp))
  await new Promise((resolve, reject) => {
    execFile(
      'zip',
      ['-q', '-j', zipPath, ...names],
      { cwd: outDir, timeout: 60000 },
      (err, _stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message || 'zip failed'))
        else resolve()
      },
    )
  })
  return zipPath
}

/**
 * Compose Mail/Outlook with .ics for payment office recipients.
 *
 * macOS strategy (no Automation required for success):
 * 1. Write .ics to a durable Desktop folder (not only /var/folders temp).
 * 2. Optionally try Mail AppleScript for a visible draft + .ics attach when
 *    Automation (HMC → Mail) is already allowed.
 * 3. Otherwise open mailto: via shell.openExternal + reveal files in Finder.
 *    Never treat silent JXA/NSSharingService as success.
 * 4. Always surface a compose window and/or Finder + dialog — never silent.
 */
async function sendPaymentCalendarEmail(payload) {
  const built = paymentCalendar.buildPaymentInvites(payload || {})
  if (!built.inviteCount) {
    return { ok: false, message: built.summary }
  }
  if (!built.recipients.length) {
    return {
      ok: false,
      message:
        'No payment office or company email set. Add one under Company & Access.',
    }
  }

  const stamp = `${Date.now()}-${process.pid}`
  const outDir = paymentCalendarDurableDir(stamp)
  const filePaths = []
  for (const inv of built.invites) {
    const filePath = path.join(outDir, inv.filename)
    fs.writeFileSync(filePath, inv.ics, 'utf8')
    filePaths.push(filePath)
  }

  const useZip = filePaths.length > PAYMENT_CALENDAR_MAX_DIRECT_ATTACH
  let attachPaths = filePaths
  let attachKind = 'ics'
  if (useZip) {
    try {
      const zipPath = await zipPaymentCalendarFiles(outDir, filePaths)
      attachPaths = [zipPath]
      attachKind = 'zip'
    } catch (zipErr) {
      attachPaths = []
      attachKind = 'folder'
      console.warn(
        '[payment-calendar] zip failed:',
        zipErr instanceof Error ? zipErr.message : zipErr,
      )
    }
  }

  const to = built.recipients.join(', ')
  const subject = `Payment calendar invites (${built.inviteCount})`
  const send = Boolean(payload?.send)
  const fileNames = filePaths.map((fp) => path.basename(fp))
  const fileLabel = attachKind === 'zip' ? 'zip' : '.ics file(s)'

  /** mailto + Finder — works without controlling Mail via Automation. */
  const openMailtoAndFolder = async ({ reason, offerAutomationHelp = false }) => {
    const mailtoBody = buildPaymentCalendarMailtoBody(built, outDir, {
      attachKind,
      fileNames,
    })
    let mailtoOk = false
    try {
      await openPaymentCalendarMailto(to, subject, mailtoBody)
      mailtoOk = true
    } catch (mailtoErr) {
      console.warn(
        '[payment-calendar] mailto failed:',
        mailtoErr instanceof Error ? mailtoErr.message : mailtoErr,
      )
    }
    await revealPaymentCalendarFiles(outDir, filePaths, attachPaths, attachKind)

    const message = mailtoOk
      ? `Opened a mail draft to ${to}.`
      : `Could not open a mail draft${reason ? ` (${reason})` : ''}.`
    const detailParts = [
      `Attach the ${fileLabel} from Finder, then send.`,
      '',
      `Files saved to:\n${outDir}`,
    ]
    if (offerAutomationHelp) {
      detailParts.push(
        '',
        'Optional (auto-attach next time): System Settings → Privacy & Security → Automation → enable Mail for Simple Harvest.',
      )
    }
    const buttons = offerAutomationHelp
      ? ['OK', 'Open Automation Settings']
      : ['OK']
    const box = await alertPaymentCalendar({
      type: mailtoOk ? 'info' : 'warning',
      message,
      detail: detailParts.join('\n'),
      buttons,
      defaultId: 0,
    })
    if (offerAutomationHelp && box?.response === 1) {
      await openAutomationPrivacySettings()
    }
    return {
      ok: mailtoOk,
      message: `${message} Attach ${fileLabel} from ${outDir}`,
      summary: built.summary,
      paths: filePaths,
      folder: outDir,
      method: mailtoOk ? 'mailto-folder' : 'folder-only',
      needsManualAttach: true,
      fallback: !mailtoOk,
    }
  }

  if (attachKind === 'folder') {
    return openMailtoAndFolder({ reason: 'zip unavailable' })
  }

  if (process.platform === 'win32') {
    const bodyText = buildPaymentCalendarBody(built, outDir, {
      attachKind,
      attached: true,
    })
    try {
      const attachLines = attachPaths
        .map((fp) => `$mail.Attachments.Add(${winPsQuote(fp)}) | Out-Null`)
        .join('\n')
      const ps = `
$ol = New-Object -ComObject Outlook.Application
$mail = $ol.CreateItem(0)
$mail.To = ${winPsQuote(to)}
$mail.Subject = ${winPsQuote(subject)}
$mail.Body = ${winPsQuote(bodyText)}
${attachLines}
${send ? '$mail.Send()' : '$mail.Display()'}
`
      await new Promise((resolve, reject) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-Command', ps],
          { timeout: 90000 },
          (err, stdout, stderr) => {
            if (err) reject(new Error(stderr || err.message))
            else resolve(stdout)
          },
        )
      })
      return {
        ok: true,
        message: send
          ? `Sent ${built.inviteCount} calendar invite(s) to ${to}`
          : `Opened Outlook draft for ${to} (${attachKind === 'zip' ? 'zip of ' : ''}${built.inviteCount} .ics)`,
        summary: built.summary,
        paths: filePaths,
        folder: outDir,
      }
    } catch {
      return openMailtoAndFolder({
        reason: 'Outlook unavailable — use the mail draft and Finder folder',
      })
    }
  }

  if (process.platform !== 'darwin') {
    return openMailtoAndFolder({
      reason: 'Open the folder and attach the .ics / zip',
    })
  }

  // macOS: try Mail AppleScript attach only for a few individual .ics files.
  // Requires Automation (HMC → Mail). If denied/missing, fall back to mailto.
  const attemptAttach =
    attachKind === 'ics' &&
    attachPaths.length > 0 &&
    attachPaths.length <= PAYMENT_CALENDAR_MAX_DIRECT_ATTACH
  const bodyForMail = buildPaymentCalendarBody(built, outDir, {
    attachKind,
    attached: attemptAttach,
  })

  try {
    const scriptPath = writePaymentCalendarMailAppleScript(outDir, {
      recipients: built.recipients,
      subject,
      bodyText: bodyForMail,
      attachPaths,
      send,
      attemptAttach,
    })
    const stdout = String(
      (await runOsascriptFile(scriptPath, 25000)) || '',
    ).trim()
    const attached = stdout === 'attached' || stdout.startsWith('attached')
    const attachFailed = stdout.startsWith('failed')
    const skipped = stdout === 'skipped' || !attemptAttach

    if (attached) {
      return {
        ok: true,
        message: send
          ? `Sent ${built.inviteCount} calendar invite(s) to ${to}`
          : `Opened Mail draft for ${to} (${built.inviteCount} .ics attached)`,
        summary: built.summary,
        paths: filePaths,
        folder: outDir,
        method: 'applescript',
      }
    }

    // Draft visible but needs manual attach (zip / attach error) — reveal only,
    // do not also open mailto (would create a second draft).
    await revealPaymentCalendarFiles(outDir, filePaths, attachPaths, attachKind)
    const why = attachFailed
      ? `Mail opened a draft, but attaching failed (${stdout}).`
      : skipped && attachKind === 'zip'
        ? `Mail opened a draft for ${to}. Attach the zip of ${built.inviteCount} .ics from Finder (highlighted).`
        : `Mail opened a draft for ${to}. Attach the ${fileLabel} from Finder (highlighted).`
    await alertPaymentCalendar({
      type: 'info',
      message: why,
      detail: outDir,
    })
    return {
      ok: true,
      message: why,
      summary: built.summary,
      paths: filePaths,
      folder: outDir,
      method: 'applescript-manual-attach',
      needsManualAttach: true,
    }
  } catch (mailErr) {
    const errMsg = mailErr instanceof Error ? mailErr.message : String(mailErr)
    console.warn('[payment-calendar] Mail AppleScript failed:', errMsg)
  }

  // Automation denied / Mail scripting unavailable → mailto (no TCC needed).
  return openMailtoAndFolder({
    reason: 'Mail Automation unavailable',
    offerAutomationHelp: true,
  })
}

ipcMain.handle('hmc:payment-calendar-email', async (_e, payload) => {
  try {
    return await sendPaymentCalendarEmail(payload || {})
  } catch (e) {
    const message =
      e instanceof Error ? e.message : 'Payment calendar email failed'
    // Renderer also alerts on ok:false; dialog covers thrown/unexpected failures.
    await alertPaymentCalendar({ type: 'error', message })
    return { ok: false, message }
  }
})

ipcMain.handle('hmc:payment-calendar-export', async (_e, payload) => {
  try {
    const built = paymentCalendar.buildPaymentInvites(payload || {})
    if (!built.inviteCount) {
      return { ok: false, message: built.summary }
    }

    const stamp = new Date().toISOString().slice(0, 10)
    const defaultName = `HMC_Payment_Calendar_${stamp}`
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Choose folder for payment calendar .ics files',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Save .ics here',
      defaultPath: app.getPath('documents'),
    })
    if (canceled || !filePaths?.[0]) {
      return { ok: false, cancelled: true, message: 'Export cancelled.' }
    }

    const root = path.join(filePaths[0], defaultName)
    fs.mkdirSync(root, { recursive: true })
    let written = 0
    for (const inv of built.invites) {
      const abs = path.join(root, inv.filename)
      fs.writeFileSync(abs, inv.ics, 'utf8')
      written += 1
    }
    fs.writeFileSync(
      path.join(root, 'READ ME — Payment calendar invites.txt'),
      [
        built.summary,
        '',
        'Each .ics is an all-day reminder 10 days before the payout due date.',
        'Double-click a file (or drop the folder into Calendar) to add events.',
        'Reminder only — no dollar amounts.',
        '',
      ].join('\n'),
      'utf8',
    )

    const { response } = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Open folder', 'OK'],
      defaultId: 0,
      title: 'Payment calendar export',
      message: `Saved ${written} .ics file${written === 1 ? '' : 's'}.`,
      detail: root,
    })
    if (response === 0) {
      try {
        await shell.openPath(root)
      } catch {
        /* ignore */
      }
    }

    return {
      ok: true,
      message: `Saved ${written} .ics file${written === 1 ? '' : 's'} to ${root}`,
      summary: built.summary,
      folder: root,
      written,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Export failed',
    }
  }
})

function localIsoDate(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

async function runProgressEmailWorker() {
  if (companySync && !companySync.getEmailSenderEnabled()) {
    return {
      ok: true,
      skipped: true,
      message: 'This computer is not set to send scheduled emails.',
    }
  }
  const state = progressEmailSchedule.readState()
  if (!state || state.mode !== 'always') {
    return { ok: true, message: 'No always-mode schedule active.' }
  }
  const day = localIsoDate()
  const packages = Array.isArray(state.packages) ? state.packages : []
  const lastSent = { ...(state.lastSent || {}) }
  let sent = 0
  for (const pkg of packages) {
    const gid = String(pkg.growerId || '')
    if (!gid || lastSent[gid] === day) continue
    const res = await sendEmailHtml({ ...pkg, send: true })
    if (res.ok) {
      lastSent[gid] = day
      sent += 1
    }
  }
  progressEmailSchedule.writeState({ ...state, lastSent, lastWorkerRun: day })
  return {
    ok: true,
    message: `Worker sent ${sent} Progress Sheet email${sent === 1 ? '' : 's'}.`,
    sent,
    lastSent,
  }
}

ipcMain.handle('hmc:sync-progress-email-state', (_e, state) => {
  try {
    const p = progressEmailSchedule.writeState(state || {})
    return { ok: true, path: p }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Sync failed',
    }
  }
})

ipcMain.handle('hmc:get-progress-email-state', () => {
  return { ok: true, state: progressEmailSchedule.readState() }
})

ipcMain.handle('hmc:set-progress-email-schedule', async (_e, payload) => {
  try {
    const mode = String(payload?.mode || 'when_open')
    const sendTime = String(payload?.sendTime || '17:00')
    if (mode === 'always' && companySync && !companySync.getEmailSenderEnabled()) {
      await progressEmailSchedule.setProgressEmailSchedule('off', sendTime)
      return {
        ok: false,
        message: 'Enable "This computer sends scheduled emails" first so only one station sends grower emails.',
      }
    }
    return await progressEmailSchedule.setProgressEmailSchedule(mode, sendTime)
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Schedule failed',
    }
  }
})

ipcMain.handle('hmc:python-status', async () => {
  try {
    return await getPythonStatus()
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Python status failed',
    }
  }
})

ipcMain.handle('hmc:python-update', async (event) => {
  try {
    return await updateEmbeddedPython((msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('hmc:update-progress', { message: msg })
      }
      try {
        event.sender.send('hmc:update-progress', { message: msg })
      } catch {
        /* ignore */
      }
    })
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Python update failed',
    }
  }
})

ipcMain.handle('hmc:open-temp-file', async (_e, payload) => {
  try {
    const fileName = String(payload?.fileName || 'document.docx').replace(
      /[^\w.\- ()]+/g,
      '_',
    )
    if (!security.isAllowedTempOpenName(fileName)) {
      return { ok: false, message: 'Only documents (Word, PDF, Excel, text) can be opened this way.' }
    }
    const base64 = String(payload?.base64 || '')
    if (!base64) return { ok: false, message: 'No file data.' }
    const dir = path.join(os.tmpdir(), 'hmc-harvest-manager')
    fs.mkdirSync(dir, { recursive: true })
    const dest = path.join(dir, fileName)
    fs.writeFileSync(dest, Buffer.from(base64, 'base64'))
    const err = await shell.openPath(dest)
    if (err) return { ok: false, message: err }
    return { ok: true, path: dest }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not open file',
    }
  }
})

/**
 * Read the Word contract template from the packaged app disk.
 * Renderer fetch() of file:// templates fails under Electron webSecurity —
 * this is the reliable path for View / Print / Download contract.
 */
ipcMain.handle('hmc:read-contract-template', async () => {
  const name = '2026_HMC_Contract.docx'
  const candidates = [
    path.join(__dirname, '..', 'dist', 'templates', name),
    path.join(__dirname, '..', 'public', 'templates', name),
    // Packaged layouts occasionally nest resources differently
    path.join(process.resourcesPath || '', 'app', 'dist', 'templates', name),
    path.join(process.resourcesPath || '', 'app', 'public', 'templates', name),
  ]
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) {
        return {
          ok: true,
          base64: fs.readFileSync(p).toString('base64'),
          path: p,
        }
      }
    } catch {
      /* try next */
    }
  }
  return {
    ok: false,
    message: `Word contract template missing (${name}). Reinstall the desktop app.`,
  }
})

/**
 * Match a user-entered printer name to an Electron/CUPS printer.
 * Accepts display name ("Star TSP743II (STR_T-001) 2") or queue
 * ("Star_TSP743II__STR_T_001__2").
 */
function resolvePrinterName(requested, printers) {
  const raw = String(requested || '').trim()
  if (!raw) return null
  const list = Array.isArray(printers) ? printers : []
  const lower = raw.toLowerCase()
  const exact = list.find((p) => String(p.name || '') === raw)
  if (exact) return exact.name
  const ci = list.find((p) => String(p.name || '').toLowerCase() === lower)
  if (ci) return ci.name
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
  const want = norm(raw)
  const fuzzy = list.find((p) => {
    const n = norm(p.name)
    return n === want || n.includes(want) || want.includes(n)
  })
  if (fuzzy) return fuzzy.name
  // CUPS queue → display name often differs only by _ vs spaces/parens
  const cupsish = list.find((p) => norm(p.name) === want.replace(/_/g, ''))
  return cupsish ? cupsish.name : null
}

function cupsQueueFromPrinterName(name) {
  // Prefer exact CUPS queue when the display name maps cleanly.
  const display = String(name || '').trim()
  try {
    const out = execFileSync('lpstat', ['-a'], { encoding: 'utf8' })
      .split('\n')
      .map((l) => l.split(/\s+/)[0])
      .filter(Boolean)
    const exact = out.find((q) => q === display)
    if (exact) return exact
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
    const want = norm(display)
    // Prefer exact normalized match, then longest queue whose norm equals/contains
    // want (so "...T_001__2" wins over "...T_001_" for display "... 2").
    const scored = out
      .map((q) => {
        const n = norm(q)
        let score = 0
        if (n === want) score = 1000 + n.length
        else if (want === n) score = 1000 + n.length
        else if (n.startsWith(want) || want.startsWith(n))
          score = 100 + Math.min(n.length, want.length)
        else if (n.includes(want) || want.includes(n))
          score = 10 + Math.min(n.length, want.length)
        return { q, score, n }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.n.length - a.n.length)
    if (scored[0]) return scored[0].q
  } catch {
    /* ignore */
  }
  // Fallback: turn "Star TSP743II (STR_T-001) 2" into CUPS-ish queue
  return display.replace(/\s+/g, '_').replace(/[()]/g, '_').replace(/_+/g, '_')
}

ipcMain.handle('hmc:list-printers', async () => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, printers: [], message: 'No window' }
    }
    const printers = await mainWindow.webContents.getPrintersAsync()
    return {
      ok: true,
      printers: (printers || []).map((p) => ({
        name: p.name,
        displayName: p.displayName || p.name,
        isDefault: !!p.isDefault,
      })),
    }
  } catch (e) {
    return {
      ok: false,
      printers: [],
      message: e instanceof Error ? e.message : 'Could not list printers',
    }
  }
})

function starCupsDriverInstalled() {
  try {
    return (
      fs.existsSync(
        '/Library/Printers/PPDs/Contents/Resources/tsp700II.ppd.gz',
      ) &&
      fs.existsSync('/usr/libexec/cups/filter/rastertostarlm')
    )
  } catch {
    return false
  }
}

function bundledStarCupsPkgPath() {
  const candidates = [
    path.join(__dirname, '..', 'vendor', 'star-cups-driver', 'starcupsdrv-hmc.pkg'),
    path.join(
      process.resourcesPath || '',
      'app',
      'vendor',
      'star-cups-driver',
      'starcupsdrv-hmc.pkg',
    ),
    path.join(
      process.resourcesPath || '',
      'vendor',
      'star-cups-driver',
      'starcupsdrv-hmc.pkg',
    ),
  ]
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c
  }
  return null
}

/** Install bundled Star CUPS driver via macOS installer (admin password prompt). */
async function ensureStarCupsDriver(steps) {
  if (starCupsDriverInstalled()) {
    steps.push('Star CUPS driver already installed (tsp700II)')
    return { ok: true }
  }
  const pkg = bundledStarCupsPkgPath()
  if (!pkg) {
    return {
      ok: false,
      message:
        'Star CUPS driver is not installed and the bundled installer is missing from this app build. Download CUPS Driver for macOS from starmicronics.com, install it, then try Setup again.',
    }
  }
  steps.push(`Installing bundled Star CUPS driver from ${path.basename(pkg)}…`)
  try {
    // Triggers the macOS admin password dialog.
    await new Promise((resolve, reject) => {
      const escaped = pkg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      const script = `do shell script "installer -pkg " & quoted form of "${escaped}" & " -target /" with administrator privileges`
      execFile('osascript', ['-e', script], { timeout: 300000 }, (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message))
        else resolve(stdout)
      })
    })
    if (!starCupsDriverInstalled()) {
      return {
        ok: false,
        message:
          'Driver installer finished but tsp700II PPD was not found. Try installing Star CUPS Driver for macOS manually, then run Setup again.',
      }
    }
    steps.push('Star CUPS driver installed')
    return { ok: true }
  } catch (e) {
    return {
      ok: false,
      message: `Could not install Star CUPS driver (admin approval required): ${
        e instanceof Error ? e.message : e
      }`,
    }
  }
}

/** If USB Star is present but has no queue, add one with the TSP700II PPD. */
function ensureStarUsbQueue(steps) {
  try {
    const devices = execFileSync('lpinfo', ['-v'], { encoding: 'utf8' })
    const starUsb = String(devices)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^direct usb:\/\//i.test(l) && /Star|TSP/i.test(l))
      .map((l) => l.replace(/^direct\s+/i, '').trim())
    if (!starUsb.length) {
      steps.push('No USB Star device visible yet — plug in the TSP743II if needed')
      return
    }
    let uriOut = ''
    try {
      uriOut = execFileSync('lpstat', ['-v'], { encoding: 'utf8' })
    } catch {
      uriOut = ''
    }
    const haveStarQueue = /Star|TSP7/i.test(uriOut)
    if (haveStarQueue) return

    const uri = starUsb[0]
    const ppd = '/Library/Printers/PPDs/Contents/Resources/tsp700II.ppd.gz'
    const queue = 'Star_TSP700II_HMC'
    execFileSync(
      'lpadmin',
      ['-p', queue, '-E', '-v', uri, '-P', ppd, '-o', 'printer-is-shared=false'],
      { encoding: 'utf8' },
    )
    steps.push(`Created CUPS queue ${queue} for ${uri}`)
  } catch (e) {
    steps.push(
      `Could not auto-create CUPS queue: ${e instanceof Error ? e.message : e}`,
    )
  }
}

/**
 * One-click Star label printer setup for a new Mac:
 * install bundled CUPS driver if needed, find/create best Star/TSP queue,
 * enable it, set label defaults, enable BM detect, return printer name.
 */
async function setupLabelPrinter() {
  const steps = []
  try {
    const drv = await ensureStarCupsDriver(steps)
    if (!drv.ok) {
      return { ok: false, message: drv.message, steps }
    }

    ensureStarUsbQueue(steps)

    let uriOut = ''
    try {
      uriOut = execFileSync('lpstat', ['-v'], { encoding: 'utf8' })
    } catch (e) {
      return {
        ok: false,
        message:
          'Could not list CUPS printers after driver setup. Plug in the Star TSP743II by USB, then try again.',
        steps,
      }
    }

    /** @type {{ queue: string, uri: string, score: number }[]} */
    const candidates = []
    for (const line of String(uriOut).split('\n')) {
      // device for QueueName: uri
      const m = line.match(/^device for\s+(\S+):\s+(\S+)/i)
      if (!m) continue
      const queue = m[1]
      const uri = m[2]
      const blob = `${queue} ${uri}`.toLowerCase()
      if (!/star|tsp7|tsp743|tsp700/.test(blob)) continue
      let score = queue.length
      if (/star/.test(uri.toLowerCase())) score += 1000
      if (/__2$|_2$/.test(queue)) score += 100
      // Prefer USB location that is not the tiny FTDI-ish 100000 slot
      if (/location=1100000|location=11/.test(uri)) score += 50
      if (/location=100000([^0]|$)/.test(uri) && !/star/i.test(uri)) score -= 500
      candidates.push({ queue, uri, score })
    }
    candidates.sort((a, b) => b.score - a.score)

    if (!candidates.length) {
      return {
        ok: false,
        message:
          'Star CUPS driver is ready, but no Star TSP printer queue was found. Connect the TSP743II by USB, wait a few seconds, then click Setup again.',
        steps,
      }
    }

    const best = candidates[0]
    steps.push(`Selected CUPS queue ${best.queue}`)

    // Enable / accept the chosen queue; leave others that look like stale Star dupes disabled.
    try {
      execFileSync('cupsenable', [best.queue], { encoding: 'utf8' })
      execFileSync('cupsaccept', [best.queue], { encoding: 'utf8' })
      steps.push('Enabled queue (cupsenable / cupsaccept)')
    } catch (e) {
      steps.push(
        `Could not enable queue automatically: ${e instanceof Error ? e.message : e}`,
      )
    }

    for (const other of candidates.slice(1)) {
      // Only auto-disable clear duplicates of the same Star product with a worse score
      if (!/star|tsp/i.test(other.queue)) continue
      try {
        execFileSync('cupsdisable', [other.queue], { encoding: 'utf8' })
        steps.push(`Disabled duplicate queue ${other.queue}`)
      } catch {
        /* ignore */
      }
    }

    // Label-friendly CUPS defaults (match our silent print path).
    try {
      execFileSync(
        'lpoptions',
        [
          '-p',
          best.queue,
          '-o',
          'PageSize=X80MMY50MM',
          '-o',
          'PageType=0Variable',
          '-o',
          'TopSearch=0Disable',
          '-o',
          'PageCutType=0NoCutPage',
          '-o',
          'DocCutType=0NoCutDoc',
        ],
        { encoding: 'utf8' },
      )
      steps.push('Set Variable / TopSearch-off / no DocCut defaults')
    } catch (e) {
      steps.push(
        `lpoptions warning: ${e instanceof Error ? e.message : e}`,
      )
    }

    // Memory switch: start-position / black-mark detect ON (MSW1 n2=1).
    // Takes effect after the user power-cycles the printer once.
    try {
      const outDir = path.join(app.getPath('temp'), 'hmc-labels')
      fs.mkdirSync(outDir, { recursive: true })
      const bmFile = path.join(outDir, `bm_on_${Date.now()}.bin`)
      fs.writeFileSync(
        bmFile,
        Buffer.from([
          0x1b,
          0x23,
          0x31,
          0x2c,
          0x30,
          0x31,
          0x30,
          0x30,
          0x0a,
          0x00, // ESC # 1,0100 LF NUL
        ]),
      )
      await execFilePromise('lp', ['-d', best.queue, '-o', 'raw', bmFile])
      steps.push(
        'Sent Black Mark Detect = Valid (power-cycle the printer once to apply)',
      )
    } catch (e) {
      steps.push(
        `BM memory-switch warning: ${e instanceof Error ? e.message : e}`,
      )
    }

    // Prefer Electron's display name for the queue so silent print resolves cleanly.
    let printerName = best.queue
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        const printers = await mainWindow.webContents.getPrintersAsync()
        const star = (printers || [])
          .filter((p) => /star|tsp/i.test(String(p.name || '')))
          .sort((a, b) => String(b.name).length - String(a.name).length)
        const match =
          star.find((p) => cupsQueueFromPrinterName(p.name) === best.queue) ||
          star[0]
        if (match?.name) printerName = match.name
      }
    } catch {
      /* keep CUPS queue name */
    }
    steps.push(`Printer name for app: ${printerName}`)

    return {
      ok: true,
      printerName,
      queue: best.queue,
      uri: best.uri,
      message: `Label printer ready: ${printerName}. Power the Star off and on once so Black Mark Detect stays Valid, then print a test label.`,
      steps,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Setup failed',
      steps,
    }
  }
}

ipcMain.handle('hmc:setup-label-printer', async () => setupLabelPrinter())

ipcMain.handle('hmc:print-html', async (_e, payload) => {
  // Sample labels: lay out at the real page size, make a one-page PDF, then lp to CUPS (Star-safe).
  // Windows has no lp, so it prints the same laid-out page through the system print path.
  const html = String(payload?.html || '')
  const requestedName = String(payload?.deviceName || '').trim()
  if (!html.trim()) {
    return { ok: false, message: 'Nothing to print.' }
  }
  const widthIn = Number(payload?.pageWidthIn)
  const heightIn = Number(payload?.pageHeightIn)
  const hasSize =
    Number.isFinite(widthIn) &&
    Number.isFinite(heightIn) &&
    widthIn > 0 &&
    heightIn > 0
  const cutAfterLabel = payload?.cutAfterLabel !== false

  const win = new BrowserWindow({
    show: false,
    webPreferences: security.secureWebPreferences({
      overrides: { offscreen: true, preload: undefined },
    }),
  })
  try {
    await win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    )

    let printers = []
    try {
      printers = await win.webContents.getPrintersAsync()
    } catch {
      printers = []
    }
    const resolved = requestedName
      ? resolvePrinterName(requestedName, printers)
      : printers.find((p) => p.isDefault)?.name || printers[0]?.name || null

    // lp and lpstat are CUPS tools (macOS, Linux). Windows has neither, so it goes
    // straight to the system print path below with the same page size.
    if (hasSize && process.platform !== 'win32') {
      const star = labelPrint.starMedia(widthIn, heightIn)
      const { media } = star
      // The PDF page is exactly the Star media, so CUPS has nothing to scale, crop or split.
      const page = labelPrint.mediaPageIn(star)
      const made = await labelPrint.renderOneLabelPdf(win.webContents, page.widthIn, page.heightIn)
      if (!made.ok) return { ok: false, message: made.message, fit: made.fit }
      const { pdf, pages: pdfPages, layoutPages } = made
      if (pdfPages !== 1) {
        return { ok: false, message: `The label made ${pdfPages} pages, so nothing was sent to the printer.`, pdfPages, layoutPages }
      }
      const outDir = path.join(app.getPath('temp'), 'hmc-labels')
      fs.mkdirSync(outDir, { recursive: true })
      const printPdf = path.join(outDir, `label_${Date.now()}.pdf`)
      fs.writeFileSync(printPdf, pdf)

      const queue = cupsQueueFromPrinterName(
        resolved || requestedName || 'Star_TSP743II__STR_T_001__2',
      )

      try {
        // Wait until queue has no jobs (PDF or raw).
        const waitIdle = async () => {
          const start = Date.now()
          while (Date.now() - start < 20000) {
            try {
              const stdout = await execFilePromise('lpstat', ['-o', queue])
              if (!String(stdout || '').trim()) return
            } catch {
              return
            }
            await new Promise((r) => setTimeout(r, 250))
          }
        }

        // Stable path (full text + cut in gap): Variable, TopSearch off, immediate
        // partial cut. No BM toggle / reverse / FF — those caused ERROR / blanks /
        // mid-label cuts. Vertical position: nudge via CSS only (see label HTML).
        await execFilePromise('lp', [
          '-d',
          queue,
          '-P',
          '1',
          '-o',
          `PageSize=${media}`,
          '-o',
          'PageType=0Variable',
          '-o',
          'TopSearch=0Disable',
          '-o',
          'PageCutType=0NoCutPage',
          '-o',
          'DocCutType=0NoCutDoc',
          '-o',
          'fit-to-page=false',
          '-o',
          'page-ranges=1',
          printPdf,
        ])
        await waitIdle()

        if (cutAfterLabel) {
          try {
            const cutFile = path.join(outDir, `cut_${Date.now()}.bin`)
            fs.writeFileSync(
              cutFile,
              Buffer.from([
                0x1b,
                0x64,
                0x01, // ESC d 1 — partial cut now, no feed
              ]),
            )
            await execFilePromise('lp', ['-d', queue, '-o', 'raw', cutFile])
          } catch {
            /* cut pulse best-effort */
          }
        }
        return {
          ok: true,
          message: `Printed ${pdfPages} label (${pdfPages} page) to ${queue} (${media}, ${page.widthIn}×${page.heightIn} in, layoutPages=${layoutPages}, cutCommand=${cutAfterLabel ? 'sent' : 'off'}${made.fit?.scale && made.fit.scale < 1 ? `, shrunk to ${Math.round(made.fit.scale * 100)}%` : ''})`,
          printer: queue,
          media,
          pdfPath: printPdf,
          pdfPages,
          layoutPages,
          pageBoxes: made.boxes,
          fit: made.fit,
        }
      } catch (lpErr) {
        // Fall through to Chromium print with resolved name
        try {
          appendBridgeLog(
            `lp label failed: ${lpErr instanceof Error ? lpErr.message : lpErr}`,
          )
        } catch {
          /* ignore */
        }
      }
    }

    if (requestedName && !resolved) {
      const names = printers.map((p) => p.name).join(', ')
      return {
        ok: false,
        message: `Printer name is invalid. Use an exact name from the system list${names ? `: ${names}` : ''}.`,
      }
    }

    // The silent print path (Windows, and the fallback if lp failed). Same layout and fit check;
    // the PDF is only made to count the pages, and print() is told to send page 1 only.
    let pages = null
    let layoutPages = null
    let fit = null
    if (hasSize) {
      const made = await labelPrint.renderOneLabelPdf(win.webContents, widthIn, heightIn)
      if (!made.ok) return { ok: false, message: made.message, fit: made.fit }
      pages = made.pages
      layoutPages = made.layoutPages
      fit = made.fit
    }
    await new Promise((resolve, reject) => {
      win.webContents.print(
        labelPrint.silentPrintOptions({
          deviceName: resolved,
          silent: Boolean(resolved),
          widthIn: hasSize ? widthIn : undefined,
          heightIn: hasSize ? heightIn : undefined,
        }),
        (success, failureReason) => {
          if (!success) reject(new Error(failureReason || 'Print failed'))
          else resolve(undefined)
        },
      )
    })
    return {
      ok: true,
      message: resolved
        ? `Printed to ${resolved}${pages ? ` (1 page sent, layoutPages=${layoutPages})` : ''}`
        : 'Print dialog completed',
      pdfPages: pages,
      layoutPages,
      fit,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Print failed',
    }
  } finally {
    win.destroy()
  }
})

/**
 * Write an export package to a user-chosen folder on disk.
 * files: [{ relativePath, content }]
 */
ipcMain.handle('hmc:export-to-folder', async (_e, files) => {
  try {
    const list = Array.isArray(files) ? files : []
    if (!list.length) {
      return { ok: false, message: 'Nothing to export.' }
    }

    const stamp = new Date().toISOString().slice(0, 10)
    const defaultName = `HMC_Document_Export_${stamp}`
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Choose folder for Simple Harvest export',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Export here',
      defaultPath: app.getPath('documents'),
    })
    if (canceled || !filePaths?.[0]) {
      return { ok: false, cancelled: true, message: 'Export cancelled.' }
    }

    const root = path.join(filePaths[0], defaultName)
    fs.mkdirSync(root, { recursive: true })

    let written = 0
    for (const f of list) {
      const rel = String(f?.relativePath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
      if (!rel || rel.includes('..')) continue
      const abs = path.join(root, ...rel.split('/'))
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, String(f.content ?? ''), 'utf8')
      written += 1
    }

    const { response } = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Open folder', 'OK'],
      defaultId: 0,
      title: 'Export complete',
      message: `Saved ${written} file${written === 1 ? '' : 's'} outside the app.`,
      detail: root,
    })
    if (response === 0) {
      shell.openPath(root)
    }

    return {
      ok: true,
      message: `Exported ${written} files to ${root}`,
      folder: root,
      written,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Export failed',
    }
  }
})

// —— Dual GAC bridge: background python listener + CSV watch ——

function gacReadingsPath() {
  return (
    process.env.HMC_GAC_READINGS ||
    path.join(os.homedir(), 'hmc-gac-bridge', 'readings.csv')
  )
}

/** @type {import('child_process').ChildProcess | null} */
let gacBridgeProc = null
let gacBridgeRestartTimer = null
let gacBridgeStopping = false
let gacBridgeLog = ''

/** @type {number} */
let gacCsvOffset = 0
/** @type {ReturnType<typeof setInterval> | null} */
let gacWatchTimer = null
/** @type {{ A: boolean, B: boolean, path: string, lastError?: string, bridgeRunning?: boolean, bridgePid?: number | null, bridgeLog?: string }} */
let gacStatus = {
  A: false,
  B: false,
  path: '',
  bridgeRunning: false,
  bridgePid: null,
  bridgeLog: '',
}

function resolveGacScript() {
  const candidates = [
    path.join(__dirname, 'gac_listen.py'),
    path.join(__dirname, '..', 'scripts', 'gac_listen.py'),
    path.join(process.resourcesPath || '', 'gac_listen.py'),
    path.join(os.homedir(), 'hmc-gac-bridge', 'gac_listen.py'),
  ]
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c
  }
  return null
}

function appendBridgeLog(line) {
  const text = String(line || '').trim()
  if (!text) return
  gacBridgeLog = `${text}\n${gacBridgeLog}`.slice(0, 2000)
  gacStatus.bridgeLog = gacBridgeLog.split('\n')[0] || ''
}

async function startGacBridgeProcess() {
  if (gacBridgeProc) return
  gacBridgeStopping = false
  const script = resolveGacScript()
  if (!script) {
    gacStatus.lastError =
      'gac_listen.py missing from app — reinstall desktop package'
    gacStatus.bridgeRunning = false
    return
  }

  // Keep a copy in ~/hmc-gac-bridge for inspection / fallback
  try {
    const dir = path.join(os.homedir(), 'hmc-gac-bridge')
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(script, path.join(dir, 'gac_listen.py'))
  } catch {
    /* optional */
  }

  const py = await resolvePython()
  const serial = await ensurePyserial(py)
  if (!serial.ok || !serial.py) {
    gacStatus.lastError =
      'Embedded Python runtime missing or pyserial failed. Open Company & Access → Embedded Python, or Help → Updates, then try Restart GAC bridge.'
    gacStatus.bridgeRunning = false
    return
  }

  try {
    gacBridgeProc = spawn(
      serial.py.cmd,
      [...serial.py.prefix, '-u', script],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
        windowsHide: true,
      },
    )
  } catch (e) {
    gacStatus.lastError =
      e instanceof Error ? e.message : 'Failed to start GAC bridge'
    gacStatus.bridgeRunning = false
    gacBridgeProc = null
    return
  }

  gacStatus.bridgeRunning = true
  gacStatus.bridgePid = gacBridgeProc.pid || null
  gacStatus.lastError = undefined
  appendBridgeLog(`GAC bridge started (pid ${gacBridgeProc.pid})`)

  gacBridgeProc.stdout?.on('data', (buf) => {
    appendBridgeLog(buf.toString('utf8'))
  })
  gacBridgeProc.stderr?.on('data', (buf) => {
    appendBridgeLog(buf.toString('utf8'))
  })
  gacBridgeProc.on('exit', (code, signal) => {
    gacStatus.bridgeRunning = false
    gacStatus.bridgePid = null
    gacBridgeProc = null
    appendBridgeLog(`GAC bridge exited (${signal || code})`)
    if (!gacBridgeStopping) {
      gacStatus.lastError = 'GAC bridge stopped — restarting…'
      if (gacBridgeRestartTimer) clearTimeout(gacBridgeRestartTimer)
      gacBridgeRestartTimer = setTimeout(() => {
        void startGacBridgeProcess()
      }, 3000)
    }
  })
}

function stopGacBridgeProcess() {
  gacBridgeStopping = true
  if (gacBridgeRestartTimer) {
    clearTimeout(gacBridgeRestartTimer)
    gacBridgeRestartTimer = null
  }
  if (gacBridgeProc && !gacBridgeProc.killed) {
    try {
      gacBridgeProc.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
  gacBridgeProc = null
  gacStatus.bridgeRunning = false
  gacStatus.bridgePid = null
}

function parseGacCsvChunk(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  const readings = []
  for (const line of lines) {
    if (line.startsWith('received_at') || line.startsWith('sample_id')) continue
    // Full logger row: received_at,gac_unit,date,time,product,issue_id,sample_id,...
    const cols = []
    let cur = ''
    let q = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        q = !q
        continue
      }
      if (ch === ',' && !q) {
        cols.push(cur)
        cur = ''
        continue
      }
      cur += ch
    }
    cols.push(cur)
    if (cols.length < 12) continue
    const moisture = Number(String(cols[9]).replace(/[^0-9.]/g, ''))
    const tw = Number(String(cols[10]).replace(/[^0-9.]/g, ''))
    const sampleId = String(cols[6] || '').trim()
    if (!sampleId || !(moisture > 0) || !(tw > 0)) continue
    readings.push({
      id: `gac_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      receivedAt: cols[0] || new Date().toISOString(),
      gacUnit: cols[1] || 'GAC',
      date: cols[2] || '',
      time: cols[3] || '',
      product: cols[4] || '',
      issueId: cols[5] || '',
      sampleId,
      userId: cols[7] || '',
      customerId: cols[8] || '',
      moisturePct: moisture,
      testWeightLbsBu: tw,
      temperatureF: Number(String(cols[11]).replace(/[^0-9.]/g, '')) || 0,
      raw: cols[12] || line,
      status: 'pending',
    })
  }
  return readings
}

function pollGacCsv() {
  const file = gacReadingsPath()
  gacStatus.path = file
  try {
    if (!fs.existsSync(file)) {
      gacStatus.A = false
      gacStatus.B = false
      if (!gacStatus.bridgeRunning) {
        gacStatus.lastError =
          'Waiting for GAC bridge… (starts automatically with the app)'
      }
      return
    }
    const stat = fs.statSync(file)
    if (stat.size < gacCsvOffset) gacCsvOffset = 0
    if (stat.size === gacCsvOffset) return
    const fd = fs.openSync(file, 'r')
    const len = stat.size - gacCsvOffset
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, gacCsvOffset)
    fs.closeSync(fd)
    gacCsvOffset = stat.size
    const chunk = buf.toString('utf8')
    const readings = parseGacCsvChunk(chunk)
    for (const r of readings) {
      if (String(r.gacUnit).includes('A')) gacStatus.A = true
      if (String(r.gacUnit).includes('B')) gacStatus.B = true
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('hmc:gac-reading', r)
      }
    }
    gacStatus.lastError = undefined
  } catch (e) {
    gacStatus.lastError = e instanceof Error ? e.message : String(e)
  }
}

function startGacCsvWatcher() {
  const file = gacReadingsPath()
  gacStatus.path = file
  try {
    if (fs.existsSync(file)) {
      // Start at EOF so we only ingest new samples after the app opens
      gacCsvOffset = fs.statSync(file).size
    }
  } catch {
    gacCsvOffset = 0
  }
  if (gacWatchTimer) clearInterval(gacWatchTimer)
  gacWatchTimer = setInterval(pollGacCsv, 1000)
  // Also watch for create/truncate
  try {
    const dir = path.dirname(file)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    fs.watch(dir, { persistent: false }, (_evt, name) => {
      if (!name || String(name).includes('readings.csv')) pollGacCsv()
    })
  } catch {
    /* watch optional */
  }
}

ipcMain.handle('hmc:gac-status', () => ({
  ...gacStatus,
  bridgeRunning: Boolean(gacBridgeProc && !gacBridgeProc.killed),
  bridgePid: gacBridgeProc?.pid || null,
  readingsPath: gacReadingsPath(),
  bridgeRunningHint: gacStatus.bridgeRunning
    ? 'GAC bridge running (embedded Python + pyserial inside the app)'
    : 'GAC bridge starts with the app using the embedded Python runtime',
  platform: process.platform,
}))

ipcMain.handle('hmc:gac-restart-bridge', async () => {
  stopGacBridgeProcess()
  await startGacBridgeProcess()
  return {
    ok: Boolean(gacBridgeProc),
    message: gacBridgeProc
      ? 'GAC bridge restarted'
      : gacStatus.lastError || 'Could not start GAC bridge',
    ...gacStatus,
  }
})

ipcMain.handle('hmc:gac-import-csv', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Import GAC readings.csv',
    properties: ['openFile'],
    filters: [{ name: 'CSV', extensions: ['csv'] }],
    defaultPath: gacReadingsPath(),
  })
  if (canceled || !filePaths?.[0]) {
    return { ok: false, cancelled: true, message: 'Import cancelled.', readings: [] }
  }
  try {
    const text = fs.readFileSync(filePaths[0], 'utf8')
    const readings = parseGacCsvChunk(text)
    return {
      ok: true,
      message: `Imported ${readings.length} reading${readings.length === 1 ? '' : 's'}.`,
      readings,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Import failed',
      readings: [],
    }
  }
})

ipcMain.handle('hmc:gac-reveal-folder', async () => {
  const dir = path.dirname(gacReadingsPath())
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  await shell.openPath(dir)
  return { ok: true, path: dir }
})

/**
 * Thin lab CSV parse for silage moisture UI (tomorrow).
 * Payload: string path, or { path }, or omit to open a file dialog.
 * Does not change GAC / HMC intake flows.
 */
ipcMain.handle('hmc:lab-moisture-parse', async (_e, payload) => {
  try {
    let filePath =
      typeof payload === 'string'
        ? payload
        : payload && typeof payload.path === 'string'
          ? payload.path
          : ''
    filePath = String(filePath || '').trim()
    if (!filePath) {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: 'Import lab moisture CSV',
        properties: ['openFile'],
        filters: [{ name: 'CSV', extensions: ['csv', 'CSV'] }],
      })
      if (canceled || !filePaths?.[0]) {
        return { ok: false, cancelled: true, message: 'Import cancelled.', samples: [], warnings: [] }
      }
      filePath = filePaths[0]
    }
    if (!fs.existsSync(filePath)) {
      return {
        ok: false,
        message: `File not found: ${filePath}`,
        samples: [],
        warnings: [],
      }
    }
    const parsed = labMoisture.parseLabMoistureFile(filePath)
    const profileHints = {}
    for (const s of parsed.samples) {
      const key = String(s.feedstuff || '').trim()
      if (!key || profileHints[key]) continue
      const profile = harvestProfiles.resolveHarvestProfile({ feedstuff: key })
      profileHints[key] = profile ? profile.id : null
    }
    return {
      ok: true,
      message: `Parsed ${parsed.samples.length} lab sample${parsed.samples.length === 1 ? '' : 's'}.`,
      path: filePath,
      samples: parsed.samples,
      warnings: parsed.warnings,
      header: parsed.header,
      profileHints,
      profiles: harvestProfiles.listHarvestProfiles().map((p) => ({
        id: p.id,
        label: p.label,
        intakeMode: p.intakeMode,
        unitBasis: p.unitBasis,
      })),
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Lab moisture parse failed',
      samples: [],
      warnings: [],
    }
  }
})

ipcMain.handle('hmc:harvest-day-pick', async (_e, kind) => {
  const lab = kind === 'lab'
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: lab ? 'Lab moisture CSV' : 'Scale download',
    properties: ['openFile'],
    filters: lab
      ? [{ name: 'CSV', extensions: ['csv', 'CSV'] }]
      : SHEET_DIALOG_FILTERS,
  })
  if (canceled || !filePaths?.[0]) return { ok: false, cancelled: true }
  return { ok: true, path: filePaths[0] }
})

ipcMain.handle('hmc:harvest-day-build', async (_e, payload) => {
  try {
    const incoming = path.join(__dirname, '..', '..', 'incoming')
    const scalePath =
      payload?.scalePath ||
      path.join(incoming, 'scale download badger corn silage.xls')
    const labPath = payload?.scaleOnly
      ? null
      : payload?.labPath || path.join(incoming, 'FD64769.CSV')
    return buildHarvestDay({
      ...payload,
      scalePath,
      labPath,
    })
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Harvest Day build failed',
      lines: [],
    }
  }
})

ipcMain.handle('hmc:harvest-day-build-mixed', async (_e, payload) => {
  try {
    return buildMixedHarvestDays(payload || {})
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Mixed harvest import failed',
      commodities: {},
      warnings: [],
    }
  }
})

ipcMain.handle('hmc:read-scanned-pdf', async (_event, base64) => {
  try {
    const bytes = Buffer.from(String(base64 || ''), 'base64')
    if (bytes.length < 100) return { ok: false, message: 'That PDF was empty.' }
    return await readScannedPdf(bytes)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Could not read that scan.' }
  }
})

ipcMain.handle('hmc:silage-contract-docx', async (_event, model) => {
  try {
    const filled = await fillSilageContractDocx(model || {})
    if (!filled.ok) return filled
    return { ok: true, fileName: filled.fileName, base64: filled.base64 }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Could not fill the Word contract.' }
  }
})

ipcMain.handle('hmc:scale-tickets-read', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Scale tickets for bills of lading',
    properties: ['openFile'],
    filters: SHEET_DIALOG_FILTERS,
  })
  if (canceled || !filePaths?.[0]) return { ok: false, cancelled: true }
  try {
    const parsed = parseScaleXls(filePaths[0])
    return {
      ok: true,
      fileName: path.basename(filePaths[0]),
      tickets: parsed.tickets
        .filter((ticket) => ticket.ticketNumber)
        .map((ticket) => ({
          ticketNumber: ticket.ticketNumber,
          truckNumber: ticket.truckNumber,
          haulerName: ticket.haulerName || '',
          customer: ticket.customer,
          product: ticket.product,
          grossLb: ticket.grossLb,
          tareLb: ticket.tareLb,
          netLb: ticket.netLb,
          tons: ticket.tons,
          arrivedAt: ticket.arrivedAt,
        })),
    }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not read that scale workbook' }
  }
})

ipcMain.handle('hmc:route-miles', async (_e, payload) => {
  const from = payload?.from || {}
  const to = payload?.to || {}
  const coords = [from.lat, from.lng, to.lat, to.lng]
  if (!coords.every((value) => Number.isFinite(Number(value)))) {
    return {
      ok: false,
      miles: null,
      message: 'Field entrance and pile scale both need a latitude and longitude.',
    }
  }
  const url = osrmRouteUrl(from, to)
  try {
    const body = await new Promise((resolve, reject) => {
      const req = https.get(
        url,
        {
          headers: {
            'User-Agent': `HMC-Harvest-Manager/${APP_VERSION} (field route)`,
            Accept: 'application/json',
          },
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            if (res.statusCode !== 200) {
              reject(new Error(`Route HTTP ${res.statusCode}`))
              return
            }
            resolve(Buffer.concat(chunks).toString('utf8'))
          })
        },
      )
      req.on('error', reject)
    })
    const miles = milesFromOsrm(JSON.parse(body))
    if (miles == null) {
      return { ok: false, miles: null, message: 'No driving route between that field entrance and pile scale.' }
    }
    return { ok: true, miles, source: 'route' }
  } catch (error) {
    return {
      ok: false,
      miles: null,
      message: error instanceof Error ? error.message : 'Driving route failed',
    }
  }
})

ipcMain.handle('hmc:cme-quote-settings-get', () => {
  const userDataDir = app.getPath('userData')
  const settings = cmeQuotes.readSettings(userDataDir)
  const cache = cmeQuotes.readCache(userDataDir)
  return {
    ok: true,
    settings: cmeQuotes.publicSettings(settings),
    providers: cmeQuotes.PROVIDERS,
    quotesBySymbol: cache.quotesBySymbol || {},
    quotesByYear: cache.quotesByYear || {},
  }
})

ipcMain.handle('hmc:cme-quote-settings-set', (_e, payload) => {
  try {
    const userDataDir = app.getPath('userData')
    const next = cmeQuotes.writeSettings(userDataDir, payload || {})
    return {
      ok: true,
      settings: cmeQuotes.publicSettings(next),
      providers: cmeQuotes.PROVIDERS,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not save CME quote settings',
    }
  }
})

ipcMain.handle('hmc:cme-quote-fetch', async (_e, payload) => {
  try {
    const userDataDir = app.getPath('userData')
    const p = payload && typeof payload === 'object' ? payload : {}
    if (Array.isArray(p.contracts)) {
      return await cmeQuotes.fetchCornQuotes({
        contracts: p.contracts,
        provider: p.provider,
        apiKey: p.apiKey,
        bypassCache: Boolean(p.bypassCache),
        userDataDir,
        appVersion: APP_VERSION,
      })
    }
    return await cmeQuotes.fetchCornQuote({
      year: p.year,
      monthCode: p.monthCode,
      symbol: p.symbol,
      provider: p.provider,
      apiKey: p.apiKey,
      bypassCache: Boolean(p.bypassCache),
      userDataDir,
      appVersion: APP_VERSION,
    })
  } catch (e) {
    return {
      ok: false,
      stale: false,
      error: e instanceof Error ? e.message : 'CME quote fetch failed',
    }
  }
})

