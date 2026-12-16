/**
 * 30-day offline demo and Ed25519 signed company seat leases.
 *
 * The license file is demo-license.json inside the existing userData folder
 * (hmc-harvest-manager). It does not rewrite harvest data.
 *
 * The trial and any active company seat lease are bound to this computer's
 * machine id (IOPlatformUUID on macOS, MachineGuid on Windows, machine-id on
 * Linux). A copied app zip or a copied userData folder does not unlock another
 * computer because the Ed25519 lease payload carries the SHA-256 hash of the
 * activated machine id, verified against the embedded public key.
 *
 * Online seat activation, 24-hour lease refresh, and computer deactivation talk
 * to the Simple Harvest license API over HTTPS. Signed leases carry a 14-to-30
 * day offline grace period so scale houses keep running through harvest outages,
 * protected by the monotonic lastSeenAt anti-rollback clock.
 *
 * Prices live in the constants below. Never put a private signing key or Stripe
 * secret key in this file.
 */
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const DEMO_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
/** Change these numbers to change the prices everywhere the app states them. */
const PURCHASE_PRICE_USD = 4000
const MONTHLY_PRICE_USD = 500
const MONTHLY_MONTHS = 12
const RENEWAL_PRICE_USD = 1000
const EXTRA_STATION_PRICE_USD = RENEWAL_PRICE_USD
const MAX_COMPANY_SEATS = 4
/**
 * Public payment-link URLs. These are the live links.
 * Never put a secret key here.
 */
const ONE_TIME_PAYMENT_URL = 'https://buy.stripe.com/4gM14n7vd0Wxfhz4xQc3m03'
const MONTHLY_PAYMENT_URL = 'https://buy.stripe.com/00wbJ19DleNn4CVc0ic3m04'
const RENEWAL_PAYMENT_URL = 'https://buy.stripe.com/cNi14n3eX34Ffhze8qc3m05'
const LICENSE_API_BASE = 'https://simpleharvestmanager.com'
const PRIVACY_URL = 'https://simpleharvestmanager.com/privacy.html'
const CURRENT_CONSENT_VERSION = '2026-12-16-draft'
const LICENSE_FILE = 'demo-license.json'
const LOCAL_SEAL_TAG = 'hmc-local-state-v2'
const LOCAL_SEAL_V3_TAG = 'hmc-local-state-v3'
const LEASE_PREFIX = 'shl1'
const MIN_LEASE_DAYS = 14
const MAX_LEASE_DAYS = 30
const LEASE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 15000
const ACTIVE_BILLING_STATUSES = new Set(['trialing', 'active'])
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_CHARS = new RegExp(`^[${ALPHABET}]{12}$`)
const HASH_HEX = /^[0-9a-f]{64}$/

/**
 * Embedded Ed25519 public key (PEM) for verifying server-signed seat leases.
 * Operators supply LICENSE_PUBLIC_KEY via electron/licensePublicKey.cjs at
 * build time or via process.env.LICENSE_PUBLIC_KEY. Never put the private key
 * in the desktop app.
 */
const EMBEDDED_LICENSE_PUBLIC_KEY = ''

function priceText(price = PURCHASE_PRICE_USD) {
  return Math.round(Number(price)).toLocaleString('en-US')
}

function lockMessage(price = PURCHASE_PRICE_USD) {
  return `The demo has ended. Purchase Simple Harvest for $${priceText(price)} to keep using it.`
}

function moveLockMessage(price = PURCHASE_PRICE_USD) {
  return `This computer is locked. Purchase Simple Harvest for $${priceText(price)} to keep using it.`
}

function monthlyLapseMessage() {
  return `A monthly payment is due. Simple Harvest is $${priceText(MONTHLY_PRICE_USD)} a month for ${MONTHLY_MONTHS} months. This computer stays locked until the payments are current.`
}

function renewalLapseMessage() {
  return `The yearly update payment is due. Simple Harvest is $${priceText(RENEWAL_PRICE_USD)} a year. This computer stays locked until it is paid.`
}

function leaseExpiredMessage() {
  return 'This computer needs to connect to the internet to refresh its company license lease.'
}

function demoOffer() {
  return `$${priceText(PURCHASE_PRICE_USD)} once, or $${priceText(MONTHLY_PRICE_USD)} a month for ${MONTHLY_MONTHS} months.`
}

function buyOffer() {
  return `${demoOffer()} Then $${priceText(RENEWAL_PRICE_USD)} a year for updates.`
}

function paymentLinkUrl(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  let url
  try {
    url = new URL(text)
  } catch {
    return ''
  }
  if (url.protocol !== 'https:') return ''
  if (url.username || url.password) return ''
  const host = url.hostname.toLowerCase()
  if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.local')) return ''
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return ''
  return url.href
}

function payLinks(urls) {
  const source = urls || {
    once: ONE_TIME_PAYMENT_URL,
    monthly: MONTHLY_PAYMENT_URL,
    renewal: RENEWAL_PAYMENT_URL,
  }
  return [
    { key: 'once', label: `$${priceText(PURCHASE_PRICE_USD)} once`, url: paymentLinkUrl(source.once), renewal: false },
    { key: 'monthly', label: `$${priceText(MONTHLY_PRICE_USD)} a month for ${MONTHLY_MONTHS} months`, url: paymentLinkUrl(source.monthly), renewal: false },
    { key: 'renewal', label: `$${priceText(RENEWAL_PRICE_USD)} a year for updates`, url: paymentLinkUrl(source.renewal), renewal: true },
  ]
}

function isConfiguredPaymentLink(url, links = payLinks()) {
  const clean = paymentLinkUrl(url)
  if (!clean) return false
  return links.some((item) => item.url && item.url === clean)
}

