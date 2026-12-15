/**
 * Simple Harvest marketing site server.
 *
 * Run from the repo root with: node site/server.mjs
 *
 * Storage: questions, feature requests, and reviews go to Postgres when the
 * host provides DATABASE_URL, and to site/data/submissions.json otherwise. The
 * site does not show them back to visitors.
 *
 * Routes: the browser posts to /api/question, /api/feature, and /api/review.
 * A post from another site is refused. The host may call this API with its own
 * Host header, so a post from the public site name is accepted. A request body
 * is limited to 8000 bytes (64000 for /api/report) and a larger one is
 * refused before the rest is read.
 *
 * Visitors: a visitor is identified by a signed cookie (sh_visitor): 128 random
 * bits plus an HMAC of them keyed by VISITOR_TAG_SECRET. Request headers such as
 * x-forwarded-for are not used to pick a visitor. A post without a valid cookie
 * is a new visitor, and the reply sets a cookie once the post passes the
 * limits. Without a usable key the visitor is the socket address. A host that
 * supplies a trusted address can pass it in with the addressOf option.
 *
 * Limits per visitor: five posts in ten minutes, and five of each kind in one
 * hour. Each visitor also holds at most five rows per list (VISITOR_SHARE), and
 * a later note replaces that visitor's own oldest one.
 *
 * Limits for new visitors: a request without a valid cookie counts against a
 * per-source ceiling of five new visitors per minute and twenty per hour, plus
 * global caps across all sources of forty new visitors per hour and one hundred
 * fifty per day. The source is the socket address. A host's web functions have
 * no socket address, so there the source is the forwarded address the host adds
 * (x-vercel-forwarded-for, then the last entry of x-forwarded-for, then
 * x-real-ip; an IPv6 sender is one source per /64). Each source has its own
 * row, so one source cannot use up another source's per-source allowance. A
 * request with no usable address shares one row. A source taken from a
 * forwarding header also counts against a twenty-per-minute backstop, counted
 * only after the source passed its own row. A visitor with a valid signed
 * cookie skips all new-visitor ceilings.
 *
 * Lists: each list holds at most 500 rows, and notes older than thirty days are
 * left out. When a list is full, a new visitor's note replaces the oldest note
 * that is older than seven days. If no note is that old, the new visitor is
 * refused. A note newer than seven days is never dropped for someone else.
 *
 * Visitor tag: the saved tag is a one-way HMAC keyed by VISITOR_TAG_SECRET and
 * the raw address is not stored. A key that is unset, empty, shorter than 32
 * characters, or the known placeholder is not used. With Postgres storage a
 * post is refused (503) until a usable key is set. The local JSON store needs no
 * key. The post limit, kind quota, and question-mail limit are saved with the
 * tag so a restart does not clear them. Old limit rows are swept at most once
 * every ten minutes.
 *
 * Question mail: a saved question is mailed to the address in the
 * QUESTION_ALERT_ADDRESS secret when it is set to a valid address and the mail
 * settings are present. With no address the alert is skipped, the question is
 * still saved, and the log says the alert address is not set. A
 * few emails go out per ten minutes and one visitor gets at most one in that
 * time. A question past either limit is still saved. The visitor waits for the
 * send up to a short limit. If no email went out, the reply says so and the
 * reason is logged without any setting value.
 *
 * Reports: POST /api/report takes a report from the desktop app and emails it
 * to the address in the REPORT_TO_ADDRESS secret, so the app never sees that
 * address. The request needs the X-Simple-Harvest-Client header (a public
 * constant) and an X-Simple-Harvest-Token that matches REPORT_ADDRESS_TOKEN,
 * and must not come from another site. With the token unset or shorter than 32
 * characters every report is refused. The preflight is refused with no CORS
 * headers. The token is built into the desktop app, so anyone who extracts it
 * can send reports. The limits are two per source and six site-wide per hour,
 * and a report can only be emailed to the owner.
 * GET /api/report-address is kept for older app builds and always answers
 * null.
 */
import http from 'node:http'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openStore, VISITOR_SHARE, savedVisitorTag, visitorKey, quotaExpired, NOTE_MAX_AGE_MS, QUOTA_WINDOW_MS, RATE_WINDOW_MS } from './store.mjs'
import { sendQuestionMail, sendReportMail } from './mail.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const ALLOWED = new Set(['.html', '.css', '.js', '.jpg', '.jpeg', '.png', '.svg', '.ico', '.webp', '.mp4', '.vtt', '.xml'])
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
}
const STREAMED = new Set(['.mp4'])
const KINDS = {
  '/question.html': 'questions',
  '/feature.html': 'features',
  '/review.html': 'reviews',
  '/api/question': 'questions',
  '/api/feature': 'features',
  '/api/review': 'reviews',
}
const SAVED = {
  '/question.html': 'Saved. Your question is not shown on this site.',
  '/feature.html': 'Saved. Your request is not shown on this site.',
  '/review.html': 'Saved. Your review is saved for us to read.',
}
const SAVED_NO_MAIL = 'Saved, but the email alert did not go out. Your question is kept, and we may be slower to see it.'
const ERRORS = {
  empty: 'Write a message before sending.',
  name: 'Keep the name under 80 characters.',
  text: 'Keep the message under 2000 characters.',
  large: 'That message is too large.',
  rate: 'Please wait a little while before sending another one.',
  quota: 'You have sent enough of these for now.',
  full: 'That list is full right now.',
  save: 'Could not save that. Try again.',
  bad: 'Could not read that message.',
  origin: 'Could not save that. Try again.',
  timeout: 'That took too long. Try again.',
  unavailable: 'Saving is not available right now. Try again later.',
  reportDenied: 'This request is not allowed.',
  reportMethod: 'Send a report with POST.',
  reportUnavailable: 'Reports are not available right now. Try again later.',
  reportText: 'Keep the report under 40000 characters.',
}
const NAME_MAX = 80
const TEXT_MAX = 2000
const BODY_MAX = 8000
const LIST_MAX = 500
const VISITOR_MAX = VISITOR_SHARE
const SOCKET_SCALE = 10
const DEFAULT_CEILING_MAX = 5
const DEFAULT_CEILING_HOUR_MAX = 20
const DEFAULT_GLOBAL_NEW_VISITOR_HOUR_MAX = 40
const DEFAULT_GLOBAL_NEW_VISITOR_DAY_MAX = 150
const DEFAULT_HINTED_MAX = 20
const DEFAULT_CEILING_WINDOW_MS = 60 * 1000
const DEFAULT_CEILING_HOUR_WINDOW_MS = 60 * 60 * 1000
const DEFAULT_GLOBAL_NEW_VISITOR_DAY_WINDOW_MS = 24 * 60 * 60 * 1000
const DEFAULT_VISITOR_CAP = 1000
const DEFAULT_HITS = 5
const DEFAULT_WINDOW_MS = RATE_WINDOW_MS
const DEFAULT_HIT_CAP = 1000
const DEFAULT_MAIL_MAX = 5
const DEFAULT_ADDRESS_HITS = 5
const DEFAULT_REPORT_MAX = 2
const DEFAULT_REPORT_CEILING = 6
const DEFAULT_REPORT_WINDOW_MS = 60 * 60 * 1000
export const REPORT_PATH = '/api/report'
export const REPORT_BODY_MAX = 64000
export const REPORT_TEXT_MAX = 40000
export const REPORT_SUBJECT_MAX = 100
const REPORT_VERSION_MAX = 40
export const REPORT_ADDRESS_HEADER = 'x-simple-harvest-client'
export const REPORT_ADDRESS_CLIENT = 'hmc-desktop'
export const REPORT_ADDRESS_TOKEN_HEADER = 'x-simple-harvest-token'
export const REPORT_TOKEN_MIN = 32
export const DOWNLOAD_PATH = '/api/download'
export const RELEASE_API_URL = 'https://api.github.com/repos/skraft05/hmc-harvest-manager/releases/latest'
export const RELEASE_FALLBACK_URL = 'https://github.com/skraft05/hmc-harvest-manager/releases/latest'
const DOWNLOAD_SUFFIXES = {
  mac: '-mac.zip',
  windows: '-windows.zip',
}
const DEFAULT_RELEASE_CACHE_MS = 5 * 60 * 1000
const DEFAULT_RELEASE_TIMEOUT_MS = 5000
export const VISITOR_COOKIE = 'sh_visitor'
const VISITOR_COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60
const DEFAULT_BODY_TIMEOUT_MS = 10000
const DEFAULT_MAIL_WAIT_MS = 10000

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
}

