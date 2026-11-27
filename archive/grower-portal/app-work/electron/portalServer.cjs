/**
 * Local Grower Portal HTTP server for phones / tablets on the dairy network.
 *
 * Plain HTTP on the local network only (see docs/grower-portal-security.md at
 * the repo root):
 *  - answers only private / loopback addresses and LAN-style Host names;
 *  - serves only grower.html and the files it loads, nothing else from dist;
 *  - never hands out the feed: GET /api/feed is public metadata only, and a
 *    grower's encrypted snapshot is returned by POST /api/unlock only for a
 *    proof made from that grower's access code + password;
 *  - counts wrong unlocks per address and per access code and locks out
 *    repeated failures for 15 minutes;
 *  - sends strict security headers on every response.
 */
const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { PORTAL_SECURITY_HEADERS } = require('./security.cjs')

const PORT = Number(process.env.HMC_PORTAL_PORT || 8787)
const FEED_VERSION = 3
const DEFAULT_ITERATIONS = 600000
const MAX_FEED_BYTES = 8_000_000
const MAX_BODY_BYTES = 2048

const LIMITS = {
  requestsPerMinute: 120,
  saltPerMinute: 20,
  failWindowMs: 15 * 60_000,
  failsPerCode: 5,
  failsPerAddress: 10,
  maxTracked: 5000,
}

/** @type {import('http').Server | null} */
let server = null
let lastError = ''

function electronApp() {
  return require('electron').app
}

function feedPath() {
  return path.join(electronApp().getPath('userData'), 'grower-portal-feed.json')
}

function secretPath() {
  return path.join(electronApp().getPath('userData'), 'portal-server-secret')
}

const HEX = (len) => new RegExp(`^[0-9a-f]{${len}}$`)
const isHex = (value, len) => typeof value === 'string' && HEX(len).test(value)

/**
 * Check a feed from the renderer and keep only the fields the server needs.
 * Throws on anything else, including the old v1 feed with a readable grower list.
 */
function validateFeed(feed) {
  if (!feed || typeof feed !== 'object' || Array.isArray(feed)) throw new Error('Invalid portal feed payload.')
  if (feed.version !== FEED_VERSION) {
    throw new Error('This portal feed is from an older, less secure format. Update the app and publish again.')
  }
  if (!Array.isArray(feed.growers) || feed.growers.length > 2000) throw new Error('Portal feed grower list is invalid.')
  const growers = feed.growers.map((g, i) => {
    const ok =
      g &&
      typeof g === 'object' &&
      isHex(g.lookup, 64) &&
      isHex(g.salt, 32) &&
      Number.isInteger(g.iterations) &&
      g.iterations >= 100000 &&
      g.iterations <= 10000000 &&
      isHex(g.verifier, 64) &&
      isHex(g.iv, 24) &&
      typeof g.ciphertext === 'string' &&
      g.ciphertext.length >= 66 &&
      g.ciphertext.length <= 4_000_000 &&
      /^[0-9a-f]+$/.test(g.ciphertext)
    if (!ok) throw new Error(`Portal feed entry ${i + 1} is invalid.`)
    return {
      lookup: g.lookup,
      salt: g.salt,
      iterations: g.iterations,
      verifier: g.verifier,
      iv: g.iv,
      ciphertext: g.ciphertext,
    }
  })
  const lookups = new Set(growers.map((g) => g.lookup))
  if (lookups.size !== growers.length) throw new Error('Two growers share the same access code. Give each grower their own code.')
  const publishedAt = typeof feed.publishedAt === 'string' && !Number.isNaN(Date.parse(feed.publishedAt)) ? feed.publishedAt : new Date().toISOString()
  return {
    version: FEED_VERSION,
    operationName: String(feed.operationName || '').slice(0, 200),
    recoveryEmail: String(feed.recoveryEmail || '').trim().slice(0, 254),
    publishedAt,
    growers,
  }
}

function writeFeed(feed, file = feedPath()) {
  const clean = validateFeed(feed)
  const body = JSON.stringify(clean)
  if (body.length > MAX_FEED_BYTES) throw new Error('Portal feed too large to publish locally.')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    /* not supported on this filesystem */
  }
  return file
}

function readFeed(file = feedPath()) {
  try {
    const feed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return feed && feed.version === FEED_VERSION && Array.isArray(feed.growers) ? feed : null
  } catch {
    return null
  }
}

