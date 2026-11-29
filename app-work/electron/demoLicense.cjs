/**
 * 30-day offline demo, and purchase codes that unlock one computer.
 *
 * Nothing here contacts a server. Prices live in the constants below.
 * The license file is demo-license.json inside the existing userData folder
 * (hmc-harvest-manager). It does not rewrite harvest data.
 *
 * The trial, the unlock, and any payment plan are sealed to this computer's
 * machine id. A copied app or a copied userData folder does not carry them.
 * Company data is a separate export. Importing it on a new computer leaves
 * that computer locked until a code is made for its own id.
 *
 * A buyer reads the computer code in the sidebar. From app-work:
 *   node scripts/make-unlock-code.mjs XXXX-XXXX-XXXX
 *   node scripts/make-unlock-code.mjs --owner XXXX-XXXX-XXXX
 *   node scripts/make-monthly-code.mjs XXXX-XXXX-XXXX <months paid>
 *   node scripts/make-renewal-code.mjs XXXX-XXXX-XXXX <year>
 *
 * The $4,000 code is the one-time purchase. It unlocks this computer, then
 * a yearly update payment comes due each anniversary. --owner is the same
 * kind of code with no payment plan, for Stratton's own copy. A license
 * that was already unlocked before payment plans existed stays that way.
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
/**
 * Public payment-link URLs. These are the live links.
 * Never put a secret key here.
 */
const ONE_TIME_PAYMENT_URL = 'https://buy.stripe.com/4gM14n7vd0Wxfhz4xQc3m03'
const MONTHLY_PAYMENT_URL = 'https://buy.stripe.com/00wbJ19DleNn4CVc0ic3m04'
const RENEWAL_PAYMENT_URL = 'https://buy.stripe.com/cNi14n3eX34Ffhze8qc3m05'
const LICENSE_FILE = 'demo-license.json'
const CODE_SECRET = 'simple-harvest-offline-unlock-v1'
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_CHARS = new RegExp(`^[${ALPHABET}]{12}$`)
const MAX_RENEWAL_YEARS = 40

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

function machineCodeOk(machineCode) {
  return CODE_CHARS.test(normalizeCode(machineCode))
}

function unlockCodeForMachine(machineCode) {
  const normalized = normalizeCode(machineCode)
  if (!CODE_CHARS.test(normalized)) return ''
  return groupCode(digestChars(`${CODE_SECRET}:${normalized}`, 16))
}

function ownerCodeForMachine(machineCode) {
  const normalized = normalizeCode(machineCode)
  if (!CODE_CHARS.test(normalized)) return ''
  return groupCode(digestChars(`${CODE_SECRET}:owner:${normalized}`, 16))
}

function monthlyCodeForMachine(machineCode, monthsPaid) {
  const n = Number(monthsPaid)
  const normalized = normalizeCode(machineCode)
  if (!CODE_CHARS.test(normalized) || !Number.isInteger(n) || n < 1 || n > MONTHLY_MONTHS) return ''
  const body = groupCode(digestChars(`${CODE_SECRET}:monthly:${n}:${normalized}`, 16))
  return `M${n}-${body}`
}

function renewalCodeForMachine(machineCode, year) {
  const n = Number(year)
  const normalized = normalizeCode(machineCode)
  if (!CODE_CHARS.test(normalized) || !Number.isInteger(n) || n < 1 || n > MAX_RENEWAL_YEARS) return ''
  const body = groupCode(digestChars(`${CODE_SECRET}:renewal:${n}:${normalized}`, 16))
  return `Y${n}-${body}`
}

function parseTaggedCode(input) {
  const raw = String(input || '').toUpperCase().replace(/\s+/g, '')
  const match = raw.match(/^([MY])(\d{1,2})-([0-9A-Z-]{19})$/)
  if (!match) return null
  const body = groupCode(normalizeCode(match[3]))
  if (normalizeCode(body).length !== 16) return null
  return { kind: match[1] === 'M' ? 'monthly' : 'renewal', n: Number(match[2]), body }
}

function addMonths(ms, count) {
  const d = new Date(ms)
  const day = d.getUTCDate()
  const shifted = new Date(Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth() + count,
    1,
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  ))
  const lastDay = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0)).getUTCDate()
  shifted.setUTCDate(Math.min(day, lastDay))
  return shifted.getTime()
}

function addYears(ms, count) {
  return addMonths(ms, count * MONTHLY_MONTHS)
}

