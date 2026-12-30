/**
 * QuickBooks Online OAuth 2.0, OS-keychain / encrypted token storage,
 * and Accounting API v3 client for Simple Harvest (macOS & Windows).
 *
 * Security invariants:
 * - Client ID and Client Secret come strictly from environment variables
 *   (QBO_CLIENT_ID / QBO_CLIENT_SECRET, or INTUIT_CLIENT_ID / INTUIT_CLIENT_SECRET).
 * - Access and refresh tokens are encrypted via Electron safeStorage (macOS Keychain /
 *   Windows DPAPI) with an AES-256-GCM fallback, stored only in `qbo-tokens.enc`
 *   inside Electron's userData folder (mode 0600) — never in localStorage, synced
 *   stores, company exports, the repo, or logs.
 */
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const QbCompany = require('../src/cass/quickbooksCompany.cjs')
const Recovery = require('../src/cass/quickbooksRecovery.cjs')

const TOKEN_FILE_NAME = 'qbo-tokens.enc'
const CREDENTIALS_FILE_NAME = 'qbo-credentials.enc'
const DEFAULT_REDIRECT_URI = 'http://localhost:43821/qbo/callback'
// Intuit takes only an https address for a live company. The website passes the
// sign-in on to DEFAULT_REDIRECT_URI on this computer.
const PRODUCTION_REDIRECT_URI = 'https://simpleharvestmanager.com/api/qbo/callback'
const PRODUCTION_REDIRECT_URIS = new Set([PRODUCTION_REDIRECT_URI, 'https://simple-harvest.apps.grok.bot/api/qbo/callback'])
const INTUIT_AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2'
const INTUIT_TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer'
const INTUIT_REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke'
const QBO_SANDBOX_BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company'
const QBO_PROD_BASE = 'https://quickbooks.api.intuit.com/v3/company'
const QBO_SCOPE = 'com.intuit.quickbooks.accounting'
const QBO_MINOR_VERSION = '75'
const TOKEN_REFRESH_SKEW_MS = 120 * 1000
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000
const REQUEST_TIMEOUT_MS = 90 * 1000

/**
 * Reads QuickBooks Online OAuth configuration from environment variables.
 * Never logs or returns raw secret values to the renderer.
 */
function readEnvConfig(env = process.env) {
  const clientId = String(env.QBO_CLIENT_ID || env.INTUIT_CLIENT_ID || '').trim()
  const clientSecret = String(env.QBO_CLIENT_SECRET || env.INTUIT_CLIENT_SECRET || '').trim()
  const redirectUris = {
    sandbox: String(env.QBO_REDIRECT_URI || '').trim() || DEFAULT_REDIRECT_URI,
    production: String(env.QBO_PRODUCTION_REDIRECT_URI || '').trim() || PRODUCTION_REDIRECT_URI,
  }
  const rawEnv = String(env.QBO_ENVIRONMENT || '').trim().toLowerCase()
  const defaultEnvironment = rawEnv === 'production' || rawEnv === 'prod' ? 'production' : 'sandbox'
  return {
    clientId,
    clientSecret,
    redirectUris,
    defaultEnvironment,
    configured: Boolean(clientId && clientSecret),
  }
}

function tokenFilePath(userDataDir) {
  return path.join(userDataDir, TOKEN_FILE_NAME)
}

function credentialsFilePath(userDataDir) {
  return path.join(userDataDir, CREDENTIALS_FILE_NAME)
}

function deriveFallbackKey(userDataDir, salt) {
  let username = 'simple-harvest'
  try {
    username = os.userInfo().username || username
  } catch {
    /* ignore */
  }
  const material = `hmc-qbo-v1:${os.hostname()}:${username}:${path.resolve(userDataDir)}`
  return crypto.scryptSync(material, salt, 32)
}

function encryptTokenPayload(plaintext, { userDataDir, safeStorage } = {}) {
  const text = String(plaintext || '')
  if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
    const buf = safeStorage.encryptString(text)
    return JSON.stringify({
      v: 1,
      mode: 'safeStorage',
      data: Buffer.from(buf).toString('base64'),
    })
  }
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = deriveFallbackKey(userDataDir || os.tmpdir(), salt)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return JSON.stringify({
    v: 1,
    mode: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  })
}

function decryptTokenPayload(rawText, { userDataDir, safeStorage } = {}) {
  const parsed = JSON.parse(String(rawText || '{}'))
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Encrypted QuickBooks token payload is malformed.')
  }
  if (parsed.mode === 'safeStorage') {
    if (!safeStorage || typeof safeStorage.decryptString !== 'function') {
      throw new Error('OS keychain decryption is unavailable in this environment.')
    }
    return safeStorage.decryptString(Buffer.from(String(parsed.data || ''), 'base64'))
  }
  if (parsed.mode === 'aes-256-gcm') {
    const salt = Buffer.from(String(parsed.salt || ''), 'base64')
    const iv = Buffer.from(String(parsed.iv || ''), 'base64')
    const tag = Buffer.from(String(parsed.tag || ''), 'base64')
    const data = Buffer.from(String(parsed.data || ''), 'base64')
    const key = deriveFallbackKey(userDataDir || os.tmpdir(), salt)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  }
  throw new Error('Unsupported QuickBooks token encryption format.')
}