export function createHandler(options = {}) {
  const root = options.root || ROOT
  const dataPath = options.dataPath || path.join(root, 'data', 'submissions.json')
  const store = options.store || openStore({ storage: options.storage, dataPath })
  const hits = options.hits || new Map()
  const maxHits = options.maxHits ?? DEFAULT_HITS
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
  const hitCap = options.hitCap ?? DEFAULT_HIT_CAP
  const bodyTimeoutMs = options.bodyTimeoutMs ?? options.requestTimeoutMs ?? DEFAULT_BODY_TIMEOUT_MS
  const listMax = options.listMax ?? LIST_MAX
  const visitorMax = options.visitorMax ?? VISITOR_MAX
  const quotaWindowMs = options.quotaWindowMs ?? QUOTA_WINDOW_MS
  const visitorCap = options.visitorCap ?? DEFAULT_VISITOR_CAP
  const visitors = options.visitors || new Map()
  const readQuestionAddress = options.questionAddress || (() => process.env.QUESTION_ALERT_ADDRESS)
  const mail = options.mail || (async (message) => {
    const to = validReportAddress(readQuestionAddress())
    if (!to) return { sent: false, reason: 'address' }
    return sendQuestionMail(message, { to })
  })
  const mailMax = options.mailMax ?? DEFAULT_MAIL_MAX
  const mailWindowMs = options.mailWindowMs ?? windowMs
  const mailWaitMs = options.mailWaitMs ?? DEFAULT_MAIL_WAIT_MS
  const mailSends = options.mailSends || { start: null, count: 0 }
  const mailVisitors = options.mailVisitors || new Map()
  const mailVisitorGapMs = options.mailVisitorGapMs ?? mailWindowMs
  const noteMaxAgeMs = options.noteMaxAgeMs ?? NOTE_MAX_AGE_MS
  const fullNoteMaxAgeMs = options.fullNoteMaxAgeMs
  const ceilingHits = options.ceilingHits || new Map()
  const ceilingHourHits = options.ceilingHourHits || new Map()
  const globalHourHits = options.globalHourHits || new Map()
  const globalDayHits = options.globalDayHits || new Map()
  const hintedHits = options.hintedHits || new Map()
  const hintedMax = options.hintedMax ?? DEFAULT_HINTED_MAX
  const ceilingMax = options.ceilingMax ?? DEFAULT_CEILING_MAX
  const ceilingWindowMs = options.ceilingWindowMs ?? DEFAULT_CEILING_WINDOW_MS
  const ceilingHourMax = options.ceilingHourMax ?? Math.max(DEFAULT_CEILING_HOUR_MAX, ceilingMax)
  const ceilingHourWindowMs = options.ceilingHourWindowMs ?? DEFAULT_CEILING_HOUR_WINDOW_MS
  const globalHourMax = options.globalHourMax ?? Math.max(DEFAULT_GLOBAL_NEW_VISITOR_HOUR_MAX, ceilingHourMax, hintedMax)
  const globalDayMax = options.globalDayMax ?? Math.max(DEFAULT_GLOBAL_NEW_VISITOR_DAY_MAX, globalHourMax)
  const globalDayWindowMs = options.globalDayWindowMs ?? DEFAULT_GLOBAL_NEW_VISITOR_DAY_WINDOW_MS
  const tagSecret = options.tagSecret
  const addressHits = options.addressHits || new Map()
  const addressMax = options.addressMax ?? DEFAULT_ADDRESS_HITS
  const readReportAddress = options.reportAddress || (() => process.env.REPORT_TO_ADDRESS)
  const readReportToken = options.reportToken || (() => process.env.REPORT_ADDRESS_TOKEN)
  const reportHits = options.reportHits || new Map()
  const reportMax = options.reportMax ?? DEFAULT_REPORT_MAX
  const reportCeiling = options.reportCeiling ?? DEFAULT_REPORT_CEILING
  const reportWindowMs = options.reportWindowMs ?? DEFAULT_REPORT_WINDOW_MS
  const sendReport = options.sendReport || ((message, to) => sendReportMail(message, { to }))
  const addressOf = typeof options.addressOf === 'function' ? options.addressOf : null
  const requireTagKey = options.requireTagKey ?? store.mode === 'postgres'
  const fetchRelease = typeof options.fetchRelease === 'function' ? options.fetchRelease : defaultFetchRelease
  const releaseCacheMs = options.releaseCacheMs ?? DEFAULT_RELEASE_CACHE_MS
  const releaseCache = options.releaseCache || { expiresAt: 0, assets: null }
  const persistLimits = options.persistLimits !== false
    && !options.hits
    && !options.visitors
    && !options.mailSends
    && !options.mailVisitors
    && typeof store.withLimits === 'function'
  const ctx = {
    root, store, hits, visitors, mail, mailSends, mailVisitors,
    maxHits, windowMs, hitCap, visitorMax, quotaWindowMs, visitorCap,
    mailMax, mailWindowMs, mailVisitorGapMs, mailWaitMs, bodyTimeoutMs, listMax, noteMaxAgeMs, fullNoteMaxAgeMs, persistLimits, tagSecret,
    ceilingHits, ceilingMax, ceilingWindowMs, ceilingHourHits, ceilingHourMax, ceilingHourWindowMs,
    globalHourHits, globalHourMax, globalDayHits, globalDayMax, globalDayWindowMs, hintedHits, hintedMax,
    reportHits, reportMax, reportCeiling, reportWindowMs, sendReport,
    addressHits, addressMax, readReportAddress, readReportToken, addressOf, requireTagKey,
    fetchRelease, releaseCacheMs, releaseCache,
  }
  return (req, res) => {
    handle(req, res, ctx).catch(() => {
      if (res.headersSent || res.writableEnded) return
      sendText(res, 500, ERRORS.save)
    })
  }
}

