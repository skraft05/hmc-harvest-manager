'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const license = require('./demoLicense.cjs')
const hook = require('./stripeWebhook.cjs')

const SECRET = 'whsec_test_only'
const TEST_CODE_SECRET = 'test-legacy-code-secret'
const COMPUTER = license.machineCodeFromId('linux:webhook-test')
const OTHER = license.machineCodeFromId('win:another-computer')

function sign(body, secret = SECRET, seconds = 1_700_000_000) {
  const payload = `${seconds}.${body}`
  const digest = crypto.createHmac('sha256', secret).update(payload).digest('hex')
  return { header: `t=${seconds},v1=${digest}`, now: seconds * 1000 }
}

function session(extra = {}) {
  return {
    id: 'cs_test',
    object: 'checkout.session',
    payment_status: 'paid',
    client_reference_id: COMPUTER,
    customer_details: { email: 'buyer@example.com' },
    amount_total: license.PURCHASE_PRICE_USD * 100,
    metadata: { plan: 'onetime' },
    ...extra,
  }
}

function event(type, object, id = 'evt_1') {
  return { id, type, data: { object } }
}

function paid(store, ev) {
  return hook.applyStripeEvent(ev, store || hook.blankStore(), { codeSecret: TEST_CODE_SECRET })
}

test('a webhook signature must match and must be recent', () => {
  const body = '{"id":"evt_1"}'
  const signed = sign(body)
  assert.equal(hook.verifyStripeSignature(body, signed.header, SECRET, signed.now), true)
  assert.equal(hook.verifyStripeSignature(body, signed.header, 'other', signed.now), false)
  assert.equal(hook.verifyStripeSignature(body + ' ', signed.header, SECRET, signed.now), false)
  assert.equal(hook.verifyStripeSignature(body, signed.header, SECRET, signed.now + 10 * 60 * 1000), false)
  const received = hook.receiveStripeWebhook({ rawBody: body, signature: 't=1,v1=nope', secret: SECRET, store: hook.blankStore(), now: signed.now })
  assert.equal(received.status, 400)
})

test('a successful one-time payment emails that computer only, and not an owner code', () => {
  const result = paid(null, event('checkout.session.completed', session()))
  assert.equal(result.action, 'email')
  assert.equal(result.email.to, 'buyer@example.com')
  assert.equal(result.email.code, hook.legacyUnlockCode(COMPUTER, 'onetime', 0, TEST_CODE_SECRET))
  assert.notEqual(result.email.code, hook.legacyUnlockCode(COMPUTER, 'owner', 0, TEST_CODE_SECRET))
  assert.match(result.email.text, new RegExp(result.email.code))
  assert.equal(result.store.computers[COMPUTER].locked, false)
  assert.equal(result.store.computers[COMPUTER].plan, 'onetime')
  const again = paid(result.store, event('checkout.session.completed', session(), 'evt_1'))
  assert.equal(again.action, 'ignore')
})

test('a monthly payment emails the next month, and a failed payment locks without a code', () => {
  const first = session({
    id: 'cs_month',
    amount_total: license.MONTHLY_PRICE_USD * 100,
    metadata: { plan: 'monthly' },
    subscription: 'sub_1',
    customer: 'cus_1',
  })
  const opened = paid(null, event('checkout.session.completed', first, 'evt_open'))
  assert.equal(opened.email.code, hook.legacyUnlockCode(COMPUTER, 'monthly', 1, TEST_CODE_SECRET))
  const sameStart = paid(opened.store, event('invoice.paid', {
    id: 'in_1',
    billing_reason: 'subscription_create',
    subscription: 'sub_1',
    customer_email: 'buyer@example.com',
    amount_paid: license.MONTHLY_PRICE_USD * 100,
    metadata: { plan: 'monthly' },
  }, 'evt_invoice_create'))
  assert.equal(sameStart.action, 'ignore')
  assert.equal(sameStart.store.computers[COMPUTER].paidMonths, 1)

  const failed = paid(sameStart.store, event('invoice.payment_failed', {
    id: 'in_2',
    subscription: 'sub_1',
    customer_email: 'buyer@example.com',
  }, 'evt_fail'))
  assert.equal(failed.action, 'lock')
  assert.equal(failed.email, undefined)
  assert.equal(failed.store.computers[COMPUTER].locked, true)
  assert.equal(failed.store.computers[COMPUTER].paidMonths, 1)

  const next = paid(failed.store, event('invoice.paid', {
    id: 'in_3',
    billing_reason: 'subscription_cycle',
    subscription: 'sub_1',
    customer_email: 'buyer@example.com',
    amount_paid: license.MONTHLY_PRICE_USD * 100,
  }, 'evt_cycle'))
  assert.equal(next.action, 'email')
  assert.equal(next.email.code, hook.legacyUnlockCode(COMPUTER, 'monthly', 2, TEST_CODE_SECRET))
  assert.notEqual(next.email.code, hook.legacyUnlockCode(OTHER, 'monthly', 2, TEST_CODE_SECRET))
  assert.equal(next.store.computers[COMPUTER].locked, false)
})

