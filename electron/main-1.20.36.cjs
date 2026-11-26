const {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  dialog,
} = require('electron')
const path = require('path')
const fs = require('fs')
const https = require('https')
const http = require('http')
const { execFile, spawn } = require('child_process')
const os = require('os')
const {
  resolvePython,
  ensurePyserial,
  getPythonStatus,
  updateEmbeddedPython,
} = require('./embeddedPython.cjs')
const progressEmailSchedule = require('./progressEmailSchedule.cjs')
const portalServer = require('./portalServer.cjs')
const security = require('./security.cjs')
const githubReleases = require('./githubReleases.cjs')

security.enableAppSandbox()

const APP_VERSION = require('../package.json').version
const IS_EMAIL_WORKER = process.argv.includes('--progress-email-worker')

/** @type {BrowserWindow | null} */
let mainWindow = null

function feedPath() {
  return path.join(app.getPath('userData'), 'update-feed-url.txt')
}

/**
 * Stable release feed — GitHub Releases for skraft05/hmc-harvest-manager.
 * Retired Filebin bins (hmc-kfd-updates, hmc-kraft-kfd) expire and 404.
 */
const DEFAULT_FEED_URL = githubReleases.githubReleasesApiUrl()

function shouldMigrateFeed(saved) {
  const s = String(saved || '')
  if (!s) return true
  if (s.includes('litter.catbox.moe') || s.includes('hmc-feed-v')) return true
  if (s.includes('hmc-kraft-kfd') || s.includes('hmc-kfd-updates')) return true
  if (githubReleases.isRetiredFilebinFeed(s)) return true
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
    return githubReleases.fetchLatestReleaseFeed({ fetchImpl: nodeFetch })
  }
  return fetchJson(feed)
}

const DOWNLOAD_HEADERS = {
  'User-Agent': 'curl/8.5.0 HMC-Harvest-Manager',
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
}