let liveHandler

export default function handler(req, res) {
  if (!liveHandler) liveHandler = createHandler()
  return liveHandler(req, res)
}

export function apiHandler(pathname) {
  return (req, res) => {
    const carried = absoluteHost(req && req.url)
    if (req) {
      const parsed = parseUrl(req.url || '')
      req.url = `${pathname}${parsed ? parsed.search : ''}`
    }
    if (carried && req.headers && headerToken(headerMap(req).host) === '') {
      try {
        req.headers.host = carried
      } catch {
        // A frozen header map still has the public-site check.
      }
    }
    if (!liveHandler) liveHandler = createHandler()
    return liveHandler(req, res)
  }
}

export function bindRoute(pathname) {
  const node = apiHandler(pathname)
  return function route(request, res) {
    if (res && typeof res.writeHead === 'function') return node(request, res)
    return acceptWeb(request, pathname)
  }
}

export async function acceptWeb(request, pathname, handler) {
  let target
  try {
    target = new URL(request.url)
  } catch {
    return new Response(JSON.stringify({ error: ERRORS.bad }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }
  const headers = {}
  request.headers.forEach((value, key) => {
    headers[key] = value
  })
  if (!headers.host) headers.host = target.host
  const bodyLimit = pathname === REPORT_PATH ? REPORT_BODY_MAX : BODY_MAX
  const body = await webBody(request, bodyLimit)
  let bytes = Buffer.alloc(0)
  if (body.tooLarge) headers['content-length'] = String(bodyLimit + 1)
  else if (!body.bad) {
    bytes = body.bytes
    headers['content-length'] = String(bytes.length)
  }
  const listeners = { data: [], end: [], error: [] }
  const req = {
    method: request.method,
    url: `${pathname}${target.search}`,
    headers,
    socket: {},
    resume() {},
    destroy() {},
    on(event, cb) {
      (listeners[event] || (listeners[event] = [])).push(cb)
      return req
    },
  }
  const sink = { status: 200, headers: {}, body: '' }
  const pending = {}
  const res = {
    headersSent: false,
    writableEnded: false,
    setHeader(name, value) {
      pending[name] = value
    },
    writeHead(status, extra) {
      sink.status = status
      sink.headers = { ...pending, ...(extra || {}) }
      res.headersSent = true
    },
    end(payload) {
      if (typeof payload === 'string') sink.body = payload
      else if (payload == null) sink.body = ''
      else sink.body = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload)
      res.writableEnded = true
    },
    destroy() {},
  }
  const run = handler || liveHandler || (liveHandler = createHandler())
  await new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }
    const end = res.end
    res.end = (payload, cb) => {
      end(payload, cb)
      finish()
    }
    run(req, res)
    if (settled) return
    if (body.bad) {
      for (const cb of listeners.error) cb()
    } else if (bytes.length) {
      for (const cb of listeners.data) cb(bytes)
    }
    if (!body.tooLarge) {
      for (const cb of listeners.end) cb()
    }
  })
  return new Response(sink.body, { status: sink.status, headers: sink.headers })
}

export function createServer(options = {}) {
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_BODY_TIMEOUT_MS
  const server = http.createServer(createHandler(options))
  server.requestTimeout = requestTimeoutMs
  server.headersTimeout = requestTimeoutMs
  return server
}

