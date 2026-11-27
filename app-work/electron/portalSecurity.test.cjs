const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { execFileSync } = require('node:child_process')

const portal = require('../src/portal/portalSecurity.cjs')
const portalServer = require('./portalServer.cjs')
const security = require('./security.cjs')
const seasonCore = require('../src/season/seasonCore.cjs')
const seasonArchive = require('./seasonArchive.cjs')

const APP = path.join(__dirname, '..')
const DIST = path.join(APP, 'dist')
const FAST = { iterations: 100000 }

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-portal-'))
}

function snapshotFor(grower) {
  return { growerId: grower.id, growerName: grower.name, publishedAt: '2026-11-27T00:00:00.000Z', loads: [{ ticketNumber: '101' }] }
}

const COMPANY = { legalName: 'Kraft Family Dairies, LLC', shortName: 'KFD', email: 'office@example.com' }

async function sampleFeed() {
  const growers = [
    { id: 'g1', name: 'Smith Farms', email: 'smith@example.com', portalEnabled: true, portalAccessCode: 'SMITHFAR7QX' },
    { id: 'g2', name: 'Jones Ranch', email: 'jones@example.com', portalEnabled: true, portalAccessCode: 'K7QM-R2XD' },
    { id: 'g3', name: 'Off Portal Farm', portalEnabled: false, portalAccessCode: 'OFFPORT123' },
    { id: 'g4', name: 'Old Pin Farm', portalEnabled: true, portalAccessCode: 'OLDPIN4444', portalPinSet: true },
  ]
  const vault = {
    g1: await portal.hmcPortalMakeRecord('SMITHFAR7QX', 'blue tractor corn silo rain field', FAST),
    g2: await portal.hmcPortalMakeRecord('K7QM-R2XD', 'k7qm-2xrd-9pfh', FAST),
    g3: await portal.hmcPortalMakeRecord('OFFPORT123', 'another-good-pass', FAST),
  }
  const feed = await portal.hmcPortalBuildFeed({ growers, company: COMPANY, keysByGrowerId: vault }, snapshotFor)
  return { growers, vault, feed }
}