function saveTokens(userDataDir, tokens, { safeStorage } = {}) {
  const filePath = tokenFilePath(userDataDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const payload = {
    accessToken: String(tokens.accessToken || ''),
    refreshToken: String(tokens.refreshToken || ''),
    realmId: String(tokens.realmId || ''),
    environment: tokens.environment === 'production' ? 'production' : 'sandbox',
    companyName: String(tokens.companyName || ''),
    accessTokenExpiresAt: Number(tokens.accessTokenExpiresAt) || 0,
    refreshTokenExpiresAt: Number(tokens.refreshTokenExpiresAt) || 0,
    connectedAt: String(tokens.connectedAt || new Date().toISOString()),
  }
  const encrypted = encryptTokenPayload(JSON.stringify(payload), { userDataDir, safeStorage })
  fs.writeFileSync(filePath, encrypted, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    /* Windows ignores POSIX chmod */
  }
  return payload
}

function loadTokens(userDataDir, { safeStorage } = {}) {
  const filePath = tokenFilePath(userDataDir)
  if (!fs.existsSync(filePath)) return null
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const decrypted = decryptTokenPayload(raw, { userDataDir, safeStorage })
    const parsed = JSON.parse(decrypted)
    if (!parsed || typeof parsed !== 'object' || !parsed.refreshToken || !parsed.realmId) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function clearTokens(userDataDir) {
  const filePath = tokenFilePath(userDataDir)
  try {
    fs.unlinkSync(filePath)
  } catch {
    /* already removed */
  }
}

function saveCredentials(userDataDir, credentials, { safeStorage } = {}) {
  const clientId = String(credentials?.clientId || '').trim()
  const clientSecret = String(credentials?.clientSecret || '').trim()
  if (!clientId || !clientSecret) {
    throw new Error('Both Client ID and Client Secret are required.')
  }
  const filePath = credentialsFilePath(userDataDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const payload = {
    clientId,
    clientSecret,
    savedAt: new Date().toISOString(),
  }
  const encrypted = encryptTokenPayload(JSON.stringify(payload), { userDataDir, safeStorage })
  fs.writeFileSync(filePath, encrypted, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    /* Windows ignores POSIX chmod */
  }
  return { saved: true, savedAt: payload.savedAt }
}

function loadCredentials(userDataDir, { safeStorage } = {}) {
  const filePath = credentialsFilePath(userDataDir)
  if (!fs.existsSync(filePath)) return null
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const decrypted = decryptTokenPayload(raw, { userDataDir, safeStorage })
    const parsed = JSON.parse(decrypted)
    const clientId = String(parsed?.clientId || '').trim()
    const clientSecret = String(parsed?.clientSecret || '').trim()
    if (!clientId || !clientSecret) return null
    return {
      clientId,
      clientSecret,
      savedAt: String(parsed?.savedAt || ''),
    }
  } catch {
    return null
  }
}

function clearCredentials(userDataDir) {
  const filePath = credentialsFilePath(userDataDir)
  try {
    fs.unlinkSync(filePath)
  } catch {
    /* already removed */
  }
}

/**
 * Resolves OAuth credentials: saved in-app encrypted credentials take precedence
 * over environment variables, which remain a fallback when set.
 */
function resolveOAuthConfig(userDataDir, { safeStorage, env = process.env } = {}) {
  const envCfg = readEnvConfig(env)
  const saved = userDataDir ? loadCredentials(userDataDir, { safeStorage }) : null
  if (saved && saved.clientId && saved.clientSecret) {
    return {
      clientId: saved.clientId,
      clientSecret: saved.clientSecret,
      redirectUris: envCfg.redirectUris,
      defaultEnvironment: envCfg.defaultEnvironment,
      configured: true,
      credentialSource: 'in-app',
      hasSavedCredentials: true,
    }
  }
  return {
    ...envCfg,
    credentialSource: envCfg.configured ? 'env' : 'none',
    hasSavedCredentials: false,
  }
}

function publicConnectionStatus(userDataDir, { safeStorage, env = process.env } = {}) {
  const oauthCfg = resolveOAuthConfig(userDataDir, { safeStorage, env })
  const tokens = loadTokens(userDataDir, { safeStorage })
  const storageMode =
    safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()
      ? 'os-keychain'
      : 'encrypted-file'
  return {
    configured: oauthCfg.configured,
    credentialSource: oauthCfg.credentialSource,
    hasSavedCredentials: oauthCfg.hasSavedCredentials,
    redirectUris: oauthCfg.redirectUris,
    defaultEnvironment: oauthCfg.defaultEnvironment,
    storageMode,
    connected: Boolean(tokens && tokens.refreshToken && tokens.realmId),
    realmId: tokens?.realmId || '',
    companyName: tokens?.companyName || '',
    environment: tokens?.environment || oauthCfg.defaultEnvironment,
    connectedAt: tokens?.connectedAt || '',
  }
}

function sanitizeErrorMessage(err, secrets = []) {
  let msg = err instanceof Error ? err.message : String(err || 'QuickBooks Online request failed')
  for (const secret of secrets) {
    if (secret && typeof secret === 'string' && secret.length >= 6) {
      msg = msg.split(secret).join('[REDACTED]')
    }
  }
  msg = msg.replace(/(access_token|refresh_token|client_secret|Bearer\s+[A-Za-z0-9._-]+)/gi, '[REDACTED]')
  return msg
}

/** The address Intuit sends the browser to, and where this app listens for it. */
function parseRedirectUri(rawUri, environment = 'sandbox') {
  if (environment === 'production') {
    const url = rawUri || PRODUCTION_REDIRECT_URI
    if (!PRODUCTION_REDIRECT_URIS.has(url)) {
      throw new Error(`QBO_PRODUCTION_REDIRECT_URI must be ${[...PRODUCTION_REDIRECT_URIS].join(' or ')}.`)
    }
    return { ...parseRedirectUri(DEFAULT_REDIRECT_URI), url }
  }
  let parsed
  try {
    parsed = new URL(rawUri || DEFAULT_REDIRECT_URI)
  } catch {
    throw new Error('QBO_REDIRECT_URI is not a valid URL.')
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new Error('QBO_REDIRECT_URI must use http://127.0.0.1:<port>/... or http://localhost:<port>/... for Sandbox sign-in.')
  }
  const port = Number(parsed.port) || 80
  return {
    url: parsed.toString(),
    hostname: parsed.hostname,
    port,
    pathname: parsed.pathname || '/qbo/callback',
  }
}

function buildAuthorizeUrl({ clientId, redirectUri, state }) {
  const url = new URL(INTUIT_AUTH_URL)
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('scope', QBO_SCOPE)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('state', state)
  return url.toString()
}

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8')
  const bufB = Buffer.from(String(b || ''), 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function qboBaseUrl(environment, realmId) {
  const base = environment === 'production' ? QBO_PROD_BASE : QBO_SANDBOX_BASE
  return `${base}/${encodeURIComponent(String(realmId || ''))}`
}

async function exchangeTokenRequest(params, { clientId, clientSecret, fetchImpl = globalThis.fetch }) {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  const body = new URLSearchParams(params).toString()
  const response = await fetchImpl(INTUIT_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })
  const text = await response.text()
  let data = {}
  try {
    data = JSON.parse(text)
  } catch {
    data = {}
  }
  if (!response.ok || !data.access_token) {
    const detail = data.error_description || data.error || `HTTP ${response.status}`
    throw new Error(`QuickBooks OAuth token request failed: ${sanitizeErrorMessage(detail, [clientSecret, params.code, params.refresh_token])}`)
  }
  const now = Date.now()
  return {
    accessToken: String(data.access_token),
    refreshToken: String(data.refresh_token || ''),
    accessTokenExpiresAt: now + (Number(data.expires_in) || 3600) * 1000,
    refreshTokenExpiresAt: now + (Number(data.x_refresh_token_expires_in) || 8726400) * 1000,
  }
}

/**
 * Runs the interactive OAuth 2.0 flow in the system browser (macOS & Windows).
 * Sandbox comes straight back to this computer. Production comes back through
 * the website, which passes it on to the same local listener.
 */
async function connectOAuth({
  userDataDir,
  environment,
  safeStorage,
  openExternal,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = OAUTH_TIMEOUT_MS,
}) {
  const envCfg = resolveOAuthConfig(userDataDir, { safeStorage, env })
  if (!envCfg.configured) {
    throw new Error(
      'QuickBooks Online OAuth credentials are not set. Enter your Intuit Client ID and Client Secret in the QuickBooks Online panel and click Save.',
    )
  }
  if (typeof openExternal !== 'function') {
    throw new Error('Cannot open system browser for QuickBooks Online sign-in.')
  }

  const targetEnv = environment === 'production' ? 'production' : (environment === 'sandbox' ? 'sandbox' : envCfg.defaultEnvironment)
  const redirectUri = envCfg.redirectUris[targetEnv]
  const redirect = parseRedirectUri(redirectUri, targetEnv)
  const state = crypto.randomBytes(32).toString('hex')
  const authUrl = buildAuthorizeUrl({
    clientId: envCfg.clientId,
    redirectUri,
    state,
  })

  if (!authUrl.startsWith('https://appcenter.intuit.com/connect/oauth2')) {
    throw new Error('Unexpected QuickBooks Online authorization host.')
  }

  const callbackResult = await new Promise((resolve, reject) => {
    let settled = false
    const server = http.createServer((req, res) => {
      // A kept-open connection would carry the next try to this finished listener.
      res.setHeader('Connection', 'close')
      try {
        const reqUrl = new URL(req.url || '/', `http://${redirect.hostname}:${redirect.port}`)
        if (reqUrl.pathname !== redirect.pathname) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Not found')
          return
        }
        const only = (name) => {
          const values = reqUrl.searchParams.getAll(name)
          return values.length === 1 ? values[0] : ''
        }
        const errorParam = reqUrl.searchParams.get('error')
        const code = only('code')
        const realmId = only('realmId')

        if (!timingSafeEquals(state, only('state'))) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h2>Invalid OAuth state</h2><p>Please retry connecting from Simple Harvest.</p></body></html>')
          finish(new Error('QuickBooks Online OAuth state mismatch.'))
          return
        }
        if (errorParam) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h2>QuickBooks Online connection cancelled</h2><p>You can close this tab and return to Simple Harvest.</p></body></html>')
          finish(new Error(`QuickBooks Online authorization failed: ${errorParam}`))
          return
        }
        if (!code || !/^\d+$/.test(realmId)) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h2>Incomplete callback</h2><p>Missing authorization code or company ID.</p></body></html>')
          finish(new Error('QuickBooks Online callback did not include code and realmId.'))
          return
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<html><body><h2>Connected to QuickBooks Online</h2><p>You can close this tab and return to Simple Harvest.</p></body></html>')
        finish(null, { code, realmId })
      } catch (err) {
        finish(err)
      }
    })

    const timer = setTimeout(() => {
      finish(new Error('QuickBooks Online sign-in timed out. Please try connecting again.'))
    }, timeoutMs)

    function finish(err, value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        server.close()
      } catch {
        /* ignore */
      }
      if (err) reject(err)
      else resolve(value)
    }

    server.on('error', (err) => {
      finish(new Error(`Could not start OAuth callback listener on ${redirect.hostname}:${redirect.port}: ${err.message}`))
    })

    server.listen(redirect.port, redirect.hostname, async () => {
      try {
        await openExternal(authUrl)
      } catch (err) {
        finish(err)
      }
    })
  })

  const exchanged = await exchangeTokenRequest(
    {
      grant_type: 'authorization_code',
      code: callbackResult.code,
      redirect_uri: redirectUri,
    },
    {
      clientId: envCfg.clientId,
      clientSecret: envCfg.clientSecret,
      fetchImpl,
    },
  )

  let saved = saveTokens(
    userDataDir,
    {
      ...exchanged,
      realmId: callbackResult.realmId,
      environment: targetEnv,
      connectedAt: new Date().toISOString(),
    },
    { safeStorage },
  )

  // Best-effort company name fetch
  try {
    const info = await fetchCompanyInfo({
      userDataDir,
      safeStorage,
      env,
      fetchImpl,
    })
    if (info?.companyName) {
      saved = saveTokens(userDataDir, { ...saved, companyName: info.companyName }, { safeStorage })
    }
  } catch {
    /* non-fatal */
  }

  return publicConnectionStatus(userDataDir, { safeStorage, env })
}