function priceFields() {
  return {
    purchasePriceUsd: PURCHASE_PRICE_USD,
    monthlyPriceUsd: MONTHLY_PRICE_USD,
    monthlyMonths: MONTHLY_MONTHS,
    renewalPriceUsd: RENEWAL_PRICE_USD,
    extraStationPriceUsd: EXTRA_STATION_PRICE_USD,
    maxCompanySeats: MAX_COMPANY_SEATS,
    demoOffer: demoOffer(),
    buyOffer: buyOffer(),
    payLinks: payLinks(),
  }
}

function normalizeCode(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V')
}

function digestChars(text, count) {
  const hash = crypto.createHash('sha256').update(String(text)).digest()
  let acc = 0n
  let bits = 0n
  let out = ''
  for (const byte of hash) {
    acc = (acc << 8n) | BigInt(byte)
    bits += 8n
    while (bits >= 5n && out.length < count) {
      bits -= 5n
      out += ALPHABET[Number((acc >> bits) & 31n)]
    }
    if (out.length >= count) break
  }
  return out
}

function groupCode(raw) {
  const parts = []
  for (let i = 0; i < raw.length; i += 4) parts.push(raw.slice(i, i + 4))
  return parts.join('-')
}

function machineCodeFromId(machineId) {
  const id = String(machineId || '').trim()
  if (!id) return ''
  return groupCode(digestChars(`machine:${id}`, 12))
}

function machineFingerprintHash(machineId) {
  const id = String(machineId || '').trim()
  if (!id) return ''
  return crypto.createHash('sha256').update(id, 'utf8').digest('hex')
}

function machineCodeOk(machineCode) {
  return CODE_CHARS.test(normalizeCode(machineCode))
}

function codesMatch(entered, expected) {
  const left = Buffer.from(normalizeCode(entered))
  const right = Buffer.from(normalizeCode(expected))
  if (left.length === 0 || left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

function normalizePem(raw) {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\\n/g, '\n').trim()
}

function packedPublicKey() {
  try {
    const value = require('./licensePublicKey.cjs')
    return typeof value === 'string' ? normalizePem(value) : ''
  } catch {
    return ''
  }
}

function resolvePublicKey(options = {}) {
  if (typeof options.publicKey === 'string' && options.publicKey.trim()) {
    return normalizePem(options.publicKey)
  }
  if (typeof process.env.LICENSE_PUBLIC_KEY === 'string' && process.env.LICENSE_PUBLIC_KEY.trim()) {
    return normalizePem(process.env.LICENSE_PUBLIC_KEY)
  }
  const packed = packedPublicKey()
  if (packed) return packed
  return normalizePem(EMBEDDED_LICENSE_PUBLIC_KEY)
}

function parseTime(value) {
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function verifySignedLease(leaseToken, machineId, options = {}) {
  if (typeof leaseToken !== 'string') return { valid: false, reason: 'format' }
  const parts = leaseToken.trim().split('.')
  if (parts.length !== 3 || parts[0] !== LEASE_PREFIX || !parts[1] || !parts[2]) {
    return { valid: false, reason: 'format' }
  }
  const pem = resolvePublicKey(options)
  if (!pem) return { valid: false, reason: 'no_public_key' }
  let key
  try {
    key = crypto.createPublicKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') return { valid: false, reason: 'bad_key' }
  } catch {
    return { valid: false, reason: 'bad_key' }
  }
  const signingInput = Buffer.from(`${LEASE_PREFIX}.${parts[1]}`, 'utf8')
  let sigBytes
  try {
    sigBytes = Buffer.from(parts[2], 'base64url')
  } catch {
    return { valid: false, reason: 'signature' }
  }
  if (sigBytes.length !== 64 || !crypto.verify(null, signingInput, key, sigBytes)) {
    return { valid: false, reason: 'signature' }
  }
  let payload
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return { valid: false, reason: 'payload' }
  }
  if (!payload || typeof payload !== 'object' || payload.v !== 1) {
    return { valid: false, reason: 'payload' }
  }
  if (typeof payload.machineFingerprintHash !== 'string' || !HASH_HEX.test(payload.machineFingerprintHash)) {
    return { valid: false, reason: 'payload' }
  }
  const expectedHash = machineFingerprintHash(machineId)
  if (!expectedHash) return { valid: false, reason: 'machine_mismatch' }
  const left = Buffer.from(payload.machineFingerprintHash, 'utf8')
  const right = Buffer.from(expectedHash, 'utf8')
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    return { valid: false, reason: 'machine_mismatch', payload }
  }
  if (!ACTIVE_BILLING_STATUSES.has(payload.billingStatus)) {
    return { valid: false, reason: 'billing_inactive', payload }
  }
  const issuedMs = parseTime(payload.issuedAt)
  const expiresMs = parseTime(payload.leaseExpiresAt)
  if (issuedMs == null || expiresMs == null || expiresMs <= issuedMs) {
    return { valid: false, reason: 'dates', payload }
  }
  if (expiresMs - issuedMs > MAX_LEASE_DAYS * DAY_MS) {
    return { valid: false, reason: 'lease_too_long', payload }
  }
  return { valid: true, payload, issuedMs, expiresMs }
}

function parseDarwinPlatformUuid(text) {
  const match = String(text || '').match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)
  return match ? match[1].trim() : ''
}

function parseWindowsMachineGuid(text) {
  const match = String(text || '').match(/MachineGuid\s+REG_SZ\s+(\S+)/i)
  return match ? match[1].trim() : ''
}

function readDarwinPlatformUuid() {
  try {
    const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
      encoding: 'utf8',
      timeout: 3000,
    })
    return parseDarwinPlatformUuid(out)
  } catch {
    return ''
  }
}

function readWindowsMachineGuid() {
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { encoding: 'utf8', timeout: 3000 },
    )
    return parseWindowsMachineGuid(out)
  } catch {
    return ''
  }
}

function parseLinuxMachineId(text) {
  const id = String(text || '').trim().toLowerCase()
  return /^[a-f0-9]{32}$/.test(id) ? id : ''
}

function readLinuxMachineId() {
  for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try {
      const id = parseLinuxMachineId(fs.readFileSync(file, 'utf8'))
      if (id) return id
    } catch {
      /* next */
    }
  }
  return ''
}

