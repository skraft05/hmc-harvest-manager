/**
 * 30-day offline demo and a purchase code that unlocks one computer.
 *
 * Nothing here contacts a server. The only price is PURCHASE_PRICE_USD.
 * The license file is demo-license.json inside the existing userData folder
 * (hmc-harvest-manager). It does not rewrite harvest data.
 *
 * The trial start and the unlock are sealed to this computer's machine id.
 * A copied app or a copied userData folder does not carry either one.
 * Company data is a separate export. Importing it on a new computer leaves
 * that computer locked until a purchase code is made for its own id.
 *
 * A buyer reads the computer code in the sidebar. Stratton turns it into a
 * purchase code with: node scripts/make-unlock-code.mjs XXXX-XXXX-XXXX
 */
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const DEMO_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
/** Change this number to change the price everywhere the app states it. */
const PURCHASE_PRICE_USD = 4000
const LICENSE_FILE = 'demo-license.json'
const CODE_SECRET = 'simple-harvest-offline-unlock-v1'
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_CHARS = new RegExp(`^[${ALPHABET}]{12}$`)

function priceText(price = PURCHASE_PRICE_USD) {
  return Math.round(Number(price)).toLocaleString('en-US')
}

function lockMessage(price = PURCHASE_PRICE_USD) {
  return `The demo has ended. Purchase Simple Harvest for $${priceText(price)} to keep using it.`
}

function moveLockMessage(price = PURCHASE_PRICE_USD) {
  return `This computer is locked. Purchase Simple Harvest for $${priceText(price)} to keep using it.`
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

function unlockCodeForMachine(machineCode) {
  const normalized = normalizeCode(machineCode)
  if (!CODE_CHARS.test(normalized)) return ''
  return groupCode(digestChars(`${CODE_SECRET}:${normalized}`, 16))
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

function sealFor(machineId, entry) {
  const body = [
    CODE_SECRET,
    machineId,
    entry.startedAt || '',
    entry.lastSeenAt || '',
    entry.unlockCode || '',
    entry.moved ? '1' : '0',
  ].join('\n')
  return crypto.createHash('sha256').update(body).digest('hex')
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
  }
  entry.seal = sealFor(machineId, entry)
  return entry
}

function entryValid(machineId, entry) {
  if (!entry || typeof entry !== 'object') return false
  const expected = sealFor(machineId, entry)
  return sealMatch(entry.seal, expected)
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
    purchasePriceUsd: PURCHASE_PRICE_USD,
    lockMessage: moveLockMessage(),
    ...extra,
  }
}

function assessEntry(entry, machineId, nowMs) {
  const machineCode = machineCodeFromId(machineId)
  const expected = unlockCodeForMachine(machineCode)
  const storedCode = typeof entry.unlockCode === 'string' ? entry.unlockCode : ''
  const unlocked = Boolean(expected) && codesMatch(storedCode, expected)
  const moved = Boolean(entry.moved)
  const startedMs = parseTime(entry.startedAt)
  const lastSeenMs = parseTime(entry.lastSeenAt)
  const anchor = startedMs == null ? nowMs : startedMs
  const seen = lastSeenMs == null ? anchor : lastSeenMs
  const effective = Math.max(nowMs, seen, anchor)
  let locked = false
  let demo = false
  let daysLeft = 0
  if (!unlocked && (moved || startedMs == null)) {
    locked = true
  } else if (!unlocked) {
    const remaining = DEMO_DAYS * DAY_MS - (effective - anchor)
    if (remaining <= 0) locked = true
    else {
      demo = true
      daysLeft = Math.ceil(remaining / DAY_MS)
    }
  }
  const startedAt = startedMs == null ? entry.startedAt || new Date(nowMs).toISOString() : new Date(startedMs).toISOString()
  return {
    status: {
      pending: false,
      unlocked,
      locked,
      demo,
      moved,
      daysLeft: unlocked ? null : daysLeft,
      startedAt,
      lastSeenAt: new Date(effective).toISOString(),
      expiresAt: startedMs == null ? null : new Date(startedMs + DEMO_DAYS * DAY_MS).toISOString(),
      machineCode,
      purchasePriceUsd: PURCHASE_PRICE_USD,
      lockMessage: moved && !unlocked ? moveLockMessage() : lockMessage(),
    },
    persisted: signedEntry(machineId, {
      startedAt,
      lastSeenAt: new Date(effective).toISOString(),
      unlockCode: storedCode,
      moved,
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

function writeUnlocked(userDataDir, options, purchaseCode) {
  const nowMs = nowMsFrom(options)
  const file = licensePath(userDataDir)
  const loaded = loadFile(file)
  const machineId = resolveMachineId(options)
  const current = loaded.byMachine[machineId]
  const startedAt = current && parseTime(current.startedAt) != null
    ? new Date(parseTime(current.startedAt)).toISOString()
    : new Date(nowMs).toISOString()
  const lastSeenAt = new Date(Math.max(nowMs, parseTime(current && current.lastSeenAt) || 0, parseTime(startedAt) || 0)).toISOString()
  loaded.byMachine[machineId] = signedEntry(machineId, {
    startedAt,
    lastSeenAt,
    unlockCode: purchaseCode,
    moved: false,
  })
  writeLicense(file, loaded.extras, loaded.byMachine)
}

function unlock(userDataDir, purchaseCode, options = {}) {
  const status = readStatus(userDataDir, options)
  const expected = unlockCodeForMachine(status.machineCode)
  if (!expected || !codesMatch(purchaseCode, expected)) {
    return {
      ok: false,
      message: 'That code does not match this computer.',
      status,
    }
  }
  writeUnlocked(userDataDir, options, expected)
  return { ok: true, status: readStatus(userDataDir, options) }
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
  if (current && entryValid(machineId, current)) {
    const code = typeof current.unlockCode === 'string' ? current.unlockCode : ''
    const expected = unlockCodeForMachine(machineCodeFromId(machineId))
    if (expected && codesMatch(code, expected)) return readStatus(userDataDir, options)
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

function register({ ipcMain, userDataDir }) {
  ipcMain.handle('hmc:demo-license-status', () => readStatus(userDataDir()))
  ipcMain.handle('hmc:demo-license-unlock', (_event, code) => unlock(userDataDir(), code))
}

module.exports = {
  DEMO_DAYS,
  DAY_MS,
  PURCHASE_PRICE_USD,
  LICENSE_FILE,
  lockMessage,
  moveLockMessage,
  normalizeCode,
  machineCodeFromId,
  unlockCodeForMachine,
  codesMatch,
  parseDarwinPlatformUuid,
  parseWindowsMachineGuid,
  parseLinuxMachineId,
  readStatus,
  unlock,
  markDataMove,
  register,
}
