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

const TOKEN_FILE_NAME = 'qbo-tokens.enc'
const CREDENTIALS_FILE_NAME = 'qbo-credentials.enc'
const DEFAULT_REDIRECT_URI = 'http://localhost:43821/qbo/callback'
const INTUIT_AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2'
const INTUIT_TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer'
const INTUIT_REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke'
const QBO_SANDBOX_BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company'
const QBO_PROD_BASE = 'https://quickbooks.api.intuit.com/v3/company'
const QBO_SCOPE = 'com.intuit.quickbooks.accounting'
const QBO_MINOR_VERSION = '75'
const TOKEN_REFRESH_SKEW_MS = 120 * 1000
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000

/**
 * Reads QuickBooks Online OAuth configuration from environment variables.
 * Never logs or returns raw secret values to the renderer.
 */
function readEnvConfig(env = process.env) {
  const clientId = String(env.QBO_CLIENT_ID || env.INTUIT_CLIENT_ID || '').trim()
  const clientSecret = String(env.QBO_CLIENT_SECRET || env.INTUIT_CLIENT_SECRET || '').trim()
  const redirectUri = String(env.QBO_REDIRECT_URI || DEFAULT_REDIRECT_URI).trim() || DEFAULT_REDIRECT_URI
  const rawEnv = String(env.QBO_ENVIRONMENT || '').trim().toLowerCase()
  const defaultEnvironment = rawEnv === 'production' || rawEnv === 'prod' ? 'production' : 'sandbox'
  return {
    clientId,
    clientSecret,
    redirectUri,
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
      redirectUri: envCfg.redirectUri,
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
    redirectUri: oauthCfg.redirectUri,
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

function parseRedirectUri(rawUri) {
  let parsed
  try {
    parsed = new URL(rawUri || DEFAULT_REDIRECT_URI)
  } catch {
    throw new Error('QBO_REDIRECT_URI is not a valid URL.')
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new Error('QBO_REDIRECT_URI must use http://127.0.0.1:<port>/... or http://localhost:<port>/... for desktop OAuth.')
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
    throw new Error(`QuickBooks OAuth token request failed: ${sanitizeErrorMessage(detail, [clientSecret])}`)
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
 * Runs the interactive OAuth 2.0 loopback flow in the system browser (macOS & Windows).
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
  const redirect = parseRedirectUri(envCfg.redirectUri)
  const state = crypto.randomBytes(32).toString('hex')
  const authUrl = buildAuthorizeUrl({
    clientId: envCfg.clientId,
    redirectUri: envCfg.redirectUri,
    state,
  })

  if (!authUrl.startsWith('https://appcenter.intuit.com/connect/oauth2')) {
    throw new Error('Unexpected QuickBooks Online authorization host.')
  }

  const callbackResult = await new Promise((resolve, reject) => {
    let settled = false
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://${redirect.hostname}:${redirect.port}`)
        if (reqUrl.pathname !== redirect.pathname) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Not found')
          return
        }
        const errorParam = reqUrl.searchParams.get('error')
        const returnedState = reqUrl.searchParams.get('state') || ''
        const code = reqUrl.searchParams.get('code') || ''
        const realmId = reqUrl.searchParams.get('realmId') || ''

        if (errorParam) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h2>QuickBooks Online connection cancelled</h2><p>You can close this tab and return to Simple Harvest.</p></body></html>')
          finish(new Error(`QuickBooks Online authorization failed: ${errorParam}`))
          return
        }
        if (!timingSafeEquals(state, returnedState)) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h2>Invalid OAuth state</h2><p>Please retry connecting from Simple Harvest.</p></body></html>')
          finish(new Error('QuickBooks Online OAuth state mismatch.'))
          return
        }
        if (!code || !realmId) {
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
      redirect_uri: envCfg.redirectUri,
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

async function qboRequest({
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

  const response = await fetchImpl(url.toString(), init)
  const text = await response.text()
  let data = {}
  try {
    data = JSON.parse(text)
  } catch {
    data = {}
  }
  if (!response.ok) {
    throw new Error(sanitizeErrorMessage(extractQboErrorMessage(data, response.status), [tokens.accessToken, tokens.refreshToken]))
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

async function queryAllEntities(entityName, ctx) {
  const results = []
  let startPosition = 1
  const pageSize = 1000
  for (let page = 0; page < 20; page += 1) {
    const sql = `SELECT * FROM ${entityName} STARTPOSITION ${startPosition} MAXRESULTS ${pageSize}`
    const { data } = await qboRequest({
      ...ctx,
      method: 'GET',
      endpoint: 'query',
      query: { query: sql },
    })
    const batch = Array.isArray(data?.QueryResponse?.[entityName]) ? data.QueryResponse[entityName] : []
    results.push(...batch)
    if (batch.length < pageSize) break
    startPosition += pageSize
  }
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
  const { data } = await qboRequest({
    ...ctx,
    method: 'POST',
    endpoint: 'vendor',
    body: payload,
  })
  const created = data?.Vendor
  const id = String(created?.Id || '')
  const name = String(created?.DisplayName || payload.DisplayName || '').trim()
  if (!id) {
    throw new Error(`QuickBooks Online did not return a Vendor Id for "${payload.DisplayName}".`)
  }
  return { id, displayName: name }
}

async function createQboCustomer(ctx, displayName, contact) {
  const payload = QbOnline.buildCustomerCreatePayload(displayName, contact)
  const { data } = await qboRequest({
    ...ctx,
    method: 'POST',
    endpoint: 'customer',
    body: payload,
  })
  const created = data?.Customer
  const id = String(created?.Id || '')
  const name = String(created?.DisplayName || payload.DisplayName || '').trim()
  if (!id) {
    throw new Error(`QuickBooks Online did not return a Customer Id for "${payload.DisplayName}".`)
  }
  return { id, displayName: name }
}

/**
 * Syncs the selected settlements to QuickBooks Online idempotently:
 * - Direct checks -> POST /purchase (PaymentType: "Check")
 * - Bills -> POST /bill + POST /billpayment (PayType: "Check", linked to the Bill)
 * - Auto-creates missing active Vendors (POST /vendor) from Simple Harvest contact metadata
 * - Skips any settlement ID already recorded as posted for this QBO realmId
 */
async function syncSettlements({
  entries = [],
  entryType = 'check',
  txnDate = '',
  qboConfig = {},
  iifConfig = {},
  userDataDir,
  safeStorage,
  env = process.env,
  fetchImpl = globalThis.fetch,
  vendors: providedVendors,
  accounts: providedAccounts,
}) {
  const ctx = { userDataDir, safeStorage, env, fetchImpl }
  const tokens = await getValidTokens(ctx)
  const realmId = tokens.realmId
  const environment = tokens.environment

  let vendors = providedVendors
  let accounts = providedAccounts
  if (!Array.isArray(vendors) || !Array.isArray(accounts)) {
    const fetched = await fetchVendorsAndAccounts(ctx)
    vendors = fetched.vendors
    accounts = fetched.accounts
  }

  const plan = QbOnline.prepareQboSyncPlan({
    entries,
    qboVendors: vendors,
    qboAccounts: accounts,
    qboConfig,
    iifConfig,
    entryType,
    txnDate,
    realmId,
    autoCreateVendors: true,
  })

  if (!plan.ok) {
    return {
      ok: false,
      realmId,
      environment,
      entryType: plan.entryType,
      posted: [],
      createdVendors: [],
      skipped: plan.skipped.map((item) => ({
        settlementId: item.entry.id,
        payeeName: item.entry.payeeName,
        qboTxnId: item.existing?.qboTxnId || '',
        qboBillId: item.existing?.qboBillId || '',
        qboBillPaymentId: item.existing?.qboBillPaymentId || '',
      })),
      failed: [],
      unmatchedVendors: plan.unmatchedVendors,
      missingAccounts: plan.missingAccounts,
      errors: plan.errors,
    }
  }

  const posted = []
  const failed = []
  const createdVendors = []
  const createdVendorCache = new Map()

  for (const item of plan.ready) {
    const { entry, expectedVendorName, existingBillId, sequence } = item
    const linesByAccount = QbOnline.summarizeLinesByAccount(entry.lines)
    const entryLoads = Array.isArray(entry.loads)
      ? entry.loads.map((l) => ({
          loadId: String(l.loadId || ''),
          baseLoadId: String(l.baseLoadId || l.loadId || ''),
          ticketNumber: String(l.ticketNumber || l.baseLoadId || l.loadId || ''),
          net: Number(l.net) || 0,
          tons: l.tons,
          moisturePct: l.moisturePct,
          rate: l.rate,
        })).filter((l) => l.loadId)
      : []
    const loadIds = entryLoads.map((l) => l.loadId)
    let vendor = item.vendor
    try {
      if (!vendor) {
        if (createdVendorCache.has(expectedVendorName)) {
          vendor = createdVendorCache.get(expectedVendorName)
        } else {
          vendor = await createQboVendor(ctx, expectedVendorName, entry.contact || { name: entry.payeeName })
          createdVendorCache.set(expectedVendorName, vendor)
          createdVendors.push({ Id: vendor.id, DisplayName: vendor.displayName, Active: true })
        }
      }
      if (plan.entryType === 'check') {
        const payload = QbOnline.buildCheckPurchasePayload({
          entry,
          vendor,
          bankAccount: plan.resolvedAccounts.bankAccount,
          expenseAccounts: plan.resolvedAccounts.expenseAccounts,
          txnDate: plan.txnDate,
        })
        const { data } = await qboRequest({
          ...ctx,
          method: 'POST',
          endpoint: 'purchase',
          body: payload,
        })
        const qboTxnId = String(data?.Purchase?.Id || '')
        if (!qboTxnId) {
          throw new Error('QuickBooks Online did not return a Purchase Id.')
        }
        posted.push({
          settlementId: entry.id,
          realmId,
          environment,
          entryType: 'check',
          qboTxnId,
          qboBillId: '',
          qboBillPaymentId: '',
          partial: false,
          postedAt: new Date().toISOString(),
          txnDate: plan.txnDate,
          amount: entry.net,
          net: entry.net,
          linesByAccount,
          sequence: sequence || 1,
          ...(loadIds.length ? { loadIds, loads: entryLoads } : {}),
          vendorId: vendor.id,
          vendorName: vendor.displayName,
          payeeName: entry.payeeName,
          commodity: entry.commodity,
          role: entry.role,
          ...(entry.payMoisturePct ? { payMoisturePct: entry.payMoisturePct } : {}),
        })
      } else {
        let billId = existingBillId || ''
        if (!billId) {
          const billPayload = QbOnline.buildBillPayload({
            entry,
            vendor,
            expenseAccounts: plan.resolvedAccounts.expenseAccounts,
            apAccount: plan.resolvedAccounts.apAccount,
            txnDate: plan.txnDate,
          })
          const { data: billData } = await qboRequest({
            ...ctx,
            method: 'POST',
            endpoint: 'bill',
            body: billPayload,
          })
          billId = String(billData?.Bill?.Id || '')
          if (!billId) {
            throw new Error('QuickBooks Online did not return a Bill Id.')
          }
        }

        try {
          const paymentPayload = QbOnline.buildBillPaymentPayload({
            entry,
            vendor,
            billId,
            bankAccount: plan.resolvedAccounts.bankAccount,
            txnDate: plan.txnDate,
          })
          const { data: payData } = await qboRequest({
            ...ctx,
            method: 'POST',
            endpoint: 'billpayment',
            body: paymentPayload,
          })
          const billPaymentId = String(payData?.BillPayment?.Id || '')
          if (!billPaymentId) {
            throw new Error('QuickBooks Online did not return a BillPayment Id.')
          }
          posted.push({
            settlementId: entry.id,
            realmId,
            environment,
            entryType: 'bill',
            qboTxnId: billPaymentId,
            qboBillId: billId,
            qboBillPaymentId: billPaymentId,
            partial: false,
            postedAt: new Date().toISOString(),
            txnDate: plan.txnDate,
            amount: entry.net,
            net: entry.net,
            linesByAccount,
            sequence: sequence || 1,
            ...(loadIds.length ? { loadIds, loads: entryLoads } : {}),
            vendorId: vendor.id,
            vendorName: vendor.displayName,
            payeeName: entry.payeeName,
            commodity: entry.commodity,
            role: entry.role,
            ...(entry.payMoisturePct ? { payMoisturePct: entry.payMoisturePct } : {}),
          })
        } catch (payErr) {
          // Record the partial Bill ID so a retry creates only the BillPayment and never duplicates the Bill
          posted.push({
            settlementId: entry.id,
            realmId,
            environment,
            entryType: 'bill',
            qboTxnId: billId,
            qboBillId: billId,
            qboBillPaymentId: '',
            partial: true,
            postedAt: new Date().toISOString(),
            txnDate: plan.txnDate,
            amount: entry.net,
            net: entry.net,
            linesByAccount,
            sequence: sequence || 1,
            ...(loadIds.length ? { loadIds, loads: entryLoads } : {}),
            vendorId: vendor.id,
            vendorName: vendor.displayName,
            payeeName: entry.payeeName,
            commodity: entry.commodity,
            role: entry.role,
            ...(entry.payMoisturePct ? { payMoisturePct: entry.payMoisturePct } : {}),
          })
          throw payErr
        }
      }
    } catch (err) {
      failed.push({
        settlementId: entry.id,
        payeeName: entry.payeeName,
        message: sanitizeErrorMessage(err),
      })
    }
  }

  return {
    ok: failed.length === 0,
    realmId,
    environment,
    entryType: plan.entryType,
    posted,
    createdVendors,
    skipped: plan.skipped.map((item) => ({
      settlementId: item.entry.id,
      payeeName: item.entry.payeeName,
      qboTxnId: item.existing?.qboTxnId || '',
      qboBillId: item.existing?.qboBillId || '',
      qboBillPaymentId: item.existing?.qboBillPaymentId || '',
    })),
    failed,
    unmatchedVendors: [],
    missingAccounts: [],
    errors: failed.map((f) => `${f.payeeName}: ${f.message}`),
  }
}

/**
 * Syncs selected resell invoices to QuickBooks Online idempotently:
 * - Auto-creates missing active Customers (POST /customer) from Simple Harvest buyer/contact metadata
 * - Creates Invoice (POST /invoice) with per-load product + freight SalesItemLineDetail lines
 * - If `entry.paidAt` is set, also creates linked Payment (POST /payment) dated `entry.paidAt`
 * - If an invoice was previously posted unpaid and is now marked paid, posts only the Payment
 */
async function syncResellInvoices({
  entries = [],
  qboConfig = {},
  iifConfig = {},
  userDataDir,
  safeStorage,
  env = process.env,
  fetchImpl = globalThis.fetch,
  customers: providedCustomers,
  items: providedItems,
  accounts: providedAccounts,
}) {
  const ctx = { userDataDir, safeStorage, env, fetchImpl }
  const tokens = await getValidTokens(ctx)
  const realmId = tokens.realmId
  const environment = tokens.environment

  let customers = providedCustomers
  let items = providedItems
  let accounts = providedAccounts
  if (!Array.isArray(customers) || !Array.isArray(items) || !Array.isArray(accounts)) {
    const fetched = await fetchVendorsAndAccounts(ctx)
    customers = Array.isArray(customers) ? customers : fetched.customers
    items = Array.isArray(items) ? items : fetched.items
    accounts = Array.isArray(accounts) ? accounts : fetched.accounts
  }

  const plan = QbOnline.prepareQboResellSyncPlan({
    entries,
    qboCustomers: customers,
    qboItems: items,
    qboAccounts: accounts,
    qboConfig,
    iifConfig,
    realmId,
    autoCreateCustomers: true,
  })

  if (!plan.ok) {
    return {
      ok: false,
      realmId,
      environment,
      posted: [],
      createdCustomers: [],
      skipped: plan.skipped.map((item) => ({
        invoiceId: item.entry.id,
        invoiceNumber: item.entry.invoiceNumber,
        customerName: item.entry.customerName,
        qboInvoiceId: item.existing?.qboInvoiceId || '',
        qboPaymentId: item.existing?.qboPaymentId || '',
      })),
      failed: [],
      unmatchedCustomers: plan.unmatchedCustomers,
      missingItems: plan.missingItems,
      errors: plan.errors,
    }
  }

  const posted = []
  const failed = []
  const createdCustomers = []
  const createdCustomerCache = new Map()

  for (const item of plan.ready) {
    const { entry, expectedCustomerName, existingInvoiceId, action } = item
    let customer = item.customer
    try {
      if (!customer) {
        if (createdCustomerCache.has(expectedCustomerName)) {
          customer = createdCustomerCache.get(expectedCustomerName)
        } else {
          customer = await createQboCustomer(ctx, expectedCustomerName, entry.contact || { name: entry.customerName })
          createdCustomerCache.set(expectedCustomerName, customer)
          createdCustomers.push({ Id: customer.id, DisplayName: customer.displayName, Active: true })
        }
      }

      let invoiceId = existingInvoiceId || ''
      if (!invoiceId) {
        const invPayload = QbOnline.buildInvoicePayload({
          entry,
          customer,
          productItem: plan.resolvedResell.productItem,
          freightItem: plan.resolvedResell.freightItem,
        })
        const { data: invData } = await qboRequest({
          ...ctx,
          method: 'POST',
          endpoint: 'invoice',
          body: invPayload,
        })
        invoiceId = String(invData?.Invoice?.Id || '')
        if (!invoiceId) {
          throw new Error('QuickBooks Online did not return an Invoice Id.')
        }
      }

      if (action === 'invoice-only') {
        posted.push({
          invoiceId: entry.id,
          invoiceNumber: entry.invoiceNumber,
          realmId,
          environment,
          qboInvoiceId: invoiceId,
          qboPaymentId: '',
          partial: false,
          postedAt: new Date().toISOString(),
          txnDate: QbOnline.formatQboDate(entry.date || new Date()),
          paidAt: '',
          amount: entry.amount,
          customerId: customer.id,
          customerName: customer.displayName,
          buyerName: entry.customerName,
          commodity: entry.commodity,
        })
      } else {
        try {
          const payPayload = QbOnline.buildInvoicePaymentPayload({
            entry,
            customer,
            invoiceId,
            depositAccount: plan.resolvedResell.depositAccount,
          })
          const { data: payData } = await qboRequest({
            ...ctx,
            method: 'POST',
            endpoint: 'payment',
            body: payPayload,
          })
          const paymentId = String(payData?.Payment?.Id || '')
          if (!paymentId) {
            throw new Error('QuickBooks Online did not return a Payment Id.')
          }
          posted.push({
            invoiceId: entry.id,
            invoiceNumber: entry.invoiceNumber,
            realmId,
            environment,
            qboInvoiceId: invoiceId,
            qboPaymentId: paymentId,
            partial: false,
            postedAt: new Date().toISOString(),
            txnDate: QbOnline.formatQboDate(entry.date || new Date()),
            paidAt: QbOnline.formatQboDate(entry.paidAt || ''),
            amount: entry.amount,
            customerId: customer.id,
            customerName: customer.displayName,
            buyerName: entry.customerName,
            commodity: entry.commodity,
          })
        } catch (payErr) {
          // Record the created Invoice ID so retry only posts the Payment without duplicating the Invoice
          posted.push({
            invoiceId: entry.id,
            invoiceNumber: entry.invoiceNumber,
            realmId,
            environment,
            qboInvoiceId: invoiceId,
            qboPaymentId: '',
            partial: true,
            postedAt: new Date().toISOString(),
            txnDate: QbOnline.formatQboDate(entry.date || new Date()),
            paidAt: '',
            amount: entry.amount,
            customerId: customer.id,
            customerName: customer.displayName,
            buyerName: entry.customerName,
            commodity: entry.commodity,
          })
          throw payErr
        }
      }
    } catch (err) {
      failed.push({
        invoiceId: entry.id,
        invoiceNumber: entry.invoiceNumber,
        customerName: entry.customerName,
        message: sanitizeErrorMessage(err),
      })
    }
  }

  return {
    ok: failed.length === 0,
    realmId,
    environment,
    posted,
    createdCustomers,
    skipped: plan.skipped.map((item) => ({
      invoiceId: item.entry.id,
      invoiceNumber: item.entry.invoiceNumber,
      customerName: item.entry.customerName,
      qboInvoiceId: item.existing?.qboInvoiceId || '',
      qboPaymentId: item.existing?.qboPaymentId || '',
    })),
    failed,
    unmatchedCustomers: [],
    missingItems: [],
    errors: failed.map((f) => `${f.invoiceNumber || f.customerName}: ${f.message}`),
  }
}

module.exports = {
  TOKEN_FILE_NAME,
  CREDENTIALS_FILE_NAME,
  DEFAULT_REDIRECT_URI,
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
}