async function disconnectOAuth({ userDataDir, safeStorage, env = process.env, fetchImpl = globalThis.fetch }) {
  const envCfg = resolveOAuthConfig(userDataDir, { safeStorage, env })
  const tokens = loadTokens(userDataDir, { safeStorage })
  if (tokens?.refreshToken && envCfg.configured) {
    try {
      const basic = Buffer.from(`${envCfg.clientId}:${envCfg.clientSecret}`).toString('base64')
      await fetchImpl(INTUIT_REVOKE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token: tokens.refreshToken }),
      })
    } catch {
      /* best-effort revoke; always clear local tokens */
    }
  }
  clearTokens(userDataDir)
  return publicConnectionStatus(userDataDir, { safeStorage, env })
}

async function getValidTokens({ userDataDir, safeStorage, env = process.env, fetchImpl = globalThis.fetch }) {
  const tokens = loadTokens(userDataDir, { safeStorage })
  if (!tokens || !tokens.refreshToken || !tokens.realmId) {
    throw new Error('Not connected to QuickBooks Online.')
  }
  const now = Date.now()
  if (tokens.accessToken && tokens.accessTokenExpiresAt - now > TOKEN_REFRESH_SKEW_MS) {
    return tokens
  }
  const envCfg = resolveOAuthConfig(userDataDir, { safeStorage, env })
  if (!envCfg.configured) {
    throw new Error('QuickBooks Online Client ID and Client Secret must be saved to refresh the token.')
  }
  const refreshed = await exchangeTokenRequest(
    {
      grant_type: 'refresh_token',
      refresh_token: tokens.refreshToken,
    },
    {
      clientId: envCfg.clientId,
      clientSecret: envCfg.clientSecret,
      fetchImpl,
    },
  )
  return saveTokens(
    userDataDir,
    {
      ...tokens,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken || tokens.refreshToken,
      accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
      refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt || tokens.refreshTokenExpiresAt,
    },
    { safeStorage },
  )
}

