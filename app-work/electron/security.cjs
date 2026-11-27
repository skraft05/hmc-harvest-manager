/**
 * Desktop security hardening for HMC Harvest Manager.
 * Not a claim of absolute safety — locks down the usual Electron/portal attack paths.
 */
const { session, app } = require('electron')
const path = require('path')
const crypto = require('crypto')
const fs = require('fs')
const { fileURLToPath } = require('url')

/**
 * Hosts allowed for update feeds and zip downloads: GitHub Releases only.
 * Public file hosts (filebin, catbox, gofile) let anyone upload a file, so an
 * update from them could be anyone's code.
 */
const UPDATE_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

/** Hosts the renderer may open via openExternal (https only). */
const EXTERNAL_HTTPS_HOSTS = new Set(UPDATE_HOSTS)

function isAllowedUpdateHost(hostname) {
  const h = String(hostname || '').toLowerCase()
  if (UPDATE_HOSTS.has(h)) return true
  if (h.endsWith('.githubusercontent.com')) return true
  return false
}

/**
 * CSP for the main desktop UI (file:// or localhost Vite).
 * Allows Google Fonts + tesseract blob workers; blocks object/plugin/eval-like remote scripts.
 */
const DESKTOP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://server.arcgisonline.com https://services.arcgisonline.com https://*.arcgisonline.com",
  "connect-src 'self' https://api.github.com https://github.com https://objects.githubusercontent.com https://release-assets.githubusercontent.com https://*.githubusercontent.com https://nominatim.openstreetmap.org https://photon.komoot.io https://router.project-osrm.org http://127.0.0.1:5173 http://localhost:5173 http://127.0.0.1:8787 http://localhost:8787",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

/** CSP for the Grower Portal served over LAN: talks only to the PC it came from, no inline script. */
const PORTAL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const PORTAL_SECURITY_HEADERS = {
  'Content-Security-Policy': PORTAL_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Origin-Agent-Cluster': '?1',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store',
}

function parseUrlSafe(raw) {
  try {
    return new URL(String(raw || '').trim())
  } catch {
    return null
  }
}

function isAllowedUpdateUrl(raw) {
  const u = parseUrlSafe(raw)
  if (!u) return false
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return isAllowedUpdateHost(u.hostname)
}

function isAllowedMailto(raw) {
  const s = String(raw || '').trim()
  if (!s.toLowerCase().startsWith('mailto:')) return false
  // Block nested schemes / javascript via weird encoding
  if (/[\r\n]/.test(s)) return false
  if (/javascript:/i.test(s)) return false
  return true
}

function isAllowedExternalHttps(raw) {
  const u = parseUrlSafe(raw)
  if (!u) return false
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  const h = u.hostname.toLowerCase()
  if (EXTERNAL_HTTPS_HOSTS.has(h)) return true
  return isAllowedUpdateHost(h)
}

function secureWebPreferences(extra = {}) {
  return {
    preload: extra.preload,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    enableBlinkFeatures: '',
    spellcheck: false,
    ...extra.overrides,
  }
}

function isDevNavUrl(url) {
  return (
    url.startsWith('http://127.0.0.1:5173') ||
    url.startsWith('http://localhost:5173')
  )
}

/** This app's own folder (app-work, or app.asar when packaged). */
const APP_ROOT = path.resolve(__dirname, '..')

/** Only files inside this app may load in an app window, not any file:// page. */
function isAppFileUrl(url, appRoot = APP_ROOT) {
  if (!String(url).startsWith('file://')) return false
  let file = ''
  try {
    file = path.resolve(fileURLToPath(url))
  } catch {
    return false
  }
  return file.startsWith(appRoot + path.sep)
}

function lockNavigation(webContents) {
  webContents.on('will-navigate', (event, url) => {
    if (isAppFileUrl(url) || isDevNavUrl(url)) return
    event.preventDefault()
  })

  webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedMailto(url) || isAllowedExternalHttps(url)) {
      const { shell } = require('electron')
      void shell.openExternal(url).catch(() => {})
    }
    return { action: 'deny' }
  })

  webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
}

function applySessionHardening() {
  const ses = session.defaultSession

  // Copy buttons need clipboard write; every other permission stays denied.
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write')
  })
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write')

  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...(details.responseHeaders || {}) }
    // Only inject CSP for our own app documents
    const url = details.url || ''
    if (
      url.startsWith('file://') ||
      isDevNavUrl(url) ||
      url.startsWith('data:text/html')
    ) {
      headers['Content-Security-Policy'] = [DESKTOP_CSP]
      headers['X-Content-Type-Options'] = ['nosniff']
      headers['X-Frame-Options'] = ['DENY']
      headers['Referrer-Policy'] = ['no-referrer']
    }
    callback({ responseHeaders: headers })
  })

  // Block navigations to unexpected schemes at the session level when possible
  app.on('web-contents-created', (_event, contents) => {
    lockNavigation(contents)
    contents.on('preload-error', (_e, preloadPath, error) => {
      console.error('[security] preload error', preloadPath, error)
    })
  })
}