async function withServer(feed, fn, options = {}) {
  const srv = portalServer.createPortalServer({ root: DIST, readFeed: () => feed, secret: 'a'.repeat(64), ...options })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${srv.address().port}`
  try {
    return await fn(base)
  } finally {
    await new Promise((resolve) => srv.close(resolve))
  }
}

function rawRequest(base, { method = 'GET', pathname = '/', headers = {}, body } = {}) {
  const u = new URL(base)
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method, path: pathname, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

test('password rules: 8+ characters, no PINs, no common or sequential passwords', () => {
  for (const bad of ['', '1234', '0000', '1234567', '12345678', '87654321', 'abcdefgh', 'aaaaaaaa', 'abababab', 'password', 'Password1', 'harvest2026', ' leading-space', 'trailing-space ']) {
    assert.ok(portal.hmcPortalPasswordProblem(bad), `should reject ${JSON.stringify(bad)}`)
  }
  assert.match(portal.hmcPortalPasswordProblem('1234'), /at least 8 characters/)
  for (const good of ['k7qm-2xrd-9pfh', 'blue tractor corn silo rain field', 'Farm2026!x', '8 4 19 27 33 6']) {
    assert.equal(portal.hmcPortalPasswordProblem(good), '', `should accept ${good}`)
  }
})

test('generated passwords and access codes are random and pass the rules', () => {
  const pw = new Set()
  const codes = new Set()
  for (let i = 0; i < 200; i += 1) {
    const p = portal.hmcPortalGeneratePassword()
    assert.match(p, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/)
    assert.equal(portal.hmcPortalPasswordProblem(p), '')
    pw.add(p)
    const c = portal.hmcPortalGenerateAccessCode()
    assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    assert.doesNotMatch(c, /[01IOL]/)
    codes.add(c)
  }
  assert.equal(pw.size, 200)
  assert.equal(codes.size, 200)
  assert.equal(portal.hmcPortalNormCode(' k7qm-r2xd '), 'K7QMR2XD')
})

test('key record: PBKDF2 600,000 rounds, per-grower salt, never the password', async () => {
  const rec = await portal.hmcPortalMakeRecord('K7QM-R2XD', 'k7qm-2xrd-9pfh')
  assert.equal(rec.iterations, 600000)
  assert.match(rec.salt, /^[0-9a-f]{32}$/)
  assert.match(rec.key, /^[0-9a-f]{64}$/)
  assert.equal(rec.code, 'K7QMR2XD')
  assert.ok(!JSON.stringify(rec).includes('k7qm-2xrd-9pfh'))
  assert.equal(await portal.hmcPortalDeriveKey('k7qm r2xd', 'k7qm-2xrd-9pfh', rec.salt, rec.iterations), rec.key)
  assert.notEqual(await portal.hmcPortalDeriveKey('K7QM-R2XD', 'k7qm-2xrd-9pfX', rec.salt, rec.iterations), rec.key)
  assert.notEqual(await portal.hmcPortalDeriveKey('K7QM-R2XE', 'k7qm-2xrd-9pfh', rec.salt, rec.iterations), rec.key)

  const again = await portal.hmcPortalMakeRecord('K7QM-R2XD', 'k7qm-2xrd-9pfh', FAST)
  assert.notEqual(again.salt, rec.salt)
  await assert.rejects(() => portal.hmcPortalMakeRecord('K7QM-R2XD', '1234', FAST), /at least 8 characters/)
  await assert.rejects(() => portal.hmcPortalMakeRecord('', 'k7qm-2xrd-9pfh', FAST), /access code/)
  await assert.rejects(() => portal.hmcPortalDeriveKey('A', 'b', rec.salt, 1000), /key strength/)

  const grower = { id: 'g1', portalAccessCode: 'K7QM-R2XD' }
  assert.equal(portal.hmcPortalKeyFor({ g1: rec }, grower), rec)
  assert.equal(portal.hmcPortalKeyFor({ g1: rec }, { ...grower, portalAccessCode: 'NEWCODE1' }), null, 'new access code needs a new password')
  assert.equal(portal.hmcPortalKeyFor({ g1: '1234' }, grower), null, 'old plain-text PIN is not a key')
})

test('feed has no readable grower list: no names, access codes, contracts or emails', async () => {
  const { feed, vault } = await sampleFeed()
  assert.equal(feed.version, 3)
  assert.equal(feed.growers.length, 2, 'only portal-enabled growers with a valid password')
  const text = JSON.stringify(feed)
  for (const secret of ['Smith', 'Jones', 'SMITHFAR7QX', 'K7QM', 'K7QMR2XD', 'smith@example.com', 'Off Portal', 'Old Pin', 'blue tractor', 'k7qm-2xrd']) {
    assert.ok(!text.includes(secret), `feed must not contain ${secret}`)
  }
  for (const entry of feed.growers) {
    assert.deepEqual(Object.keys(entry).sort(), ['ciphertext', 'iterations', 'iv', 'lookup', 'salt', 'verifier'])
  }
  const lookup = await portal.hmcPortalLookup('K7QM-R2XD')
  const entry = feed.growers.find((g) => g.lookup === lookup)
  assert.equal(entry.salt, vault.g2.salt)
  const snap = await portal.hmcPortalDecrypt(vault.g2.key, entry.iv, entry.ciphertext)
  assert.equal(snap.growerName, 'Jones Ranch')
  assert.equal(portalServer.codeLookup('k7qm r2xd'), lookup, 'server and browser hash the access code the same way')
  assert.equal(portalServer.proofVerifier(await portal.hmcPortalProof(vault.g2.key)), entry.verifier)
})

test('LAN server: sign in, wrong password, lockout, unknown code', async () => {
  const { feed } = await sampleFeed()
  await withServer(feed, async (base) => {
    const meta = await (await fetch(`${base}/api/feed`)).json()
    assert.deepEqual(Object.keys(meta).sort(), ['operationName', 'publishedAt', 'recoveryEmail', 'version'])

    const ok = await portal.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'k7qm-r2xd', password: 'k7qm-2xrd-9pfh' })
    assert.equal(ok.ok, true, ok.message)
    assert.equal(ok.snapshot.growerName, 'Jones Ranch')
    assert.ok(!('password' in ok.session))
    const refreshed = await portal.hmcPortalRefresh(ok.session)
    assert.equal(refreshed.snapshot.growerName, 'Jones Ranch')

    const s1 = await (await fetch(`${base}/api/salt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":"NOPE1234"}' })).json()
    const s2 = await (await fetch(`${base}/api/salt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":"nope-1234"}' })).json()
    assert.match(s1.salt, /^[0-9a-f]{32}$/)
    assert.equal(s1.salt, s2.salt, 'unknown codes get a stable decoy salt, so codes cannot be probed')
    const unknown = await portal.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'NOPE1234', password: 'k7qm-2xrd-9pfh' })
    assert.equal(unknown.ok, false)
    assert.match(unknown.message, /not right/)

    for (let i = 0; i < 4; i += 1) {
      const bad = await portal.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'SMITHFAR7QX', password: `wrong-pass-${i}` })
      assert.match(bad.message, /not right/)
    }
    const fifth = await portal.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'SMITHFAR7QX', password: 'wrong-pass-5' })
    assert.match(fifth.message, /paused/)
    const lockedOut = await portal.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'SMITHFAR7QX', password: 'blue tractor corn silo rain field' })
    assert.equal(lockedOut.ok, false, 'correct password is refused while the code is locked')
    assert.match(lockedOut.message, /paused for about 15 minutes/)

    const other = await portal.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'K7QM-R2XD', password: 'k7qm-2xrd-9pfh' })
    assert.equal(other.ok, true, 'one locked code does not block other growers')
  })
})

test('LAN server: per-address lockout across many access codes', async () => {
  const { feed } = await sampleFeed()
  await withServer(feed, async (base) => {
    let last
    for (let i = 0; i < 10; i += 1) {
      last = await rawRequest(base, { method: 'POST', pathname: '/api/unlock', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: `GUESS${i}AA`, proof: 'f'.repeat(64) }) })
    }
    assert.equal(last.status, 429)
    assert.ok(Number(last.headers['retry-after']) > 0)
  })
})

test('LAN server: serves only the portal files, with security headers, LAN hosts only', async () => {
  const { feed } = await sampleFeed()
  const growerHtml = fs.readFileSync(path.join(DIST, 'grower.html'), 'utf8')
  const growerJs = growerHtml.match(/assets\/(grower-[\w-]+\.js)/)[1]
  const chunk = fs.readFileSync(path.join(DIST, 'assets', growerJs), 'utf8').match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  const mainJs = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)[1]
  await withServer(feed, async (base) => {
    for (const p of ['/', '/grower.html', `/assets/${growerJs}`, `/assets/${chunk}`, '/grower-manifest.webmanifest', '/favicon.svg']) {
      assert.equal((await rawRequest(base, { pathname: p })).status, 200, p)
    }
    for (const p of ['/index.html', `/assets/${mainJs}`, '/assets/cass.js', '/templates/2026_HMC_Contract.docx', '/tutorial/hmc-guided-tour.mp4', '/../package.json', '/%2e%2e/package.json', '/api/other', '/grower-portal-feed.json']) {
      assert.equal((await rawRequest(base, { pathname: p })).status, 404, p)
    }
    const page = await rawRequest(base, { pathname: '/' })
    assert.match(page.headers['content-security-policy'], /connect-src 'self';/)
    assert.match(page.headers['content-security-policy'], /script-src 'self';/)
    assert.equal(page.headers['x-frame-options'], 'DENY')
    assert.equal(page.headers['x-content-type-options'], 'nosniff')
    assert.equal(page.headers['referrer-policy'], 'no-referrer')
    assert.equal(page.headers['cache-control'], 'no-store')
    assert.equal(page.headers['access-control-allow-origin'], undefined)

    assert.equal((await rawRequest(base, { headers: { Host: 'evil.example.com' } })).status, 421, 'DNS rebinding host refused')
    assert.equal((await rawRequest(base, { headers: { Host: 'dairy-pc.local:8787' } })).status, 200)
    assert.equal((await rawRequest(base, { method: 'POST', pathname: '/api/salt', headers: { 'Content-Type': 'text/plain' }, body: '{"code":"A"}' })).status, 415)
    assert.equal((await rawRequest(base, { method: 'POST', pathname: '/api/salt', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(5000) })).status, 413)
    assert.equal((await rawRequest(base, { method: 'PUT', pathname: '/' })).status, 405)
    assert.equal((await rawRequest(base, { method: 'GET', pathname: '/api/unlock' })).status, 405)
  })
  await withServer(null, async (base) => {
    assert.equal((await rawRequest(base, { pathname: '/api/feed' })).status, 404)
  })
})

test('LAN address rules', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:192.168.1.20', '10.0.0.5', '172.16.4.4', '172.31.255.1', '192.168.0.9', '169.254.3.3', '100.72.1.1', 'fd12:3456::1', 'fe80::1']) {
    assert.ok(portalServer.isPrivateAddress(ip), ip)
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '11.0.0.1', '2001:4860::8888', '', 'garbage']) {
    assert.ok(!portalServer.isPrivateAddress(ip), ip)
  }
  for (const h of ['192.168.1.20:8787', 'localhost:8787', 'dairy-pc', 'dairy-pc.local', 'office.lan:8787', '[fe80::1]:8787']) {
    assert.ok(portalServer.isAllowedHost(h), h)
  }
  for (const h of ['', 'evil.example.com', 'attacker.net:8787', 'a b']) {
    assert.ok(!portalServer.isAllowedHost(h), h)
  }
  const nets = {
    docker0: [{ family: 'IPv4', address: '172.17.0.1', internal: false }],
    lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    utun3: [{ family: 'IPv4', address: '100.80.1.2', internal: false }],
    en0: [{ family: 'IPv4', address: '192.168.1.44', internal: false }],
    en5: [{ family: 'IPv4', address: '203.0.113.9', internal: false }],
  }
  assert.deepEqual(portalServer.lanAddresses(nets), ['192.168.1.44', '172.17.0.1', '100.80.1.2'])
})

test('feed file: v1 feeds with readable grower lists are refused and removed; file is owner-only', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 'grower-portal-feed.json')
  const v1 = { version: 1, growers: [{ accessCode: 'SMITH7QX', displayName: 'Smith Farms', contractLabels: ['2026 HMC'] }] }
  assert.throws(() => portalServer.validateFeed(v1), /older, less secure format/)
  fs.writeFileSync(file, JSON.stringify(v1))
  assert.equal(portalServer.removeLegacyFeed(file), true)
  assert.equal(fs.existsSync(file), false)

  const { feed } = await sampleFeed()
  const dirty = { ...feed, growers: feed.growers.map((g) => ({ ...g, displayName: 'Smith Farms' })) }
  portalServer.writeFeed(dirty, file)
  const saved = fs.readFileSync(file, 'utf8')
  assert.ok(!saved.includes('Smith'), 'extra fields are stripped before saving')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(portalServer.removeLegacyFeed(file), false)
  assert.throws(() => portalServer.validateFeed({ ...feed, growers: [{ ...feed.growers[0], iv: 'zz' }] }), /entry 1 is invalid/)
  assert.throws(() => portalServer.validateFeed({ ...feed, growers: [feed.growers[0], feed.growers[0]] }), /same access code/)
})

test('old plain-text PIN vault: strong entries move to key records, 4-digit PINs are flagged for reset', async () => {
  const state = {
    growers: [
      { id: 'g1', name: 'A', portalEnabled: true, portalAccessCode: 'AAAA1111', portalPinSet: true },
      { id: 'g2', name: 'B', portalEnabled: true, portalAccessCode: 'BBBB2222', portalPinSet: true },
      { id: 'g3', name: 'C', portalEnabled: true, portalAccessCode: '', portalPinSet: true },
    ],
    portalPinVault: { g1: '4821', g2: 'long enough pass', g3: 'another long one', gone: 'x' },
    portalFeedUrl: 'https://filebin.net/hmc-portal-kfd/grower-feed.json',
  }
  const r = await portal.hmcPortalUpgradeVault(state, FAST)
  assert.equal(r.changed, true)
  assert.deepEqual(r.migratedIds, ['g2'])
  assert.deepEqual(r.resetIds.sort(), ['g1', 'g3'])
  assert.equal(r.clearFeedUrl, true)
  assert.ok(!JSON.stringify(r).includes('long enough pass'))
  assert.equal(await portal.hmcPortalDeriveKey('BBBB2222', 'long enough pass', r.added.g2.salt, r.added.g2.iterations), r.added.g2.key)
  const none = await portal.hmcPortalUpgradeVault({ growers: [], portalPinVault: {} })
  assert.equal(none.changed, false)
})

test('reset emails escape names; reset request carries the access code only', () => {
  const mail = portal.hmcPortalPasswordEmail({ companyName: 'KFD', growerName: '<img src=x onerror=alert(1)>', accessCode: 'K7QM-R2XD', password: 'k7qm-2xrd-9pfh' })
  assert.ok(!mail.html.includes('<img'))
  assert.match(mail.html, /&lt;img/)
  assert.match(mail.bodyText, /New password: k7qm-2xrd-9pfh/)
  const link = portal.hmcPortalResetMail({ companyEmail: 'office@example.com', growerEmail: 'me@farm.com', accessCode: 'k7qm-r2xd', operationName: 'KFD' })
  assert.match(link, /^mailto:office%40example\.com\?subject=/)
  assert.match(decodeURIComponent(link), /Access code: K7QMR2XD/)
})

test('season archives never contain portal secrets; old archives are scrubbed', () => {
  const hmc = {
    growers: [{ id: 'g1', name: 'A' }],
    contracts: [],
    loads: [],
    portalPinVault: { g1: '1234' },
    portalKeyVault: { g1: { v: 3, key: 'ab'.repeat(32) } },
  }
  const built = seasonCore.buildArchive({ modules: ['hmc'], hmc, cass: {}, label: 't' })
  assert.ok(!('portalPinVault' in built.data.hmc))
  assert.ok(!('portalKeyVault' in built.data.hmc))
  const plan = seasonCore.planClear({ modules: ['hmc'], options: {}, hmc, cass: {}, blankCass: { harvests: {} } })
  assert.deepEqual(plan.hmcPatch.portalPinVault, {})
  assert.deepEqual(plan.hmcPatch.portalKeyVault, {})

  const dir = tmpDir()
  const stored = seasonArchive.createArchive(dir, { manifest: built.manifest, data: { hmc: { ...built.data.hmc, portalPinVault: { g1: '9999' } } } })
  assert.ok(!fs.readFileSync(path.join(dir, 'season-archives', stored.id, 'data.json'), 'utf8').includes('9999'))

  // An archive written by an older version, with plain-text PINs inside.
  const id = 'sa-oldarchive-abcd'
  const old = path.join(dir, 'season-archives', id)
  fs.mkdirSync(old, { recursive: true })
  const dataText = JSON.stringify({ hmc: { growers: [{ id: 'g1' }], portalPinVault: { g1: '4321' } } })
  fs.writeFileSync(path.join(old, 'data.json'), dataText)
  fs.writeFileSync(path.join(old, 'manifest.json'), JSON.stringify({ format: seasonArchive.FORMAT, id, createdAt: '2026-01-01', sha256: require('crypto').createHash('sha256').update(dataText).digest('hex') }))
  assert.deepEqual(seasonArchive.scrubArchiveSecrets(dir), [id])
  const read = seasonArchive.readArchive(dir, id)
  assert.ok(!('portalPinVault' in read.data.hmc))
  assert.deepEqual(read.data.hmc.growers, [{ id: 'g1' }])
  assert.deepEqual(seasonArchive.scrubArchiveSecrets(dir), [], 'second run changes nothing')
})

test('desktop hardening helpers', () => {
  assert.equal(security.psQuote("O'Brien"), "'O''Brien'")
  assert.equal(security.psQuote('O\u2019Brien; Remove-Item C:\\'), "'O\u2019\u2019Brien; Remove-Item C:\\'")
  assert.equal(security.psQuote('\u2018x\u201A\u201B'), "'\u2018\u2018x\u201A\u201A\u201B\u201B'")

  assert.ok(security.isSafeRedirect('https://api.github.com/a', 'https://objects.githubusercontent.com/b'))
  assert.ok(!security.isSafeRedirect('https://api.github.com/a', 'http://objects.githubusercontent.com/b'))
  assert.ok(!security.isSafeRedirect('https://api.github.com/a', 'file:///etc/passwd'))
  const h = security.headersForRedirect({ Authorization: 'Bearer x', Accept: 'a' }, 'https://api.github.com/a', 'https://objects.githubusercontent.com/b')
  assert.deepEqual(h, { Accept: 'a' })
  assert.deepEqual(security.headersForRedirect({ Authorization: 'Bearer x' }, 'https://api.github.com/a', 'https://api.github.com/b'), { Authorization: 'Bearer x' })

  for (const ok of ['https://api.github.com/repos/skraft05/hmc-harvest-manager/releases', 'https://release-assets.githubusercontent.com/x.zip']) {
    assert.ok(security.isAllowedUpdateUrl(ok), ok)
  }
  for (const bad of ['https://filebin.net/hmc-portal-kfd/grower-feed.json', 'https://store1.gofile.io/x.zip', 'https://files.catbox.moe/x.zip', 'http://github.com/x.zip', 'https://user:pw@github.com/x']) {
    assert.ok(!security.isAllowedUpdateUrl(bad), bad)
    assert.ok(!security.isAllowedExternalHttps(bad), bad)
  }

  assert.ok(security.isPlausibleGithubToken('github_pat_' + 'A1'.repeat(20)))
  assert.ok(!security.isPlausibleGithubToken('ghp_abc\nrm -rf'))
  assert.ok(!security.isPlausibleGithubToken('short'))

  assert.ok(security.isAllowedTempOpenName('2026_HMC_Contract_Smith.docx'))
  assert.ok(security.isAllowedTempOpenName('Settlement.PDF'))
  for (const bad of ['evil.command', 'run.sh', 'x.exe', 'x.bat', 'x.js', 'x.app', 'page.html', '.docx', '../x.docx']) {
    assert.ok(!security.isAllowedTempOpenName(bad), bad)
  }

  const root = path.resolve(APP)
  assert.ok(security.isAppFileUrl(`file://${path.join(root, 'dist', 'index.html')}`, root))
  assert.ok(!security.isAppFileUrl('file:///Users/someone/Downloads/dist/evil.html', root))
  assert.ok(!security.isAppFileUrl(`file://${root}-evil/dist/index.html`, root))
  assert.ok(!security.isAppFileUrl('https://example.com/dist/index.html', root))
  assert.doesNotMatch(security.DESKTOP_CSP, /filebin|catbox|gofile/)
  assert.doesNotMatch(security.PORTAL_CSP, /unsafe-inline'; style|script-src 'self' 'unsafe-inline'/)
})

test('patched bundles: no filebin publish, no PIN vault, sign-in wired, strict grower CSP', () => {
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8')
  const growerHtml = fs.readFileSync(path.join(DIST, 'grower.html'), 'utf8')
  const main = fs.readFileSync(path.join(DIST, 'assets', indexHtml.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const grower = fs.readFileSync(path.join(DIST, 'assets', growerHtml.match(/assets\/(grower-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = fs.readFileSync(path.join(DIST, 'assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]), 'utf8')

  assert.doesNotMatch(indexHtml, /filebin|catbox|gofile/)
  assert.match(growerHtml, /script-src 'self';/)
  assert.match(growerHtml, /connect-src 'self';/)
  assert.doesNotMatch(growerHtml, /filebin/)

  assert.doesNotMatch(main, /publishPortalFeed\?\.\(|f\.publishPortalFeed/)
  assert.doesNotMatch(main, /pinsByGrowerId/)
  assert.doesNotMatch(main, /Save PIN|Set or change PIN|Copy cloud feed URL/)
  assert.match(main, /portalKeyVault:\{\},setPortalPin:async/)
  assert.match(main, /upgradePortalVault\(\)/)

  assert.match(grower, /hmcPortalSignIn\(/)
  assert.doesNotMatch(grower, /\.growers\.filter|displayName|noopener,noreferrer/)
  assert.doesNotMatch(grower, /n\.version!==1/)

  assert.match(chunk, /async function Vn\(e\)\{let t=e\.moistureBands\?\?wt\.moistureBands;return hmcPortalBuildFeed\(/)
  assert.match(chunk, /function Ln\(e\)\{return hmcPortalGenerateAccessCode\(\)\}/)
  assert.doesNotMatch(chunk, /displayName:i\.name,contractLabels/)
})

test('injected chunk code works on its own and matches the source', async () => {
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8')
  const main = fs.readFileSync(path.join(DIST, 'assets', indexHtml.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = fs.readFileSync(path.join(DIST, 'assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]), 'utf8')
  const START = '/*hmc-portal:start*/'
  const END = '/*hmc-portal:end*/'
  const block = chunk.slice(chunk.indexOf(START) + START.length, chunk.indexOf(END))
  assert.equal(block, portal.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n'), 'run scripts/patch-main-portal-security.mjs')
  const injected = new Function(`${block}; return { hmcPortalMakeRecord, hmcPortalBuildFeed, hmcPortalSignIn }`)()
  const vault = { g1: await injected.hmcPortalMakeRecord('ZZZZ-9999', 'standalone check pass', FAST) }
  const feed = await injected.hmcPortalBuildFeed({ growers: [{ id: 'g1', name: 'Z', portalEnabled: true, portalAccessCode: 'ZZZZ-9999' }], company: COMPANY, keysByGrowerId: vault }, snapshotFor)
  await withServer(feed, async (base) => {
    const r = await injected.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'zzzz 9999', password: 'standalone check pass' })
    assert.equal(r.ok, true, r.message)
    assert.equal(r.snapshot.growerName, 'Z')
  })
})

test('plain-JS SHA-256, HMAC, PBKDF2 and ChaCha20 match the RFC vectors and Node crypto', () => {
  const nodeCrypto = require('node:crypto')
  const hex = (b) => Buffer.from(b).toString('hex')
  assert.equal(hex(portal.hmcPortalSha256(Buffer.from('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  for (let n = 0; n < 200; n += 1) {
    const b = nodeCrypto.randomBytes(n)
    assert.equal(hex(portal.hmcPortalSha256(b)), nodeCrypto.createHash('sha256').update(b).digest('hex'), `sha256 length ${n}`)
  }
  // RFC 4231 test case 2
  assert.equal(hex(portal.hmcPortalHmac(Buffer.from('Jefe'), Buffer.from('what do ya want for nothing?'))), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  for (const kl of [0, 20, 64, 65, 131]) {
    const k = nodeCrypto.randomBytes(kl)
    const m = nodeCrypto.randomBytes(77)
    assert.equal(hex(portal.hmcPortalHmac(k, m)), nodeCrypto.createHmac('sha256', k).update(m).digest('hex'))
  }
  for (const [pl, it] of [[0, 1], [5, 2], [24, 1000], [70, 4096]]) {
    const p = nodeCrypto.randomBytes(pl)
    const s = nodeCrypto.randomBytes(16)
    assert.equal(hex(portal.hmcPortalPbkdf2(p, s, it)), nodeCrypto.pbkdf2Sync(p, s, it, 32, 'sha256').toString('hex'))
  }
  // RFC 8439 section 2.4.2
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex')
  const nonce = Buffer.from('000000000000004a00000000', 'hex')
  const text = Buffer.from("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.")
  assert.equal(
    hex(portal.hmcPortalChacha20(key, nonce, text, 1)),
    '6e2e359a2568f98041ba0728dd0d6981e97e7aec1d4360c20a27afccfd9fae0bf91b65c5524733ab8f593dabcd62b3571639d624e65152ab8f530c359f0861d807ca0dbf500d6a6156a38e088a22b65e52bc514d16ccf806818ce91ab77937365af90bbf74a35be6b40b8eedf2785e42874d',
  )
  for (const n of [0, 1, 64, 65, 1000]) {
    const k = nodeCrypto.randomBytes(32)
    const iv = nodeCrypto.randomBytes(12)
    const d = nodeCrypto.randomBytes(n)
    const ref = nodeCrypto.createCipheriv('chacha20', k, Buffer.concat([Buffer.from([1, 0, 0, 0]), iv])).update(d)
    assert.equal(hex(portal.hmcPortalChacha20(k, iv, d, 1)), ref.toString('hex'))
  }
})

test('sealed snapshots: tampering is detected', async () => {
  const key = 'ab'.repeat(32)
  const sealed = await portal.hmcPortalEncrypt(key, { growerName: 'Jones Ranch', loads: [1, 2, 3] })
  assert.deepEqual(await portal.hmcPortalDecrypt(key, sealed.iv, sealed.ciphertext), { growerName: 'Jones Ranch', loads: [1, 2, 3] })
  const flip = (h, i) => h.slice(0, i) + (h[i] === '0' ? '1' : '0') + h.slice(i + 1)
  await assert.rejects(() => portal.hmcPortalDecrypt(key, sealed.iv, flip(sealed.ciphertext, 3)), /did not check out/)
  await assert.rejects(() => portal.hmcPortalDecrypt(key, flip(sealed.iv, 0), sealed.ciphertext), /did not check out/)
  await assert.rejects(() => portal.hmcPortalDecrypt('cd'.repeat(32), sealed.iv, sealed.ciphertext), /did not check out/)
})

test('sign-in works without Web Crypto (phones on the plain-HTTP LAN link)', async () => {
  const { feed } = await sampleFeed()
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  const getRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
  Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues }, configurable: true, writable: true })
  try {
    assert.equal(globalThis.crypto.subtle, undefined)
    await withServer(feed, async (base) => {
      const r = await portal.hmcPortalSignIn({ feedUrl: `${base}/api/feed`, code: 'K7QM-R2XD', password: 'k7qm-2xrd-9pfh' })
      assert.equal(r.ok, true, r.message)
      assert.equal(r.snapshot.growerName, 'Jones Ranch')
    })
    const rec = await portal.hmcPortalMakeRecord('ZZZZ9999', 'no web crypto here', FAST)
    Object.defineProperty(globalThis, 'crypto', real)
    assert.equal(await portal.hmcPortalDeriveKey('ZZZZ9999', 'no web crypto here', rec.salt, rec.iterations), rec.key, 'plain JS and Web Crypto agree')
  } finally {
    Object.defineProperty(globalThis, 'crypto', real)
  }
})

test('patch script is idempotent on the shipped bundles', () => {
  const dir = tmpDir()
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8')
  const main = indexHtml.match(/assets\/(main-[\w-]+\.js)/)[1]
  const growerJs = fs.readFileSync(path.join(DIST, 'grower.html'), 'utf8').match(/assets\/(grower-[\w-]+\.js)/)[1]
  const chunk = fs.readFileSync(path.join(DIST, 'assets', main), 'utf8').match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  const files = ['dist/index.html', 'dist/grower.html', `dist/assets/${main}`, `dist/assets/${growerJs}`, `dist/assets/${chunk}`, 'scripts/patch-main-portal-security.mjs', 'src/portal/portalSecurity.cjs']
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.copyFileSync(path.join(APP, f), path.join(dir, f))
  }
  const out = execFileSync(process.execPath, [path.join(dir, 'scripts/patch-main-portal-security.mjs')], { encoding: 'utf8' })
  assert.doesNotMatch(out, /^patched:/m, out)
  for (const f of files) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), fs.readFileSync(path.join(APP, f), 'utf8'), f)
})
