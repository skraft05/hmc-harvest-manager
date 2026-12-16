/**
 * Stripe webhook for Simple Harvest payments.
 *
 * A paid Checkout or invoice emails that customer an unlock code for the
 * computer on the payment. A declined or failed payment records the computer
 * as locked and does not email a code. The working screens lock when the
 * paid period is not covered, and they stay locked until a later success
 * emails a new code. This file never makes an owner code and never reads a
 * card number. The signing secret and the mail password stay in the
 * environment on the machine that runs scripts/stripe-webhook.mjs.
 */

'use strict'

const crypto = require('node:crypto')
const net = require('node:net')
const tls = require('node:tls')
const license = require('./demoLicense.cjs')

const TOLERANCE_MS = 5 * 60 * 1000
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const MAX_RENEWAL_YEARS = 40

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

function legacyUnlockCode(machineCode, plan, n, codeSecret) {
  const secret = String(codeSecret || process.env.LEGACY_UNLOCK_CODE_SECRET || '').trim()
  const normalized = license.normalizeCode(machineCode)
  if (!secret || !license.machineCodeOk(normalized)) return ''
  if (plan === 'owner') return groupCode(digestChars(`${secret}:owner:${normalized}`, 16))
  if (plan === 'onetime') return groupCode(digestChars(`${secret}:${normalized}`, 16))
  if (plan === 'monthly') {
    if (!Number.isInteger(n) || n < 1 || n > license.MONTHLY_MONTHS) return ''
    return `M${n}-${groupCode(digestChars(`${secret}:monthly:${n}:${normalized}`, 16))}`
  }
  if (plan === 'renewal') {
    if (!Number.isInteger(n) || n < 1 || n > MAX_RENEWAL_YEARS) return ''
    return `Y${n}-${groupCode(digestChars(`${secret}:renewal:${n}:${normalized}`, 16))}`
  }
  return ''
}

function blankStore() {
  return { seen: {}, computers: {} }
}

function verifyStripeSignature(rawBody, header, secret, now = Date.now()) {
  if (!secret || header == null || rawBody == null) return false
  let timestamp = ''
  const signatures = []
  for (const part of String(header).split(',')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (key === 't') timestamp = value
    else if (key === 'v1' && value) signatures.push(value)
  }
  const seconds = Number(timestamp)
  if (!timestamp || !signatures.length || !Number.isFinite(seconds)) return false
  if (Math.abs(now - seconds * 1000) > TOLERANCE_MS) return false
  const expected = crypto.createHmac('sha256', String(secret)).update(`${timestamp}.${rawBody}`).digest('hex')
  const expectedBuf = Buffer.from(expected)
  return signatures.some((signature) => {
    const given = Buffer.from(String(signature))
    return given.length === expectedBuf.length && crypto.timingSafeEqual(given, expectedBuf)
  })
}

function computerCode(raw) {
  const normalized = license.normalizeCode(raw)
  if (!license.machineCodeOk(normalized)) return ''
  return `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}-${normalized.slice(8, 12)}`
}

function customFieldCode(object) {
  for (const field of object?.custom_fields || []) {
    const label = `${field?.key || ''} ${field?.label?.custom || ''}`
    if (!/computer/i.test(label)) continue
    const value = field?.text?.value || field?.numeric?.value || field?.dropdown?.value || ''
    const code = computerCode(value)
    if (code) return code
  }
  return ''
}

function emailOf(object) {
  return String(object?.customer_details?.email || object?.customer_email || object?.receipt_email || '').trim()
}

function planOf(object) {
  const meta = String(object?.metadata?.plan || object?.subscription_details?.metadata?.plan || '').toLowerCase()
  if (meta === 'onetime' || meta === 'one_time' || meta === 'once') return 'onetime'
  if (meta === 'monthly') return 'monthly'
  if (meta === 'renewal' || meta === 'yearly') return 'renewal'
  const cents = Number(object?.amount_total ?? object?.amount_paid ?? object?.amount_due)
  if (cents === license.PURCHASE_PRICE_USD * 100) return 'onetime'
  if (cents === license.MONTHLY_PRICE_USD * 100) return 'monthly'
  if (cents === license.RENEWAL_PRICE_USD * 100) return 'renewal'
  return ''
}

function subscriptionId(object) {
  const sub = object?.subscription
  if (!sub) return ''
  return typeof sub === 'string' ? sub : sub.id || ''
}

function customerId(object) {
  const customer = object?.customer
  if (!customer) return ''
  return typeof customer === 'string' ? customer : customer.id || ''
}