function codesMatch(entered, expected) {
  const left = Buffer.from(normalizeCode(entered))
  const right = Buffer.from(normalizeCode(expected))
  if (left.length === 0 || left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

function parseTime(value) {
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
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

function sealBody(machineId, entry, withPlan) {
  const lines = [
    CODE_SECRET,
    machineId,
    entry.startedAt || '',
    entry.lastSeenAt || '',
    entry.unlockCode || '',
    entry.moved ? '1' : '0',
  ]
  if (withPlan) {
    lines.push(
      entry.plan || '',
      entry.planStartedAt || '',
      String(Number(entry.paidMonths) || 0),
      String(Number(entry.renewalYears) || 0),
    )
  }
  return lines.join('\n')
}

function sealFor(machineId, entry) {
  return crypto.createHash('sha256').update(sealBody(machineId, entry, true)).digest('hex')
}

function legacySealFor(machineId, entry) {
  return crypto.createHash('sha256').update(sealBody(machineId, entry, false)).digest('hex')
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
    unlockCode: fields.unlockCode || '',
    moved: Boolean(fields.moved),
    plan: fields.plan || '',
    planStartedAt: fields.planStartedAt || '',
    paidMonths: Number(fields.paidMonths) || 0,
    renewalYears: Number(fields.renewalYears) || 0,
  }
  entry.seal = sealFor(machineId, entry)
  return entry
}

function entryValid(machineId, entry) {
  if (!entry || typeof entry !== 'object') return false
  if (sealMatch(entry.seal, sealFor(machineId, entry))) return true
  if (entry.plan || entry.planStartedAt || entry.paidMonths || entry.renewalYears) return false
  return sealMatch(entry.seal, legacySealFor(machineId, entry))
}

function blankStatus(machineId, extra = {}) {
  return {
    pending: false,
    unlocked: false,
    locked: true,
    demo: false,
    daysLeft: 0,
    moved: false,
    startedAt: null,
    lastSeenAt: null,
    expiresAt: null,
    machineCode: machineCodeFromId(machineId),
    ...priceFields(),
    lockMessage: moveLockMessage(),
    ...extra,
  }
}

function resolvedPlan(entry, machineCode) {
  const code = typeof entry.unlockCode === 'string' ? entry.unlockCode : ''
  if (entry.plan === 'owner' || (code && codesMatch(code, ownerCodeForMachine(machineCode)))) return 'owner'
  if (!entry.plan && code && codesMatch(code, unlockCodeForMachine(machineCode))) return 'owner'
  if (entry.plan === 'onetime' || entry.plan === 'monthly') return entry.plan
  return ''
}

function coverageEnd(plan, planStartedAt, paidMonths, renewalYears) {
  const start = parseTime(planStartedAt)
  if (plan === 'owner' || start == null) return null
  const years = Number(renewalYears) || 0
  if (plan === 'onetime') return addYears(start, 1 + years)
  if (plan === 'monthly') {
    const months = Number(paidMonths) || 0
    if (months >= MONTHLY_MONTHS) return addYears(addMonths(start, MONTHLY_MONTHS), years)
    return addMonths(start, months)
  }
  return null
}

function assessEntry(entry, machineId, nowMs) {
  const machineCode = machineCodeFromId(machineId)
  const storedCode = typeof entry.unlockCode === 'string' ? entry.unlockCode : ''
  const moved = Boolean(entry.moved)
  const startedMs = parseTime(entry.startedAt)
  const lastSeenMs = parseTime(entry.lastSeenAt)
  const anchor = startedMs == null ? nowMs : startedMs
  const seen = lastSeenMs == null ? anchor : lastSeenMs
  const effective = Math.max(nowMs, seen, anchor)
  const plan = resolvedPlan(entry, machineCode)
  const planStartedAt = entry.planStartedAt || ''
  const paidMonths = Number(entry.paidMonths) || 0
  const renewalYears = Number(entry.renewalYears) || 0
  let unlocked = false
  let locked = false
  let demo = false
  let daysLeft = 0
  let lapse = ''
  if (plan === 'owner') {
    unlocked = true
  } else if (plan === 'onetime' || plan === 'monthly') {
    const end = coverageEnd(plan, planStartedAt, paidMonths, renewalYears)
    if (end != null && effective < end) unlocked = true
    else {
      locked = true
      lapse = plan === 'monthly' && paidMonths < MONTHLY_MONTHS ? 'monthly' : 'renewal'
    }
  } else if (moved || startedMs == null) {
    locked = true
  } else {
    const remaining = DEMO_DAYS * DAY_MS - (effective - anchor)
    if (remaining <= 0) locked = true
    else {
      demo = true
      daysLeft = Math.ceil(remaining / DAY_MS)
    }
  }
  const startedAt = startedMs == null ? entry.startedAt || new Date(nowMs).toISOString() : new Date(startedMs).toISOString()
  const paidInFull = plan === 'owner' || plan === 'onetime' || (plan === 'monthly' && paidMonths >= MONTHLY_MONTHS)
  let message = lockMessage()
  if (moved && !unlocked) message = moveLockMessage()
  else if (lapse === 'monthly') message = monthlyLapseMessage()
  else if (lapse === 'renewal') message = renewalLapseMessage()
  return {
    status: {
      pending: false,
      unlocked,
      locked,
      demo,
      moved,
      plan: plan || (demo ? 'demo' : ''),
      paidInFull,
      paidMonths,
      renewalYears,
      daysLeft: unlocked || plan ? null : daysLeft,
      startedAt,
      lastSeenAt: new Date(effective).toISOString(),
      planStartedAt: planStartedAt || null,
      expiresAt: startedMs == null ? null : new Date(startedMs + DEMO_DAYS * DAY_MS).toISOString(),
      machineCode,
      ...priceFields(),
      lockMessage: message,
    },
    persisted: signedEntry(machineId, {
      startedAt,
      lastSeenAt: new Date(effective).toISOString(),
      unlockCode: storedCode,
      moved,
      plan,
      planStartedAt,
      paidMonths,
      renewalYears,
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
        unlockCode: '',
        moved: true,
      })
      byMachine[machineId] = moved
      writeLicense(file, extras, byMachine)
      return assessEntry(moved, machineId, nowMs).status
    }
    const fresh = signedEntry(machineId, {
      startedAt: new Date(nowMs).toISOString(),
      lastSeenAt: new Date(nowMs).toISOString(),
      unlockCode: '',
      moved: false,
    })
    byMachine[machineId] = fresh
    writeLicense(file, extras, byMachine)
    return assessEntry(fresh, machineId, nowMs).status
  }
  if (!entryValid(machineId, entry)) return blankStatus(machineId)
  const { status, persisted } = assessEntry(entry, machineId, nowMs)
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

function writePlan(userDataDir, options, fields) {
  const nowMs = nowMsFrom(options)
  const { file, loaded, machineId, current } = currentEntry(userDataDir, options)
  const startedAt = current && parseTime(current.startedAt) != null
    ? new Date(parseTime(current.startedAt)).toISOString()
    : new Date(nowMs).toISOString()
  const lastSeenAt = new Date(Math.max(nowMs, parseTime(current && current.lastSeenAt) || 0, parseTime(startedAt) || 0)).toISOString()
  loaded.byMachine[machineId] = signedEntry(machineId, {
    startedAt,
    lastSeenAt,
    unlockCode: fields.unlockCode || '',
    moved: false,
    plan: fields.plan || '',
    planStartedAt: fields.planStartedAt || '',
    paidMonths: fields.paidMonths || 0,
    renewalYears: fields.renewalYears || 0,
  })
  writeLicense(file, loaded.extras, loaded.byMachine)
}

function refuse(status, message) {
  return { ok: false, message, status }
}

function unlock(userDataDir, purchaseCode, options = {}) {
  const status = readStatus(userDataDir, options)
  const { current } = currentEntry(userDataDir, options)
  const machineCode = status.machineCode
  const plan = current ? resolvedPlan(current, machineCode) : ''
  const nowMs = nowMsFrom(options)
  const ownerCode = ownerCodeForMachine(machineCode)
  const onceCode = unlockCodeForMachine(machineCode)
  if (ownerCode && codesMatch(purchaseCode, ownerCode)) {
    writePlan(userDataDir, options, { plan: 'owner', unlockCode: ownerCode })
    return { ok: true, status: readStatus(userDataDir, options) }
  }
  if (onceCode && codesMatch(purchaseCode, onceCode)) {
    if (plan === 'owner') return { ok: true, status }
    const planStartedAt = plan === 'onetime' && current && current.planStartedAt
      ? current.planStartedAt
      : new Date(nowMs).toISOString()
    writePlan(userDataDir, options, {
      plan: 'onetime',
      unlockCode: onceCode,
      planStartedAt,
      renewalYears: plan === 'onetime' ? current.renewalYears : 0,
    })
    return { ok: true, status: readStatus(userDataDir, options) }
  }
  const tagged = parseTaggedCode(purchaseCode)
  if (tagged && tagged.kind === 'monthly' && machineCodeOk(machineCode)) {
    const expected = monthlyCodeForMachine(machineCode, tagged.n)
    if (!expected || !codesMatch(tagged.body, expected.slice(expected.indexOf('-') + 1))) {
      return refuse(status, 'That code does not match this computer.')
    }
    if (plan === 'owner') return refuse(status, 'This computer is not on a payment plan.')
    if (plan === 'onetime') return refuse(status, 'This computer is already paid up front.')
    const paidMonths = plan === 'monthly' ? Number(current.paidMonths) || 0 : 0
    if (tagged.n < paidMonths) return refuse(status, 'That code is for an earlier month.')
    const planStartedAt = plan === 'monthly' && current.planStartedAt
      ? current.planStartedAt
      : new Date(nowMs).toISOString()
    writePlan(userDataDir, options, {
      plan: 'monthly',
      unlockCode: expected,
      planStartedAt,
      paidMonths: tagged.n,
      renewalYears: plan === 'monthly' ? current.renewalYears : 0,
    })
    return { ok: true, status: readStatus(userDataDir, options) }
  }
  if (tagged && tagged.kind === 'renewal' && machineCodeOk(machineCode)) {
    const expected = renewalCodeForMachine(machineCode, tagged.n)
    if (!expected || !codesMatch(tagged.body, expected.slice(expected.indexOf('-') + 1))) {
      return refuse(status, 'That code does not match this computer.')
    }
    if (plan === 'owner') return refuse(status, 'This computer is not on a payment plan.')
    const paidMonths = current ? Number(current.paidMonths) || 0 : 0
    if (plan !== 'onetime' && !(plan === 'monthly' && paidMonths >= MONTHLY_MONTHS)) {
      return refuse(status, 'The monthly plan is not paid in full yet.')
    }
    const renewalYears = current ? Number(current.renewalYears) || 0 : 0
    if (tagged.n <= renewalYears) return { ok: true, status }
    writePlan(userDataDir, options, {
      plan,
      unlockCode: current.unlockCode,
      planStartedAt: current.planStartedAt,
      paidMonths,
      renewalYears: tagged.n,
    })
    return { ok: true, status: readStatus(userDataDir, options) }
  }
  return refuse(status, 'That code does not match this computer.')
}

/**
 * Company data was imported onto this computer. The trial and any unlock
 * from another computer are not accepted. This computer stays locked until
 * a purchase code is issued for its own id. An unlock that already belongs
 * to this computer is left in place.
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
  if (current && entryValid(machineId, current) && assessEntry(current, machineId, nowMs).status.unlocked) {
    return readStatus(userDataDir, options)
  }
  const startedAt = current && entryValid(machineId, current) && parseTime(current.startedAt) != null
    ? new Date(parseTime(current.startedAt)).toISOString()
    : new Date(nowMs).toISOString()
  byMachine[machineId] = signedEntry(machineId, {
    startedAt,
    lastSeenAt: new Date(nowMs).toISOString(),
    unlockCode: '',
    moved: true,
  })
  writeLicense(file, extras, byMachine)
  return readStatus(userDataDir, options)
}

function register({ ipcMain, userDataDir, openExternal }) {
  ipcMain.handle('hmc:demo-license-status', () => readStatus(userDataDir()))
  ipcMain.handle('hmc:demo-license-unlock', (_event, code) => unlock(userDataDir(), code))
  ipcMain.handle('hmc:open-payment-link', async (_event, url) => {
    const clean = paymentLinkUrl(url)
    if (!clean || !isConfiguredPaymentLink(clean) || typeof openExternal !== 'function') {
      return { ok: false, message: 'That payment link is not set.' }
    }
    await openExternal(clean)
    return { ok: true }
  })
}

module.exports = {
  DEMO_DAYS,
  DAY_MS,
  PURCHASE_PRICE_USD,
  MONTHLY_PRICE_USD,
  MONTHLY_MONTHS,
  RENEWAL_PRICE_USD,
  ONE_TIME_PAYMENT_URL,
  MONTHLY_PAYMENT_URL,
  RENEWAL_PAYMENT_URL,
  LICENSE_FILE,
  lockMessage,
  moveLockMessage,
  monthlyLapseMessage,
  renewalLapseMessage,
  demoOffer,
  buyOffer,
  paymentLinkUrl,
  payLinks,
  isConfiguredPaymentLink,
  normalizeCode,
  machineCodeFromId,
  unlockCodeForMachine,
  ownerCodeForMachine,
  monthlyCodeForMachine,
  renewalCodeForMachine,
  legacySealFor,
  codesMatch,
  parseDarwinPlatformUuid,
  parseWindowsMachineGuid,
  parseLinuxMachineId,
  readStatus,
  unlock,
  markDataMove,
  register,
}
