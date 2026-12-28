const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const security = require('./security.cjs')
const demoLicense = require('./demoLicense.cjs')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

test('security allowlists simpleharvestmanager.com and strips license headers on cross-host redirects', () => {
  assert.equal(security.isAllowedUpdateUrl('https://simpleharvestmanager.com/api/version'), true)
  assert.equal(security.isAllowedUpdateUrl('https://simpleharvestmanager.com/api/download?platform=mac'), true)
  assert.equal(security.isAllowedUpdateUrl('https://simpleharvestmanager.com/api/download?platform=windows'), true)
  assert.equal(security.isAllowedExternalHttps('https://simpleharvestmanager.com/trial.html'), true)
  assert.equal(security.isAllowedUpdateUrl('http://simpleharvestmanager.com/api/version'), false)
  assert.equal(security.isAllowedUpdateUrl('https://evil-simpleharvestmanager.com/api/version'), false)

  const headers = {
    Authorization: 'Bearer secret',
    'X-Simple-Harvest-Client': 'hmc-desktop',
    'X-Simple-Harvest-Lease': 'shl1.payload.sig',
    'X-Simple-Harvest-Machine': 'ABCD-EFGH-JKLM',
    'X-Simple-Harvest-License': '1234-5678-90AB-CDEF',
    'X-Simple-Harvest-Token': 'tok',
    Accept: '*/*',
  }
  const crossHost = security.headersForRedirect(
    headers,
    'https://simpleharvestmanager.com/api/download?platform=mac',
    'https://objects.githubusercontent.com/some-zip',
  )
  assert.equal(crossHost.Authorization, undefined)
  assert.equal(crossHost['X-Simple-Harvest-Lease'], undefined)
  assert.equal(crossHost['X-Simple-Harvest-License'], undefined)
  assert.equal(crossHost['X-Simple-Harvest-Machine'], undefined)
  assert.equal(crossHost['X-Simple-Harvest-Token'], undefined)
  assert.equal(crossHost.Accept, '*/*')

  const sameHost = security.headersForRedirect(
    headers,
    'https://simpleharvestmanager.com/api/download?platform=mac',
    'https://simpleharvestmanager.com/api/download?platform=windows',
  )
  assert.equal(sameHost['X-Simple-Harvest-License'], '1234-5678-90AB-CDEF')
  assert.equal(sameHost['X-Simple-Harvest-Machine'], 'ABCD-EFGH-JKLM')
})

test('demoLicense.readDownloadProof rejects trial/locked machines and produces site-verifiable proof for Ed25519 leases and legacy unlock codes', async () => {
  const crypto = require('node:crypto')
  const {
    buildLeasePayload,
    derivePublicKeyPem,
    signLease,
    verifyDesktopLicenseProof,
    verifyDownloadLease,
  } = await import(
    pathToFileURL(path.join(root, '..', 'site', 'license.mjs')).href
  )
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  assert.equal(derivePublicKeyPem(privatePem), publicPem)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-update-proof-'))
  const machineId = 'machine-id-update-gate-test'
  const now = '2026-12-16T12:00:00.000Z'
  try {
    const trialProof = demoLicense.readDownloadProof(dir, { machineId, now, publicKey: publicPem })
    assert.equal(trialProof.ok, false)
    assert.equal(trialProof.unlocked, false)

    const status = demoLicense.readStatus(dir, { machineId, now, publicKey: publicPem })
    const lease = signLease(buildLeasePayload({
      company: { id: 'co_test', name: 'Test Co', billing_status: 'active', max_seats: 2 },
      seat: {
        id: 'seat_1',
        machine_fingerprint_hash: demoLicense.machineFingerprintHash(machineId),
        machine_code: status.machineCode,
      },
      issuedAt: now,
      leaseExpiresAt: '2027-01-05T12:00:00.000Z',
    }), privatePem)
    const installed = demoLicense.unlock(dir, lease, { machineId, now, publicKey: publicPem })
    assert.equal(installed.ok, true)

    const leaseProof = demoLicense.readDownloadProof(dir, { machineId, now, publicKey: publicPem })
    assert.equal(leaseProof.ok, true)
    assert.equal(leaseProof.unlocked, true)
    assert.equal(leaseProof.kind, 'lease')
    assert.equal(leaseProof.lease, lease)
    assert.equal(
      verifyDownloadLease(leaseProof.lease, publicPem, {
        machineCode: leaseProof.machineCode,
        nowMs: Date.parse(now),
      }).valid,
      true,
    )

    // Expired Ed25519 lease loses download proof
    const expiredProof = demoLicense.readDownloadProof(dir, {
      machineId,
      now: '2027-02-01T12:00:00.000Z',
      publicKey: publicPem,
    })
    assert.equal(expiredProof.ok, false)
    assert.equal(expiredProof.unlocked, false)

    // Legacy unlock codes verify on the site only with the secret they were made from
    const codeSecret = 'test-only-license-code-secret'
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    const hash = crypto.createHash('sha256').update(`${codeSecret}:${status.machineCode.replace(/-/g, '')}`).digest()
    let acc = 0n
    let bits = 0n
    let raw = ''
    for (const byte of hash) {
      acc = (acc << 8n) | BigInt(byte)
      bits += 8n
      while (bits >= 5n && raw.length < 16) {
        bits -= 5n
        raw += alphabet[Number((acc >> bits) & 31n)]
      }
      if (raw.length >= 16) break
    }
    const onceCode = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`
    assert.equal(verifyDesktopLicenseProof(status.machineCode, onceCode, codeSecret), true)
    assert.equal(verifyDesktopLicenseProof(status.machineCode, onceCode), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('main.cjs, preload.cjs, and built renderer bundles wire gated updates and the in-app banner for macOS and Windows', () => {
  const main = read('electron', 'main.cjs')
  assert.match(main, /const SITE_UPDATE_FEED_URL = 'https:\/\/simpleharvestmanager\.com\/api\/version'/)
  assert.match(main, /const SITE_TRIAL_URL = 'https:\/\/simpleharvestmanager\.com\/trial\.html'/)
  assert.match(main, /const DEFAULT_FEED_URL = SITE_UPDATE_FEED_URL/)
  assert.match(main, /if \(githubReleases\.isGitHubReleasesFeed\(s\)\) return true/)
  assert.match(main, /function siteDownloadHeaders\(url\)/)
  assert.match(main, /ipcMain\.handle\('hmc:open-trial-page'/)
  assert.match(main, /const proof = demoLicense\.readDownloadProof\(app\.getPath\('userData'\)\)/)
  assert.match(main, /macUpdate\.buildInstallScript/)
  assert.match(main, /install-hmc-update\.bat/)

  const preload = read('electron', 'preload.cjs')
  assert.match(preload, /openTrialPage:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('hmc:open-trial-page'\)/)
  assert.match(preload, /removeListener\('hmc:update-available',\s*handler\)/)

  const html = read('dist', 'index.html')
  const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)[1]
  const bundle = read('dist', 'assets', entry)
  assert.ok(bundle.includes('window.HmcCass.UpdateBanner'), 'main bundle mounts UpdateBanner')
  assert.ok(bundle.includes('https://simpleharvestmanager.com/api/version'), 'main bundle uses site version feed')
  assert.ok(bundle.includes('openTrialPage'), 'Help -> Updates routes unlicensed users to trial page')

  const cass = read('dist', 'assets', 'cass.js')
  assert.ok(cass.includes('sh-update-banner'), 'cass bundle includes UpdateBanner markup')
  assert.ok(cass.includes('Updates require an active Simple Harvest subscription.'), 'cass bundle includes subscription notice')
})
