const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const license = require('./demoLicense.cjs')

const DAY = license.DAY_MS
const START = new Date('2026-01-01T00:00:00.000Z')
const MACHINE = 'win:TEST-MACHINE'
const MAC_MACHINE = 'mac:A1B2C3D4-E5F6-7890-ABCD-EF1234567890'

const KEYPAIR = crypto.generateKeyPairSync('ed25519')
const PRIVATE_PEM = KEYPAIR.privateKey.export({ type: 'pkcs8', format: 'pem' })
const PUBLIC_PEM = KEYPAIR.publicKey.export({ type: 'spki', format: 'pem' })
const OTHER_KEYPAIR = crypto.generateKeyPairSync('ed25519')
const OTHER_PRIVATE_PEM = OTHER_KEYPAIR.privateKey.export({ type: 'pkcs8', format: 'pem' })

function at(days, extraMs = 0) {
  return new Date(START.getTime() + days * DAY + extraMs)
}

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-demo-'))
}

function readLicense(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, license.LICENSE_FILE), 'utf8'))
}

function savedEntry(dir, machineId = MACHINE) {
  return readLicense(dir).byMachine[machineId]
}

function opts(now, machineId = MACHINE, extra = {}) {
  return {
    now,
    machineId,
    publicKey: PUBLIC_PEM,
    readPlatformId: () => { throw new Error('platform id should not be read') },
    ...extra,
  }
}

function signTestLease(machineId, {
  issuedAt = START,
  leaseDays = 21,
  billingStatus = 'active',
  companyId = 'co_test',
  companyName = 'Kraft Harvest',
  seatId = 'seat_1',
  maxSeats = 4,
  privateKeyPem = PRIVATE_PEM,
} = {}) {
  const issuedMs = issuedAt instanceof Date ? issuedAt.getTime() : Date.parse(issuedAt)
  const payload = {
    v: 1,
    companyId,
    companyName,
    seatId,
    machineFingerprintHash: license.machineFingerprintHash(machineId),
    machineCode: license.machineCodeFromId(machineId),
    issuedAt: new Date(issuedMs).toISOString(),
    leaseExpiresAt: new Date(issuedMs + leaseDays * DAY).toISOString(),
    billingStatus,
    maxSeats,
  }
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = crypto.sign(null, Buffer.from(`shl1.${b64}`, 'utf8'), crypto.createPrivateKey(privateKeyPem)).toString('base64url')
  return `shl1.${b64}.${sig}`
}

test('the purchase price lives in one constant and no CODE_SECRET or private key ships in demoLicense.cjs', () => {
  assert.equal(license.PURCHASE_PRICE_USD, 4000)
  assert.equal(license.DEMO_DAYS, 30)
  assert.equal(license.EXTRA_STATION_PRICE_USD, 1000)
  assert.equal(license.MAX_COMPANY_SEATS, 4)
  assert.equal(license.MIN_LEASE_DAYS, 14)
  assert.equal(license.MAX_LEASE_DAYS, 30)
  assert.equal(license.LEASE_REFRESH_INTERVAL_MS, 24 * 60 * 60 * 1000)
  assert.equal(
    license.lockMessage(),
    'The demo has ended. Purchase Simple Harvest for $4,000 to keep using it.',
  )
  assert.equal(
    license.moveLockMessage(),
    'This computer is locked. Purchase Simple Harvest for $4,000 to keep using it.',
  )
  assert.equal(license.MONTHLY_PRICE_USD, 500)
  assert.equal(license.MONTHLY_MONTHS, 12)
  assert.equal(license.RENEWAL_PRICE_USD, 1000)
  assert.equal(license.demoOffer(), '$4,000 once, or $500 a month for 12 months.')
  assert.equal(license.buyOffer(), '$4,000 once, or $500 a month for 12 months. Then $1,000 a year for updates.')
  const src = fs.readFileSync(path.join(__dirname, 'demoLicense.cjs'), 'utf8')
  assert.deepEqual(src.match(/4000/g), ['4000'])
  assert.deepEqual(src.match(/MONTHLY_PRICE_USD = 500/g), ['MONTHLY_PRICE_USD = 500'])
  assert.deepEqual(src.match(/MONTHLY_MONTHS = 12/g), ['MONTHLY_MONTHS = 12'])
  assert.deepEqual(src.match(/RENEWAL_PRICE_USD = 1000/g), ['RENEWAL_PRICE_USD = 1000'])
  assert.doesNotMatch(src, /simple-harvest-offline-unlock-v1|CODE_SECRET|BEGIN PRIVATE KEY|sk_live|sk_test/i)
  const paymentUrls = [
    'https://buy.stripe.com/4gM14n7vd0Wxfhz4xQc3m03',
    'https://buy.stripe.com/00wbJ19DleNn4CVc0ic3m04',
    'https://buy.stripe.com/cNi14n3eX34Ffhze8qc3m05',
  ]
  assert.deepEqual(
    [license.ONE_TIME_PAYMENT_URL, license.MONTHLY_PAYMENT_URL, license.RENEWAL_PAYMENT_URL],
    paymentUrls,
  )
  for (const url of paymentUrls) assert.equal(license.isConfiguredPaymentLink(url), true)
  const links = license.payLinks()
  assert.deepEqual(links.map((item) => item.url), paymentUrls)
})

