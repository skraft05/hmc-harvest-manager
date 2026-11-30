const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const license = require('./demoLicense.cjs')

const DAY = license.DAY_MS
const START = new Date('2026-01-01T00:00:00.000Z')
const MACHINE = 'win:TEST-MACHINE'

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

function opts(now, machineId = MACHINE) {
  return { now, machineId, readPlatformId: () => { throw new Error('platform id should not be read') } }
}

test('the purchase price lives in one constant', () => {
  assert.equal(license.PURCHASE_PRICE_USD, 4000)
  assert.equal(license.DEMO_DAYS, 30)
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
  assert.equal(
    license.monthlyLapseMessage(),
    'A monthly payment is due. Simple Harvest is $500 a month for 12 months. This computer stays locked until the payments are current.',
  )
  assert.equal(
    license.renewalLapseMessage(),
    'The yearly update payment is due. Simple Harvest is $1,000 a year. This computer stays locked until it is paid.',
  )
  const src = fs.readFileSync(path.join(__dirname, 'demoLicense.cjs'), 'utf8')
  assert.deepEqual(src.match(/4000/g), ['4000'])
  assert.deepEqual(src.match(/MONTHLY_PRICE_USD = 500/g), ['MONTHLY_PRICE_USD = 500'])
  assert.deepEqual(src.match(/MONTHLY_MONTHS = 12/g), ['MONTHLY_MONTHS = 12'])
  assert.deepEqual(src.match(/RENEWAL_PRICE_USD = 1000/g), ['RENEWAL_PRICE_USD = 1000'])
  const paymentUrls = [
    'https://buy.stripe.com/4gM14n7vd0Wxfhz4xQc3m03',
    'https://buy.stripe.com/00wbJ19DleNn4CVc0ic3m04',
    'https://buy.stripe.com/cNi14n3eX34Ffhze8qc3m05',
  ]
  assert.deepEqual(
    [license.ONE_TIME_PAYMENT_URL, license.MONTHLY_PAYMENT_URL, license.RENEWAL_PAYMENT_URL],
    paymentUrls,
  )
  const withoutLinks = paymentUrls.reduce((text, url) => text.replaceAll(url, ''), src)
  assert.doesNotMatch(withoutLinks, /stripe|fetch\(|sk_live|sk_test/i)
  assert.doesNotMatch(withoutLinks, /https?:\/\//)
  assert.doesNotMatch(src, /\/test_/)
  for (const url of paymentUrls) assert.equal(license.isConfiguredPaymentLink(url), true)
  const script = fs.readFileSync(path.join(__dirname, '../scripts/make-unlock-code.mjs'), 'utf8')
  assert.doesNotMatch(script, /4000/)
  const links = license.payLinks()
  assert.deepEqual(links.map((item) => item.url), paymentUrls)
  assert.equal(links[0].label, '$4,000 once')
  assert.equal(links[1].label, '$500 a month for 12 months')
  assert.equal(links[2].label, '$1,000 a year for updates')
  assert.equal(links[2].renewal, true)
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
  assert.equal(license.isConfiguredPaymentLink(once), false)
  assert.equal(license.isConfiguredPaymentLink(''), false)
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

  const later = license.readStatus(dir, opts(at(0, 60 * 60 * 1000)))
  assert.equal(later.daysLeft, 30)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())

  const nextDay = license.readStatus(dir, opts(at(1)))
  assert.equal(nextDay.daysLeft, 29)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())
})

test('the demo locks when 30 days have passed', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(START))
  const lastDay = license.readStatus(dir, opts(at(29)))
  assert.equal(lastDay.demo, true)
  assert.equal(lastDay.daysLeft, 1)
  const stillOpen = license.readStatus(dir, opts(at(30, -1)))
  assert.equal(stillOpen.locked, false)
  assert.equal(stillOpen.daysLeft, 1)
  const ended = license.readStatus(dir, opts(at(30)))
  assert.equal(ended.locked, true)
  assert.equal(ended.demo, false)
  assert.equal(ended.daysLeft, 0)
  assert.equal(ended.lockMessage, license.lockMessage())
  assert.equal(savedEntry(dir).startedAt, START.toISOString())
})