function findComputer(object, store) {
  const direct = computerCode(object?.client_reference_id)
    || computerCode(object?.metadata?.computer_code)
    || computerCode(object?.metadata?.computerCode)
    || customFieldCode(object)
  if (direct) return direct
  const sub = subscriptionId(object)
  const customer = customerId(object)
  for (const [code, row] of Object.entries(store.computers || {})) {
    if (sub && row.subscriptionId === sub) return code
    if (customer && row.customerId === customer) return code
  }
  return ''
}

function ensure(store, code) {
  const row = store.computers[code] || { counted: {}, paidMonths: 0, renewalYears: 0, locked: false, plan: '', email: '' }
  row.counted = row.counted || {}
  store.computers[code] = row
  return row
}

function countOnce(row, key) {
  if (!key || row.counted[key]) return false
  row.counted[key] = true
  return true
}

function unlockFor(code, plan, n, codeSecret) {
  return legacyUnlockCode(code, plan, n, codeSecret)
}

function messageFor(code, unlock, plan, n) {
  const which = plan === 'monthly'
    ? `Monthly payment ${n} of ${license.MONTHLY_MONTHS}.`
    : plan === 'renewal'
      ? `Yearly update ${n}.`
      : 'One-time purchase.'
  return [
    'Your Simple Harvest payment was received.',
    '',
    which,
    `Computer: ${code}`,
    `Unlock code: ${unlock}`,
    '',
    'Type this code into Simple Harvest on that computer. It works on that computer only.',
  ].join('\n')
}

function grant(store, code, plan, object, countKey, codeSecret) {
  const row = ensure(store, code)
  const nextCount = plan === 'monthly'
    ? Math.min(license.MONTHLY_MONTHS, (row.paidMonths || 0) + 1)
    : plan === 'renewal'
      ? (row.renewalYears || 0) + 1
      : 0
  const unlock = unlockFor(code, plan, nextCount, codeSecret)
  if (!unlock || unlock === legacyUnlockCode(code, 'owner', 0, codeSecret)) return { action: 'ignore' }
  if (!countOnce(row, countKey)) return { action: 'ignore' }
  const email = emailOf(object) || row.email || ''
  if (!email) return { action: 'retry', message: 'The payment has no customer email.' }
  row.email = email
  const sub = subscriptionId(object)
  const customer = customerId(object)
  if (sub) row.subscriptionId = sub
  if (customer) row.customerId = customer
  row.plan = plan
  row.locked = false
  let n = 0
  if (plan === 'monthly') {
    row.paidMonths = nextCount
    n = row.paidMonths
  } else if (plan === 'renewal') {
    row.renewalYears = nextCount
    n = row.renewalYears
  }
  return {
    action: 'email',
    email: {
      to: email,
      subject: 'Simple Harvest unlock code',
      text: messageFor(code, unlock, plan, n),
      code: unlock,
    },
  }
}

function lockComputer(store, code) {
  const row = ensure(store, code)
  row.locked = true
  return { action: 'lock', computer: code }
}

function countKeyFor(event, object, plan) {
  const sub = subscriptionId(object)
  if (event.type === 'invoice.paid' && object.billing_reason === 'subscription_create' && sub) return `start:${sub}`
  if (event.type === 'invoice.paid') return `invoice:${object.id}`
  if ((event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') && sub && plan !== 'onetime') {
    return `start:${sub}`
  }
  if (object.id) return `session:${object.id}`
  return `event:${event.id}`
}

function applyStripeEvent(event, store, options = {}) {
  const base = store && typeof store === 'object' ? store : blankStore()
  const next = JSON.parse(JSON.stringify({ seen: {}, computers: {}, ...base }))
  next.seen = next.seen || {}
  next.computers = next.computers || {}
  if (!event?.id || !event.type) return { action: 'ignore', store: next, status: 200 }
  if (next.seen[event.id]) return { action: 'ignore', store: next, status: 200 }
  const object = event.data?.object || {}
  const paidSession = event.type === 'checkout.session.completed' && object.payment_status === 'paid'
  const success = paidSession || event.type === 'checkout.session.async_payment_succeeded' || event.type === 'invoice.paid'
  const failedSession = event.type === 'checkout.session.completed' && object.payment_status && object.payment_status !== 'paid'
  const failure = failedSession
    || event.type === 'checkout.session.async_payment_failed'
    || event.type === 'invoice.payment_failed'
    || event.type === 'payment_intent.payment_failed'
    || event.type === 'charge.failed'
  if (!success && !failure) return { action: 'ignore', store: next, status: 200 }
  const code = findComputer(object, next)
  if (!code) {
    next.seen[event.id] = true
    return { action: 'ignore', store: next, status: 200, reason: 'no computer' }
  }
  if (!success && failure) {
    next.seen[event.id] = true
    return { ...lockComputer(next, code), store: next, status: 200 }
  }
  const plan = planOf(object)
  if (!plan) {
    next.seen[event.id] = true
    return { action: 'ignore', store: next, status: 200, reason: 'no plan' }
  }
  const result = grant(next, code, plan, object, countKeyFor(event, object, plan), options.codeSecret)
  if (result.action === 'retry') return { ...result, store, status: 500 }
  next.seen[event.id] = true
  return { ...result, store: next, status: 200 }
}

function receiveStripeWebhook({ rawBody, signature, secret, store, now }) {
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '')
  if (!verifyStripeSignature(body, signature, secret, now)) return { action: 'reject', store, status: 400 }
  let event
  try {
    event = JSON.parse(body)
  } catch {
    return { action: 'reject', store, status: 400 }
  }
  return applyStripeEvent(event, store)
}