test('a payment link opens only when it is a real https URL for that price', () => {
  assert.equal(license.paymentLinkUrl(''), '')
  assert.equal(license.paymentLinkUrl('   '), '')
  assert.equal(license.paymentLinkUrl('http://buy.example/pay'), '')
  assert.equal(license.paymentLinkUrl('javascript:alert(1)'), '')
  assert.equal(license.paymentLinkUrl('https://user:pw@buy.example/pay'), '')
  assert.equal(license.paymentLinkUrl('https://localhost/pay'), '')
  assert.equal(license.paymentLinkUrl('https://127.0.0.1/pay'), '')
  assert.equal(license.paymentLinkUrl('not a url'), '')
  const once = 'https://buy.example/once'
  const links = license.payLinks({ once: `  ${once}  `, monthly: 'http://buy.example/month', renewal: '' })
  assert.equal(links[0].url, once)
  assert.equal(links[1].url, '')
  assert.equal(links[2].url, '')
  assert.equal(license.isConfiguredPaymentLink(once, links), true)
  assert.equal(license.isConfiguredPaymentLink('https://buy.example/other', links), false)
})

test('first launch starts a 30-day demo and keeps the first-launch date', () => {
  const dir = freshDir()
  const first = license.readStatus(dir, opts(START))
  assert.equal(first.demo, true)
  assert.equal(first.locked, false)
  assert.equal(first.unlocked, false)
  assert.equal(first.daysLeft, 30)
  assert.equal(first.startedAt, START.toISOString())
  assert.equal(first.purchasePriceUsd, 4000)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())

  const nextDay = license.readStatus(dir, opts(at(1)))
  assert.equal(nextDay.daysLeft, 29)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())
})

test('the demo locks when 30 days have passed and resists clock rollback', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(START))
  const day10 = license.readStatus(dir, opts(at(10)))
  assert.equal(day10.daysLeft, 20)
  const backed = license.readStatus(dir, opts(at(2)))
  assert.equal(backed.daysLeft, 20)
  assert.equal(backed.locked, false)
  assert.equal(savedEntry(dir).lastSeenAt, at(10).toISOString())

  const ended = license.readStatus(dir, opts(at(30)))
  assert.equal(ended.locked, true)
  assert.equal(ended.demo, false)
  assert.equal(ended.daysLeft, 0)
  assert.equal(ended.lockMessage, license.lockMessage())

  const afterExpiry = license.readStatus(dir, opts(at(5)))
  assert.equal(afterExpiry.locked, true)
  assert.equal(afterExpiry.daysLeft, 0)
})

