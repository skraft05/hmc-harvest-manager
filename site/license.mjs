/**
 * Ed25519 signed company license leases and token helpers.
 *
 * The signing private key stays in server env (LICENSE_SIGNING_PRIVATE_KEY).
 * The matching public key is embedded in the desktop app (LICENSE_PUBLIC_KEY).
 * Compact lease format: shl1.<base64url(JSON payload)>.<base64url(Ed25519 sig)>
 */
import crypto from 'node:crypto'

export const LEASE_PREFIX = 'shl1'
export const DEFAULT_LEASE_DAYS = 21
export const MIN_LEASE_DAYS = 14
export const MAX_LEASE_DAYS = 30
export const MAX_COMPANY_SEATS = 4
export const MAX_EXTRA_STATIONS = 3
export const DAY_MS = 24 * 60 * 60 * 1000
export const ACTIVE_BILLING_STATUSES = new Set(['trialing', 'active'])

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const HASH_HEX = /^[0-9a-f]{64}$/
const MACHINE_CODE_SHAPE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/

export function normalizePem(raw) {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\\n/g, '\n').trim()
}

export function hashSecret(value) {
  if (typeof value !== 'string' || !value) return ''
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

export function normalizeLicenseKey(raw) {
  if (typeof raw !== 'string') return ''
  return raw.trim().toUpperCase().replace(/\s+/g, '')
}

export function generateLicenseKey() {
  const bytes = crypto.randomBytes(16)
  let chars = ''
  for (let i = 0; i < 16; i += 1) {
    chars += ALPHABET[bytes[i] & 31]
  }
  return `SH-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`
}

export function generateOwnerToken() {
  return `sho_${crypto.randomBytes(32).toString('hex')}`
}

export function generateSeatToken() {
  return `shs_${crypto.randomBytes(32).toString('hex')}`
}

export function isValidFingerprintHash(value) {
  return typeof value === 'string' && HASH_HEX.test(value)
}

export function isValidMachineCode(value) {
  return typeof value === 'string' && MACHINE_CODE_SHAPE.test(value)
}

export function clampLeaseDays(days) {
  const n = Math.floor(Number(days))
  if (!Number.isFinite(n)) return DEFAULT_LEASE_DAYS
  return Math.max(MIN_LEASE_DAYS, Math.min(MAX_LEASE_DAYS, n))
}

export function clampSeats(seats) {
  const n = Math.floor(Number(seats))
  if (!Number.isFinite(n) || n < 1) return 1
  if (n > MAX_COMPANY_SEATS) return MAX_COMPANY_SEATS
  return n
}

export function buildLeasePayload({ company, seat, issuedAt, leaseExpiresAt }) {
  const issuedIso = issuedAt instanceof Date ? issuedAt.toISOString() : String(issuedAt)
  const expiresIso = leaseExpiresAt instanceof Date ? leaseExpiresAt.toISOString() : String(leaseExpiresAt)
  return {
    v: 1,
    companyId: String(company.id),
    companyName: String(company.name || ''),
    seatId: String(seat.id),
    machineFingerprintHash: String(seat.machine_fingerprint_hash),
    machineCode: String(seat.machine_code || ''),
    issuedAt: issuedIso,
    leaseExpiresAt: expiresIso,
    billingStatus: String(company.billing_status || 'active'),
    maxSeats: clampSeats(company.max_seats),
  }
}

export function signLease(payload, privateKeyPem) {
  const pem = normalizePem(privateKeyPem)
  if (!pem) throw new Error('LICENSE_SIGNING_PRIVATE_KEY is not configured')
  const key = crypto.createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('LICENSE_SIGNING_PRIVATE_KEY must be an Ed25519 private key')
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signingInput = Buffer.from(`${LEASE_PREFIX}.${payloadB64}`, 'utf8')
  const signature = crypto.sign(null, signingInput, key).toString('base64url')
  return `${LEASE_PREFIX}.${payloadB64}.${signature}`
}

export function verifyLease(token, publicKeyPem, options = {}) {
  if (typeof token !== 'string') return { valid: false, reason: 'format' }
  const parts = token.trim().split('.')
  if (parts.length !== 3 || parts[0] !== LEASE_PREFIX || !parts[1] || !parts[2]) {
    return { valid: false, reason: 'format' }
  }
  const pem = normalizePem(publicKeyPem)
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
  if (!isValidFingerprintHash(payload.machineFingerprintHash)) {
    return { valid: false, reason: 'payload' }
  }
  if (options.expectedFingerprintHash) {
    const a = Buffer.from(payload.machineFingerprintHash, 'utf8')
    const b = Buffer.from(String(options.expectedFingerprintHash), 'utf8')
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'machine_mismatch', payload }
    }
  }
  if (!ACTIVE_BILLING_STATUSES.has(payload.billingStatus)) {
    return { valid: false, reason: 'billing_inactive', payload }
  }
  const issuedMs = Date.parse(payload.issuedAt)
  const expiresMs = Date.parse(payload.leaseExpiresAt)
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
    return { valid: false, reason: 'dates', payload }
  }
  if (expiresMs - issuedMs > MAX_LEASE_DAYS * DAY_MS) {
    return { valid: false, reason: 'lease_too_long', payload }
  }
  if (options.nowMs != null) {
    const nowMs = Number(options.nowMs)
    if (Number.isFinite(nowMs) && nowMs >= expiresMs) {
      return { valid: false, reason: 'expired', payload }
    }
  }
  return { valid: true, payload }
}