test('setting the clock back does not extend the demo', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(START))
  const day10 = license.readStatus(dir, opts(at(10)))
  assert.equal(day10.daysLeft, 20)
  const backed = license.readStatus(dir, opts(at(2)))
  assert.equal(backed.daysLeft, 20)
  assert.equal(backed.locked, false)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())
  assert.equal(savedEntry(dir).lastSeenAt, at(10).toISOString())

  license.readStatus(dir, opts(at(30)))
  const afterExpiry = license.readStatus(dir, opts(at(5)))
  assert.equal(afterExpiry.locked, true)
  assert.equal(afterExpiry.daysLeft, 0)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())
})

test('a recorded first-launch date is not replaced', () => {
  const dir = freshDir()
  const started = at(-40).toISOString()
  license.readStatus(dir, opts(at(-40)))
  fs.writeFileSync(
    path.join(dir, 'notes.txt'),
    'leave this',
  )
  const file = readLicense(dir)
  file.note = 'leave this'
  fs.writeFileSync(path.join(dir, license.LICENSE_FILE), JSON.stringify(file))
  const status = license.readStatus(dir, opts(START))
  assert.equal(status.locked, true)
  assert.equal(status.demo, false)
  assert.equal(savedEntry(dir).startedAt, started)
  assert.equal(readLicense(dir).note, 'leave this')
  const again = license.readStatus(dir, opts(at(1)))
  assert.equal(again.locked, true)
  assert.equal(savedEntry(dir).startedAt, started)
  assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'leave this')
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

test('purchase codes are offline, stable, and tied to one computer', () => {
  const code = license.machineCodeFromId(MACHINE)
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){2}$/)
  const purchase = license.unlockCodeForMachine(code)
  assert.match(purchase, /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3}$/)
  assert.equal(license.unlockCodeForMachine(`  ${code.toLowerCase()}  `), purchase)
  assert.equal(license.unlockCodeForMachine('not a code'), '')
  assert.notEqual(license.machineCodeFromId('mac:OTHER'), code)
  assert.notEqual(license.unlockCodeForMachine(license.machineCodeFromId('mac:OTHER')), purchase)
})

test('a matching purchase code unlocks that computer for good', () => {
  const dir = freshDir()
  fs.writeFileSync(path.join(dir, 'harvest.json'), '{"loads":[1]}\n')
  const harvest = fs.readFileSync(path.join(dir, 'harvest.json'))
  license.readStatus(dir, opts(START))
  const machineCode = license.machineCodeFromId(MACHINE)
  const purchase = license.unlockCodeForMachine(machineCode)
  const typed = purchase.toLowerCase().replace(/-/g, ' ')
  const opened = license.unlock(dir, typed, opts(at(40)))
  assert.equal(opened.ok, true)
  assert.equal(opened.status.unlocked, true)
  assert.equal(opened.status.locked, false)
  assert.equal(opened.status.daysLeft, null)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())
  assert.equal(fs.readFileSync(path.join(dir, 'harvest.json')).equals(harvest), true)

  const still = license.readStatus(dir, opts(at(2)))
  assert.equal(still.unlocked, true)
  assert.equal(still.locked, false)
  const again = license.unlock(dir, purchase, opts(at(80)))
  assert.equal(again.ok, true)
  assert.equal(savedEntry(dir).startedAt, START.toISOString())
})