test('an unreadable license file is kept aside and other files stay put', () => {
  const dir = freshDir()
  const bad = '{"startedAt":'
  fs.writeFileSync(path.join(dir, license.LICENSE_FILE), bad)
  fs.writeFileSync(path.join(dir, 'growers.json'), '{"name":"Smith"}\n')
  const before = fs.readFileSync(path.join(dir, 'growers.json'))
  const status = license.readStatus(dir, opts(START))
  assert.equal(status.daysLeft, 30)
  assert.equal(fs.readFileSync(path.join(dir, 'growers.json')).equals(before), true)
  const aside = fs.readdirSync(dir).filter((name) => name.startsWith(`${license.LICENSE_FILE}.unreadable-`))
  assert.equal(aside.length, 1)
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), bad)
})

test('Ed25519 signed lease verification works identically for Mac and Windows and rejects tampering or wrong machine', () => {
  for (const machineId of [MACHINE, MAC_MACHINE]) {
    const valid = signTestLease(machineId)
    const checked = license.verifySignedLease(valid, machineId, { publicKey: PUBLIC_PEM })
    assert.equal(checked.valid, true)
    assert.equal(checked.payload.companyName, 'Kraft Harvest')

    // Wrong machine
    const wrongMachine = license.verifySignedLease(valid, 'mac:SOME-OTHER-PC', { publicKey: PUBLIC_PEM })
    assert.equal(wrongMachine.valid, false)
    assert.equal(wrongMachine.reason, 'machine_mismatch')

    // Tampered payload
    const parts = valid.split('.')
    const tamperedPayload = Buffer.from(JSON.stringify({
      ...checked.payload,
      maxSeats: 99,
    }), 'utf8').toString('base64url')
    const tampered = `${parts[0]}.${tamperedPayload}.${parts[2]}`
    assert.equal(license.verifySignedLease(tampered, machineId, { publicKey: PUBLIC_PEM }).valid, false)

    // Wrong signing key
    const wrongKey = signTestLease(machineId, { privateKeyPem: OTHER_PRIVATE_PEM })
    assert.equal(license.verifySignedLease(wrongKey, machineId, { publicKey: PUBLIC_PEM }).reason, 'signature')

    // Lease longer than 30 days
    const tooLong = signTestLease(machineId, { leaseDays: 45 })
    assert.equal(license.verifySignedLease(tooLong, machineId, { publicKey: PUBLIC_PEM }).reason, 'lease_too_long')

    // Canceled billing status
    const canceled = signTestLease(machineId, { billingStatus: 'canceled' })
    assert.equal(license.verifySignedLease(canceled, machineId, { publicKey: PUBLIC_PEM }).reason, 'billing_inactive')
  }
})

test('offline CODE_SECRET unlock codes are rejected for new activations', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(START))
  const res = license.unlock(dir, 'ABCD-EFGH-JKMN-PQRS', opts(at(31)))
  assert.equal(res.ok, false)
  assert.equal(res.status.locked, true)
  assert.match(res.message, /no longer supported/i)
})

test('signed lease honors 14-to-30 day offline grace, locks on expiry, and resists clock rollback', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(START))
  const lease = signTestLease(MACHINE, { issuedAt: START, leaseDays: 21 })
  const opened = license.unlock(dir, lease, opts(START))
  assert.equal(opened.ok, true)
  assert.equal(opened.status.unlocked, true)
  assert.equal(opened.status.locked, false)
  assert.equal(opened.status.plan, 'company')
  assert.equal(opened.status.leaseDaysLeft, 21)

  // Still unlocked on day 20 offline
  const day20 = license.readStatus(dir, opts(at(20)))
  assert.equal(day20.unlocked, true)
  assert.equal(day20.leaseDaysLeft, 1)

  // Locks when grace expires on day 21
  const expired = license.readStatus(dir, opts(at(21)))
  assert.equal(expired.unlocked, false)
  assert.equal(expired.locked, true)
  assert.equal(expired.lockMessage, license.leaseExpiredMessage())

  // Rolling clock backward does not re-open expired lease
  const rolledBack = license.readStatus(dir, opts(at(5)))
  assert.equal(rolledBack.unlocked, false)
  assert.equal(rolledBack.locked, true)
})