function readPlatformMachineId() {
  if (process.platform === 'darwin') {
    const uuid = readDarwinPlatformUuid()
    return uuid ? `mac:${uuid.toUpperCase()}` : ''
  }
  if (process.platform === 'win32') {
    const guid = readWindowsMachineGuid()
    return guid ? `win:${guid.toUpperCase()}` : ''
  }
  const linux = readLinuxMachineId()
  return linux ? `linux:${linux}` : ''
}

function resolveMachineId(options = {}) {
  const explicit = String(options.machineId || '').trim()
  if (explicit) return explicit
  const read = options.readPlatformId || readPlatformMachineId
  return String(read() || '').trim()
}

function licensePath(userDataDir) {
  return path.join(userDataDir, LICENSE_FILE)
}

function loadFile(file) {
  if (!fs.existsSync(file)) return { byMachine: {}, extras: {}, raw: null, broken: false }
  const raw = fs.readFileSync(file)
  let parsed
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return { byMachine: {}, extras: {}, raw, broken: true }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { byMachine: {}, extras: {}, raw, broken: true }
  }
  const { byMachine, ...extras } = parsed
  const machines = byMachine && typeof byMachine === 'object' && !Array.isArray(byMachine) ? { ...byMachine } : {}
  if (byMachine != null && machines !== byMachine && (typeof byMachine !== 'object' || Array.isArray(byMachine))) {
    extras.byMachine = byMachine
  }
  return { byMachine: machines, extras, raw, broken: false }
}