/** Older feed files list every grower's name, access code and contracts in the clear. */
function removeLegacyFeed(file = feedPath()) {
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return false
  }
  let version = null
  try {
    version = JSON.parse(raw).version
  } catch {
    /* unreadable: remove */
  }
  if (version === FEED_VERSION) return false
  fs.rmSync(file, { force: true })
  return true
}

function publicFeedInfo(feed) {
  return {
    version: FEED_VERSION,
    operationName: feed.operationName || '',
    recoveryEmail: feed.recoveryEmail || '',
    publishedAt: feed.publishedAt || '',
  }
}

function loadSecret(file = secretPath()) {
  try {
    const saved = fs.readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(saved)) return saved
  } catch {
    /* create below */
  }
  const fresh = crypto.randomBytes(32).toString('hex')
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${fresh}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* fall back to this run only */
  }
  return fresh
}

const sha256Hex = (text) => crypto.createHash('sha256').update(String(text)).digest('hex')
const normCode = (code) => String(code == null ? '' : code).toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 32)
const codeLookup = (code) => sha256Hex(`hmc-portal-code:${normCode(code)}`)
const proofVerifier = (proof) => sha256Hex(`hmc-portal-verifier:${proof}`)

function sameHex(a, b) {
  const x = Buffer.from(String(a), 'hex')
  const y = Buffer.from(String(b), 'hex')
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y)
}

/** Loopback, RFC 1918, link-local, carrier-grade NAT, and IPv6 ULA / link-local. */
function isPrivateAddress(raw) {
  let ip = String(raw || '').toLowerCase()
  if (ip.startsWith('::ffff:')) ip = ip.slice(7)
  if (ip === '::1') return true
  if (ip.includes(':')) return /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip)
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return (
    p[0] === 127 ||
    p[0] === 10 ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 169 && p[1] === 254) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127)
  )
}

/** IP literals, localhost, one-word PC names and .local style names (blocks DNS rebinding). */
function isAllowedHost(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase()
  if (!raw) return false
  let host = raw
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    return end > 1 && /^[0-9a-f:.]+$/.test(host.slice(1, end))
  }
  host = host.replace(/:\d+$/, '')
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true
  if (host === 'localhost') return true
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host)) return false
  if (!host.includes('.')) return true
  return /\.(local|lan|home|internal|home\.arpa)$/.test(host)
}

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8'
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8'
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8'
  if (filePath.endsWith('.webmanifest')) return 'application/manifest+json; charset=utf-8'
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

/**
 * The only files the LAN server will send: grower.html, its icon and
 * manifest, the scripts and styles it references, and the chunks those
 * scripts import. Everything else in dist (the desktop app, contract
 * templates, tutorial video) stays private.
 */