async function handle(req, res, ctx) {
  const url = parseUrl(req.url)
  if (!url) return sendText(res, 400, ERRORS.bad)
  if (req.method === 'GET' && url.pathname === '/api/reviews') {
    return sendJson(res, 200, { reviews: [] })
  }
  if (url.pathname === DOWNLOAD_PATH) {
    if (req.method === 'GET') return handleDownload(res, ctx, url)
    res.writeHead(405, { ...SECURITY, Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' })
    return res.end('Method not allowed.')
  }
  if (url.pathname === '/api/report-address') {
    if (req.method === 'GET') return reportAddress(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportAddressPreflight(res)
  }
  if (url.pathname === REPORT_PATH) {
    if (req.method === 'POST') return postReport(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    res.writeHead(405, { ...REPORT_ADDRESS_HEADERS, Allow: 'POST' })
    return res.end(JSON.stringify({ error: ERRORS.reportMethod }))
  }
  if (req.method === 'POST' && KINDS[url.pathname]) {
    return postSubmission(req, res, ctx, url.pathname)
  }
  if (req.method === 'GET') return sendFile(req, res, ctx, url)
  sendText(res, 405, 'Method not allowed.')
}

async function defaultFetchRelease() {
  const response = await fetch(RELEASE_API_URL, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'simple-harvest-site',
    },
    signal: AbortSignal.timeout(DEFAULT_RELEASE_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`GitHub API returned ${response.status}`)
  return response.json()
}

function validReleaseAssetUrl(value) {
  if (typeof value !== 'string' || !value) return null
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.hostname !== 'github.com' && parsed.hostname !== 'objects.githubusercontent.com') return null
  return parsed.href
}

function extractReleaseAssets(release) {
  const assets = {}
  const list = release && Array.isArray(release.assets) ? release.assets : []
  for (const item of list) {
    if (!item || typeof item.name !== 'string') continue
    const lower = item.name.toLowerCase()
    const href = validReleaseAssetUrl(item.browser_download_url)
    if (!href) continue
    for (const [platform, suffix] of Object.entries(DOWNLOAD_SUFFIXES)) {
      if (!assets[platform] && lower.endsWith(suffix)) assets[platform] = href
    }
  }
  return assets
}

async function resolveDownloadUrl(ctx, platform) {
  const now = Date.now()
  if (ctx.releaseCache.assets && now < ctx.releaseCache.expiresAt) {
    return ctx.releaseCache.assets[platform] || RELEASE_FALLBACK_URL
  }
  try {
    const release = await ctx.fetchRelease()
    const assets = extractReleaseAssets(release)
    if (assets.mac || assets.windows) {
      ctx.releaseCache.assets = assets
      ctx.releaseCache.expiresAt = now + ctx.releaseCacheMs
    }
    return assets[platform] || RELEASE_FALLBACK_URL
  } catch {
    return RELEASE_FALLBACK_URL
  }
}

async function handleDownload(res, ctx, url) {
  const platform = (url.searchParams.get('platform') || '').trim().toLowerCase()
  if (!DOWNLOAD_SUFFIXES[platform]) {
    return sendJson(res, 400, { error: 'Unknown download platform. Use mac or windows.' })
  }
  const location = await resolveDownloadUrl(ctx, platform)
  res.writeHead(302, {
    ...SECURITY,
    Location: location,
    'Content-Type': 'text/plain; charset=utf-8',
  })
  res.end(`Redirecting to ${location}\n`)
}

const REPORT_ADDRESS_MAX = 254
const REPORT_ADDRESS_SHAPE = /^[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/

export function validReportAddress(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > REPORT_ADDRESS_MAX) return null
  return REPORT_ADDRESS_SHAPE.test(text) ? text : null
}

// Read-only. It names exactly one setting and never writes the value to a log.
// The desktop app asks from its main process, so no CORS header is ever sent.
// A browser page on another site must preflight the custom header, and that
// preflight gets no Access-Control-Allow-* header, so the GET is never sent.
const REPORT_ADDRESS_HEADERS = {
  ...SECURITY,
  'Content-Type': 'application/json; charset=utf-8',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

function sameSecret(given, expected) {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function reportTokenOk(req, ctx) {
  let expected
  try {
    expected = ctx.readReportToken()
  } catch {
    return false
  }
  if (typeof expected !== 'string') return false
  expected = expected.trim()
  if (expected.length < REPORT_TOKEN_MIN) return false
  const given = headerToken(((req.headers) || {})[REPORT_ADDRESS_TOKEN_HEADER])
  if (typeof given !== 'string' || !given) return false
  return sameSecret(given, expected)
}

function fromDesktopApp(req, ctx) {
  const headers = req.headers || {}
  if (headerToken(headers[REPORT_ADDRESS_HEADER]) !== REPORT_ADDRESS_CLIENT) return false
  if (foreignOrigin(req)) return false
  const fetchSite = headerToken(headers['sec-fetch-site'])
  if (fetchSite && fetchSite.toLowerCase() !== 'none') return false
  return reportTokenOk(req, ctx)
}

function refuseReportAddressPreflight(res) {
  res.writeHead(403, { ...REPORT_ADDRESS_HEADERS, Allow: 'GET' })
  res.end(JSON.stringify({ address: null }))
}

function reportAddress(req, res) {
  res.writeHead(200, REPORT_ADDRESS_HEADERS)
  res.end(JSON.stringify({ address: null }))
}

function refuseReportPreflight(res) {
  res.writeHead(403, { ...REPORT_ADDRESS_HEADERS, Allow: 'POST' })
  res.end(JSON.stringify({ error: ERRORS.reportDenied }))
}

function reportReply(res, status, body, extra) {
  res.writeHead(status, { ...REPORT_ADDRESS_HEADERS, ...(extra || {}) })
  res.end(JSON.stringify(body))
}

function reportRefused(ctx, req, now) {
  const visitor = (ctx.addressOf || socketVisitor)(req)
  const window = { windowMs: ctx.reportWindowMs, hitCap: ctx.hitCap }
  if (visitor !== NO_ADDRESS && rememberHit(ctx.reportHits, `report:${visitor}`, now, { ...window, maxHits: ctx.reportMax })) return true
  return rememberHit(ctx.reportHits, 'report:ceiling', now, { ...window, maxHits: ctx.reportCeiling })
}

function reportField(value, max) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > max) return null
  return value.replace(/[\r\n\0]/g, ' ').trim()
}

async function postReport(req, res, ctx) {
  if (foreignOrigin(req) || !fromDesktopApp(req, ctx)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.reportDenied })
  }
  if (reportRefused(ctx, req, Date.now())) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(ctx.reportWindowMs / 1000)) })
  }
  let raw
  try {
    raw = await readBody(req, REPORT_BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) return reportReply(res, 413, { error: ERRORS.large })
    if (error.status === 408) return closeAfter(res, req, 408, ERRORS.timeout)
    return reportReply(res, 400, { error: ERRORS.bad })
  }
  let fields
  try {
    fields = JSON.parse(raw)
  } catch {
    return reportReply(res, 400, { error: ERRORS.bad })
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return reportReply(res, 400, { error: ERRORS.bad })
  const subject = reportField(fields.subject, REPORT_SUBJECT_MAX)
  const version = reportField(fields.version, REPORT_VERSION_MAX)
  if (subject === null || version === null || typeof fields.text !== 'string') return reportReply(res, 400, { error: ERRORS.bad })
  if (fields.text.length > REPORT_TEXT_MAX) return reportReply(res, 400, { error: ERRORS.reportText })
  const text = fields.text.trim()
  if (!text) return reportReply(res, 400, { error: ERRORS.empty })
  let to = null
  try {
    to = validReportAddress(ctx.readReportAddress())
  } catch {
    to = null
  }
  if (!to) {
    console.error('report mail not sent: REPORT_TO_ADDRESS is not set to a valid address')
    return reportReply(res, 503, { error: ERRORS.reportUnavailable })
  }
  let result
  try {
    result = await waitFor(ctx.mailWaitMs, ctx.sendReport({ subject, version, text }, to))
  } catch (error) {
    console.error(`report mail failed: ${mailReason(error)}`)
    return reportReply(res, 503, { error: ERRORS.reportUnavailable })
  }
  if (result && result.sent === false) {
    console.error('report mail not sent: the mail settings are missing or not usable')
    return reportReply(res, 503, { error: ERRORS.reportUnavailable })
  }
  return reportReply(res, 200, { ok: true })
}