export const DEFAULT_LICENSE_CODE_SECRET = 'simple-harvest-offline-unlock-v1'
const LICENSE_MACHINE_SHAPE = new RegExp(`^[${ALPHABET}]{12}$`)
const LICENSE_MONTHLY_MAX = 12
const LICENSE_RENEWAL_MAX = 40

export function derivePublicKeyPem(privateKeyPem) {
  const pem = normalizePem(privateKeyPem)
  if (!pem) return ''
  try {
    const priv = crypto.createPrivateKey(pem)
    if (priv.asymmetricKeyType !== 'ed25519') return ''
    return crypto.createPublicKey(priv).export({ type: 'spki', format: 'pem' }).toString()
  } catch {
    return ''
  }
}

export function verifyDownloadLease(leaseToken, publicKeyPem, options = {}) {
  const checked = verifyLease(leaseToken, publicKeyPem, { nowMs: options.nowMs ?? Date.now() })
  if (!checked.valid) return checked
  const expectedMachine = typeof options.machineCode === 'string' ? options.machineCode.trim().toUpperCase() : ''
  if (expectedMachine && checked.payload && checked.payload.machineCode) {
    const actualMachine = String(checked.payload.machineCode).trim().toUpperCase()
    if (actualMachine && actualMachine !== expectedMachine) {
      return { valid: false, reason: 'machine_mismatch', payload: checked.payload }
    }
  }
  return checked
}

function normalizeLegacyCode(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V')
}

function legacyDigestChars(text, count) {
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

function legacyCodesMatch(entered, expected) {
  const left = Buffer.from(normalizeLegacyCode(entered))
  const right = Buffer.from(normalizeLegacyCode(expected))
  if (left.length === 0 || left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

/**
 * Verifies a legacy offline (machineCode, unlockCode) pair so previously
 * unlocked installs can still download updates without re-entering Stripe trial.
 */
export function verifyDesktopLicenseProof(machineCode, licenseCode, secret = DEFAULT_LICENSE_CODE_SECRET) {
  const normalizedMachine = normalizeLegacyCode(machineCode)
  if (!LICENSE_MACHINE_SHAPE.test(normalizedMachine)) return false
  const rawLicense = String(licenseCode || '').trim()
  if (!rawLicense || rawLicense.length > 64) return false
  const key = String(secret || DEFAULT_LICENSE_CODE_SECRET).trim()
  if (!key) return false

  const tagged = rawLicense.toUpperCase().replace(/\s+/g, '').match(/^([MY])(\d{1,2})-([0-9A-Z-]{19})$/)
  if (tagged) {
    const kind = tagged[1] === 'M' ? 'monthly' : 'renewal'
    const n = Number(tagged[2])
    const max = kind === 'monthly' ? LICENSE_MONTHLY_MAX : LICENSE_RENEWAL_MAX
    if (!Number.isInteger(n) || n < 1 || n > max) return false
    const expected = legacyDigestChars(`${key}:${kind}:${n}:${normalizedMachine}`, 16)
    return legacyCodesMatch(tagged[3], expected)
  }

  const normalizedLicense = normalizeLegacyCode(rawLicense)
  if (normalizedLicense.length !== 16) return false
  const onceExpected = legacyDigestChars(`${key}:${normalizedMachine}`, 16)
  if (legacyCodesMatch(normalizedLicense, onceExpected)) return true
  const ownerExpected = legacyDigestChars(`${key}:owner:${normalizedMachine}`, 16)
  return legacyCodesMatch(normalizedLicense, ownerExpected)
}