test('copying demo-license.json to another computer does not unlock it', () => {
  const dir = freshDir()
  const lease = signTestLease(MACHINE, { issuedAt: START, leaseDays: 21 })
  assert.equal(license.unlock(dir, lease, opts(START)).ok, true)

  const copyDir = freshDir()
  fs.copyFileSync(path.join(dir, license.LICENSE_FILE), path.join(copyDir, license.LICENSE_FILE))
  const copied = license.readStatus(copyDir, opts(at(1), MAC_MACHINE))
  assert.equal(copied.unlocked, false)
  assert.equal(copied.locked, true)
  assert.equal(copied.demo, false)
  assert.equal(copied.lockMessage, license.moveLockMessage())

  // Even attempting to install Machine A's lease on Machine B fails
  const stolen = license.unlock(copyDir, lease, opts(at(1), MAC_MACHINE))
  assert.equal(stolen.ok, false)
  assert.match(stolen.message, /another computer/i)
})

test('online activate, 24h refreshLease, offline grace preservation, revocation, and deactivate flow', async () => {
  const dir = freshDir()
  const calls = []
  let nextLease = signTestLease(MACHINE, { issuedAt: START, leaseDays: 21 })
  let refreshMode = 'ok'

  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, headers: init.headers, body })
    if (url.endsWith('/api/license/activate')) {
      return {
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          lease: nextLease,
          seatToken: 'shs_test_token_1234567890abcdef',
          seatId: 'seat_1',
          companyId: 'co_test',
          companyName: 'Kraft Harvest',
        }),
      }
    }
    if (url.endsWith('/api/license/refresh')) {
      if (refreshMode === 'offline') throw new Error('ENETUNREACH')
      if (refreshMode === 'revoked') {
        return {
          status: 403,
          text: async () => JSON.stringify({ error: 'Seat revoked.', revoked: true }),
        }
      }
      return {
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          lease: nextLease,
          seatId: 'seat_1',
          companyId: 'co_test',
          companyName: 'Kraft Harvest',
        }),
      }
    }
    if (url.endsWith('/api/license/deactivate')) {
      if (refreshMode === 'offline') throw new Error('ENETUNREACH')
      return {
        status: 200,
        text: async () => JSON.stringify({ ok: true, deactivated: true, seatId: 'seat_1' }),
      }
    }
    throw new Error(`unexpected url ${url}`)
  }

  // Activate
  const activated = await license.activate(dir, 'SH-TEST-KEY1-KEY2-KEY3', opts(START, MACHINE, { fetchImpl }))
  assert.equal(activated.ok, true)
  assert.equal(activated.status.unlocked, true)
  assert.equal(activated.status.canDeactivate, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.machineFingerprintHash, license.machineFingerprintHash(MACHINE))

  // Refresh within 24h is skipped
  const skipped = await license.refreshLease(dir, opts(at(0, 12 * 60 * 60 * 1000), MACHINE, { fetchImpl }))
  assert.equal(skipped.ok, true)
  assert.equal(skipped.skipped, true)
  assert.equal(calls.length, 1)

  // Refresh after 24h when offline keeps existing lease working
  refreshMode = 'offline'
  const offlineRefresh = await license.refreshLease(dir, opts(at(2), MACHINE, { fetchImpl }))
  assert.equal(offlineRefresh.ok, false)
  assert.equal(offlineRefresh.offline, true)
  assert.equal(offlineRefresh.status.unlocked, true)

  // Deactivate while offline refuses so seat is not falsely thought freed
  const offlineDeact = await license.deactivate(dir, opts(at(2), MACHINE, { fetchImpl }))
  assert.equal(offlineDeact.ok, false)
  assert.equal(offlineDeact.offline, true)
  assert.equal(license.readStatus(dir, opts(at(2))).unlocked, true)

  // Refresh after 24h when back online extends lease
  refreshMode = 'ok'
  nextLease = signTestLease(MACHINE, { issuedAt: at(3), leaseDays: 21 })
  const refreshed = await license.refreshLease(dir, opts(at(3), MACHINE, { fetchImpl }))
  assert.equal(refreshed.ok, true)
  assert.equal(refreshed.refreshed, true)
  assert.equal(refreshed.status.leaseExpiresAt, at(24).toISOString())

  // Deactivate online clears local lease and locks computer
  const deactivated = await license.deactivate(dir, opts(at(4), MACHINE, { fetchImpl }))
  assert.equal(deactivated.ok, true)
  assert.equal(deactivated.deactivated, true)
  assert.equal(deactivated.status.unlocked, false)
  assert.equal(deactivated.status.locked, true)
  assert.equal(deactivated.status.canDeactivate, false)

  // Re-activate, then test server-side revocation on refresh locks immediately
  nextLease = signTestLease(MACHINE, { issuedAt: at(5), leaseDays: 21 })
  const reactivated = await license.activate(dir, 'SH-TEST-KEY1-KEY2-KEY3', opts(at(5), MACHINE, { fetchImpl }))
  assert.equal(reactivated.ok, true)
  refreshMode = 'revoked'
  const revoked = await license.refreshLease(dir, opts(at(7), MACHINE, { fetchImpl }))
  assert.equal(revoked.ok, false)
  assert.equal(revoked.revoked, true)
  assert.equal(revoked.status.unlocked, false)
  assert.equal(revoked.status.locked, true)
})