async function postSubmission(req, res, ctx, pathname) {
  const wantsJson = wantsJsonResponse(req)
  if (foreignOrigin(req)) {
    req.resume()
    return fail(res, wantsJson, pathname, 403, 'origin')
  }
  let raw
  try {
    raw = await readBody(req, BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) return fail(res, wantsJson, pathname, 413, 'large')
    if (error.status === 408) return closeAfter(res, req, 408, ERRORS.timeout)
    return fail(res, wantsJson, pathname, 400, 'bad')
  }
  let fields
  try {
    fields = parseFields(raw, req.headers['content-type'] || '')
  } catch {
    return fail(res, wantsJson, pathname, 400, 'bad')
  }
  if (typeof fields.website === 'string' && fields.website.trim()) {
    return ok(res, wantsJson, pathname)
  }
  const name = clean(fields.name ?? '', NAME_MAX)
  const text = clean(fields.text ?? '', TEXT_MAX)
  if (name.error === 'type' || text.error === 'type') return fail(res, wantsJson, pathname, 400, 'bad')
  if (name.error === 'long') return fail(res, wantsJson, pathname, 400, 'name')
  if (text.error === 'long') return fail(res, wantsJson, pathname, 400, 'text')
  if (!text.value) return fail(res, wantsJson, pathname, 400, 'empty')

  const who = visitorFor(req, ctx)
  const visitor = who.id
  const key = KINDS[pathname]
  const now = Date.now()
  const source = ceilingSource(req)
  const outer = source.peer === visitor || who.holder ? null : source
  const outerFirst = who.fresh && Boolean(outer)
  async function undoAll() {
    await undoAdmit(ctx, visitor, key, admission)
    if (outer) await undoAdmit(ctx, outer.id, key, {})
  }
  if (ctx.requireTagKey && !tagFor(ctx, visitor)) {
    console.error('post refused: VISITOR_TAG_SECRET is not set to a usable value')
    return fail(res, wantsJson, pathname, 503, 'unavailable')
  }
  // A known visitor's own limits run first, so a post they refuse never reaches
  // the shared ceiling. A new visitor has no limits of its own yet, so the
  // ceiling runs first and a refused post writes no row for it.
  if (outerFirst && ceilingRefused(ctx, outer, now)) return fail(res, wantsJson, pathname, 429, 'rate')
  const admission = await admit(ctx, visitor, key, now)
  if (admission.refused) return fail(res, wantsJson, pathname, 429, admission.refused)
  if (outer && !outerFirst && ceilingRefused(ctx, outer, now)) {
    await undoAdmit(ctx, visitor, key, admission)
    return fail(res, wantsJson, pathname, 429, 'rate')
  }
  if (who.cookie) res.setHeader('Set-Cookie', who.cookie)
  let saved
  try {
    saved = await ctx.store.add(key, {
      id: crypto.randomBytes(8).toString('hex'),
      name: name.value,
      text: text.value,
      at: new Date(now).toISOString(),
      visitor,
    }, {
      listMax: ctx.listMax,
      visitorMax: ctx.visitorMax,
      noteMaxAgeMs: ctx.noteMaxAgeMs,
      fullNoteMaxAgeMs: ctx.fullNoteMaxAgeMs,
      now,
      tagSecret: ctx.tagSecret,
    })
  } catch {
    await undoAll()
    return fail(res, wantsJson, pathname, 500, 'save')
  }
  if (saved && saved.full) {
    await undoAll()
    return fail(res, wantsJson, pathname, 409, 'full')
  }
  const mailed = key === 'questions'
    ? await mailQuestion(ctx, admission, { name: name.value, text: text.value })
    : true
  return ok(res, wantsJson, pathname, mailed)
}

async function mailQuestion(ctx, admission, message) {
  if (!admission.mail) {
    console.error(admission.mailHeld === 'visitor'
      ? 'question mail not sent: this visitor already had an alert in this window'
      : 'question mail not sent: the mail limit for this window is used up')
    return false
  }
  let result
  try {
    result = await waitFor(ctx.mailWaitMs, ctx.mail(message))
  } catch (error) {
    console.error(`question mail failed: ${mailReason(error)}`)
    return false
  }
  if (result && result.sent === false) {
    console.error(result.reason === 'address'
      ? 'question mail not sent: QUESTION_ALERT_ADDRESS is not set to a valid address'
      : 'question mail not sent: the mail settings are missing or not usable')
    return false
  }
  return true
}

function waitFor(ms, work) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mail timeout')), ms)
    Promise.resolve(work).then((value) => {
      clearTimeout(timer)
      resolve(value)
    }, (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function mailReason(error) {
  const message = error && typeof error.message === 'string' ? error.message : ''
  if (/^mail [a-z ]+$/.test(message)) return message
  const code = error && typeof error.code === 'string' ? error.code : ''
  if (/^[A-Z_]+$/.test(code)) return code
  return 'unexpected error'
}

async function sendFile(req, res, ctx, url) {
  const file = staticPath(ctx.root, url.pathname)
  if (!file) return sendText(res, 404, 'Not found.')
  const ext = path.extname(file).toLowerCase()
  if (STREAMED.has(ext)) return sendStream(req, res, file, TYPES[ext])
  let body
  try {
    body = fs.readFileSync(file)
  } catch {
    return sendText(res, 404, 'Not found.')
  }
  if (ext === '.html') {
    const html = fill(body.toString('utf8'), {
      reviews: [],
      saved: savedNote(url),
      error: ERRORS[url.searchParams.get('error')] || '',
    })
    return send(res, 200, TYPES[ext], html)
  }
  send(res, 200, TYPES[ext], body)
}

function sendStream(req, res, file, type) {
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return sendText(res, 404, 'Not found.')
  }
  const size = stat.size
  const base = {
    ...SECURITY,
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=86400',
  }
  const range = req.headers.range
  if (!range) {
    res.writeHead(200, { ...base, 'Content-Length': size })
    pipeFile(res, file)
    return
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match || (match[1] === '' && match[2] === '')) {
    res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` })
    res.end()
    return
  }
  let start
  let end
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isInteger(suffix) || suffix <= 0) {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` })
      res.end()
      return
    }
    start = Math.max(size - suffix, 0)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Number(match[2])
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) {
    res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` })
    res.end()
    return
  }
  end = Math.min(end, size - 1)
  res.writeHead(206, {
    ...base,
    'Content-Range': `bytes ${start}-${end}/${size}`,
    'Content-Length': end - start + 1,
  })
  pipeFile(res, file, start, end)
}

function pipeFile(res, file, start, end) {
  const stream = fs.createReadStream(file, start === undefined ? {} : { start, end })
  const fail = () => {
    stream.destroy()
    if (!res.headersSent) sendText(res, 404, 'Not found.')
    else res.destroy()
  }
  stream.on('error', fail)
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

function savedNote(url) {
  const flag = url.searchParams.get('saved')
  if (flag === '1') return SAVED[url.pathname] || ''
  if (flag === 'nomail' && url.pathname === '/question.html') return SAVED_NO_MAIL
  return ''
}

function fill(html, { reviews, saved, error }) {
  const cards = reviews.length ? renderReviews(reviews) : ''
  let out = html.replace('<!--REVIEWS-->', () => cards)
  if (cards) out = out.replace('<p class="empty">No reviews yet.</p>', () => '')
  const note = saved
    ? `<p class="note">${escapeHtml(saved)}</p>`
    : error
      ? `<p class="note error" role="alert">${escapeHtml(error)}</p>`
      : ''
  out = out.replace('<!--SAVED_NOTE-->', () => note)
  return out
}

function renderReviews(reviews) {
  return reviews.map((review) => {
    const date = formatDate(review.at)
    const by = review.name
      ? `${escapeHtml(review.name)}${date ? ` · ${escapeHtml(date)}` : ''}`
      : escapeHtml(date)
    const byline = by ? `<p class="by">${by}</p>` : ''
    return `<article class="review"><p class="review-text">${escapeHtml(review.text || '')}</p>${byline}</article>`
  }).join('')
}

const PUBLIC_HOST = 'simpleharvestmanager.com'
const PUBLIC_HOST_ALIASES = new Set(['simple-harvest.apps.grok.bot'])

function headerMap(req) {
  const headers = req && req.headers
  if (!headers) return {}
  if (typeof headers.get === 'function' && typeof headers.origin !== 'string' && !Array.isArray(headers.origin)) {
    return {
      origin: headers.get('origin'),
      host: headers.get('host'),
      'sec-fetch-site': headers.get('sec-fetch-site'),
    }
  }
  return headers
}

function headerToken(value) {
  if (Array.isArray(value)) {
    if (value.length === 0) return ''
    if (!value.every((item) => typeof item === 'string')) return null
    return oneToken(value[0].trim(), value)
  }
  if (typeof value === 'string') return oneToken(value.trim(), null)
  if (value == null) return ''
  return null
}

function oneToken(first, list) {
  if (list) {
    for (const item of list) {
      if (item.trim() !== first) return null
    }
    return repeatedToken(first)
  }
  return repeatedToken(first)
}

function repeatedToken(text) {
  const comma = text.indexOf(',')
  if (comma === -1) return text
  const token = text.slice(0, comma).trim()
  let rest = text.slice(comma + 1).trim()
  while (rest) {
    const next = rest.indexOf(',')
    const part = (next === -1 ? rest : rest.slice(0, next)).trim()
    if (part !== token) return null
    if (next === -1) return token
    rest = rest.slice(next + 1).trim()
  }
  return token
}

function absoluteHost(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return ''
  try {
    return new URL(value).host
  } catch {
    return ''
  }
}

function foreignOrigin(req) {
  const headers = headerMap(req)
  const site = headerToken(headers['sec-fetch-site'])
  if (site === null) return true
  const siteName = site.toLowerCase()
  if (siteName === 'cross-site' || siteName === 'same-site') return true
  const origin = headerToken(headers.origin)
  if (origin === null) return true
  if (!origin) return false
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch {
    return true
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return true
  if (siteName === 'same-origin') return false
  const host = headerToken(headers.host)
  if (host === null) return true
  if (host && sameEndpoint(originUrl, host)) return false
  // The platform's Host header is not the public site name. A browser on
  // this site cannot claim another origin, so this origin still belongs here.
  if (knownPublicSite(originUrl)) return false
  return true
}

function sameEndpoint(originUrl, host) {
  try {
    return new URL(`${originUrl.protocol}//${host}`).host === originUrl.host
  } catch {
    return false
  }
}

