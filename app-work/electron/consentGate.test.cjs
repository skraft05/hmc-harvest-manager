const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const demoLicense = require('./demoLicense.cjs')
const security = require('./security.cjs')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

async function makeKeypairAndSigner() {
  const { buildLeasePayload, signLease } = await import(
    pathToFileURL(path.join(root, '..', 'site', 'license.mjs')).href
  )
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const signFor = (machineId, nowIso) => {
    const expiresIso = new Date(Date.parse(nowIso) + 21 * demoLicense.DAY_MS).toISOString()
    return signLease(buildLeasePayload({
      company: { id: 'co_consent_test', name: 'Consent Test Farms', billing_status: 'active', max_seats: 2 },
      seat: {
        id: 'seat_consent_1',
        machine_fingerprint_hash: demoLicense.machineFingerprintHash(machineId),
        machine_code: demoLicense.machineCodeFromId(machineId),
      },
      issuedAt: nowIso,
      leaseExpiresAt: expiresIso,
    }), privatePem)
  }
  return { publicPem, signFor }
}

test('unconsented company is gated after activation, pauses sync, and resumes after acceptConsent with offline grace', async () => {
  const { publicPem, signFor } = await makeKeypairAndSigner()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-consent-gate-'))
  const machineId = 'mac:CONSENT-GATE-TEST-001'
  const now = '2026-12-16T20:00:00.000Z'
  const lease = signFor(machineId, now)
  const seatToken = 'shs_test_seat_token_0123456789abcdef0123456789abcdef'
  const calls = []

  const fetchImpl = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    calls.push({ url, method: init.method, auth: init.headers && init.headers.Authorization, body })
    if (url.endsWith('/api/license/activate')) {
      return {
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          lease,
          seatToken,
          seatId: 'seat_consent_1',
          companyId: 'co_consent_test',
          companyName: 'Consent Test Farms',
          maxSeats: 2,
          activeSeats: 1,
          billingStatus: 'active',
          consentRequired: true,
          consentVersion: demoLicense.CURRENT_CONSENT_VERSION,
          consentAcceptedVersion: null,
          consentAcceptedAt: null,
        }),
      }
    }
    if (url.endsWith('/api/license/accept-consent')) {
      return {
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          companyId: 'co_consent_test',
          seatId: 'seat_consent_1',
          consentRequired: false,
          consentVersion: demoLicense.CURRENT_CONSENT_VERSION,
          consentAcceptedVersion: demoLicense.CURRENT_CONSENT_VERSION,
          consentAcceptedAt: '2026-12-16T20:05:00.000Z',
        }),
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  try {
    const act = await demoLicense.activate(dir, 'SH-TEST-1111-2222-3333', {
      machineId,
      now,
      publicKey: publicPem,
      fetchImpl,
    })
    assert.equal(act.ok, true)
    assert.equal(act.status.unlocked, true)
    assert.equal(act.status.consentRequired, true)
    assert.equal(act.status.consentVersion, demoLicense.CURRENT_CONSENT_VERSION)
    assert.equal(act.status.consentAcceptedVersion, null)

    // Sync is paused while consent is required
    const blockedSync = demoLicense.readSyncCredentials(dir, { machineId, now, publicKey: publicPem })
    assert.equal(blockedSync.ok, false)
    assert.equal(blockedSync.reason, 'consent_required')

    // Accepting consent calls /api/license/accept-consent with Bearer seat token
    const agreed = await demoLicense.acceptConsent(dir, {
      machineId,
      now: '2026-12-16T20:05:00.000Z',
      publicKey: publicPem,
      fetchImpl,
    })
    assert.equal(agreed.ok, true)
    assert.equal(agreed.status.unlocked, true)
    assert.equal(agreed.status.consentRequired, false)
    assert.equal(agreed.status.consentAcceptedVersion, demoLicense.CURRENT_CONSENT_VERSION)
    assert.equal(agreed.status.consentAcceptedAt, '2026-12-16T20:05:00.000Z')

    const acceptCall = calls.find((c) => c.url.endsWith('/api/license/accept-consent'))
    assert.ok(acceptCall)
    assert.equal(acceptCall.auth, `Bearer ${seatToken}`)
    assert.equal(acceptCall.body.consentVersion, demoLicense.CURRENT_CONSENT_VERSION)

    // Sync credentials are now unlocked
    const syncCreds = demoLicense.readSyncCredentials(dir, {
      machineId,
      now: '2026-12-16T20:06:00.000Z',
      publicKey: publicPem,
    })
    assert.equal(syncCreds.ok, true)
    assert.equal(syncCreds.seatToken, seatToken)

    // Offline grace works days later with no network needed
    const offlineStatus = demoLicense.readStatus(dir, {
      machineId,
      now: '2026-12-20T12:00:00.000Z',
      publicKey: publicPem,
    })
    assert.equal(offlineStatus.unlocked, true)
    assert.equal(offlineStatus.consentRequired, false)
    assert.equal(offlineStatus.consentNeedsCheck, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('existing pre-update v2 demo-license.json stays unlocked and triggers consent check on refresh', async () => {
  const { publicPem, signFor } = await makeKeypairAndSigner()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-consent-legacy-v2-'))
  const machineId = 'win:LEGACY-V2-SEAL-TEST'
  const now = '2026-12-16T20:00:00.000Z'
  const lease = signFor(machineId, now)
  const seatToken = 'shs_legacy_seat_token_0123456789abcdef0123456789'

  // Write a legacy v2-sealed demo-license.json (no consent fields)
  const entry = {
    startedAt: '2026-12-01T12:00:00.000Z',
    lastSeenAt: '2026-12-16T19:00:00.000Z',
    moved: false,
    lease,
    seatToken,
    seatId: 'seat_consent_1',
    companyId: 'co_consent_test',
    companyName: 'Consent Test Farms',
    lastLeaseRefreshAt: '2026-12-16T19:30:00.000Z', // only 30 min ago (< 24h)
  }
  const sealBodyV2 = [
    'hmc-local-state-v2',
    machineId,
    entry.startedAt,
    entry.lastSeenAt,
    '0',
    entry.lease,
    entry.seatToken,
    entry.seatId,
    entry.companyId,
    entry.companyName,
    entry.lastLeaseRefreshAt,
  ].join('\n')
  entry.seal = crypto.createHash('sha256').update(sealBodyV2).digest('hex')
  fs.writeFileSync(path.join(dir, demoLicense.LICENSE_FILE), JSON.stringify({ byMachine: { [machineId]: entry } }, null, 2))

  let refreshCalled = false
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/license/refresh')) {
      refreshCalled = true
      return {
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          lease,
          seatId: 'seat_consent_1',
          companyId: 'co_consent_test',
          companyName: 'Consent Test Farms',
          maxSeats: 2,
          billingStatus: 'active',
          consentRequired: true,
          consentVersion: demoLicense.CURRENT_CONSENT_VERSION,
          consentAcceptedVersion: null,
          consentAcceptedAt: null,
        }),
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  try {
    const before = demoLicense.readStatus(dir, { machineId, now, publicKey: publicPem })
    assert.equal(before.unlocked, true)
    assert.equal(before.locked, false)
    assert.equal(before.consentNeedsCheck, true)

    // Even though lastLeaseRefreshAt was < 24h ago, refreshLease checks consent
    const refreshed = await demoLicense.refreshLease(dir, { machineId, now, publicKey: publicPem, fetchImpl })
    assert.equal(refreshCalled, true)
    assert.equal(refreshed.ok, true)
    assert.equal(refreshed.refreshed, true)
    assert.equal(refreshed.status.consentRequired, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('privacy URL is allowlisted and renderer/preload bundles wire ConsentGate for Mac and Windows', () => {
  assert.equal(security.isAllowedExternalHttps('https://simpleharvestmanager.com/privacy.html'), true)

  const preload = read('electron', 'preload.cjs')
  assert.match(preload, /demoLicenseAcceptConsent/)
  assert.match(preload, /openPrivacyPage/)
  assert.match(preload, /onLicenseUpdated/)

  const html = read('dist', 'index.html')
  const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
  assert.ok(mainName, 'index.html must reference main bundle')
  const mainBundle = read('dist', 'assets', mainName)
  assert.match(mainBundle, /window\.HmcCass\.ConsentGate/)

  const cassBundle = read('dist', 'assets', 'cass.js')
  assert.match(cassBundle, /I Agree & Continue/)
  assert.match(cassBundle, /https:\/\/simpleharvestmanager\.com\/privacy\.html/)

  const cassCss = read('dist', 'assets', 'cass.css')
  assert.match(cassCss, /\.sh-consent-backdrop/)
})