test('Mac and Windows machine ids are read from the platform text', () => {
  const uuid = 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890'
  assert.equal(
    license.parseDarwinPlatformUuid(`"IOPlatformUUID" = "${uuid}"\n`),
    uuid,
  )
  const guid = '12345678-abcd-ef01-2345-6789abcdef01'
  assert.equal(
    license.parseWindowsMachineGuid(`MachineGuid    REG_SZ    ${guid}\r\n`),
    guid,
  )
  assert.equal(license.parseLinuxMachineId('ABCDEF0123456789abcdef0123456789\n'), 'abcdef0123456789abcdef0123456789')
})

test('editing the saved trial date does not extend it', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(at(10)))
  const file = readLicense(dir)
  file.byMachine[MACHINE].startedAt = at(30).toISOString()
  fs.writeFileSync(path.join(dir, license.LICENSE_FILE), JSON.stringify(file))
  const status = license.readStatus(dir, opts(at(12)))
  assert.equal(status.demo, false)
  assert.equal(status.locked, true)
  assert.equal(status.daysLeft, 0)
})

test('the page status line, lock screen, and deactivate action are wired in the built window', () => {
  const root = path.join(__dirname, '..')
  const html = fs.readFileSync(path.join(root, 'dist', 'index.html'), 'utf8')
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = fs.readFileSync(path.join(root, 'dist', 'assets', entry), 'utf8')
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
  assert.ok(bundle.includes('zn=`' + version + '`'))
  assert.ok(
    bundle.includes('className:`page-status-line`,children:[x,` · `,r?`${r.toLocaleString()} loads on file`:`2026 season`,c.cityStateZip?` · ${c.cityStateZip}`:null,` · v`,zn,__hmcDemoFoot(__hmcDemo)]'),
    'status sits on one line at the bottom of the page',
  )
  assert.ok(bundle.includes('1 day left'))
  assert.ok(bundle.includes('days left'))
  assert.ok(bundle.includes('This computer: '))
  assert.ok(bundle.includes('s.lockMessage'))
  assert.ok(bundle.includes('demoLicenseStatus'))
  assert.ok(bundle.includes('demoLicenseUnlock'))
  assert.ok(bundle.includes('Deactivate this computer'))
  assert.ok(bundle.includes('demoLicenseDeactivate'))
  assert.ok(!bundle.includes('$4,000'))
  assert.ok(!bundle.includes('Purchase Simple Harvest for $'))
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  assert.match(main, /const USER_DATA_DIR_NAME = 'hmc-harvest-manager'/)
  assert.match(main, /demoLicense\.register\(\{/)
  assert.match(main, /openExternal: \(url\) => shell\.openExternal\(url\)/)
  const preload = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8')
  assert.match(preload, /demoLicenseStatus:/)
  assert.match(preload, /demoLicenseUnlock:/)
  assert.match(preload, /demoLicenseActivate:/)
  assert.match(preload, /demoLicenseRefresh:/)
  assert.match(preload, /demoLicenseDeactivate:/)
  assert.match(preload, /openPaymentLink:/)
})

test('regression: __hmcDemoLock and all hook-using __hmc helpers are mounted as React components (no React #310 crash)', () => {
  const root = path.join(__dirname, '..')
  const html = fs.readFileSync(path.join(root, 'dist', 'index.html'), 'utf8')
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = fs.readFileSync(path.join(root, 'dist', 'assets', entry), 'utf8')

  // 1. __hmcDemoLock must accept a props object and be mounted via X.jsx, never called directly in Pr.
  assert.ok(
    bundle.includes('function __hmcDemoLock({s,setDemo}){'),
    '__hmcDemoLock must accept a React props object {s, setDemo}',
  )
  assert.ok(
    bundle.includes('(0,X.jsx)(__hmcDemoLock,{s:__hmcDemo,setDemo:__hmcSetDemo})'),
    '__hmcDemoLock must be mounted as a React component via (0,X.jsx)(__hmcDemoLock, ...)',
  )
  assert.ok(
    !bundle.includes('__hmcDemoLock(__hmcDemo'),
    '__hmcDemoLock must never be called directly as a plain function inside Pr',
  )

  // 2. Audit every injected __hmc* function in the bundle: any non-hook helper that calls
  // React hooks must never be invoked directly as `name(...)` (which attaches hooks to its caller).
  const fnRe = /function (__hmc[A-Za-z0-9_]+)\s*\([^)]*\)\s*\{/g
  const decls = []
  for (const m of bundle.matchAll(fnRe)) {
    const start = m.index
    const openBrace = start + m[0].length - 1
    let depth = 0
    let end = openBrace
    for (let i = openBrace; i < bundle.length; i++) {
      const ch = bundle[i]
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          end = i + 1
          break
        }
      }
    }
    decls.push({ name: m[1], start, end, body: bundle.slice(start, end) })
  }
  assert.ok(decls.some((d) => d.name === '__hmcDemoLock'), 'bundle must contain __hmcDemoLock')
  for (const decl of decls) {
    if (/^__hmcUse[A-Z]/.test(decl.name)) continue
    const usesHooks = /\buse(State|Effect|Memo|Callback|Ref|Context|Reducer)\b/.test(decl.body)
    if (!usesHooks) continue
    const callRe = new RegExp(`\\b${decl.name}\\s*\\(`, 'g')
    for (const call of bundle.matchAll(callRe)) {
      if (call.index >= decl.start && call.index < decl.end) continue
      assert.fail(
        `${decl.name} calls React hooks but is invoked directly as a function at offset ${call.index}`,
      )
    }
  }

  // 3. Dynamically verify the pending -> locked -> unlocked transition calls 0 extra hooks in Pr
  // and renders the lock screen cleanly when React mounts the returned element.
  const payLineSrc = decls.find((d) => d.name === '__hmcPayLine').body
  const demoLockSrc = decls.find((d) => d.name === '__hmcDemoLock').body
  const branchMatch = bundle.match(
    /className:`page-stage`,children:(\(__hmcDemo&&\(__hmcDemo\.pending\|\|__hmcDemo\.locked\)\)\?.*?:e)\}\)/,
  )
  assert.ok(branchMatch, 'Pr lock branch must exist in main bundle')
  const branchExpr = branchMatch[1]

  let hooksCalled = 0
  const J = {
    useState(init) {
      hooksCalled++
      return [typeof init === 'function' ? init() : init, () => {}]
    },
  }
  const X = {
    jsx(type, props) {
      return { $$typeof: 'jsx', type, props }
    },
    jsxs(type, props) {
      return { $$typeof: 'jsxs', type, props }
    },
  }
  const evalBranch = new Function(
    'J',
    'X',
    '__hmcDemo',
    '__hmcSetDemo',
    'e',
    `${payLineSrc}\n${demoLockSrc}\nreturn { __hmcDemoLock, out: (${branchExpr}) };`,
  )

  const unlockedChild = { $$typeof: 'jsx', type: 'div', props: { children: 'APP' } }
  const setDemo = () => {}

  // Render 1: pending
  hooksCalled = 0
  const r1 = evalBranch(J, X, { pending: true, locked: false }, setDemo, unlockedChild)
  assert.equal(r1.out, null)
  assert.equal(hooksCalled, 0, 'pending branch must not call hooks in Pr')

  // Render 2: locked (this previously threw React error #310)
  hooksCalled = 0
  const lockedState = {
    pending: false,
    locked: true,
    machineCode: 'TEST-1234',
    lockMessage: 'Your 30-day demo has ended.',
    payLinks: [{ key: 'buy', label: 'Subscribe', url: 'https://simpleharvestmanager.com/trial.html' }],
  }
  const r2 = evalBranch(J, X, lockedState, setDemo, unlockedChild)
  assert.equal(hooksCalled, 0, 'locked branch must return a React element, not call hooks in Pr')
  assert.equal(r2.out.type, r2.__hmcDemoLock)
  assert.deepEqual(r2.out.props, { s: lockedState, setDemo })

  // Mounting the returned __hmcDemoLock element runs its own hooks and renders lock UI
  const rendered = JSON.stringify(r2.out.type(r2.out.props))
  assert.equal(hooksCalled, 3, '__hmcDemoLock owns its 3 useState hooks')
  assert.ok(rendered.includes('Your 30-day demo has ended.'))
  assert.ok(rendered.includes('TEST-1234'))
  assert.ok(rendered.includes('Company license key'))

  // Render 3: unlocked
  hooksCalled = 0
  const r3 = evalBranch(J, X, { pending: false, locked: false, unlocked: true }, setDemo, unlockedChild)
  assert.equal(r3.out, unlockedChild)
  assert.equal(hooksCalled, 0, 'unlocked branch must not call hooks in Pr')
})

