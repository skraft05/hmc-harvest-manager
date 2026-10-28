/**
 * Local Grower Portal HTTP server — serves the PWA + live /api/feed JSON
 * so phones/tablets on the dairy network see loads in near real time.
 *
 * Hardened: path traversal blocked, security headers, GET-only API,
 * light rate limiting (not a public internet server — LAN only).
 */
const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { app } = require('electron')
const { PORTAL_SECURITY_HEADERS } = require('./security.cjs')

const PORT = Number(process.env.HMC_PORTAL_PORT || 8787)
/** @type {import('http').Server | null} */
let server = null

/** Simple sliding-window rate limit: max N requests per IP per window. */
const RATE_LIMIT = 120
const RATE_WINDOW_MS = 60_000
/** @type {Map<string, { count: number, resetAt: number }>} */
const rateBuckets = new Map()

function feedPath() {
  return path.join(app.getPath('userData'), 'grower-portal-feed.json')
}

function writeFeed(feed) {
  const p = feedPath()
  fs.mkdirSync(path.dirname(p), { recursive: true })
  // Bound size — encrypted portal feeds should stay small
  const body = JSON.stringify(feed, null, 2)
  if (body.length > 8_000_000) {
    throw new Error('Portal feed too large to publish locally.')
  }
  fs.writeFileSync(p, body, 'utf8')
  return p
}

function readFeed() {
  try {
    return JSON.parse(fs.readFileSync(feedPath(), 'utf8'))
  } catch {
    return null
  }
}

function lanAddresses() {
  const nets = os.networkInterfaces()
  const out = []
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) out.push(n.address)
    }
  }
  return out
}

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8'
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8'
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8'
  if (filePath.endsWith('.json') || filePath.endsWith('.webmanifest'))
    return 'application/json; charset=utf-8'
  if (filePath.endsWith('.svg')) return 'image/svg+xml'
  if (filePath.endsWith('.png')) return 'image/png'
  return 'application/octet-stream'
}

function distRoot() {
  const candidates = [
    path.join(__dirname, '..', 'dist'),
    path.join(process.resourcesPath || '', 'app', 'dist'),
    path.join(process.resourcesPath || '', 'app.asar', 'dist'),
  ]
  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, 'grower.html'))) return c
  }
  return path.join(__dirname, '..', 'dist')
}

function writeHead(res, code, extra = {}) {
  res.writeHead(code, { ...PORTAL_SECURITY_HEADERS, ...extra })
}

function clientKey(req) {
  return String(req.socket?.remoteAddress || 'unknown')
}

function rateLimited(req) {
  const key = clientKey(req)
  const now = Date.now()
  let bucket = rateBuckets.get(key)
  if (!bucket || now > bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS }
    rateBuckets.set(key, bucket)
  }
  bucket.count += 1
  return bucket.count > RATE_LIMIT
}

function resolveSafeFile(root, pathname) {
  let rel = decodeURIComponent(pathname || '/')
  if (rel === '/' || rel === '') rel = '/grower.html'
  if (
    rel.includes('..') ||
    rel.includes('\\') ||
    rel.includes('\0') ||
    rel.includes('%2e') ||
    rel.includes('%2E')
  ) {
    return null
  }
  const abs = path.resolve(root, rel.replace(/^\//, ''))
  const rootResolved = path.resolve(root)
  if (!abs.startsWith(rootResolved + path.sep) && abs !== rootResolved) {
    return null
  }
  return abs
}

function startPortalServer() {
  if (server) {
    return status()
  }
  const root = distRoot()
  server = http.createServer((req, res) => {
    try {
      if (rateLimited(req)) {
        writeHead(res, 429, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Too many requests')
        return
      }

      const method = String(req.method || 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') {
        writeHead(res, 405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' })
        res.end('Method not allowed')
        return
      }

      const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)
      if (url.pathname === '/api/feed') {
        const feed = readFeed()
        if (!feed) {
          writeHead(res, 404, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'No portal feed published yet' }))
          return
        }
        const body = JSON.stringify(feed)
        writeHead(res, 200, {
          'Content-Type': 'application/json; charset=utf-8',
          // Encrypted snapshots — phones on LAN need to read the JSON
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET',
        })
        if (method === 'HEAD') {
          res.end()
          return
        }
        res.end(body)
        return
      }

      const filePath = resolveSafeFile(root, url.pathname)
      if (!filePath) {
        writeHead(res, 400, { 'Content-Type': 'text/plain' })
        res.end('Bad path')
        return
      }

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        const grower = path.join(root, 'grower.html')
        if (fs.existsSync(grower)) {
          writeHead(res, 200, { 'Content-Type': 'text/html; charset=utf-8' })
          if (method === 'HEAD') {
            res.end()
            return
          }
          res.end(fs.readFileSync(grower))
          return
        }
        writeHead(res, 404, { 'Content-Type': 'text/plain' })
        res.end('Not found')
        return
      }

      writeHead(res, 200, { 'Content-Type': contentType(filePath) })
      if (method === 'HEAD') {
        res.end()
        return
      }
      res.end(fs.readFileSync(filePath))
    } catch (e) {
      writeHead(res, 500, { 'Content-Type': 'text/plain' })
      res.end(e instanceof Error ? e.message : 'Server error')
    }
  })

  server.listen(PORT, '0.0.0.0')
  return status()
}

function stopPortalServer() {
  if (server) {
    try {
      server.close()
    } catch {
      /* ignore */
    }
    server = null
  }
  rateBuckets.clear()
  return status()
}

function status() {
  const ips = lanAddresses()
  const host = ips[0] || '127.0.0.1'
  return {
    running: Boolean(server),
    port: PORT,
    lanUrl: server ? `http://${host}:${PORT}/grower.html` : '',
    apiUrl: server ? `http://${host}:${PORT}/api/feed` : '',
    addresses: ips.map((ip) => `http://${ip}:${PORT}/grower.html`),
    feedPath: feedPath(),
    hardened: true,
  }
}

module.exports = {
  writeFeed,
  readFeed,
  feedPath,
  startPortalServer,
  stopPortalServer,
  status,
  PORT,
}