function knownPublicSite(originUrl) {
  return originUrl.protocol === 'https:'
    && (originUrl.hostname === PUBLIC_HOST || PUBLIC_HOST_ALIASES.has(originUrl.hostname))
    && (originUrl.port === '' || originUrl.port === '443')
}

function clean(value, max) {
  if (typeof value !== 'string') return { error: 'type' }
  const text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
  if ([...text].length > max) return { error: 'long' }
  return { value: text }
}

function parseFields(raw, contentType) {
  if (!raw) return {}
  if (contentType.includes('application/json')) {
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad json')
    return data
  }
  return Object.fromEntries(new URLSearchParams(raw))
}

function readBody(req, limit, timeoutMs) {
  const declared = Number(req.headers['content-length'] || 0)
  if (Number.isFinite(declared) && declared > limit) {
    return Promise.reject(Object.assign(new Error('too large'), { status: 413 }))
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      finish(Object.assign(new Error('timeout'), { status: 408 }))
    }, timeoutMs)
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        finish(Object.assign(new Error('too large'), { status: 413 }))
        return
      }
      if (!settled) chunks.push(chunk)
    })
    req.on('end', () => {
      finish(null, Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', () => {
      finish(Object.assign(new Error('bad'), { status: 400 }))
    })
  })
}

export function rememberHit(hits, ip, now, options) {
  const windowMs = options.windowMs
  const hitCap = options.hitCap
  for (const [key, value] of hits) {
    if (now - value.start >= windowMs) hits.delete(key)
  }
  let row = hits.get(ip)
  if (!row) {
    while (hits.size >= hitCap) {
      let oldestKey = null
      let oldestStart = Infinity
      for (const [key, value] of hits) {
        if (value.start < oldestStart) {
          oldestStart = value.start
          oldestKey = key
        }
      }
      if (oldestKey === null) break
      hits.delete(oldestKey)
    }
    hits.set(ip, { start: now, count: 1 })
    return false
  }
  row.count += 1
  return row.count > options.maxHits
}

const NO_ADDRESS = 'no-address'

function socketAddress(req) {
  return singleAddress(req.socket && req.socket.remoteAddress) || NO_ADDRESS
}

const FORWARD_HEADERS = ['x-vercel-forwarded-for', 'x-forwarded-for', 'x-real-ip']

// A host's web functions give no socket address. The forwarding headers are the
// only hint of where a request came from. A host that overwrites them makes
// them reliable. A host that passes them through lets a sender choose them, so
// a hinted source is also held to a shared backstop (see ceilingRefused).
function forwardedSource(req) {
  const headers = (req && req.headers) || {}
  for (const name of FORWARD_HEADERS) {
    const raw = headers[name]
    const text = Array.isArray(raw) ? raw.join(',') : raw
    if (typeof text !== 'string') continue
    const last = text.slice(text.lastIndexOf(',') + 1).trim()
    const bucket = bucketAddress(last)
    if (bucket) return bucket
  }
  return ''
}