test('company data and deactivate buttons live at the bottom of Company & Access and require 3-step confirmation', async () => {
  const root = path.join(__dirname, '..')
  const html = fs.readFileSync(path.join(root, 'dist', 'index.html'), 'utf8')
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = fs.readFileSync(path.join(root, 'dist', 'assets', entry), 'utf8')

  // 1. Removed from left sidebar ribbon (after Help button)
  assert.ok(
    !bundle.includes('children:`Help`}),(0,X.jsx)(__hmcMoveButtons'),
    '__hmcMoveButtons must not be rendered in the left sidebar ribbon',
  )
  // 2. Placed at the very bottom of the Company & Access (admin) tab inside Sn
  assert.ok(
    bundle.includes('__cass&&__cass.CmeSettings?(0,X.jsx)(__cass.CmeSettings,{compact:!0}):null,(0,X.jsx)(__hmcMoveButtons,{})]})})'),
    '__hmcMoveButtons must be rendered at the very bottom of the Company & Access tab',
  )

  // 3. Extract __hmcUseDemo and __hmcMoveButtons and test the 3-step confirmation flow
  function extractFn(name) {
    const start = bundle.indexOf(`function ${name}(`)
    assert.notEqual(start, -1, `bundle must define ${name}`)
    const openBrace = bundle.indexOf('){', start) + 1
    assert.notEqual(openBrace, 0, `bundle must have body for ${name}`)
    let depth = 0
    for (let i = openBrace; i < bundle.length; i++) {
      if (bundle[i] === '{') depth++
      else if (bundle[i] === '}') {
        depth--
        if (depth === 0) return bundle.slice(start, i + 1)
      }
    }
    assert.fail(`unterminated function ${name}`)
  }

  const useDemoSrc = extractFn('__hmcUseDemo')
  const moveButtonsSrc = extractFn('__hmcMoveButtons')

  function findButtons(node, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const item of node) findButtons(item, out)
      return out
    }
    if (node.type === 'button') out.push(node)
    if (node.props && node.props.children) findButtons(node.props.children, out)
    return out
  }

  async function runDeactivateFlow(confirmResponses) {
    const prompts = []
    let deactivateCalls = 0
    let setDemoArg = null
    const J = {
      useState(init) {
        return [typeof init === 'function' ? init() : init, () => {}]
      },
      useEffect() {},
    }
    const X = {
      jsx(type, props) {
        return { $$typeof: 'jsx', type, props }
      },
      jsxs(type, props) {
        return { $$typeof: 'jsxs', type, props }
      },
    }
    const fakeWindow = {
      hmcDesktop: {
        demoLicenseDeactivate: async () => {
          deactivateCalls++
          return { ok: true, status: { locked: true, canDeactivate: false } }
        },
      },
    }
    const fakeConfirm = (msg) => {
      prompts.push(msg)
      return Boolean(confirmResponses[prompts.length - 1])
    }
    const factory = new Function(
      'J',
      'X',
      'window',
      'confirm',
      'location',
      `${useDemoSrc}\n${moveButtonsSrc}\nreturn __hmcMoveButtons;`,
    )
    const MoveButtons = factory(J, X, fakeWindow, fakeConfirm, { reload() {} })
    const tree = MoveButtons({
      demo: { canDeactivate: true },
      setDemo: (s) => {
        setDemoArg = s
      },
    })
    const buttons = findButtons(tree)
    const labels = buttons.map((b) => b.props.children)
    assert.deepEqual(labels, ['Export company data', 'Import company data', 'Deactivate this computer'])
    await buttons[2].props.onClick()
    return { prompts, deactivateCalls, setDemoArg }
  }

  // Cancel at step 1
  const cancel1 = await runDeactivateFlow([false])
  assert.equal(cancel1.prompts.length, 1)
  assert.match(cancel1.prompts[0], /Step 1 of 3/)
  assert.equal(cancel1.deactivateCalls, 0)

  // Cancel at step 2
  const cancel2 = await runDeactivateFlow([true, false])
  assert.equal(cancel2.prompts.length, 2)
  assert.match(cancel2.prompts[1], /Step 2 of 3/)
  assert.equal(cancel2.deactivateCalls, 0)

  // Cancel at step 3
  const cancel3 = await runDeactivateFlow([true, true, false])
  assert.equal(cancel3.prompts.length, 3)
  assert.match(cancel3.prompts[2], /Step 3 of 3/)
  assert.equal(cancel3.deactivateCalls, 0)

  // Confirm all 3 steps
  const confirmed = await runDeactivateFlow([true, true, true])
  assert.equal(confirmed.prompts.length, 3)
  assert.match(confirmed.prompts[0], /Step 1 of 3/)
  assert.match(confirmed.prompts[1], /Step 2 of 3/)
  assert.match(confirmed.prompts[2], /Step 3 of 3/)
  assert.equal(confirmed.deactivateCalls, 1)
  assert.deepEqual(confirmed.setDemoArg, { locked: true, canDeactivate: false })
})