function parkBroken(file, raw) {
  const aside = `${file}.unreadable-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  fs.writeFileSync(aside, raw)
  return aside
}

function writeLicense(file, extras, byMachine) {
  const next = { ...extras, byMachine }
  const text = `${JSON.stringify(next, null, 2)}\n`
  if (fs.existsSync(file)) {
    const current = fs.readFileSync(file, 'utf8')
    if (current === text) return
  }
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
}

function sealBodyV2(machineId, entry) {
  return [
    LOCAL_SEAL_TAG,
    machineId,
    entry.startedAt || '',
    entry.lastSeenAt || '',
    entry.moved ? '1' : '0',
    entry.lease || '',
    entry.seatToken || '',
    entry.seatId || '',
    entry.companyId || '',
    entry.companyName || '',
    entry.lastLeaseRefreshAt || '',
  ].join('\n')
}

function sealBodyV3(machineId, entry) {
  return [
    LOCAL_SEAL_V3_TAG,
    machineId,
    entry.startedAt || '',
    entry.lastSeenAt || '',
    entry.moved ? '1' : '0',
    entry.lease || '',
    entry.seatToken || '',
    entry.seatId || '',
    entry.companyId || '',
    entry.companyName || '',
    entry.lastLeaseRefreshAt || '',
    entry.consentRequired ? '1' : '0',
    entry.consentVersion || '',
    entry.consentAcceptedVersion || '',
    entry.consentAcceptedAt || '',
  ].join('\n')
}

function hasConsentFields(entry) {
  return (
    entry.consentRequired !== undefined ||
    entry.consentVersion !== undefined ||
    entry.consentAcceptedVersion !== undefined ||
    entry.consentAcceptedAt !== undefined
  )
}

function sealForV2(machineId, entry) {
  return crypto.createHash('sha256').update(sealBodyV2(machineId, entry)).digest('hex')
}

function sealFor(machineId, entry) {
  return crypto.createHash('sha256').update(sealBodyV3(machineId, entry)).digest('hex')
}

function sealMatch(left, right) {
  const a = Buffer.from(String(left || ''))
  const b = Buffer.from(String(right || ''))
  if (a.length === 0 || a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function signedEntry(machineId, fields) {
  const entry = {
    startedAt: fields.startedAt || '',
    lastSeenAt: fields.lastSeenAt || '',
    moved: Boolean(fields.moved),
    lease: fields.lease || '',
    seatToken: fields.seatToken || '',
    seatId: fields.seatId || '',
    companyId: fields.companyId || '',
    companyName: fields.companyName || '',
    lastLeaseRefreshAt: fields.lastLeaseRefreshAt || '',
    consentRequired: Boolean(fields.consentRequired),
    consentVersion: fields.consentVersion || '',
    consentAcceptedVersion: fields.consentAcceptedVersion || '',
    consentAcceptedAt: fields.consentAcceptedAt || '',
  }
  entry.seal = sealFor(machineId, entry)
  return entry
}

function entryValid(machineId, entry) {
  if (!entry || typeof entry !== 'object') return false
  if (sealMatch(entry.seal, sealFor(machineId, entry))) return true
  if (!hasConsentFields(entry) && sealMatch(entry.seal, sealForV2(machineId, entry))) return true
  return false
}

function blankStatus(machineId, extra = {}) {
  return {
    pending: false,
    unlocked: false,
    locked: true,
    demo: false,
    daysLeft: 0,
    moved: false,
    plan: '',
    companyId: null,
    companyName: null,
    seatId: null,
    maxSeats: null,
    leaseExpiresAt: null,
    leaseDaysLeft: null,
    needsRefresh: false,
    canDeactivate: false,
    consentRequired: false,
    consentVersion: CURRENT_CONSENT_VERSION,
    consentAcceptedVersion: null,
    consentAcceptedAt: null,
    consentNeedsCheck: false,
    startedAt: null,
    lastSeenAt: null,
    expiresAt: null,
    machineCode: machineCodeFromId(machineId),
    ...priceFields(),
    lockMessage: moveLockMessage(),
    ...extra,
  }
}

function assessEntry(entry, machineId, nowMs, options = {}) {
  const machineCode = machineCodeFromId(machineId)
  const moved = Boolean(entry.moved)
  const startedMs = parseTime(entry.startedAt)
  const lastSeenMs = parseTime(entry.lastSeenAt)
  const anchor = startedMs == null ? nowMs : startedMs
  const seen = lastSeenMs == null ? anchor : lastSeenMs
  let effective = Math.max(nowMs, seen, anchor)
  const lease = typeof entry.lease === 'string' ? entry.lease.trim() : ''
  const seatToken = typeof entry.seatToken === 'string' ? entry.seatToken.trim() : ''
  const lastLeaseRefreshAt = entry.lastLeaseRefreshAt || ''

  let unlocked = false
  let locked = false
  let demo = false
  let daysLeft = 0
  let plan = ''
  let companyId = entry.companyId || null
  let companyName = entry.companyName || null
  let seatId = entry.seatId || null
  let maxSeats = null
  let leaseExpiresAt = null
  let leaseDaysLeft = null
  let needsRefresh = false
  let message = lockMessage()

  if (lease) {
    const verified = verifySignedLease(lease, machineId, options)
    if (verified.valid) {
      effective = Math.max(effective, verified.issuedMs)
      plan = 'company'
      companyId = verified.payload.companyId || companyId
      companyName = verified.payload.companyName || companyName
      seatId = verified.payload.seatId || seatId
      maxSeats = Number(verified.payload.maxSeats) || 1
      leaseExpiresAt = verified.payload.leaseExpiresAt
      const remaining = verified.expiresMs - effective
      const refreshMs = parseTime(lastLeaseRefreshAt)
      needsRefresh = Boolean(seatToken) && (refreshMs == null || nowMs - refreshMs >= LEASE_REFRESH_INTERVAL_MS || remaining <= 0)
      if (remaining > 0) {
        unlocked = true
        leaseDaysLeft = Math.ceil(remaining / DAY_MS)
      } else {
        locked = true
        leaseDaysLeft = 0
        message = leaseExpiredMessage()
      }
    } else {
      locked = true
      message = moveLockMessage()
    }
  } else if (moved || startedMs == null) {
    locked = true
    message = moveLockMessage()
  } else {
    const remaining = DEMO_DAYS * DAY_MS - (effective - anchor)
    if (remaining <= 0) {
      locked = true
    } else {
      demo = true
      plan = 'demo'
      daysLeft = Math.ceil(remaining / DAY_MS)
    }
  }

  const rawConsentVersion = (typeof entry.consentVersion === 'string' && entry.consentVersion.trim())
    ? entry.consentVersion.trim()
    : ''
  const consentVersion = rawConsentVersion || CURRENT_CONSENT_VERSION
  const consentAcceptedVersion = (typeof entry.consentAcceptedVersion === 'string' && entry.consentAcceptedVersion.trim())
    ? entry.consentAcceptedVersion.trim()
    : null
  const consentAcceptedAt = (typeof entry.consentAcceptedAt === 'string' && entry.consentAcceptedAt.trim())
    ? entry.consentAcceptedAt.trim()
    : null
  const hasCurrentConsent = Boolean(consentAcceptedVersion && consentAcceptedVersion === CURRENT_CONSENT_VERSION && consentAcceptedAt)
  const isActiveCompanySeat = unlocked && plan === 'company' && Boolean(seatToken)
  const consentRequired = isActiveCompanySeat && !hasCurrentConsent && Boolean(entry.consentRequired)
  const consentNeedsCheck = isActiveCompanySeat && !hasCurrentConsent && !consentRequired && !rawConsentVersion

  const startedAt = startedMs == null ? entry.startedAt || new Date(nowMs).toISOString() : new Date(startedMs).toISOString()
  return {
    status: {
      pending: false,
      unlocked,
      locked,
      demo,
      moved,
      plan,
      companyId,
      companyName,
      seatId,
      maxSeats,
      leaseExpiresAt,
      leaseDaysLeft,
      needsRefresh,
      canDeactivate: Boolean(seatToken || lease),
      consentRequired,
      consentVersion,
      consentAcceptedVersion,
      consentAcceptedAt,
      consentNeedsCheck,
      daysLeft: unlocked || plan === 'company' ? null : daysLeft,
      startedAt,
      lastSeenAt: new Date(effective).toISOString(),
      expiresAt: startedMs == null ? null : new Date(startedMs + DEMO_DAYS * DAY_MS).toISOString(),
      machineCode,
      ...priceFields(),
      lockMessage: message,
    },
    persisted: signedEntry(machineId, {
      startedAt,
      lastSeenAt: new Date(effective).toISOString(),
      moved,
      lease,
      seatToken,
      seatId: seatId || '',
      companyId: companyId || '',
      companyName: companyName || '',
      lastLeaseRefreshAt,
      consentRequired: isActiveCompanySeat ? consentRequired : false,
      consentVersion: rawConsentVersion,
      consentAcceptedVersion: consentAcceptedVersion || '',
      consentAcceptedAt: consentAcceptedAt || '',
    }),
  }
}

function nowMsFrom(options) {
  const nowMs = options.now ? new Date(options.now).getTime() : Date.now()
  if (!Number.isFinite(nowMs)) throw new Error('Invalid clock')
  return nowMs
}

function readStatus(userDataDir, options = {}) {
  const nowMs = nowMsFrom(options)
  fs.mkdirSync(userDataDir, { recursive: true })
  const file = licensePath(userDataDir)
  const loaded = loadFile(file)
  if (loaded.broken) parkBroken(file, loaded.raw)
  const extras = loaded.broken ? {} : loaded.extras
  const byMachine = loaded.broken ? {} : loaded.byMachine
  const machineId = resolveMachineId(options)
  if (!machineId) return blankStatus('')
  const entry = byMachine[machineId]
  const otherIds = Object.keys(byMachine).filter((id) => id !== machineId)
  if (!entry) {
    if (otherIds.length > 0) {
      const moved = signedEntry(machineId, {
        startedAt: new Date(nowMs).toISOString(),
        lastSeenAt: new Date(nowMs).toISOString(),
        moved: true,
      })
      byMachine[machineId] = moved
      writeLicense(file, extras, byMachine)
      return assessEntry(moved, machineId, nowMs, options).status
    }
    const fresh = signedEntry(machineId, {
      startedAt: new Date(nowMs).toISOString(),
      lastSeenAt: new Date(nowMs).toISOString(),
      moved: false,
    })
    byMachine[machineId] = fresh
    writeLicense(file, extras, byMachine)
    return assessEntry(fresh, machineId, nowMs, options).status
  }
  if (!entryValid(machineId, entry)) return blankStatus(machineId)
  const { status, persisted } = assessEntry(entry, machineId, nowMs, options)
  byMachine[machineId] = persisted
  writeLicense(file, extras, byMachine)
  return status
}

function currentEntry(userDataDir, options) {
  const file = licensePath(userDataDir)
  const loaded = loadFile(file)
  const machineId = resolveMachineId(options)
  const current = machineId && loaded.byMachine ? loaded.byMachine[machineId] : null
  return { file, loaded, machineId, current: current && entryValid(machineId, current) ? current : null }
}

function extractConsentFields(data, fallback = {}) {
  const version = (data && typeof data.consentVersion === 'string' && data.consentVersion.trim())
    ? data.consentVersion.trim()
    : (fallback.consentVersion || CURRENT_CONSENT_VERSION)
  const acceptedVersion = (data && typeof data.consentAcceptedVersion === 'string' && data.consentAcceptedVersion.trim())
    ? data.consentAcceptedVersion.trim()
    : (data && data.consentAcceptedVersion === null ? '' : (fallback.consentAcceptedVersion || ''))
  const acceptedAt = (data && typeof data.consentAcceptedAt === 'string' && data.consentAcceptedAt.trim())
    ? data.consentAcceptedAt.trim()
    : (data && data.consentAcceptedAt === null ? '' : (fallback.consentAcceptedAt || ''))
  const acceptedCurrent = Boolean(acceptedVersion && acceptedVersion === CURRENT_CONSENT_VERSION && acceptedAt)
  let required
  if (acceptedCurrent) {
    required = false
  } else if (data && typeof data.consentRequired === 'boolean') {
    required = data.consentRequired
  } else {
    required = Boolean(fallback.consentRequired)
  }
  return {
    consentRequired: required,
    consentVersion: version,
    consentAcceptedVersion: acceptedVersion,
    consentAcceptedAt: acceptedAt,
  }
}

function writeLeaseEntry(userDataDir, options, fields) {
  const nowMs = nowMsFrom(options)
  const { file, loaded, machineId, current } = currentEntry(userDataDir, options)
  if (!machineId) return
  const startedAt = current && parseTime(current.startedAt) != null
    ? new Date(parseTime(current.startedAt)).toISOString()
    : new Date(nowMs).toISOString()
  const lastSeenAt = new Date(
    Math.max(nowMs, parseTime(current && current.lastSeenAt) || 0, parseTime(startedAt) || 0),
  ).toISOString()
  loaded.byMachine[machineId] = signedEntry(machineId, {
    startedAt,
    lastSeenAt,
    moved: Boolean(fields.moved),
    lease: fields.lease || '',
    seatToken: fields.seatToken || '',
    seatId: fields.seatId || '',
    companyId: fields.companyId || '',
    companyName: fields.companyName || '',
    lastLeaseRefreshAt: fields.lastLeaseRefreshAt || '',
    consentRequired: Boolean(fields.consentRequired),
    consentVersion: fields.consentVersion || '',
    consentAcceptedVersion: fields.consentAcceptedVersion || '',
    consentAcceptedAt: fields.consentAcceptedAt || '',
  })
  writeLicense(file, loaded.extras, loaded.byMachine)
}

function refuse(status, message, extra = {}) {
  return { ok: false, message, status, ...extra }
}

function apiEndpoint(pathname, options = {}) {
  const base = typeof options.apiBaseUrl === 'string' && options.apiBaseUrl.trim()
    ? options.apiBaseUrl.trim().replace(/\/+$/, '')
    : LICENSE_API_BASE
  const url = new URL(pathname, `${base}/`)
  const isLocalTest = options.allowHttpLocalhost && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  if (url.protocol !== 'https:' && !isLocalTest) {
    throw new Error('License API requires HTTPS')
  }
  return url.href
}

async function postLicenseApi(pathname, body, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return { ok: false, offline: true, status: 0, data: null }
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  let url
  try {
    url = apiEndpoint(pathname, options)
  } catch {
    return { ok: false, offline: true, status: 0, data: null }
  }
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-Simple-Harvest-Client': 'hmc-desktop',
  }
  if (options.bearerToken) {
    headers.Authorization = `Bearer ${options.bearerToken}`
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      if (controller) controller.abort()
      resolve({ ok: false, offline: true, status: 0, data: null })
    }, timeoutMs)
  })
  const work = (async () => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller ? controller.signal : undefined,
    })
    let data = null
    try {
      data = JSON.parse(await res.text())
    } catch {
      data = null
    }
    return { ok: res.status === 200, offline: false, status: res.status, data }
  })().catch(() => ({ ok: false, offline: true, status: 0, data: null }))
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Installs a pre-signed Ed25519 lease token (shl1.<payload>.<sig>) for this
 * computer. Hardcoded offline unlock codes are no longer accepted.
 */
function unlock(userDataDir, input, options = {}) {
  const status = readStatus(userDataDir, options)
  const machineId = resolveMachineId(options)
  if (!machineId) return refuse(status, 'Could not read this computer id.')
  const raw = String(input || '').trim()
  if (!raw.startsWith(`${LEASE_PREFIX}.`)) {
    return refuse(status, 'Offline unlock codes are no longer supported. Activate this computer online with your company license key.')
  }
  const verified = verifySignedLease(raw, machineId, options)
  if (!verified.valid) {
    const msg = verified.reason === 'machine_mismatch'
      ? 'That license lease belongs to another computer.'
      : verified.reason === 'no_public_key'
        ? 'License verification is not configured in this build.'
        : 'That license lease is not valid for this computer.'
    return refuse(status, msg)
  }
  const nowMs = nowMsFrom(options)
  if (nowMs >= verified.expiresMs) {
    return refuse(status, leaseExpiredMessage())
  }
  const { current } = currentEntry(userDataDir, options)
  writeLeaseEntry(userDataDir, options, {
    moved: false,
    lease: raw,
    seatToken: (current && current.seatToken) || '',
    seatId: verified.payload.seatId || '',
    companyId: verified.payload.companyId || '',
    companyName: verified.payload.companyName || '',
    lastLeaseRefreshAt: new Date(nowMs).toISOString(),
  })
  return { ok: true, status: readStatus(userDataDir, options) }
}

/**
 * Activates this computer online against the company license server and stores
 * the returned Ed25519 signed lease + seat token.
 */
async function activate(userDataDir, licenseKey, options = {}) {
  const status = readStatus(userDataDir, options)
  const machineId = resolveMachineId(options)
  if (!machineId) return refuse(status, 'Could not read this computer id.')
  const key = String(licenseKey || '').trim()
  if (!key) return refuse(status, 'Enter your company license key.')
  const fingerprintHash = machineFingerprintHash(machineId)
  const machineCode = machineCodeFromId(machineId)
  const stationLabel = typeof options.stationLabel === 'string' ? options.stationLabel.trim() : ''

  const reply = await postLicenseApi('/api/license/activate', {
    licenseKey: key,
    machineFingerprintHash: fingerprintHash,
    machineCode,
    stationLabel,
  }, options)

  if (reply.offline) {
    return refuse(status, 'Could not reach the license server. Check your internet connection and try again.', { offline: true })
  }
  if (!reply.ok || !reply.data || !reply.data.lease || !reply.data.seatToken) {
    const msg = (reply.data && reply.data.error) || 'Could not activate this computer.'
    return refuse(status, msg, { httpStatus: reply.status })
  }

  const verified = verifySignedLease(reply.data.lease, machineId, options)
  if (!verified.valid) {
    return refuse(status, 'The license server returned an invalid lease signature.')
  }
  const nowMs = nowMsFrom(options)
  const consentFields = extractConsentFields(reply.data)
  writeLeaseEntry(userDataDir, options, {
    moved: false,
    lease: reply.data.lease,
    seatToken: reply.data.seatToken,
    seatId: reply.data.seatId || verified.payload.seatId || '',
    companyId: reply.data.companyId || verified.payload.companyId || '',
    companyName: reply.data.companyName || verified.payload.companyName || '',
    lastLeaseRefreshAt: new Date(nowMs).toISOString(),
    ...consentFields,
  })
  return { ok: true, status: readStatus(userDataDir, options) }
}

/**
 * Silently refreshes the Ed25519 signed lease every 24 hours when online.
 * If offline, keeps the existing lease so the 14-to-30 day grace period works
 * uninterrupted. If the server reports the seat was revoked or billing lapsed,
 * clears the local lease immediately.
 */
async function refreshLease(userDataDir, options = {}) {
  const status = readStatus(userDataDir, options)
  const { machineId, current } = currentEntry(userDataDir, options)
  if (!machineId || !current || !current.seatToken) {
    return { ok: false, skipped: true, status }
  }
  const nowMs = nowMsFrom(options)
  const lastRefreshMs = parseTime(current.lastLeaseRefreshAt)
  if (
    !options.force &&
    status.unlocked &&
    !status.consentNeedsCheck &&
    lastRefreshMs != null &&
    nowMs - lastRefreshMs < LEASE_REFRESH_INTERVAL_MS
  ) {
    return { ok: true, skipped: true, status }
  }

  const reply = await postLicenseApi('/api/license/refresh', {
    machineFingerprintHash: machineFingerprintHash(machineId),
  }, { ...options, bearerToken: current.seatToken })

  if (reply.offline) {
    return { ok: false, offline: true, status }
  }
  if (reply.status === 403 && reply.data && (reply.data.revoked || reply.data.billing_status)) {
    writeLeaseEntry(userDataDir, options, {
      moved: true,
      lease: '',
      seatToken: '',
      seatId: '',
      companyId: '',
      companyName: '',
      lastLeaseRefreshAt: '',
      consentRequired: false,
      consentVersion: '',
      consentAcceptedVersion: '',
      consentAcceptedAt: '',
    })
    return {
      ok: false,
      revoked: Boolean(reply.data.revoked),
      billingStatus: reply.data.billing_status || null,
      message: reply.data.error || 'This computer seat is no longer active.',
      status: readStatus(userDataDir, options),
    }
  }
  if (!reply.ok || !reply.data || !reply.data.lease) {
    return { ok: false, httpStatus: reply.status, status }
  }

  const verified = verifySignedLease(reply.data.lease, machineId, options)
  if (!verified.valid) {
    return { ok: false, reason: verified.reason, status }
  }
  const consentFields = extractConsentFields(reply.data, current)
  writeLeaseEntry(userDataDir, options, {
    moved: false,
    lease: reply.data.lease,
    seatToken: current.seatToken,
    seatId: reply.data.seatId || verified.payload.seatId || current.seatId || '',
    companyId: reply.data.companyId || verified.payload.companyId || current.companyId || '',
    companyName: reply.data.companyName || verified.payload.companyName || current.companyName || '',
    lastLeaseRefreshAt: new Date(nowMs).toISOString(),
    ...consentFields,
  })
  return { ok: true, refreshed: true, status: readStatus(userDataDir, options) }
}

/**
 * Records company agreement to the current Privacy Notice & Terms on the server
 * and caches the accepted version locally so offline grace continues to work.
 */
async function acceptConsent(userDataDir, options = {}) {
  const status = readStatus(userDataDir, options)
  const { machineId, current } = currentEntry(userDataDir, options)
  if (!machineId || !current || !current.seatToken) {
    return refuse(status, 'This computer is not activated with a company license.')
  }
  const nowMs = nowMsFrom(options)
  const reply = await postLicenseApi('/api/license/accept-consent', {
    consentVersion: CURRENT_CONSENT_VERSION,
    machineFingerprintHash: machineFingerprintHash(machineId),
  }, { ...options, bearerToken: current.seatToken })

  if (reply.offline) {
    return refuse(status, 'Connect to the internet to record your Privacy Notice & Terms agreement.', { offline: true })
  }
  if (reply.status === 403 && reply.data && (reply.data.revoked || reply.data.billing_status)) {
    writeLeaseEntry(userDataDir, options, {
      moved: true,
      lease: '',
      seatToken: '',
      seatId: '',
      companyId: '',
      companyName: '',
      lastLeaseRefreshAt: '',
      consentRequired: false,
      consentVersion: '',
      consentAcceptedVersion: '',
      consentAcceptedAt: '',
    })
    return refuse(readStatus(userDataDir, options), reply.data.error || 'This computer seat is no longer active.', {
      httpStatus: reply.status,
      revoked: Boolean(reply.data.revoked),
    })
  }
  if (!reply.ok || !reply.data || reply.data.ok !== true) {
    const msg = (reply.data && reply.data.error) || 'Could not record consent right now. Please try again.'
    return refuse(status, msg, { httpStatus: reply.status })
  }

  const acceptedVersion = (typeof reply.data.consentAcceptedVersion === 'string' && reply.data.consentAcceptedVersion.trim())
    ? reply.data.consentAcceptedVersion.trim()
    : CURRENT_CONSENT_VERSION
  const acceptedAt = (typeof reply.data.consentAcceptedAt === 'string' && reply.data.consentAcceptedAt.trim())
    ? reply.data.consentAcceptedAt.trim()
    : new Date(nowMs).toISOString()

  writeLeaseEntry(userDataDir, options, {
    moved: false,
    lease: current.lease || '',
    seatToken: current.seatToken,
    seatId: current.seatId || '',
    companyId: current.companyId || '',
    companyName: current.companyName || '',
    lastLeaseRefreshAt: current.lastLeaseRefreshAt || new Date(nowMs).toISOString(),
    consentRequired: false,
    consentVersion: reply.data.consentVersion || CURRENT_CONSENT_VERSION,
    consentAcceptedVersion: acceptedVersion,
    consentAcceptedAt: acceptedAt,
  })
  return { ok: true, status: readStatus(userDataDir, options) }
}

/**
 * Deactivates this computer's seat on the server so another computer can use
 * the company seat slot, and clears the local signed lease.
 */
async function deactivate(userDataDir, options = {}) {
  const status = readStatus(userDataDir, options)
  const { machineId, current } = currentEntry(userDataDir, options)
  if (!machineId || !current || (!current.seatToken && !current.lease)) {
    return refuse(status, 'This computer is not activated with a company license.')
  }
  if (current.seatToken) {
    const reply = await postLicenseApi('/api/license/deactivate', {
      machineFingerprintHash: machineFingerprintHash(machineId),
    }, { ...options, bearerToken: current.seatToken })
    if (reply.offline) {
      return refuse(status, 'Connect to the internet to deactivate this computer and free the seat.', { offline: true })
    }
    if (!reply.ok && reply.status !== 403) {
      const msg = (reply.data && reply.data.error) || 'Could not deactivate this computer.'
      return refuse(status, msg, { httpStatus: reply.status })
    }
  }
  writeLeaseEntry(userDataDir, options, {
    moved: true,
    lease: '',
    seatToken: '',
    seatId: '',
    companyId: '',
    companyName: '',
    lastLeaseRefreshAt: '',
  })
  return { ok: true, deactivated: true, status: readStatus(userDataDir, options) }
}

/**
 * Company data was imported onto this computer. The trial and any lease
 * from another computer are not accepted. This computer stays locked until
 * activated for its own id. A valid lease that already belongs to this
 * computer is left in place.
 */
function markDataMove(userDataDir, options = {}) {
  const nowMs = nowMsFrom(options)
  fs.mkdirSync(userDataDir, { recursive: true })
  const file = licensePath(userDataDir)
  const loaded = loadFile(file)
  if (loaded.broken) parkBroken(file, loaded.raw)
  const extras = loaded.broken ? {} : loaded.extras
  const byMachine = loaded.broken ? {} : loaded.byMachine
  const machineId = resolveMachineId(options)
  if (!machineId) return blankStatus('')
  const current = byMachine[machineId]
  if (current && entryValid(machineId, current) && assessEntry(current, machineId, nowMs, options).status.unlocked) {
    return readStatus(userDataDir, options)
  }
  const startedAt = current && entryValid(machineId, current) && parseTime(current.startedAt) != null
    ? new Date(parseTime(current.startedAt)).toISOString()
    : new Date(nowMs).toISOString()
  byMachine[machineId] = signedEntry(machineId, {
    startedAt,
    lastSeenAt: new Date(nowMs).toISOString(),
    moved: true,
  })
  writeLicense(file, extras, byMachine)
  return readStatus(userDataDir, options)
}

function readDownloadProof(userDataDir, options = {}) {
  const status = readStatus(userDataDir, options)
  if (!status || !status.unlocked) {
    return { ok: false, unlocked: false, status }
  }
  const { current } = currentEntry(userDataDir, options)
  const lease = current && typeof current.lease === 'string' ? current.lease.trim() : ''
  if (lease && lease.startsWith(`${LEASE_PREFIX}.`)) {
    return {
      ok: true,
      unlocked: true,
      kind: 'lease',
      machineCode: status.machineCode,
      lease,
      plan: status.plan || 'company',
      status,
    }
  }
  const unlockCode = current && typeof current.unlockCode === 'string' ? current.unlockCode.trim() : ''
  if (unlockCode && machineCodeOk(status.machineCode)) {
    return {
      ok: true,
      unlocked: true,
      kind: 'legacy',
      machineCode: status.machineCode,
      unlockCode,
      plan: status.plan || '',
      status,
    }
  }
  return { ok: false, unlocked: false, status }
}

function readSyncCredentials(userDataDir, options = {}) {
  const status = readStatus(userDataDir, options)
  if (!status || !status.unlocked) {
    return { ok: false, reason: 'not_unlocked' }
  }
  if (status.consentRequired) {
    return { ok: false, reason: 'consent_required' }
  }
  const { current } = currentEntry(userDataDir, options)
  const seatToken = current && typeof current.seatToken === 'string' ? current.seatToken.trim() : ''
  if (!seatToken) {
    return { ok: false, reason: 'no_seat_token' }
  }
  const apiBaseUrl = String(options.apiBaseUrl || process.env.SIMPLE_HARVEST_API_URL || LICENSE_API_BASE).replace(/\/+$/, '')
  return {
    ok: true,
    seatToken,
    companyId: status.companyId || (current && current.companyId) || '',
    seatId: (current && current.seatId) || status.seatId || '',
    machineCode: status.machineCode || '',
    apiBaseUrl,
  }
}

function register({ ipcMain, userDataDir, openExternal, fetchImpl, apiBaseUrl, publicKey, getWindows, onConsentAccepted }) {
  const runtimeOpts = () => ({ fetchImpl, apiBaseUrl, publicKey })
  const notifyWindows = (status) => {
    if (!status || typeof getWindows !== 'function') return
    for (const win of getWindows()) {
      try {
        if (win && !win.isDestroyed() && win.webContents) {
          win.webContents.send('hmc:license-updated', status)
        }
      } catch {
        // ignore closed window
      }
    }
  }
  ipcMain.handle('hmc:demo-license-status', () => readStatus(userDataDir(), runtimeOpts()))
  ipcMain.handle('hmc:demo-license-unlock', (_event, code) => {
    const raw = String(code || '').trim()
    if (raw.startsWith(`${LEASE_PREFIX}.`)) {
      return unlock(userDataDir(), raw, runtimeOpts())
    }
    return activate(userDataDir(), raw, runtimeOpts())
  })
  ipcMain.handle('hmc:demo-license-activate', (_event, licenseKey, stationLabel) =>
    activate(userDataDir(), licenseKey, { ...runtimeOpts(), stationLabel }))
  ipcMain.handle('hmc:demo-license-refresh', async (_event, force) => {
    const res = await refreshLease(userDataDir(), { ...runtimeOpts(), force: Boolean(force) })
    if (res && res.status) notifyWindows(res.status)
    return res
  })
  ipcMain.handle('hmc:demo-license-accept-consent', async () => {
    const res = await acceptConsent(userDataDir(), runtimeOpts())
    if (res && res.status) notifyWindows(res.status)
    if (res && res.ok && typeof onConsentAccepted === 'function') {
      try {
        onConsentAccepted()
      } catch {
        // ignore listener errors
      }
    }
    return res
  })
  ipcMain.handle('hmc:demo-license-deactivate', () =>
    deactivate(userDataDir(), runtimeOpts()))
  ipcMain.handle('hmc:open-payment-link', async (_event, url) => {
    const clean = paymentLinkUrl(url)
    if (!clean || !isConfiguredPaymentLink(clean) || typeof openExternal !== 'function') {
      return { ok: false, message: 'That payment link is not set.' }
    }
    await openExternal(clean)
    return { ok: true }
  })

  // Background 24-hour lease refresh (identical on Mac and Windows).
  // Runs quickly on startup if consent has not yet been checked for this seat.
  const runRefresh = () => {
    Promise.resolve()
      .then(() => refreshLease(userDataDir(), runtimeOpts()))
      .then((res) => {
        if (res && res.refreshed && res.status) notifyWindows(res.status)
      })
      .catch(() => {})
  }
  let initialDelayMs = 15000
  try {
    const initial = readStatus(userDataDir(), runtimeOpts())
    if (initial && (initial.consentNeedsCheck || initial.consentRequired)) {
      initialDelayMs = 1000
    }
  } catch {
    // keep default delay
  }
  const startupTimer = setTimeout(runRefresh, initialDelayMs)
  if (typeof startupTimer.unref === 'function') startupTimer.unref()
  const intervalTimer = setInterval(runRefresh, LEASE_REFRESH_INTERVAL_MS)
  if (typeof intervalTimer.unref === 'function') intervalTimer.unref()
}

module.exports = {
  DEMO_DAYS,
  DAY_MS,
  PURCHASE_PRICE_USD,
  MONTHLY_PRICE_USD,
  MONTHLY_MONTHS,
  RENEWAL_PRICE_USD,
  EXTRA_STATION_PRICE_USD,
  MAX_COMPANY_SEATS,
  ONE_TIME_PAYMENT_URL,
  MONTHLY_PAYMENT_URL,
  RENEWAL_PAYMENT_URL,
  LICENSE_API_BASE,
  PRIVACY_URL,
  CURRENT_CONSENT_VERSION,
  LICENSE_FILE,
  LEASE_PREFIX,
  MIN_LEASE_DAYS,
  MAX_LEASE_DAYS,
  LEASE_REFRESH_INTERVAL_MS,
  lockMessage,
  moveLockMessage,
  monthlyLapseMessage,
  renewalLapseMessage,
  leaseExpiredMessage,
  demoOffer,
  buyOffer,
  paymentLinkUrl,
  payLinks,
  isConfiguredPaymentLink,
  normalizeCode,
  machineCodeFromId,
  machineFingerprintHash,
  machineCodeOk,
  codesMatch,
  verifySignedLease,
  parseDarwinPlatformUuid,
  parseWindowsMachineGuid,
  parseLinuxMachineId,
  readStatus,
  readDownloadProof,
  readSyncCredentials,
  unlock,
  activate,
  refreshLease,
  acceptConsent,
  deactivate,
  markDataMove,
  register,
}