test('a renewal payment emails a year code and a decline does not', () => {
  const opened = paid(null, event('checkout.session.completed', session({
    amount_total: license.RENEWAL_PRICE_USD * 100,
    metadata: { plan: 'renewal' },
    subscription: 'sub_year',
  }), 'evt_year'))
  assert.equal(opened.email.code, hook.legacyUnlockCode(COMPUTER, 'renewal', 1, TEST_CODE_SECRET))
  const declined = paid(opened.store, event('checkout.session.async_payment_failed', {
    id: 'cs_declined',
    client_reference_id: OTHER,
    customer_details: { email: 'other@example.com' },
    metadata: { plan: 'renewal' },
  }, 'evt_declined'))
  assert.equal(declined.action, 'lock')
  assert.equal(declined.store.computers[OTHER].locked, true)
  assert.equal(declined.store.computers[COMPUTER].locked, false)
})

test('a payment with no computer code does not email, and the source has no secret', () => {
  const result = paid(null, event('checkout.session.completed', session({ client_reference_id: '', metadata: { plan: 'onetime' }, custom_fields: [] })))
  assert.equal(result.action, 'ignore')
  assert.equal(result.reason, 'no computer')
  const custom = paid(null, event('checkout.session.completed', session({
    client_reference_id: '',
    custom_fields: [{ key: 'computercode', label: { custom: 'Computer code' }, text: { value: COMPUTER } }],
  }), 'evt_custom'))
  assert.equal(custom.email.code, hook.legacyUnlockCode(COMPUTER, 'onetime', 0, TEST_CODE_SECRET))
  const src = fs.readFileSync(path.join(__dirname, 'stripeWebhook.cjs'), 'utf8')
  assert.doesNotMatch(src, /sk_live|sk_test|whsec_[A-Za-z0-9]{8,}/)
  const script = fs.readFileSync(path.join(__dirname, '../scripts/stripe-webhook.mjs'), 'utf8')
  assert.doesNotMatch(script, /sk_live|sk_test|whsec_/)
})

test('the mailer sends the unlock code to a local mail server', async () => {
  const received = []
  const server = net.createServer((socket) => {
    socket.write('220 ready\r\n')
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      let breakAt = buffer.indexOf('\n')
      while (breakAt >= 0) {
        const line = buffer.slice(0, breakAt).replace(/\r$/, '')
        buffer = buffer.slice(breakAt + 1)
        breakAt = buffer.indexOf('\n')
        received.push(line)
        if (line.startsWith('EHLO')) socket.write('250 ok\r\n')
        else if (line.startsWith('AUTH')) socket.write('334 go\r\n')
        else if (line === Buffer.from('buyer').toString('base64')) socket.write('334 pw\r\n')
        else if (line === Buffer.from('secret').toString('base64')) socket.write('235 ok\r\n')
        else if (line.startsWith('MAIL')) socket.write('250 ok\r\n')
        else if (line.startsWith('RCPT')) socket.write('250 ok\r\n')
        else if (line === 'DATA') socket.write('354 go\r\n')
        else if (line === '.') socket.write('250 queued\r\n')
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await hook.smtpSend({
    host: '127.0.0.1',
    port: address.port,
    user: 'buyer',
    pass: 'secret',
    from: 'harvest@example.com',
    to: 'buyer@example.com',
    subject: 'Simple Harvest unlock code',
    text: 'Unlock code: ABCD',
    starttls: false,
  })
  server.close()
  assert.ok(received.some((line) => line.includes('Unlock code: ABCD')))
  assert.ok(received.some((line) => line.startsWith('To: buyer@example.com')))
})