test('a wrong code or another computer does not unlock, and typed notes stay', () => {
  const dir = freshDir()
  license.readStatus(dir, opts(START))
  const file = path.join(dir, license.LICENSE_FILE)
  const saved = readLicense(dir)
  saved.buyerNote = 'call tomorrow'
  fs.writeFileSync(file, JSON.stringify(saved))
  const before = fs.readFileSync(file, 'utf8')
  const wrong = license.unlock(dir, 'ZZZZ-ZZZZ-ZZZZ-ZZZZ', opts(at(30)))
  assert.equal(wrong.ok, false)
  assert.equal(wrong.status.locked, true)
  assert.match(wrong.message, /does not match this computer/)
  const afterWrong = savedEntry(dir)
  assert.equal(afterWrong.startedAt, START.toISOString())
  assert.equal(afterWrong.lastSeenAt, at(30).toISOString())
  assert.equal(readLicense(dir).buyerNote, 'call tomorrow')
  assert.equal(afterWrong.unlockCode, '')
  assert.notEqual(fs.readFileSync(file, 'utf8'), before)

  const other = license.unlockCodeForMachine(license.machineCodeFromId('mac:OTHER'))
  const rejected = license.unlock(dir, other, opts(at(31)))
  assert.equal(rejected.ok, false)
  assert.equal(savedEntry(dir).unlockCode, '')
  assert.equal(readLicense(dir).buyerNote, 'call tomorrow')

  const purchase = license.unlockCodeForMachine(license.machineCodeFromId(MACHINE))
  assert.equal(license.unlock(dir, purchase, opts(at(31))).ok, true)
  const copyDir = freshDir()
  fs.copyFileSync(file, path.join(copyDir, license.LICENSE_FILE))
  const copied = license.readStatus(copyDir, opts(at(1), 'mac:OTHER-COMPUTER'))
  assert.equal(copied.unlocked, false)
  assert.equal(copied.locked, true)
  assert.equal(copied.demo, false)
  assert.equal(copied.daysLeft, 0)
  assert.equal(copied.lockMessage, license.moveLockMessage())
  assert.notEqual(savedEntry(copyDir, 'mac:OTHER-COMPUTER').startedAt, START.toISOString())
  const backHome = license.readStatus(copyDir, opts(at(31), MACHINE))
  assert.equal(backHome.unlocked, true)
  assert.equal(savedEntry(copyDir, MACHINE).startedAt, START.toISOString())
  assert.equal(readLicense(copyDir).buyerNote, 'call tomorrow')
  assert.equal(license.unlock(copyDir, purchase, opts(at(1), 'mac:OTHER-COMPUTER')).ok, false)
  assert.equal(savedEntry(copyDir, 'mac:OTHER-COMPUTER').unlockCode, '')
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
  const dir = freshDir()
  const status = license.readStatus(dir, {
    now: START,
    readPlatformId: () => `win:${guid}`,
  })
  assert.equal(status.machineCode, license.machineCodeFromId(`win:${guid}`))
  assert.ok(savedEntry(dir, `win:${guid}`))
  assert.equal(license.parseLinuxMachineId('ABCDEF0123456789abcdef0123456789\n'), 'abcdef0123456789abcdef0123456789')
  const again = license.readStatus(dir, { now: at(3), readPlatformId: () => `win:${guid}` })
  assert.equal(again.machineCode, status.machineCode)
  assert.equal(savedEntry(dir, `win:${guid}`).startedAt, START.toISOString())
  const other = license.readStatus(dir, { now: at(3), readPlatformId: () => 'linux:0123456789abcdef0123456789abcdef' })
  assert.equal(other.unlocked, false)
  assert.equal(other.demo, false)
  assert.equal(other.locked, true)
  assert.equal(savedEntry(dir, `win:${guid}`).startedAt, START.toISOString())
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
  assert.equal(savedEntry(dir).startedAt, at(30).toISOString())
})