function httpGetWithHeaders(url, extraHeaders = {}, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 8) {
      reject(new Error('Too many redirects'))
      return
    }
    const lib = String(url).startsWith('https') ? https : http
    const headers = { ...DOWNLOAD_HEADERS, ...extraHeaders }
    const req = lib.get(url, { headers }, (res) => {
      const code = res.statusCode || 0
      if (code >= 300 && code < 400 && res.headers.location) {
        const next = new URL(res.headers.location, url).href
        res.resume()
        httpGetWithHeaders(next, extraHeaders, redirectCount + 1).then(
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
  return httpGet(url).then(({ res }) => {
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

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'HMC Harvest Manager',
    webPreferences: security.secureWebPreferences({
      preload: path.join(__dirname, 'preload.cjs'),
    }),
  })

  // Packaged / built app always loads dist over file:// — never depend on Vite.
  const distIndex = path.join(__dirname, '..', 'dist', 'index.html')
  if (app.isPackaged || fs.existsSync(distIndex)) {
    if (!fs.existsSync(distIndex)) {
      dialog.showErrorBox(
        'HMC Harvest Manager',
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
  createWindow()
  startGacCsvWatcher()
  void startGacBridgeProcess()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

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

ipcMain.handle('hmc:security-status', () => security.securityStatus())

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
    writeFeedUrl(String(url || '').trim())
    return { ok: true, url: readFeedUrl() }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Invalid feed URL',
      url: readFeedUrl(),
    }
  }
})

ipcMain.handle('hmc:check-for-updates', async (_e, feedUrlFromUi) => {
  let feed = String(feedUrlFromUi || readFeedUrl() || '').trim()
  if (feed && githubReleases.isRetiredFilebinFeed(feed)) {
    feed = DEFAULT_FEED_URL
  }
  if (feed && !security.isAllowedUpdateUrl(feed)) {
    return {
      ok: false,
      message:
        'Update feed URL blocked — only allowlisted HTTPS hosts (GitHub Releases / legacy mirrors).',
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
    return {
      ok: false,
      message:
        'No update feed URL set. Help → Updates uses GitHub Releases for skraft05/hmc-harvest-manager.',
    }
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
    return {
      ok: true,
      message: `Update ${data.version} is available (you have ${APP_VERSION}).`,
      update: {
        version: data.version,
        url: updateUrl,
        notes: data.notes || '',
        sha256: security.expectedUpdateHash(data) || undefined,
      },
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Update check failed',
    }
  }
})

ipcMain.handle('hmc:download-update', async (_e, urlOrPayload) => {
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
  return `'${String(s).replace(/'/g, "''")}'`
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
      const archLabel =
        process.arch === 'arm64' ? 'Apple Silicon' : 'Intel'
      const preferred = path.join(
        tmpRoot,
        'HMC_Harvest_Manager_Desktop',
        `HMC Harvest Manager (${archLabel}).app`,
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

      const installer = path.join(tmpRoot, 'install-hmc-update.sh')
      const script = `#!/bin/bash
set -e
sleep 2
APP_DST=${shellQuote(currentApp)}
APP_SRC=${shellQuote(newApp)}
# Replace bundle
rm -rf "$APP_DST"
mkdir -p "$(dirname "$APP_DST")"
cp -a "$APP_SRC" "$APP_DST"
xattr -cr "$APP_DST" 2>/dev/null || true
codesign --force --deep --sign - "$APP_DST" 2>/dev/null || true
open "$APP_DST"
`
      fs.writeFileSync(installer, script, 'utf8')
      fs.chmodSync(installer, 0o755)

      const { response } = await dialog.showMessageBox({
        type: 'info',
        buttons: ['Install & restart', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update ready',
        message: 'Update downloaded. Install and restart HMC Harvest Manager?',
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
        message: 'Update downloaded. Install and restart HMC Harvest Manager?',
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

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`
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
    mainWindow.webContents.send('hmc:update-available', {
      ...data,
      url: updateUrl,
    })
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['Install & restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update available',
      message: `Version ${data.version} is available (you have ${APP_VERSION}).`,
      detail: data.notes || 'Install to get the latest Harvest Manager fixes.',
    })
    if (response === 0) {
      const result = await applyDesktopUpdate(updateUrl, data)
      if (!result.ok && !result.cancelled && mainWindow && !mainWindow.isDestroyed()) {
        dialog.showErrorBox('Update failed', result.message)
      }
    }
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

  if (!to || !to.includes('@')) {
    return { ok: false, message: 'Grower email address is missing.' }
  }
  if (!html.trim()) {
    return { ok: false, message: 'Progress Sheet HTML is empty.' }
  }

  const outDir = path.join(app.getPath('temp'), 'hmc-progress-email')
  fs.mkdirSync(outDir, { recursive: true })
  const filePath = path.join(outDir, filename)
  fs.writeFileSync(filePath, html, 'utf8')

  if (process.platform === 'win32') {
    try {
      const ps = `
$ol = New-Object -ComObject Outlook.Application
$mail = $ol.CreateItem(0)
$mail.To = ${winPsQuote(to)}
$mail.Subject = ${winPsQuote(subject)}
$mail.Body = ${winPsQuote(bodyText)}
$mail.Attachments.Add(${winPsQuote(filePath)}) | Out-Null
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
          `${bodyText}\n\n(Progress Sheet saved at: ${filePath} — attach that file)`,
        )}`
      await security.openExternalSafe(mailto)
      shell.showItemInFolder(filePath)
      return {
        ok: true,
        message: `Opened mail draft. Attach the Progress Sheet from ${filePath}`,
        path: filePath,
      }
    }
  }

  if (process.platform !== 'darwin') {
    const mailto =
      `mailto:${encodeURIComponent(to)}` +
      `?subject=${encodeURIComponent(subject)}` +
      `&body=${encodeURIComponent(
        bodyText + '\n\n(Open attached Progress Sheet from: ' + filePath + ')',
      )}`
    await security.openExternalSafe(mailto)
    return {
      ok: true,
      message: `Opened mail draft. Attachment saved at ${filePath}`,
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
    try
      make new attachment with properties {file name:POSIX file "${esc(filePath)}"} at after the last paragraph
    end try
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

function localIsoDate(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

async function runProgressEmailWorker() {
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

ipcMain.handle('hmc:print-html', async (_e, payload) => {
  // Silent/device print for sample labels when a printer name is known.
  const html = String(payload?.html || '')
  const deviceName = String(payload?.deviceName || '').trim()
  if (!html.trim()) {
    return { ok: false, message: 'Nothing to print.' }
  }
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
    await new Promise((resolve, reject) => {
      win.webContents.print(
        {
          silent: Boolean(deviceName),
          deviceName: deviceName || undefined,
          printBackground: true,
        },
        (success, failureReason) => {
          if (!success) reject(new Error(failureReason || 'Print failed'))
          else resolve(undefined)
        },
      )
    })
    return { ok: true, message: deviceName ? `Printed to ${deviceName}` : 'Print dialog completed' }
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
      title: 'Choose folder for HMC export',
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

ipcMain.handle('hmc:write-portal-feed', (_e, feed) => {
  try {
    const p = portalServer.writeFeed(feed)
    return { ok: true, path: p, message: 'Portal feed saved for LAN / publish.' }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Write failed',
    }
  }
})

ipcMain.handle('hmc:portal-server', (_e, enable) => {
  try {
    if (enable === false) return portalServer.stopPortalServer()
    return portalServer.startPortalServer()
  } catch (e) {
    return {
      running: false,
      message: e instanceof Error ? e.message : 'Portal server failed',
    }
  }
})

ipcMain.handle('hmc:portal-status', () => portalServer.status())

/**
 * Publish encrypted grower feed to the stable filebin slot for this operation.
 */
ipcMain.handle('hmc:publish-portal-feed', async (_e, feed) => {
  try {
    if (!feed || typeof feed !== 'object') {
      return { ok: false, message: 'Invalid portal feed payload.' }
    }
    const body = JSON.stringify(feed)
    if (body.length > 8_000_000) {
      return { ok: false, message: 'Portal feed too large to publish.' }
    }
    const slug = String(feed?.operationId || 'hmc-portal')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'hmc-portal'
    const bin = `hmc-portal-${slug}`
    const url = `https://filebin.net/${bin}/grower-feed.json`
    if (!security.isAllowedUpdateUrl(url)) {
      return { ok: false, message: 'Portal publish host blocked.' }
    }
    const result = await new Promise((resolve, reject) => {
      const u = new URL(url)
      const req = https.request(
        {
          method: 'POST',
          hostname: u.hostname,
          path: u.pathname,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            'User-Agent': 'HMC-Harvest-Manager',
          },
        },
        (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => {
            resolve({
              status: res.statusCode || 0,
              text: Buffer.concat(chunks).toString('utf8'),
            })
          })
        },
      )
      req.on('error', reject)
      req.setTimeout(60_000, () => {
        req.destroy(new Error('Portal publish timed out'))
      })
      req.write(body)
      req.end()
    })
    if (result.status >= 200 && result.status < 300) {
      return {
        ok: true,
        url,
        message: `Published grower feed for remote phones/tablets.`,
        portalHint: `Growers open the Grower Portal and paste: ${url}`,
      }
    }
    return {
      ok: false,
      message: `Publish failed (HTTP ${result.status})`,
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Publish failed',
    }
  }
})