function portalFiles(root) {
  const files = new Set(['grower.html'])
  for (const extra of ['favicon.svg', 'grower-manifest.webmanifest']) {
    if (fs.existsSync(path.join(root, extra))) files.add(extra)
  }
  let html = ''
  try {
    html = fs.readFileSync(path.join(root, 'grower.html'), 'utf8')
  } catch {
    return files
  }
  const queue = []
  for (const m of html.matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+\.(?:js|css))"/g)) queue.push(m[1])
  while (queue.length) {
    const rel = queue.shift()
    if (files.has(rel)) continue
    if (!fs.existsSync(path.join(root, rel))) continue
    files.add(rel)
    if (rel.endsWith('.js')) {
      const code = fs.readFileSync(path.join(root, rel), 'utf8')
      for (const m of code.matchAll(/(?:from|import)\s*\(?\s*"\.\/([\w.-]+\.js)"/g)) queue.push(`assets/${m[1]}`)
    }
  }
  return files
}

function createLimiter(limits = LIMITS, now = () => Date.now()) {
  const requests = new Map()
  const salts = new Map()
  const fails = new Map()

  function prune(map) {
    if (map.size <= limits.maxTracked) return
    const t = now()
    for (const [k, v] of map) if (v.resetAt <= t) map.delete(k)
    while (map.size > limits.maxTracked) map.delete(map.keys().next().value)
  }

  function hit(map, key, windowMs) {
    const t = now()
    let b = map.get(key)
    if (!b || b.resetAt <= t) {
      b = { count: 0, resetAt: t + windowMs }
      map.set(key, b)
      prune(map)
    }
    b.count += 1
    return b
  }

  function lockedFor(key, max) {
    const b = fails.get(key)
    const t = now()
    if (!b || b.resetAt <= t || b.count < max) return 0
    return Math.ceil((b.resetAt - t) / 1000)
  }

  return {
    request: (ip) => hit(requests, ip, 60_000).count > limits.requestsPerMinute,
    salt: (ip) => hit(salts, ip, 60_000).count > limits.saltPerMinute,
    /** Seconds until this address / access code may try again, or 0. */
    locked(ip, lookup) {
      return Math.max(lockedFor(`ip:${ip}`, limits.failsPerAddress), lockedFor(`code:${lookup}`, limits.failsPerCode))
    },
    fail(ip, lookup) {
      hit(fails, `ip:${ip}`, limits.failWindowMs)
      hit(fails, `code:${lookup}`, limits.failWindowMs)
    },
    succeed(lookup) {
      fails.delete(`code:${lookup}`)
    },
    clear() {
      requests.clear()
      salts.clear()
      fails.clear()
    },
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '').toLowerCase()
    if (!type.startsWith('application/json')) {
      reject(Object.assign(new Error('Content-Type must be application/json'), { status: 415 }))
      return
    }
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY_BYTES) {
        req.removeAllListeners('data')
        reject(Object.assign(new Error('Request too large'), { status: 413, close: true }))
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad body')
        resolve(body)
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Build the request handler. Everything it needs is injected so tests can run
 * it without Electron: { root, readFeed, secret, limiter }.
 */
function createPortalHandler({ root = distRoot(), readFeed: read = readFeed, secret = '', limiter = createLimiter() } = {}) {
  const allowed = portalFiles(root)
  const hmacSecret = secret || crypto.randomBytes(32).toString('hex')

  function send(res, code, body, extra = {}) {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body)
    const payload = isJson ? JSON.stringify(body) : body
    res.writeHead(code, {
      ...PORTAL_SECURITY_HEADERS,
      'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      ...extra,
    })
    res.end(payload)
  }

  function saltFor(feed, lookup) {
    const entry = feed && feed.growers.find((g) => g.lookup === lookup)
    if (entry) return { salt: entry.salt, iterations: entry.iterations }
    const fake = crypto.createHmac('sha256', hmacSecret).update(`salt:${lookup}`).digest('hex').slice(0, 32)
    const iterations = (feed && feed.growers[0] && feed.growers[0].iterations) || DEFAULT_ITERATIONS
    return { salt: fake, iterations }
  }

  async function api(req, res, pathname, ip) {
    const feed = read()
    if (pathname === '/api/feed') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' })
      if (!feed) return send(res, 404, { error: 'No portal feed published yet' })
      return send(res, 200, req.method === 'HEAD' ? '' : publicFeedInfo(feed), { 'Content-Type': 'application/json; charset=utf-8' })
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' })
    const body = await readJsonBody(req)
    const code = normCode(body.code)
    if (!code) return send(res, 400, { error: 'Access code required' })
    const lookup = codeLookup(code)

    if (pathname === '/api/salt') {
      if (limiter.salt(ip)) return send(res, 429, { error: 'Too many requests', retryAfterSeconds: 60 }, { 'Retry-After': '60' })
      return send(res, 200, saltFor(feed, lookup))
    }

    // /api/unlock
    const wait = limiter.locked(ip, lookup)
    if (wait) return send(res, 429, { error: 'locked', retryAfterSeconds: wait }, { 'Retry-After': String(wait) })
    if (!feed) return send(res, 404, { error: 'No portal feed published yet' })
    const proof = String(body.proof || '')
    const entry = feed.growers.find((g) => g.lookup === lookup)
    if (!/^[0-9a-f]{64}$/.test(proof) || !entry || !sameHex(proofVerifier(proof), entry.verifier)) {
      limiter.fail(ip, lookup)
      const after = limiter.locked(ip, lookup)
      if (after) return send(res, 429, { error: 'locked', retryAfterSeconds: after }, { 'Retry-After': String(after) })
      return send(res, 401, { error: 'Access code or password did not match' })
    }
    limiter.succeed(lookup)
    return send(res, 200, { ok: true, iv: entry.iv, ciphertext: entry.ciphertext, publishedAt: feed.publishedAt })
  }

  return async function handle(req, res) {
    try {
      const ip = String(req.socket?.remoteAddress || '')
      if (!isPrivateAddress(ip)) return send(res, 403, 'The Grower Portal only answers devices on the local network.')
      if (!isAllowedHost(req.headers.host)) return send(res, 421, 'Open the Grower Portal with the LAN link from the dairy office.')
      if (limiter.request(ip)) return send(res, 429, 'Too many requests', { 'Retry-After': '60' })

      const url = new URL(req.url || '/', 'http://portal.local')
      const pathname = url.pathname
      if (pathname.startsWith('/api/')) {
        if (!['/api/feed', '/api/salt', '/api/unlock'].includes(pathname)) return send(res, 404, { error: 'Not found' })
        return await api(req, res, pathname, ip)
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' })
      const rel = pathname === '/' ? 'grower.html' : pathname.slice(1)
      if (!allowed.has(rel)) return send(res, 404, 'Not found')
      const abs = path.join(root, rel)
      const data = fs.readFileSync(abs)
      res.writeHead(200, { ...PORTAL_SECURITY_HEADERS, 'Content-Type': contentType(abs) })
      res.end(req.method === 'HEAD' ? undefined : data)
    } catch (e) {
      const status = e && Number.isInteger(e.status) ? e.status : 500
      if (res.headersSent) return res.destroy()
      if (e && e.close) res.on('finish', () => req.socket?.destroy())
      send(res, status, status === 500 ? 'Server error' : String(e.message || 'Bad request'), e && e.close ? { Connection: 'close' } : {})
    }
  }
}

function createPortalServer(options) {
  const srv = http.createServer(createPortalHandler(options))
  srv.requestTimeout = 15_000
  srv.headersTimeout = 10_000
  srv.keepAliveTimeout = 5_000
  srv.maxHeadersCount = 50
  return srv
}

/** Private IPv4 addresses, best guess first (real Wi-Fi / Ethernet before VPN and VM adapters). */
function lanAddresses(nets = os.networkInterfaces()) {
  const rows = []
  for (const [name, list] of Object.entries(nets)) {
    for (const n of list || []) {
      if (n.family !== 'IPv4' && n.family !== 4) continue
      if (n.internal || !isPrivateAddress(n.address)) continue
      let score = 0
      if (/^(docker|br-|veth|vmnet|vboxnet|virbr|utun|awdl|llw|bridge|zt|tailscale|wg)/i.test(name)) score += 10
      if (n.address.startsWith('192.168.')) score += 0
      else if (n.address.startsWith('10.')) score += 1
      else if (n.address.startsWith('172.')) score += 2
      else if (n.address.startsWith('100.')) score += 4
      else if (n.address.startsWith('169.254.')) score += 8
      rows.push({ address: n.address, score })
    }
  }
  return rows.sort((a, b) => a.score - b.score).map((r) => r.address)
}

function startPortalServer() {
  if (server) return status()
  lastError = ''
  const srv = createPortalServer({ root: distRoot(), readFeed: () => readFeed(), secret: loadSecret() })
  srv.on('error', (e) => {
    lastError = e && e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use on this computer.` : String((e && e.message) || e)
    if (server === srv) server = null
  })
  srv.listen(PORT, '0.0.0.0')
  server = srv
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
  return status()
}

function status() {
  const ips = lanAddresses()
  const host = ips[0] || '127.0.0.1'
  return {
    running: Boolean(server),
    port: PORT,
    lanUrl: server ? `http://${host}:${PORT}/` : '',
    apiUrl: server ? `http://${host}:${PORT}/api/feed` : '',
    addresses: ips.map((ip) => `http://${ip}:${PORT}/`),
    feedPath: feedPath(),
    plainHttp: true,
    hardened: true,
    message: lastError,
  }
}

module.exports = {
  FEED_VERSION,
  LIMITS,
  PORT,
  validateFeed,
  writeFeed,
  readFeed,
  feedPath,
  removeLegacyFeed,
  publicFeedInfo,
  isPrivateAddress,
  isAllowedHost,
  portalFiles,
  lanAddresses,
  createLimiter,
  createPortalHandler,
  createPortalServer,
  codeLookup,
  proofVerifier,
  startPortalServer,
  stopPortalServer,
  status,
}
