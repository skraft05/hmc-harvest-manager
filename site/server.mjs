/**
 * Simple Harvest marketing site.
 *
 * From the repo root: node site/server.mjs
 * Questions, feature requests, and reviews are saved in site/data/submissions.json.
 * The site shows reviews. It does not show questions or feature requests.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const ALLOWED = new Set(['.html', '.css', '.js', '.jpg', '.jpeg', '.png', '.svg', '.ico', '.webp'])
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
}
const KINDS = {
  '/question.html': 'questions',
  '/feature.html': 'features',
  '/review.html': 'reviews',
}
const REVIEW_LIMIT = {
  '/': 3,
  '/index.html': 3,
  '/review.html': 100,
}
const SAVED = {
  '/question.html': 'Saved. Your question is not shown on this site.',
  '/feature.html': 'Saved. Your request is not shown on this site.',
  '/review.html': 'Saved. Your review is on this page.',
}
const ERRORS = {
  empty: 'Write a message before sending.',
  name: 'Keep the name under 80 characters.',
  text: 'Keep the message under 2000 characters.',
  large: 'That message is too large.',
  rate: 'Please wait a little while before sending another one.',
  full: 'The list is full right now.',
  save: 'Could not save that. Try again.',
  bad: 'Could not read that message.',
}
const NAME_MAX = 80
const TEXT_MAX = 2000
const BODY_MAX = 8000
const LIST_MAX = 500
const DEFAULT_HITS = 20
const DEFAULT_WINDOW_MS = 10 * 60 * 1000

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
}

export function createServer(options = {}) {
  const root = options.root || ROOT
  const dataPath = options.dataPath || path.join(root, 'data', 'submissions.json')
  const hits = options.hits || new Map()
  const maxHits = options.maxHits ?? DEFAULT_HITS
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
  let tail = Promise.resolve()

  function withLock(fn) {
    const run = tail.then(fn, fn)
    tail = run.then(() => {}, () => {})
    return run
  }

  return http.createServer((req, res) => {
    withLock(() => handle(req, res, { root, dataPath, hits, maxHits, windowMs })).catch((error) => {
      if (res.headersSent || res.writableEnded) return
      const status = error.status || 500
      sendText(res, status, ERRORS.save)
    })
  })
}

async function handle(req, res, ctx) {
  const url = parseUrl(req.url)
  if (!url) return sendText(res, 400, ERRORS.bad)
  if (req.method === 'GET' && url.pathname === '/api/reviews') {
    return sendJson(res, 200, { reviews: publicReviews(load(ctx.dataPath).reviews) })
  }
  if (req.method === 'POST' && KINDS[url.pathname]) {
    return postSubmission(req, res, ctx, url.pathname)
  }
  if (req.method === 'GET') return sendFile(req, res, ctx, url)
  sendText(res, 405, 'Method not allowed.')
}

async function postSubmission(req, res, ctx, pathname) {
  const wantsJson = wantsJsonResponse(req)
  if (limited(ctx, req.socket.remoteAddress || 'unknown')) {
    return fail(res, wantsJson, pathname, 429, 'rate')
  }
  let raw
  try {
    raw = await readBody(req, BODY_MAX)
  } catch (error) {
    req.resume()
    if (error.status === 413) return fail(res, wantsJson, pathname, 413, 'large')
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

  let data
  try {
    data = load(ctx.dataPath)
  } catch {
    return fail(res, wantsJson, pathname, 500, 'save')
  }
  const key = KINDS[pathname]
  if (data[key].length >= LIST_MAX) return fail(res, wantsJson, pathname, 429, 'full')
  data[key].push({
    id: crypto.randomBytes(8).toString('hex'),
    name: name.value,
    text: text.value,
    at: new Date().toISOString(),
  })
  try {
    save(ctx.dataPath, data)
  } catch {
    return fail(res, wantsJson, pathname, 500, 'save')
  }
  return ok(res, wantsJson, pathname)
}

function sendFile(req, res, ctx, url) {
  const file = staticPath(ctx.root, url.pathname)
  if (!file) return sendText(res, 404, 'Not found.')
  let body
  try {
    body = fs.readFileSync(file)
  } catch {
    return sendText(res, 404, 'Not found.')
  }
  const ext = path.extname(file).toLowerCase()
  if (ext === '.html') {
    let data
    try {
      data = load(ctx.dataPath)
    } catch {
      data = emptyData()
    }
    const html = fill(body.toString('utf8'), {
      reviews: data.reviews,
      limit: REVIEW_LIMIT[url.pathname] || 0,
      saved: url.searchParams.get('saved') === '1' ? SAVED[url.pathname] || '' : '',
      error: ERRORS[url.searchParams.get('error')] || '',
    })
    return send(res, 200, TYPES[ext], html)
  }
  send(res, 200, TYPES[ext], body)
}

function fill(html, { reviews, limit, saved, error }) {
  const cards = limit ? renderReviews(reviews, limit) : ''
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

function renderReviews(reviews, limit) {
  return reviews.slice(-limit).reverse().map((review) => {
    const date = formatDate(review.at)
    const by = review.name
      ? `${escapeHtml(review.name)}${date ? ` · ${escapeHtml(date)}` : ''}`
      : escapeHtml(date)
    const byline = by ? `<p class="by">${by}</p>` : ''
    return `<article class="review"><p class="review-text">${escapeHtml(review.text || '')}</p>${byline}</article>`
  }).join('')
}

function publicReviews(reviews) {
  return reviews.slice(-100).reverse().map((review) => ({
    id: review.id,
    name: review.name,
    text: review.text,
    at: review.at,
  }))
}

function emptyData() {
  return { questions: [], features: [], reviews: [] }
}

function load(dataPath) {
  if (!fs.existsSync(dataPath)) return emptyData()
  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad data')
  return {
    questions: asList(data.questions),
    features: asList(data.features),
    reviews: asList(data.reviews),
  }
}

function asList(value) {
  if (!Array.isArray(value)) throw new Error('bad list')
  return value
}

function save(dataPath, data) {
  fs.mkdirSync(path.dirname(dataPath), { recursive: true })
  const tmp = `${dataPath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`)
  fs.renameSync(tmp, dataPath)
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

function readBody(req, limit) {
  const declared = Number(req.headers['content-length'] || 0)
  if (Number.isFinite(declared) && declared > limit) {
    return Promise.reject(Object.assign(new Error('too large'), { status: 413 }))
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let failed = false
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        if (!failed) {
          failed = true
          reject(Object.assign(new Error('too large'), { status: 413 }))
        }
        return
      }
      if (!failed) chunks.push(chunk)
    })
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (error) => {
      if (!failed) reject(error)
    })
  })
}

function limited(ctx, ip) {
  const now = Date.now()
  const row = ctx.hits.get(ip)
  if (!row || now - row.start >= ctx.windowMs) {
    ctx.hits.set(ip, { start: now, count: 1 })
    if (ctx.hits.size > 1000) {
      for (const [key, value] of ctx.hits) {
        if (now - value.start >= ctx.windowMs) ctx.hits.delete(key)
      }
    }
    return false
  }
  row.count += 1
  return row.count > ctx.maxHits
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
  const full = path.resolve(root, rel)
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep
  if (full !== root && !full.startsWith(rootPrefix)) return null
  const dataPrefix = path.resolve(root, 'data') + path.sep
  if (full.startsWith(dataPrefix)) return null
  const ext = path.extname(full).toLowerCase()
  if (!ALLOWED.has(ext)) return null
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

function ok(res, wantsJson, pathname) {
  if (wantsJson) return sendJson(res, 200, { ok: true })
  redirect(res, `${pathname.slice(1)}?saved=1`)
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

function redirect(res, location) {
  res.writeHead(303, { ...SECURITY, Location: location, 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(`See ${location}\n`)
}

function send(res, status, type, body) {
  res.writeHead(status, { ...SECURITY, 'Content-Type': type })
  res.end(body)
}

function ranAsScript() {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(path.resolve(entry)).href
}

if (ranAsScript()) {
  const port = Number(process.env.PORT || 4173)
  const host = process.env.HOST || '127.0.0.1'
  const server = createServer()
  server.listen(port, host, () => {
    console.log(`Simple Harvest site at http://${host}:${port}`)
  })
}