// An IPv6 sender owns a whole /64, so the bucket is the /64 and not the address.
function bucketAddress(value) {
  const ip = singleAddress(value).split('%')[0]
  if (!ip) return ''
  if (net.isIPv4(ip)) return ip
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped && net.isIPv4(mapped[1])) return mapped[1]
  const [head, tail] = ip.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const fill = ip.includes('::') ? 8 - left.length - right.length : 0
  const groups = [...left, ...Array(Math.max(fill, 0)).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`
}

function ceilingSource(req) {
  const peer = socketAddress(req)
  if (peer !== NO_ADDRESS) return { id: `ceiling:${peer}`, peer, hinted: false }
  const hint = forwardedSource(req)
  if (hint) return { id: `ceiling:hint:${hint}`, peer, hinted: true }
  return { id: `ceiling:${peer}`, peer, hinted: false }
}

function socketVisitor(req) {
  // The per-visitor caps use this value. Only the connection address counts.
  // Every request header is chosen by the sender, so none of them picks the
  // visitor. With no usable socket address every such request shares one
  // bucket, so the limits still apply and a missing address is never a free pass.
  return socketAddress(req)
}

const COOKIE_ID = /^[0-9a-f]{32}$/
const COOKIE_SIG = /^[0-9a-f]{64}$/

function cookieSignature(id, key) {
  return crypto.createHmac('sha256', key).update(`visitor-cookie\0${id}`).digest('hex')
}

function readVisitorCookie(req, key) {
  const raw = req.headers && req.headers.cookie
  const text = Array.isArray(raw) ? raw.join('; ') : raw
  if (typeof text !== 'string' || text.length > 4096) return ''
  for (const part of text.split(';')) {
    const at = part.indexOf('=')
    if (at < 0 || part.slice(0, at).trim() !== VISITOR_COOKIE) continue
    const [id, sig, extra] = part.slice(at + 1).trim().split('.')
    if (extra !== undefined || !COOKIE_ID.test(id || '') || !COOKIE_SIG.test(sig || '')) return ''
    const expected = Buffer.from(cookieSignature(id, key))
    const given = Buffer.from(sig)
    return crypto.timingSafeEqual(expected, given) ? id : ''
  }
  return ''
}

function visitorFor(req, ctx) {
  if (ctx.addressOf) return { id: ctx.addressOf(req), fresh: false, holder: false, cookie: '' }
  const key = visitorKey(ctx.tagSecret)
  if (!key) return { id: socketVisitor(req), fresh: false, holder: false, cookie: '' }
  const known = readVisitorCookie(req, key)
  if (known) return { id: `visitor:${known}`, fresh: false, holder: true, cookie: '' }
  const id = crypto.randomBytes(16).toString('hex')
  const cookie = `${VISITOR_COOKIE}=${id}.${cookieSignature(id, key)}; Path=/; Max-Age=${VISITOR_COOKIE_MAX_AGE_S}; HttpOnly; Secure; SameSite=Lax`
  return { id: `visitor:${id}`, fresh: true, holder: false, cookie }
}

function singleAddress(value) {
  const text = Array.isArray(value) ? (value.length === 1 ? value[0] : '') : value
  if (typeof text !== 'string') return ''
  const address = text.trim()
  return net.isIP(address) ? address.toLowerCase() : ''
}

async function webBody(request, limit) {
  const declared = declaredLength(request.headers && request.headers.get('content-length'))
  if (declared > limit) {
    await dropWebBody(request)
    return { tooLarge: true }
  }
  if (!request.body) return { bytes: Buffer.alloc(0) }
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const step = await reader.read()
      if (step.done) break
      const value = step.value
      const piece = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      if (size + piece.length > limit) {
        await cancelReader(reader)
        return { tooLarge: true }
      }
      size += piece.length
      chunks.push(piece)
    }
  } catch {
    await cancelReader(reader)
    return { bad: true }
  }
  return { bytes: size === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, size) }
}

function declaredLength(value) {
  if (typeof value !== 'string' || !value.trim()) return 0
  const length = Number(value)
  if (!Number.isFinite(length) || length < 0) return 0
  return length
}

async function dropWebBody(request) {
  const body = request && request.body
  if (!body || typeof body.cancel !== 'function') return
  try {
    await body.cancel()
  } catch {
    // The body was already closed.
  }
}

async function cancelReader(reader) {
  try {
    await reader.cancel()
  } catch {
    // The body was already closed.
  }
}

export function takeVisitorSlot(visitors, id, kind, options) {
  const visitorMax = options.visitorMax
  const visitorCap = options.visitorCap
  const now = options.now ?? Date.now()
  let row = visitors.get(id)
  if (row && quotaExpired(row.start, now, options.quotaWindowMs)) {
    visitors.delete(id)
    row = undefined
  }
  if (!row) {
    while (visitors.size >= visitorCap) {
      let oldestKey = null
      let oldestStart = Infinity
      for (const [key, value] of visitors) {
        if (value.start < oldestStart) {
          oldestStart = value.start
          oldestKey = key
        }
      }
      if (oldestKey === null) break
      visitors.delete(oldestKey)
    }
    row = { questions: 0, features: 0, reviews: 0, start: now }
    visitors.set(id, row)
  }
  if (row[kind] >= visitorMax) return false
  row[kind] += 1
  return true
}

export function releaseVisitorSlot(visitors, id, kind) {
  const row = visitors.get(id)
  if (!row || row[kind] < 1) return
  row[kind] -= 1
}

export function takeMailSend(sends, now, max, windowMs) {
  if (sends.start == null || now - sends.start >= windowMs) {
    sends.start = now
    sends.count = 0
  }
  if (sends.count >= max) return false
  sends.count += 1
  return true
}

function releaseMailSend(sends) {
  if (!sends || sends.count < 1) return
  sends.count -= 1
}

// The visitor's own gap is checked first, so a visitor who already had an
// alert never takes one of the site-wide sends from someone else.
export function takeVisitorMail(sends, visitors, id, now, options) {
  const gapMs = options.gapMs
  for (const [key, at] of visitors) {
    if (now - at >= gapMs) visitors.delete(key)
  }
  const last = visitors.has(id) ? visitors.get(id) : null
  if (last != null) return { mail: false, mailHeld: 'visitor' }
  if (!takeMailSend(sends, now, options.mailMax, options.mailWindowMs)) return { mail: false, mailHeld: 'site' }
  const cap = options.visitorCap ?? Infinity
  while (visitors.size >= cap) {
    let oldestKey = null
    let oldestAt = Infinity
    for (const [key, at] of visitors) {
      if (at < oldestAt) {
        oldestAt = at
        oldestKey = key
      }
    }
    if (oldestKey === null) break
    visitors.delete(oldestKey)
  }
  visitors.set(id, now)
  return { mail: true, mailAt: now }
}

function releaseVisitorMail(visitors, id, admission) {
  if (!visitors || visitors.get(id) !== admission.mailAt) return
  visitors.delete(id)
}

function tagFor(ctx, visitor) {
  return savedVisitorTag(visitor, ctx.tagSecret)
}

// The ceiling is a short window of its own, so a flood blocks new visitors for
// at most one window after it stops. It keeps its own rows because rememberHit
// clears every row older than the window it is given.
// Each source gets its own ceiling row, so one source cannot use up the
// ceiling of another. A hinted source (no socket address, address taken from a
// forwarding header) also counts against one shared backstop, but only when it
// passed its own row, so one source adds at most its own ceiling to the backstop.
function ceilingRefused(ctx, source, now) {
  const own = { windowMs: ctx.ceilingWindowMs, maxHits: ctx.ceilingMax, hitCap: ctx.hitCap }
  if (rememberHit(ctx.ceilingHits, source.id, now, own)) return true
  const hourly = { windowMs: ctx.ceilingHourWindowMs, maxHits: ctx.ceilingHourMax, hitCap: ctx.hitCap }
  if (rememberHit(ctx.ceilingHourHits, source.id, now, hourly)) return true
  if (rememberHit(ctx.globalHourHits, 'ceiling:global:hour', now, { windowMs: ctx.ceilingHourWindowMs, maxHits: ctx.globalHourMax, hitCap: ctx.hitCap })) return true
  if (rememberHit(ctx.globalDayHits, 'ceiling:global:day', now, { windowMs: ctx.globalDayWindowMs, maxHits: ctx.globalDayMax, hitCap: ctx.hitCap })) return true
  if (!source.hinted) return false
  return rememberHit(ctx.hintedHits, 'ceiling:hinted', now, { windowMs: ctx.ceilingWindowMs, maxHits: ctx.hintedMax, hitCap: ctx.hitCap })
}

function limited(ctx, ip, now, opts) {
  return rememberHit(ctx.hits, ip, now, opts)
}

async function admit(ctx, visitor, key, now, scale = 1) {
  const opts = { windowMs: ctx.windowMs, maxHits: ctx.maxHits * scale, hitCap: ctx.hitCap }
  const visitorMax = ctx.visitorMax * scale
  const slot = { visitorMax, visitorCap: ctx.visitorCap, quotaWindowMs: ctx.quotaWindowMs, now }
  const tag = tagFor(ctx, visitor)
  const question = key === 'questions' && scale === 1
  const mailOpts = { mailMax: ctx.mailMax, mailWindowMs: ctx.mailWindowMs, gapMs: ctx.mailVisitorGapMs, visitorCap: ctx.visitorCap }
  if (!ctx.persistLimits || !tag) {
    if (limited(ctx, visitor, now, opts)) return { refused: 'rate' }
    if (!takeVisitorSlot(ctx.visitors, visitor, key, slot)) return { refused: 'quota' }
    return question ? takeVisitorMail(ctx.mailSends, ctx.mailVisitors, visitor, now, mailOpts) : { mail: false }
  }
  if (typeof ctx.store.hitRefused === 'function' && await ctx.store.hitRefused(tag, now, opts)) {
    return { refused: 'rate' }
  }
  if (typeof ctx.store.quotaRefused === 'function' && await ctx.store.quotaRefused(tag, key, visitorMax, now, ctx.quotaWindowMs)) {
    return { refused: 'quota' }
  }
  return ctx.store.withLimits((state) => {
    if (rememberHit(state.hits, tag, now, opts)) return { refused: 'rate' }
    if (!takeVisitorSlot(state.visitors, tag, key, slot)) return { refused: 'quota' }
    return question ? takeVisitorMail(state.mail, mailVisitorMap(state), tag, now, mailOpts) : { mail: false }
  }, tag, now, limitWindows(ctx))
}

function mailVisitorMap(state) {
  if (!(state.mailVisitors instanceof Map)) state.mailVisitors = new Map()
  return state.mailVisitors
}

function limitWindows(ctx) {
  return { hitWindowMs: ctx.windowMs, quotaWindowMs: ctx.quotaWindowMs, mailGapMs: ctx.mailVisitorGapMs }
}

async function undoAdmit(ctx, visitor, key, admission) {
  const tag = tagFor(ctx, visitor)
  const mail = Boolean(admission && admission.mail)
  if (!ctx.persistLimits || !tag) {
    releaseVisitorSlot(ctx.visitors, visitor, key)
    if (mail) {
      releaseMailSend(ctx.mailSends)
      releaseVisitorMail(ctx.mailVisitors, visitor, admission)
    }
    return
  }
  await ctx.store.withLimits((state) => {
    releaseVisitorSlot(state.visitors, tag, key)
    if (mail) {
      releaseMailSend(state.mail)
      releaseVisitorMail(mailVisitorMap(state), tag, admission)
    }
  }, tag, Date.now(), limitWindows(ctx))
}

function staticPath(root, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  if (!rel || rel.endsWith('/')) return null
  if (rel === 'node_modules' || rel.startsWith('node_modules/')) return null
  if (rel === 'scripts' || rel.startsWith('scripts/')) return null
  if (rel === 'migrations' || rel.startsWith('migrations/')) return null
  if (rel === 'server.mjs' || rel === 'server.test.mjs' || rel === 'store.mjs' || rel === 'mail.mjs') return null
  if (rel === 'package.json' || rel === 'package-lock.json' || rel === 'facebook.txt') return null
  if (rel === 'cursor-app.json' || rel === 'vercel.json') return null
  const full = path.resolve(root, rel)
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep
  if (full !== root && !full.startsWith(rootPrefix)) return null
  const dataPrefix = path.resolve(root, 'data') + path.sep
  if (full.startsWith(dataPrefix)) return null
  const ext = path.extname(full).toLowerCase()
  if (!ALLOWED.has(ext) && !(ext === '.txt' && rel === 'robots.txt')) return null
  let real
  try {
    real = fs.realpathSync(full)
  } catch {
    return null
  }
  if (real !== root && !real.startsWith(rootPrefix)) return null
  if (real.startsWith(dataPrefix)) return null
  if (!fs.statSync(real).isFile()) return null
  return real
}

function wantsJsonResponse(req) {
  const type = req.headers['content-type'] || ''
  const accept = req.headers.accept || ''
  return type.includes('application/json') || accept.includes('application/json')
}

function ok(res, wantsJson, pathname, mailed = true) {
  if (wantsJson) return sendJson(res, 200, mailed ? { ok: true } : { ok: true, mailed: false })
  redirect(res, `${pathname.slice(1)}?saved=${mailed ? '1' : 'nomail'}`)
}

function fail(res, wantsJson, pathname, status, code) {
  if (wantsJson) return sendJson(res, status, { error: ERRORS[code] })
  redirect(res, `${pathname.slice(1)}?error=${code}`)
}

function parseUrl(value) {
  try {
    return new URL(value, 'http://127.0.0.1')
  } catch {
    return null
  }
}

function formatDate(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function sendJson(res, status, body) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body))
}

function sendText(res, status, body) {
  send(res, status, 'text/plain; charset=utf-8', body)
}

function closeAfter(res, req, status, body) {
  res.writeHead(status, { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(body, () => {
    req.destroy()
  })
}

function redirect(res, location) {
  res.writeHead(303, { ...SECURITY, Location: location, 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(`See ${location}\n`)
}

function send(res, status, type, body) {
  const headers = { ...SECURITY, 'Content-Type': type }
  // no-store keeps a page out of the back-forward cache, so Back cannot restore it.
  if (String(type).startsWith('text/html')) headers['Cache-Control'] = 'private, no-cache'
  res.writeHead(status, headers)
  res.end(body)
}

function ranAsScript() {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(path.resolve(entry)).href
}

if (ranAsScript()) {
  const port = Number(process.env.PORT || 4173)
  const host = process.env.HOST || '0.0.0.0'
  const server = createServer()
  server.listen(port, host, () => {
    console.log(`Simple Harvest site listening on port ${port}`)
  })
}