test('a one-time purchase locks when the anniversary is unpaid', () => {
  const dir = freshDir()
  const machineCode = license.machineCodeFromId(MACHINE)
  const purchase = license.unlockCodeForMachine(machineCode)
  const opened = license.unlock(dir, purchase, opts(START))
  assert.equal(opened.ok, true)
  assert.equal(opened.status.plan, 'onetime')
  assert.equal(opened.status.paidInFull, true)
  assert.equal(opened.status.unlocked, true)
  const before = license.readStatus(dir, opts(new Date('2026-12-31T23:59:59.999Z')))
  assert.equal(before.unlocked, true)
  assert.equal(before.locked, false)
  const due = license.readStatus(dir, opts(new Date('2027-01-01T00:00:00.000Z')))
  assert.equal(due.unlocked, false)
  assert.equal(due.locked, true)
  assert.equal(due.lockMessage, license.renewalLapseMessage())
  const setback = license.readStatus(dir, opts(new Date('2026-06-01T00:00:00.000Z')))
  assert.equal(setback.locked, true)
  assert.equal(setback.unlocked, false)
  const renewed = license.unlock(dir, license.renewalCodeForMachine(machineCode, 1), opts(new Date('2027-01-01T00:00:00.000Z')))
  assert.equal(renewed.ok, true)
  assert.equal(renewed.status.unlocked, true)
  assert.equal(renewed.status.renewalYears, 1)
  const nextDue = license.readStatus(dir, opts(new Date('2028-01-01T00:00:00.000Z')))
  assert.equal(nextDue.locked, true)
  assert.equal(nextDue.lockMessage, license.renewalLapseMessage())
  const yearTwo = license.unlock(dir, license.renewalCodeForMachine(machineCode, 2), opts(new Date('2028-01-01T00:00:00.000Z')))
  assert.equal(yearTwo.ok, true)
  assert.equal(yearTwo.status.unlocked, true)
  const early = license.unlock(freshDir(), license.renewalCodeForMachine(machineCode, 1), opts(START))
  assert.equal(early.ok, false)
  assert.match(early.message, /not paid in full yet/)
})

test('a monthly plan locks when a payment lapses and unlocks when it is current', () => {
  const dir = freshDir()
  const machineCode = license.machineCodeFromId(MACHINE)
  const first = license.unlock(dir, license.monthlyCodeForMachine(machineCode, 1), opts(START))
  assert.equal(first.ok, true)
  assert.equal(first.status.plan, 'monthly')
  assert.equal(first.status.paidInFull, false)
  assert.equal(first.status.unlocked, true)
  assert.equal(first.status.paidMonths, 1)
  const still = license.readStatus(dir, opts(new Date('2026-01-31T23:59:59.999Z')))
  assert.equal(still.unlocked, true)
  const lapse = license.readStatus(dir, opts(new Date('2026-02-01T00:00:00.000Z')))
  assert.equal(lapse.locked, true)
  assert.equal(lapse.unlocked, false)
  assert.equal(lapse.demo, false)
  assert.equal(lapse.lockMessage, license.monthlyLapseMessage())
  const setback = license.readStatus(dir, opts(new Date('2026-01-15T00:00:00.000Z')))
  assert.equal(setback.locked, true)
  const monthTwo = license.unlock(dir, license.monthlyCodeForMachine(machineCode, 2), opts(new Date('2026-02-01T00:00:00.000Z')))
  assert.equal(monthTwo.ok, true)
  assert.equal(monthTwo.status.unlocked, true)
  assert.equal(monthTwo.status.paidMonths, 2)
  const earlier = license.unlock(dir, license.monthlyCodeForMachine(machineCode, 1), opts(new Date('2026-02-15T00:00:00.000Z')))
  assert.equal(earlier.ok, false)
  assert.match(earlier.message, /earlier month/)
  const notYet = license.unlock(dir, license.renewalCodeForMachine(machineCode, 1), opts(new Date('2026-02-15T00:00:00.000Z')))
  assert.equal(notYet.ok, false)
  assert.match(notYet.message, /not paid in full/)
  const other = license.unlock(dir, license.monthlyCodeForMachine(license.machineCodeFromId('mac:OTHER'), 6), opts(new Date('2026-03-01T00:00:00.000Z')))
  assert.equal(other.ok, false)
  assert.equal(savedEntry(dir).paidMonths, 2)
  const full = license.unlock(dir, license.monthlyCodeForMachine(machineCode, 12), opts(new Date('2026-06-01T00:00:00.000Z')))
  assert.equal(full.ok, true)
  assert.equal(full.status.paidInFull, true)
  assert.equal(full.status.unlocked, true)
  const tooSoon = license.unlock(dir, license.renewalCodeForMachine(machineCode, 1), opts(new Date('2026-06-01T00:00:00.000Z')))
  assert.equal(tooSoon.ok, true)
  assert.equal(tooSoon.status.renewalYears, 1)
  const anniversary = license.readStatus(dir, opts(new Date('2028-01-01T00:00:00.000Z')))
  assert.equal(anniversary.locked, true)
  assert.equal(anniversary.paidInFull, true)
  assert.equal(anniversary.lockMessage, license.renewalLapseMessage())
  const renewed = license.unlock(dir, license.renewalCodeForMachine(machineCode, 2), opts(new Date('2028-01-01T00:00:00.000Z')))
  assert.equal(renewed.ok, true)
  assert.equal(renewed.status.unlocked, true)
})