function extractQboErrorMessage(data, status) {
  const fault = data?.Fault?.Error
  if (Array.isArray(fault) && fault.length) {
    const first = fault[0]
    const parts = [first.Message, first.Detail].filter(Boolean)
    if (parts.length) return parts.join(' — ')
  }
  return `QuickBooks Online API returned HTTP ${status}`
}

/**
 * One API call. An error has `uncertain` when a POST may have been saved without
 * us hearing of it, and `refused` when QuickBooks said no to it.
 */
async function qboRequest({
  realmId,
  userDataDir,
  safeStorage,
  env = process.env,
  fetchImpl = globalThis.fetch,
  method = 'GET',
  endpoint,
  query = {},
  body = null,
}) {
  const tokens = await getValidTokens({ userDataDir, safeStorage, env, fetchImpl })
  if (realmId && realmId !== tokens.realmId) throw new Error('Another QuickBooks company was connected while sending, so the rest was not sent.')
  const url = new URL(`${qboBaseUrl(tokens.environment, tokens.realmId)}/${String(endpoint || '').replace(/^\/+/, '')}`)
  url.searchParams.set('minorversion', QBO_MINOR_VERSION)
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') {
      url.searchParams.set(k, String(v))
    }
  }

  const headers = {
    Authorization: `Bearer ${tokens.accessToken}`,
    Accept: 'application/json',
  }
  const init = { method, headers }
  if (body !== null && body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }

  let response
  let text
  try {
    response = await fetchImpl(url.toString(), { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    text = await response.text()
  } catch (err) {
    throw Object.assign(new Error(sanitizeErrorMessage(err, [tokens.accessToken, tokens.refreshToken])), { uncertain: method === 'POST' })
  }
  let data = {}
  try {
    data = JSON.parse(text)
  } catch {
    data = {}
  }
  if (!response.ok) {
    const uncertain = method === 'POST' && (response.status >= 500 || response.status === 408)
    throw Object.assign(
      new Error(sanitizeErrorMessage(extractQboErrorMessage(data, response.status), [tokens.accessToken, tokens.refreshToken])),
      { uncertain, refused: !uncertain },
    )
  }
  return { data, tokens }
}

async function fetchCompanyInfo(ctx) {
  const tokens = await getValidTokens(ctx)
  const { data } = await qboRequest({
    ...ctx,
    method: 'GET',
    endpoint: `companyinfo/${encodeURIComponent(tokens.realmId)}`,
  })
  const info = data?.CompanyInfo || {}
  return {
    realmId: tokens.realmId,
    companyName: String(info.CompanyName || info.LegalName || '').trim(),
  }
}

/** Every row of one kind. With `complete`, too many rows is an error instead of a cut-off list. */
async function queryAllEntities(entityName, ctx, { where = '', complete = false } = {}) {
  const results = []
  let startPosition = 1
  const pageSize = 1000
  for (let page = 0; page < (complete ? 100 : 20); page += 1) {
    const sql = `SELECT * FROM ${entityName}${where ? ` WHERE ${where}` : ''} STARTPOSITION ${startPosition} MAXRESULTS ${pageSize}`
    const { data } = await qboRequest({
      ...ctx,
      method: 'GET',
      endpoint: 'query',
      query: { query: sql },
    })
    const batch = Array.isArray(data?.QueryResponse?.[entityName]) ? data.QueryResponse[entityName] : []
    results.push(...batch)
    if (batch.length < pageSize) return results
    startPosition += pageSize
  }
  if (complete) throw new Error(`QuickBooks has too many ${entityName} records to check.`)
  return results
}

async function fetchVendorsAndAccounts(ctx) {
  const [rawVendors, rawAccounts, rawCustomers, rawItems] = await Promise.all([
    queryAllEntities('Vendor', ctx),
    queryAllEntities('Account', ctx),
    queryAllEntities('Customer', ctx),
    queryAllEntities('Item', ctx),
  ])
  const vendors = rawVendors.map((v) => ({
    Id: String(v.Id || ''),
    DisplayName: String(v.DisplayName || '').trim(),
    Active: v.Active !== false,
  }))
  const accounts = rawAccounts.map((a) => ({
    Id: String(a.Id || ''),
    Name: String(a.Name || '').trim(),
    FullyQualifiedName: String(a.FullyQualifiedName || a.Name || '').trim(),
    AccountType: String(a.AccountType || '').trim(),
    AccountSubType: String(a.AccountSubType || '').trim(),
    Active: a.Active !== false,
  }))
  const customers = rawCustomers.map((c) => ({
    Id: String(c.Id || ''),
    DisplayName: String(c.DisplayName || '').trim(),
    Active: c.Active !== false,
  }))
  const items = rawItems.map((it) => ({
    Id: String(it.Id || ''),
    Name: String(it.Name || '').trim(),
    FullyQualifiedName: String(it.FullyQualifiedName || it.Name || '').trim(),
    Type: String(it.Type || '').trim(),
    Active: it.Active !== false,
  }))
  return { vendors, accounts, customers, items }
}

/**
 * Queries recent QuickBooks Online Invoices to find the highest numeric DocNumber
 * sequence (supporting plain numbers like `5000`, `1042`, or `SH5001-CS`) and
 * returns `nextInvoiceNumber = max + 1`.
 */
async function fetchNextInvoiceNumber(ctx, { fallback } = {}) {
  const tokens = await getValidTokens(ctx)
  const sql = 'SELECT Id, DocNumber, TxnDate FROM Invoice ORDERBY MetaData.CreateTime DESC STARTPOSITION 1 MAXRESULTS 1000'
  const { data } = await qboRequest({
    ...ctx,
    method: 'GET',
    endpoint: 'query',
    query: { query: sql },
  })
  const invoices = Array.isArray(data?.QueryResponse?.Invoice) ? data.QueryResponse.Invoice : []
  const computed = QbOnline.computeNextInvoiceNumberFromDocNumbers(invoices, fallback)
  return {
    ...computed,
    realmId: tokens.realmId,
    environment: tokens.environment,
  }
}

async function createQboVendor(ctx, displayName, contact) {
  const payload = QbOnline.buildVendorCreatePayload(displayName, contact)
  const created = await createOnce(ctx, 'vendor', 'Vendor', payload)
  return { id: created.Id, displayName: String(created.DisplayName || payload.DisplayName || '').trim() }
}

async function createQboCustomer(ctx, displayName, contact) {
  const payload = QbOnline.buildCustomerCreatePayload(displayName, contact)
  const created = await createOnce(ctx, 'customer', 'Customer', payload)
  return { id: created.Id, displayName: String(created.DisplayName || payload.DisplayName || '').trim() }
}

/** A repeated request this old was answered from an earlier send, so the row behind it may be gone since. */
const EARLIER_SEND_MS = 2 * 60 * 1000
/** How long a request without an answer can still be saved by QuickBooks. */
const UNANSWERED_MS = 2 * 60 * 1000
const MAX_ATTEMPTS = 20

/** Request ids QuickBooks refused, with how often: nothing was saved, so the next try is a new request. */
const refused = new Map()
/** The last request without an answer, by payee or invoice. */
const unanswered = new Map()

/**
 * Creates one record in QuickBooks. The request id is worked out from what is
 * sent, so sending the same payment again, from this or another computer, gives
 * back the first one and makes no second one. The date is left out: a payment
 * sent again the next day is still the same payment.
 */
async function createOnce(ctx, endpoint, entity, body, { about = '', detail = null, known = new Set() } = {}) {
  const { TxnDate: _date, ...same } = body
  // A payment on a bill or invoice is told by that bill, because its memo reads differently on a retry.
  const paysFor = body.Line?.[0]?.LinkedTxn
  const base = JSON.stringify(paysFor ? [ctx.realmId, endpoint, paysFor, body.TotalAmt] : [ctx.realmId, endpoint, same, detail])
  const waiting = about ? unanswered.get(about) : null
  if (waiting && waiting.base !== base && Date.now() - waiting.at < UNANSWERED_MS) {
    throw new Error('QuickBooks has not answered the last send for this payee yet. Wait two minutes, then press Send again.')
  }
  for (let attempt = refused.get(base) || 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const requestid = `sh${crypto.createHash('sha256').update(`${base}|${attempt}`).digest('hex').slice(0, 40)}`
    let created
    try {
      const { data } = await qboRequest({ ...ctx, method: 'POST', endpoint, query: { requestid }, body })
      created = data?.[entity]
      if (!created?.Id) throw Object.assign(new Error(`QuickBooks Online did not return a ${entity} Id.`), { uncertain: true })
    } catch (err) {
      if (err.uncertain) {
        if (about) unanswered.set(about, { base, at: Date.now() })
      } else if (err.refused) refused.set(base, attempt + 1)
      throw err
    }
    if (about) unanswered.delete(about)
    const id = String(created.Id)
    const age = Date.now() - Date.parse(created.MetaData?.CreateTime || '')
    if (!known.has(id) && (!(age > EARLIER_SEND_MS) || (await isInQuickBooks(ctx, entity, id)))) return { ...created, Id: id }
  }
  throw new Error('QuickBooks keeps returning an earlier record for this payment. Check it in QuickBooks.')
}

/** False for a transaction that was deleted or voided. */
async function isInQuickBooks(ctx, entity, id) {
  const [row] = await queryAllEntities(entity, ctx, { where: whereIds([id]) })
  return Boolean(row) && (row.TotalAmt === undefined || Number(row.TotalAmt) > 0)
}

const whereIds = (ids) => `Id IN (${ids.map((id) => `'${String(id).replace(/[^\w-]/g, '')}'`).join(', ')})`

/** The app's own kinds of transaction changed since a day, plus the ones it knows by id. */
async function readSent(ctx, entities, since, idsByEntity = {}) {
  const where = `MetaData.LastUpdatedTime >= '${since.toISOString().slice(0, 19)}+00:00'`
  const sent = {}
  await Promise.all(entities.map(async (entity) => {
    const rows = await queryAllEntities(entity, ctx, { where, complete: true })
    const have = new Set(rows.map((row) => String(row.Id)))
    const missing = (idsByEntity[entity] || []).filter((id) => !have.has(id))
    for (let at = 0; at < missing.length; at += 100) {
      rows.push(...await queryAllEntities(entity, ctx, { where: whereIds(missing.slice(at, at + 100)) }))
    }
    sent[entity] = rows
  }))
  return sent
}

async function lookUpSettlements(ctx, { entries, state, closed, keepWaiting }) {
  const sent = entries.length
    ? await readSent(ctx, ['Purchase', 'Bill', 'BillPayment'], Recovery.lookBackTo(Recovery.settlementDates(entries)), { Bill: Recovery.waitingBills(entries, state, ctx.realmId) })
    : {}
  return Recovery.findSettlements({ entries, sent, state, realmId: ctx.realmId, environment: ctx.environment, closed, keepWaiting })
}

async function lookUpInvoices(ctx, { entries, state }) {
  const made = entries.map((entry) => QbOnline.findPostedInvoiceRecord(state.postedInvoices, entry.id, ctx.realmId)?.qboInvoiceId).filter(Boolean)
  const sent = entries.length ? await readSent(ctx, ['Invoice', 'Payment'], Recovery.lookBackTo(entries.map((entry) => entry.date)), { Invoice: made }) : {}
  return Recovery.findInvoices({ entries, sent, state, realmId: ctx.realmId, environment: ctx.environment })
}

const NOT_CHECKED = 'Could not check QuickBooks for payments that were already sent, so nothing was sent. Press Send again.'
const NO_ANSWER = 'QuickBooks did not answer, so this may or may not be saved. Press Send again: the app looks in QuickBooks first and does not pay twice.'

/** One send or look-up at a time, so each one sees what the one before it did. */
let lastJob = Promise.resolve()
function oneAtATime(job) {
  const run = lastJob.then(job, job)
  lastJob = run.catch(() => {})
  return run
}

/**
 * The connection for one job. Every request in it goes to the company it started
 * with; `realmId` is the company the screen showed when the person pressed Send.
 */
async function openCompany({ userDataDir, safeStorage, env = process.env, fetchImpl = globalThis.fetch, realmId }) {
  const ctx = { userDataDir, safeStorage, env, fetchImpl }
  const tokens = await getValidTokens(ctx)
  if (realmId && realmId !== tokens.realmId) {
    throw new Error('Another QuickBooks company is connected now, so nothing was sent. Press Refresh QBO lists, check the accounts, then send again.')
  }
  return { ...ctx, realmId: tokens.realmId, environment: tokens.environment }
}

/** Reads what was already sent, without sending anything. */
function findSent(options) {
  return oneAtATime(async () => {
    const ctx = await openCompany(options)
    const state = QbOnline.normalizeQbOnlineState(options.qboConfig)
    const settlements = await lookUpSettlements(ctx, { entries: options.entries || [], state, closed: options.closed })
    const invoices = await lookUpInvoices(ctx, { entries: options.resellEntries || [], state })
    return { ok: true, realmId: ctx.realmId, posted: [...settlements.posted, ...invoices.posted], cancelledBills: settlements.cancelledBills }
  })
}

/**
 * Sends the selected settlements to QuickBooks Online:
 * - Direct checks -> POST /purchase (PaymentType: "Check")
 * - Bills -> POST /bill + POST /billpayment (PayType: "Check", linked to the Bill)
 * - Auto-creates missing active Vendors (POST /vendor) from Simple Harvest contact metadata
 *
 * What QuickBooks already has is read first and put on record. A settlement that
 * turns out to be sent already is not sent again, and a bill without its payment
 * is always finished as a bill, whatever payment type is chosen.
 */
function syncSettlements(options) {
  return oneAtATime(() => sendSettlements(options))
}

async function sendSettlements({ entries = [], entryType = 'check', txnDate = '', qboConfig = {}, iifConfig = {}, closed = {}, vendors, accounts, ...connection }) {
  const ctx = await openCompany(connection)
  const { realmId, environment } = ctx
  if (!Array.isArray(vendors) || !Array.isArray(accounts)) ({ vendors, accounts } = await fetchVendorsAndAccounts(ctx))

  const company = QbCompany.forCompany(qboConfig, iifConfig, realmId, { accounts })
  const result = { ok: false, realmId, environment, entryType: entryType === 'bill' ? 'bill' : 'check', posted: [], cancelledBills: [], createdVendors: [], skipped: [], failed: [], unmatchedVendors: [], missingAccounts: [], errors: [] }

  // Only what the records say is still owed needs a look, so a settled list costs no extra request.
  const planFor = (list, state) => QbOnline.prepareQboSyncPlan({ entries: list, qboVendors: vendors, qboAccounts: accounts, qboConfig: state, iifConfig: company.iifConfig, entryType, txnDate, realmId, autoCreateVendors: true })
  let state = company.qboConfig
  let bills = new Map()
  let held = {}
  const first = planFor(entries, state)
  if (first.ready.length || first.errors.length) {
    let found
    try {
      found = await lookUpSettlements(ctx, { entries, state, closed })
    } catch (err) {
      return { ...result, errors: [NOT_CHECKED], message: sanitizeErrorMessage(err) }
    }
    ({ state, bills } = found)
    held = { ...found.found, ...found.held }
    for (const item of planFor(entries.filter((entry) => found.found[entry.id] && !found.held[entry.id]), state).skipped) delete held[item.entry.id]
    result.posted.push(...found.posted)
    result.cancelledBills.push(...found.cancelledBills)
  }

  const plan = planFor(entries.filter((entry) => !held[entry.id]), state)
  result.skipped = plan.skipped.map((item) => ({
    settlementId: item.entry.id,
    payeeName: item.entry.payeeName,
    qboTxnId: item.existing?.qboTxnId || '',
    qboBillId: item.existing?.qboBillId || '',
    qboBillPaymentId: item.existing?.qboBillPaymentId || '',
  }))
  for (const entry of entries) {
    if (held[entry.id]) result.failed.push({ settlementId: entry.id, payeeName: entry.payeeName, message: held[entry.id] })
  }
  const heldErrors = () => result.failed.map((item) => `${item.payeeName}: ${item.message}`)
  if (!plan.ok) {
    return { ...result, unmatchedVendors: plan.unmatchedVendors, missingAccounts: plan.missingAccounts, errors: [...plan.errors, ...heldErrors()] }
  }

  const known = new Set([...Recovery.recordedIds(state, realmId), ...(closed?.ids || [])])
  const createdVendorCache = new Map()
  let unsent = plan.ready.length

  for (const item of plan.ready) {
    const { entry, expectedVendorName, sequence } = item
    const about = `${realmId}:${entry.settlementKey || entry.id}`
    const loads = (Array.isArray(entry.loads) ? entry.loads : []).map((load) => ({
      loadId: String(load.loadId || ''),
      baseLoadId: String(load.baseLoadId || load.loadId || ''),
      ticketNumber: String(load.ticketNumber || load.baseLoadId || load.loadId || ''),
      net: Number(load.net) || 0,
      tons: load.tons,
      moisturePct: load.moisturePct,
      rate: load.rate,
    })).filter((load) => load.loadId)
    const send = (endpoint, entity, body) => createOnce(ctx, endpoint, entity, body, { about, known, detail: loads.map((load) => [load.loadId, load.net]) })
    const billVendor = bills.get(item.existingBillId)?.VendorRef
    let vendor = billVendor?.value ? { id: String(billVendor.value), displayName: String(billVendor.name || item.vendor?.displayName || expectedVendorName) } : item.vendor
    const record = (ids) => {
      result.posted.push({
        settlementId: entry.id,
        realmId,
        environment,
        ...ids,
        postedAt: new Date().toISOString(),
        txnDate: plan.txnDate,
        amount: entry.net,
        net: entry.net,
        linesByAccount: QbOnline.summarizeLinesByAccount(entry.lines),
        sequence: sequence || 1,
        ...(loads.length ? { loadIds: loads.map((load) => load.loadId), loads } : {}),
        vendorId: vendor.id,
        vendorName: vendor.displayName,
        payeeName: entry.payeeName,
        commodity: entry.commodity,
        role: entry.role,
        ...(entry.payMoisturePct ? { payMoisturePct: entry.payMoisturePct } : {}),
      })
      state = Recovery.applyResult(state, { realmId, posted: result.posted.slice(-1) })
      for (const id of [ids.qboTxnId, ids.qboBillId]) if (id) known.add(id)
    }

    try {
      if (!vendor) {
        vendor = createdVendorCache.get(expectedVendorName)
        if (!vendor) {
          vendor = await createQboVendor(ctx, expectedVendorName, entry.contact || { name: entry.payeeName })
          createdVendorCache.set(expectedVendorName, vendor)
          result.createdVendors.push({ Id: vendor.id, DisplayName: vendor.displayName, Active: true })
        }
      }
      const { bankAccount, expenseAccounts, apAccount } = plan.resolvedAccounts
      if (plan.entryType === 'check' && !item.existingBillId) {
        const check = await send('purchase', 'Purchase', QbOnline.buildCheckPurchasePayload({ entry, vendor, bankAccount, expenseAccounts, txnDate: plan.txnDate }))
        record({ entryType: 'check', qboTxnId: check.Id, qboBillId: '', qboBillPaymentId: '', partial: false })
      } else {
        let billId = item.existingBillId
        if (!billId) {
          billId = (await send('bill', 'Bill', QbOnline.buildBillPayload({ entry, vendor, expenseAccounts, apAccount, txnDate: plan.txnDate }))).Id
          record({ entryType: 'bill', qboTxnId: billId, qboBillId: billId, qboBillPaymentId: '', partial: true })
        }
        const payment = await send('billpayment', 'BillPayment', QbOnline.buildBillPaymentPayload({ entry, vendor, billId, bankAccount, txnDate: plan.txnDate }))
        // The finished bill replaces the waiting one, so a normal send reports one payment.
        const waitingAt = result.posted.findIndex((posted) => posted.partial && posted.qboBillId === billId)
        if (waitingAt >= 0) result.posted.splice(waitingAt, 1)
        record({ entryType: 'bill', qboTxnId: payment.Id, qboBillId: billId, qboBillPaymentId: payment.Id, partial: false })
      }
      unsent -= 1
    } catch (err) {
      const fail = (message) => result.failed.push({ settlementId: entry.id, payeeName: entry.payeeName, message })
      if (!err.uncertain) {
        unsent -= 1
        fail(sanitizeErrorMessage(err))
        continue
      }
      const found = await lookUpSettlements(ctx, { entries: [item.sourceEntry], state, closed, keepWaiting: true }).catch(() => null)
      result.posted.push(...(found?.posted || []))
      if (found) ({ state } = found)
      for (const row of found?.posted || []) for (const id of [row.qboTxnId, row.qboBillId]) known.add(id)
      if (found?.posted.some((row) => !row.partial)) {
        unanswered.delete(about)
        unsent -= 1
        continue
      }
      if (found?.posted.length) unanswered.delete(about)
      fail(found?.posted.length ? `Bill #${found.posted[0].qboBillId} was created and is not paid. Press Send again to finish it.` : NO_ANSWER)
      unsent -= 1
      if (unsent > 0) result.errors.push(`${unsent} more not sent`)
      break
    }
  }

  return { ...result, ok: result.failed.length === 0, errors: [...heldErrors(), ...result.errors] }
}

/**
 * Sends selected resell invoices to QuickBooks Online:
 * - Auto-creates missing active Customers (POST /customer) from Simple Harvest buyer/contact metadata
 * - Creates Invoice (POST /invoice) with per-load product + freight SalesItemLineDetail lines
 * - If `entry.paidAt` is set, also creates linked Payment (POST /payment) dated `entry.paidAt`
 * - If an invoice was previously posted unpaid and is now marked paid, posts only the Payment
 *
 * As with settlements, what QuickBooks already has is read first and put on record.
 */
function syncResellInvoices(options) {
  return oneAtATime(() => sendResellInvoices(options))
}

async function sendResellInvoices({ entries = [], qboConfig = {}, iifConfig = {}, customers, items, accounts, ...connection }) {
  const ctx = await openCompany(connection)
  const { realmId, environment } = ctx
  if (!Array.isArray(customers) || !Array.isArray(items) || !Array.isArray(accounts)) {
    const fetched = await fetchVendorsAndAccounts(ctx)
    customers = Array.isArray(customers) ? customers : fetched.customers
    items = Array.isArray(items) ? items : fetched.items
    accounts = Array.isArray(accounts) ? accounts : fetched.accounts
  }

  const company = QbCompany.forCompany(qboConfig, iifConfig, realmId, { accounts, items })
  const result = { ok: false, realmId, environment, posted: [], createdCustomers: [], skipped: [], failed: [], unmatchedCustomers: [], missingItems: [], errors: [] }
  const planFor = (list, state) => QbOnline.prepareQboResellSyncPlan({ entries: list, qboCustomers: customers, qboItems: items, qboAccounts: accounts, qboConfig: state, iifConfig: company.iifConfig, realmId, autoCreateCustomers: true })

  let state = company.qboConfig
  let held = {}
  const first = planFor(entries, state)
  if (first.ready.length || first.errors.length) {
    try {
      const found = await lookUpInvoices(ctx, { entries, state })
      ;({ state, held } = found)
      result.posted.push(...found.posted)
    } catch (err) {
      return { ...result, errors: [NOT_CHECKED], message: sanitizeErrorMessage(err) }
    }
  }

  const fail = (entry, message) => result.failed.push({ invoiceId: entry.id, invoiceNumber: entry.invoiceNumber, customerName: entry.customerName, message })
  const failures = () => result.failed.map((item) => `${item.invoiceNumber || item.customerName}: ${item.message}`)
  for (const entry of entries) if (held[entry.id]) fail(entry, held[entry.id])
  const plan = planFor(entries.filter((entry) => !held[entry.id]), state)
  result.skipped = plan.skipped.map((item) => ({
    invoiceId: item.entry.id,
    invoiceNumber: item.entry.invoiceNumber,
    customerName: item.entry.customerName,
    qboInvoiceId: item.existing?.qboInvoiceId || '',
    qboPaymentId: item.existing?.qboPaymentId || '',
  }))
  if (!plan.ok) {
    return { ...result, unmatchedCustomers: plan.unmatchedCustomers, missingItems: plan.missingItems, errors: [...plan.errors, ...failures()] }
  }

  const known = new Set(Object.values(state.postedInvoices).filter((row) => !row.realmId || row.realmId === realmId).flatMap((row) => [row.qboInvoiceId, row.qboPaymentId]).filter(Boolean))
  const createdCustomerCache = new Map()
  let unsent = plan.ready.length

  for (const item of plan.ready) {
    const { entry, expectedCustomerName, action } = item
    const about = `${realmId}:resell:${entry.id}`
    let customer = item.customer
    const record = (qboInvoiceId, qboPaymentId, partial = false) => {
      result.posted.push({
        invoiceId: entry.id,
        invoiceNumber: entry.invoiceNumber,
        realmId,
        environment,
        qboInvoiceId,
        qboPaymentId,
        partial,
        postedAt: new Date().toISOString(),
        txnDate: QbOnline.formatQboDate(entry.date || new Date()),
        paidAt: qboPaymentId ? QbOnline.formatQboDate(entry.paidAt || '') : '',
        amount: entry.amount,
        customerId: customer.id,
        customerName: customer.displayName,
        buyerName: entry.customerName,
        commodity: entry.commodity,
      })
      state = Recovery.applyResult(state, { realmId, posted: result.posted.slice(-1) })
      for (const id of [qboInvoiceId, qboPaymentId]) if (id) known.add(id)
    }
    let invoiceId = item.existingInvoiceId || ''
    try {
      if (!customer) {
        customer = createdCustomerCache.get(expectedCustomerName)
        if (!customer) {
          customer = await createQboCustomer(ctx, expectedCustomerName, entry.contact || { name: entry.customerName })
          createdCustomerCache.set(expectedCustomerName, customer)
          result.createdCustomers.push({ Id: customer.id, DisplayName: customer.displayName, Active: true })
        }
      }
      const { productItem, freightItem, depositAccount } = plan.resolvedResell
      if (!invoiceId) {
        invoiceId = (await createOnce(ctx, 'invoice', 'Invoice', QbOnline.buildInvoicePayload({ entry, customer, productItem, freightItem }), { about, known })).Id
      }
      if (action === 'invoice-only') record(invoiceId, '')
      else {
        try {
          const payment = await createOnce(ctx, 'payment', 'Payment', QbOnline.buildInvoicePaymentPayload({ entry, customer, invoiceId, depositAccount }), { about, known })
          record(invoiceId, payment.Id)
        } catch (err) {
          record(invoiceId, '', true)
          throw err
        }
      }
      unsent -= 1
    } catch (err) {
      unsent -= 1
      if (!err.uncertain) {
        fail(entry, sanitizeErrorMessage(err))
        continue
      }
      const found = await lookUpInvoices(ctx, { entries: [entry], state }).catch(() => null)
      result.posted.push(...(found?.posted || []))
      if (found) ({ state } = found)
      if (found?.posted.length) unanswered.delete(about)
      if (QbOnline.isResellInvoiceSynced(state.postedInvoices, entry.id, realmId, entry.paidAt)) continue
      fail(entry, NO_ANSWER)
      if (unsent > 0) result.errors.push(`${unsent} more not sent`)
      break
    }
  }

  return { ...result, ok: result.failed.length === 0, errors: [...failures(), ...result.errors] }
}

module.exports = {
  TOKEN_FILE_NAME,
  CREDENTIALS_FILE_NAME,
  DEFAULT_REDIRECT_URI,
  PRODUCTION_REDIRECT_URI,
  INTUIT_AUTH_URL,
  INTUIT_TOKEN_URL,
  INTUIT_REVOKE_URL,
  QBO_SANDBOX_BASE,
  QBO_PROD_BASE,
  QBO_SCOPE,
  QBO_MINOR_VERSION,
  readEnvConfig,
  resolveOAuthConfig,
  tokenFilePath,
  credentialsFilePath,
  encryptTokenPayload,
  decryptTokenPayload,
  saveTokens,
  loadTokens,
  clearTokens,
  saveCredentials,
  loadCredentials,
  clearCredentials,
  publicConnectionStatus,
  sanitizeErrorMessage,
  parseRedirectUri,
  buildAuthorizeUrl,
  connectOAuth,
  disconnectOAuth,
  getValidTokens,
  qboRequest,
  fetchCompanyInfo,
  fetchVendorsAndAccounts,
  fetchNextInvoiceNumber,
  createQboVendor,
  createQboCustomer,
  syncSettlements,
  syncResellInvoices,
  findSent,
}