function smtpSend({ host, port, user, pass, from, to, subject, text, secure, starttls }) {
  if (!host) return Promise.reject(new Error('SMTP_HOST is not set, so the unlock code was not emailed.'))
  const portNum = Number(port) || 587
  const implicit = secure === true || portNum === 465
  const useStartTls = !implicit && starttls !== false
  const payload = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${String(subject || '').replace(/[\r\n]+/g, ' ')}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    String(text || '').replace(/^\./gm, '..'),
    '.',
  ].join('\r\n')
  return new Promise((resolve, reject) => {
    let buffer = ''
    let stage = 'greeting'
    let current = implicit
      ? tls.connect({ host, port: portNum, servername: host })
      : net.connect(portNum, host)
    const fail = (error) => {
      current.destroy()
      reject(error instanceof Error ? error : new Error(String(error)))
    }
    const send = (line) => current.write(`${line}\r\n`)
    const onData = (chunk) => {
      buffer += chunk.toString('utf8')
      let breakAt = buffer.indexOf('\n')
      while (breakAt >= 0) {
        const line = buffer.slice(0, breakAt).replace(/\r$/, '')
        buffer = buffer.slice(breakAt + 1)
        breakAt = buffer.indexOf('\n')
        if (line.length >= 4 && line[3] === '-') continue
        const code = Number(line.slice(0, 3))
        if (!advance(code)) return
      }
    }
    const listen = (socket) => {
      current = socket
      buffer = ''
      socket.on('data', onData)
      socket.on('error', fail)
    }
    function advance(code) {
      if (stage === 'greeting' && code === 220) {
        stage = 'ehlo'
        send(`EHLO simple-harvest`)
        return true
      }
      if (stage === 'ehlo' && code === 250) {
        if (useStartTls && !current.encrypted) {
          stage = 'starttls'
          send('STARTTLS')
          return true
        }
        if (user) {
          stage = 'auth'
          send('AUTH LOGIN')
          return true
        }
        stage = 'from'
        send(`MAIL FROM:<${from}>`)
        return true
      }
      if (stage === 'starttls' && code === 220) {
        const plain = current
        plain.removeAllListeners('data')
        plain.removeAllListeners('error')
        const wrapped = tls.connect({ socket: plain, servername: host })
        stage = 'ehlo'
        listen(wrapped)
        wrapped.once('secureConnect', () => send('EHLO simple-harvest'))
        return true
      }
      if (stage === 'auth' && code === 334) {
        stage = 'user'
        send(Buffer.from(String(user)).toString('base64'))
        return true
      }
      if (stage === 'user' && code === 334) {
        stage = 'pass'
        send(Buffer.from(String(pass || '')).toString('base64'))
        return true
      }
      if (stage === 'pass' && code === 235) {
        stage = 'from'
        send(`MAIL FROM:<${from}>`)
        return true
      }
      if (stage === 'from' && code === 250) {
        stage = 'rcpt'
        send(`RCPT TO:<${to}>`)
        return true
      }
      if (stage === 'rcpt' && code === 250) {
        stage = 'data'
        send('DATA')
        return true
      }
      if (stage === 'data' && code === 354) {
        stage = 'body'
        current.write(`${payload}\r\n`)
        return true
      }
      if (stage === 'body' && code === 250) {
        stage = 'quit'
        send('QUIT')
        current.end()
        resolve()
        return true
      }
      fail(new Error(`Mail server refused the unlock email (${code}).`))
      return false
    }
    listen(current)
  })
}

module.exports = {
  blankStore,
  legacyUnlockCode,
  verifyStripeSignature,
  computerCode,
  applyStripeEvent,
  receiveStripeWebhook,
  smtpSend,
}