test('an owner unlock is not on a payment plan', () => {
  const dir = freshDir()
  const machineCode = license.machineCodeFromId(MACHINE)
  const opened = license.unlock(dir, license.ownerCodeForMachine(machineCode), opts(START))
  assert.equal(opened.ok, true)
  assert.equal(opened.status.plan, 'owner')
  assert.equal(opened.status.unlocked, true)
  const later = license.readStatus(dir, opts(new Date('2030-01-01T00:00:00.000Z')))
  assert.equal(later.unlocked, true)
  assert.equal(later.locked, false)
  assert.equal(later.plan, 'owner')
  const monthly = license.unlock(dir, license.monthlyCodeForMachine(machineCode, 1), opts(later.lastSeenAt))
  assert.equal(monthly.ok, false)
  assert.match(monthly.message, /not on a payment plan/)
  const renewal = license.unlock(dir, license.renewalCodeForMachine(machineCode, 1), opts(later.lastSeenAt))
  assert.equal(renewal.ok, false)
  assert.match(renewal.message, /not on a payment plan/)
  assert.equal(license.readStatus(dir, opts(new Date('2031-01-01T00:00:00.000Z'))).unlocked, true)

  const legacyDir = freshDir()
  const code = license.unlockCodeForMachine(machineCode)
  const entry = {
    startedAt: START.toISOString(),
    lastSeenAt: START.toISOString(),
    unlockCode: code,
    moved: false,
  }
  entry.seal = license.legacySealFor(MACHINE, entry)
  fs.writeFileSync(path.join(legacyDir, license.LICENSE_FILE), JSON.stringify({ buyerNote: 'keep', byMachine: { [MACHINE]: entry } }))
  const kept = license.readStatus(legacyDir, opts(new Date('2028-06-01T00:00:00.000Z')))
  assert.equal(kept.unlocked, true)
  assert.equal(kept.plan, 'owner')
  assert.equal(readLicense(legacyDir).buyerNote, 'keep')
})

test('editing the paid months does not extend the plan', () => {
  const dir = freshDir()
  const machineCode = license.machineCodeFromId(MACHINE)
  license.unlock(dir, license.monthlyCodeForMachine(machineCode, 1), opts(START))
  const file = readLicense(dir)
  file.byMachine[MACHINE].paidMonths = 12
  fs.writeFileSync(path.join(dir, license.LICENSE_FILE), JSON.stringify(file))
  const status = license.readStatus(dir, opts(new Date('2026-03-01T00:00:00.000Z')))
  assert.equal(status.locked, true)
  assert.equal(status.demo, false)
  assert.equal(status.unlocked, false)
  assert.equal(savedEntry(dir).paidMonths, 12)
})

test('a monthly plan does not move with the company data', () => {
  const source = freshDir()
  const machineCode = license.machineCodeFromId(MACHINE)
  license.unlock(source, license.monthlyCodeForMachine(machineCode, 3), opts(START))
  const copyDir = freshDir()
  fs.copyFileSync(path.join(source, license.LICENSE_FILE), path.join(copyDir, license.LICENSE_FILE))
  const copied = license.readStatus(copyDir, opts(START, 'mac:OTHER-COMPUTER'))
  assert.equal(copied.unlocked, false)
  assert.equal(copied.locked, true)
  assert.equal(copied.demo, false)
  assert.equal(copied.lockMessage, license.moveLockMessage())
  assert.equal(license.readStatus(source, opts(START)).unlocked, true)
  const kept = license.markDataMove(source, opts(new Date('2026-02-01T00:00:00.000Z')))
  assert.equal(kept.unlocked, true)
  assert.equal(kept.plan, 'monthly')
  assert.equal(kept.paidMonths, 3)
})

