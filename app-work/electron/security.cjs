/**
 * Desktop security hardening for HMC Harvest Manager.
 * Not a claim of absolute safety — locks down the usual Electron/portal attack paths.
 */
const { session, app } = require('electron')
const path = require('path')
const crypto = require('crypto')
const fs = require('fs')

/**
 * Hosts allowed for update feeds and zip downloads.
 * filebin works for the in-app (curl) downloader; litter/catbox/gofile
 * work for normal browser clicks (filebin shows a terms interstitial).
 */
const UPDATE_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'filebin.net',
  'storage.filebin.net',
  'litter.catbox.moe',
  'files.catbox.moe',
  'gofile.io',
])

/** Hosts the renderer may open via openExternal (https only). */
const EXTERNAL_HTTPS_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'filebin.net',
  'storage.filebin.net',
  'litter.catbox.moe',
  'files.catbox.moe',
  'gofile.io',
])

function isAllowedUpdateHost(hostname) {
  const h = String(hostname || '').toLowerCase()
  if (UPDATE_HOSTS.has(h)) return true
  // gofile CDN nodes: store8.gofile.io, store-na-phx-1.gofile.io, …
  if (h.endsWith('.gofile.io')) return true
  // filebin signed download hosts
  if (h.endsWith('.filebin.net')) return true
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
  "connect-src 'self' https://api.github.com https://github.com https://objects.githubusercontent.com https://release-assets.githubusercontent.com https://*.githubusercontent.com https://filebin.net https://litter.catbox.moe https://files.catbox.moe https://gofile.io https://*.gofile.io https://nominatim.openstreetmap.org https://photon.komoot.io https://router.project-osrm.org http://127.0.0.1:5173 http://localhost:5173 http://127.0.0.1:8787 http://localhost:8787",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

/** CSP for Grower Portal HTML served over LAN (stricter connect). */
const PORTAL_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://api.github.com https://github.com https://objects.githubusercontent.com https://release-assets.githubusercontent.com https://*.githubusercontent.com https://filebin.net",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const PORTAL_SECURITY_HEADERS = {
  'Content-Security-Policy': PORTAL_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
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

function isAppFileUrl(url) {
  if (!url.startsWith('file://')) return false
  const distHint = path.sep + 'dist' + path.sep
  const normalized = decodeURIComponent(url.replace(/^file:\/\//, ''))
  return (
    normalized.includes(distHint) ||
    normalized.includes('/dist/') ||
    normalized.endsWith('index.html') ||
    normalized.endsWith('grower.html') ||
    normalized.includes(`${path.sep}harvest-day${path.sep}`) ||
    normalized.includes('/harvest-day/')
  )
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

  ses.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false)
  })
  ses.setPermissionCheckHandler(() => false)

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