function enableAppSandbox() {
  try {
    if (typeof app.enableSandbox === 'function') {
      app.enableSandbox()
    }
  } catch {
    /* already enabled / unsupported */
  }
}

/**
 * Safe openExternal — mailto or allowlisted https only.
 */
async function openExternalSafe(url) {
  const { shell } = require('electron')
  const s = String(url || '').trim()
  if (isAllowedMailto(s) || isAllowedExternalHttps(s)) {
    await shell.openExternal(s)
    return { ok: true }
  }
  return { ok: false, message: 'Blocked external open (not on allowlist).' }
}

/**
 * PowerShell single-quoted literal. PowerShell also ends a single-quoted
 * string at the curly quotes ‘ ’ ‚ ‛, so those are doubled too (a grower name
 * like O’Brien must not break out of the string).
 */
function psQuote(s) {
  return `'${String(s).replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`
}

/** A redirect may never move from https to http. */
function isSafeRedirect(fromUrl, toUrl) {
  const from = parseUrlSafe(fromUrl)
  const to = parseUrlSafe(toUrl)
  if (!from || !to) return false
  if (to.protocol !== 'https:' && to.protocol !== 'http:') return false
  if (from.protocol === 'https:' && to.protocol !== 'https:') return false
  return !to.username && !to.password
}

/** Drop Authorization when a redirect leaves the host it was meant for. */
function headersForRedirect(headers, fromUrl, toUrl) {
  const from = parseUrlSafe(fromUrl)
  const to = parseUrlSafe(toUrl)
  const out = { ...headers }
  if (!from || !to || from.host !== to.host) {
    for (const k of Object.keys(out)) if (k.toLowerCase() === 'authorization') delete out[k]
  }
  return out
}

/** GitHub tokens are one line of letters, digits and underscores. */
function isPlausibleGithubToken(token) {
  const t = String(token || '')
  return /^[A-Za-z0-9_]{20,255}$/.test(t)
}

/** Documents the app opens from temp with the default app. Never scripts or programs. */
const TEMP_OPEN_EXTENSIONS = new Set(['.docx', '.doc', '.pdf', '.xlsx', '.xls', '.csv', '.txt', '.rtf', '.odt'])

function isAllowedTempOpenName(fileName) {
  const name = String(fileName || '')
  if (!name || name !== path.basename(name) || name.startsWith('.')) return false
  return TEMP_OPEN_EXTENSIONS.has(path.extname(name).toLowerCase())
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

/**
 * Verify optional sha256 from update feed.
 * Accepts data.sha256 (string) or data.hashes.{darwin,win32,universal}.
 */
function expectedUpdateHash(data, platform = process.platform) {
  if (!data || typeof data !== 'object') return ''
  if (typeof data.sha256 === 'string' && data.sha256.trim()) {
    return data.sha256.trim().toLowerCase()
  }
  const hashes = data.hashes && typeof data.hashes === 'object' ? data.hashes : {}
  if (platform === 'win32' && hashes.win32) return String(hashes.win32).trim().toLowerCase()
  if (platform === 'darwin' && hashes.darwin) return String(hashes.darwin).trim().toLowerCase()
  if (hashes.universal) return String(hashes.universal).trim().toLowerCase()
  return ''
}

function verifyUpdateFile(filePath, expectedHex) {
  if (!expectedHex) return { ok: true, skipped: true }
  const actual = sha256File(filePath)
  if (actual !== expectedHex.toLowerCase()) {
    return {
      ok: false,
      message: `Update zip failed integrity check (expected ${expectedHex.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`,
    }
  }
  return { ok: true, sha256: actual }
}

function securityStatus() {
  return {
    ok: true,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    csp: true,
    navigationLocked: true,
    updateHosts: [...UPDATE_HOSTS],
    portalHeaders: true,
    version: require('../package.json').version,
  }
}

module.exports = {
  UPDATE_HOSTS,
  DESKTOP_CSP,
  PORTAL_CSP,
  PORTAL_SECURITY_HEADERS,
  isAllowedUpdateUrl,
  isAllowedMailto,
  isAllowedExternalHttps,
  isAppFileUrl,
  psQuote,
  isSafeRedirect,
  headersForRedirect,
  isPlausibleGithubToken,
  isAllowedTempOpenName,
  TEMP_OPEN_EXTENSIONS,
  secureWebPreferences,
  lockNavigation,
  applySessionHardening,
  enableAppSandbox,
  openExternalSafe,
  sha256File,
  expectedUpdateHash,
  verifyUpdateFile,
  securityStatus,
}