test('the plan scripts print a code for this computer only', () => {
  const machineCode = license.machineCodeFromId(MACHINE)
  const cwd = path.join(__dirname, '..')
  const monthly = spawnSync(process.execPath, ['scripts/make-monthly-code.mjs', machineCode, '4'], { cwd, encoding: 'utf8' })
  assert.equal(monthly.status, 0, monthly.stderr)
  assert.equal(monthly.stdout.trim(), license.monthlyCodeForMachine(machineCode, 4))
  const renewal = spawnSync(process.execPath, ['scripts/make-renewal-code.mjs', machineCode, '2'], { cwd, encoding: 'utf8' })
  assert.equal(renewal.status, 0, renewal.stderr)
  assert.equal(renewal.stdout.trim(), license.renewalCodeForMachine(machineCode, 2))
  const owner = spawnSync(process.execPath, ['scripts/make-unlock-code.mjs', '--owner', machineCode], { cwd, encoding: 'utf8' })
  assert.equal(owner.status, 0, owner.stderr)
  assert.equal(owner.stdout.trim(), license.ownerCodeForMachine(machineCode))
  for (const script of ['make-monthly-code.mjs', 'make-renewal-code.mjs', 'make-unlock-code.mjs']) {
    const src = fs.readFileSync(path.join(cwd, 'scripts', script), 'utf8')
    assert.doesNotMatch(src, /4000|500|1000/)
  }
})

test('the unlock script prints the code for a computer code', () => {
  const machineCode = license.machineCodeFromId(MACHINE)
  const ran = spawnSync(process.execPath, ['scripts/make-unlock-code.mjs', machineCode], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
  })
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.stdout.trim(), license.unlockCodeForMachine(machineCode))
  const help = spawnSync(process.execPath, ['scripts/make-unlock-code.mjs', '--help'], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
  })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /make-unlock-code\.mjs/)
  assert.match(help.stdout, /The demo has ended\. Purchase Simple Harvest for \$4,000/)
})

test('the page status line and the lock screen are in the built window', () => {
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
  assert.ok(!bundle.includes('className:`nav-foot`'), 'status block is not in the sidebar')
  assert.ok(!bundle.includes('nav-version`,children:Nn'), 'copyright is not in the sidebar')
  assert.ok(bundle.includes('1 day left'))
  assert.ok(bundle.includes('days left'))
  assert.ok(bundle.includes('This computer: '))
  assert.ok(bundle.includes('s.lockMessage'))
  assert.ok(bundle.includes('demoLicenseStatus'))
  assert.ok(bundle.includes('demoLicenseUnlock'))
  assert.ok(!bundle.includes('$4,000'))
  assert.ok(!bundle.includes('Purchase Simple Harvest for $'))
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  assert.match(main, /const USER_DATA_DIR_NAME = 'hmc-harvest-manager'/)
  assert.match(main, /demoLicense\.register\(\{/)
  assert.match(main, /openExternal: \(url\) => shell\.openExternal\(url\)/)
  const preload = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8')
  assert.match(preload, /demoLicenseStatus:/)
  assert.match(preload, /demoLicenseUnlock:/)
  assert.match(preload, /openPaymentLink:/)
  assert.match(preload, /companyExport:/)
  assert.match(preload, /companyImport:/)
  assert.ok(bundle.includes('Export company data'))
  assert.ok(bundle.includes('Import company data'))
  assert.ok(bundle.includes('The license does not come with it.'))
  assert.ok(bundle.includes('__hmcPayLine'))
  assert.ok(bundle.includes('openPaymentLink'))
  assert.ok(bundle.includes('s.payLinks'))
  assert.ok(!bundle.includes('$500'))
  assert.ok(!bundle.includes('$1,000'))
})
