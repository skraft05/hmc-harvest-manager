/**
 * Sends a saved question, or a report from the desktop app, by SMTP. Settings
 * come from the environment. The recipient is the address the caller passes in:
 * the site reads it from its QUESTION_ALERT_ADDRESS secret for a question and
 * from its REPORT_TO_ADDRESS secret for a report. No address is kept in this
 * file. If the settings or the address are missing, this does nothing. It never
 * prints them.
 */
import net from 'node:net'
import tls from 'node:tls'

export function mailSettings(env = process.env, to = '') {
  const host = oneLine(env.SMTP_HOST)
  const portText = oneLine(env.SMTP_PORT)
  const user = oneLine(env.SMTP_USER)
  const from = oneLine(env.MAIL_FROM)
  const pass = typeof env.SMTP_PASS === 'string' ? env.SMTP_PASS : ''
  if (!host || !portText || !user || !pass || !from) return null
  if (/[\r\n\0]/.test(pass)) return null
  const port = Number(portText)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  if (!mailbox(from)) return null
  if (!mailbox(to)) return null
  return { host, port, user, pass, from, to }
}

export function sendQuestionMail(message, options = {}) {
  return sendMail(mailSettings(options.env ?? process.env, typeof options.to === 'string' ? options.to : ''), message, options)
}

export function sendReportMail(message, options = {}) {
  return sendMail(mailSettings(options.env ?? process.env, typeof options.to === 'string' ? options.to : ''), { ...message, report: true }, options)
}

export function sendTrialMail(signup, options = {}) {
  const stage = options.stage || signup?.stage || 'completed'
  return sendMail(mailSettings(options.env ?? process.env, typeof options.to === 'string' ? options.to : ''), { ...signup, trial: true, stage }, options)
}

export function sendLicenseCredentialsMail(details, options = {}) {
  return sendMail(
    mailSettings(options.env ?? process.env, typeof options.to === 'string' ? options.to : ''),
    { ...details, licenseCredentials: true },
    options,
  )
}

async function sendMail(settings, message, options) {
  if (!settings) return { sent: false }
  const timeoutMs = options.timeoutMs ?? 8000
  let socket
  try {
    await withTimeout(timeoutMs, (async () => {
      const opened = settings.port === 465
        ? await openTls(settings, options.tls)
        : await openPlain(settings)
      socket = opened.socket
      await deliver(opened, settings, message, options)
    })())
  } finally {
    socket?.destroy()
  }
  return { sent: true }
}

async function deliver(opened, settings, message, options) {
  let socket = opened.socket
  let io = opened.io
  await expectCode(io, 220)
  let caps = await ehlo(io, socket)
  if (!socket.encrypted) {
    if (!caps.some((line) => line.toUpperCase().includes('STARTTLS'))) throw new Error('mail unavailable')
    await command(io, socket, 'STARTTLS', 220)
    io.stop()
    const secure = await openTls(settings, options.tls, socket)
    socket = secure.socket
    io = secure.io
    caps = await ehlo(io, socket)
  }
  if (!caps.some((line) => line.toUpperCase().includes('AUTH'))) throw new Error('mail unavailable')
  await command(io, socket, 'AUTH LOGIN', 334)
  await command(io, socket, Buffer.from(settings.user).toString('base64'), 334)
  await command(io, socket, Buffer.from(settings.pass).toString('base64'), 235)
  await command(io, socket, `MAIL FROM:<${settings.from}>`, 250)
  await command(io, socket, `RCPT TO:<${settings.to}>`, 250)
  await command(io, socket, 'DATA', 354)
  socket.write(messageBytes(settings, message))
  await expectCode(io, 250)
  await command(io, socket, 'QUIT', 221).catch(() => {})
}

function messageBytes(settings, message) {
  if (message && message.report) return reportBytes(settings, message)
  if (message && message.trial) return trialBytes(settings, message)
  if (message && message.licenseCredentials) return licenseCredentialsBytes(settings, message)
  const name = oneLine(message?.name) || 'No name given'
  const text = String(message?.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const body = [`Name: ${name}`, '', text, ''].join('\n')
  const stuffed = body.split('\n').map((line) => (line.startsWith('.') ? `.${line}` : line)).join('\r\n')
  return [
    `From: ${settings.from}`,
    `To: ${settings.to}`,
    'Subject: New question on the Simple Harvest site',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    `Date: ${new Date().toUTCString()}`,
    '',
    stuffed,
    '.',
    '',
  ].join('\r\n')
}

function reportBytes(settings, message) {
  const subject = oneLine(message.subject).replace(/[^\x20-\x7e]/g, '?').slice(0, 100) || 'Report'
  const version = oneLine(message.version).replace(/[^\x20-\x7e]/g, '?').slice(0, 40)
  const text = String(message.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const body = [`Sent by the HMC Harvest Manager desktop app${version ? ` ${version}` : ''}.`, '', text, ''].join('\n')
  const encoded = (Buffer.from(body, 'utf8').toString('base64').match(/.{1,76}/g) || []).join('\r\n')
  return [
    `From: ${settings.from}`,
    `To: ${settings.to}`,
    `Subject: Simple Harvest report: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    `Date: ${new Date().toUTCString()}`,
    '',
    encoded,
    '.',
    '',
  ].join('\r\n')
}

function trialBytes(settings, signup) {
  const fullName = oneLine(signup.fullName || signup.full_name) || 'Unknown'
  const company = oneLine(signup.companyName || signup.company_name) || 'Unknown'
  const address = oneLine(signup.address) || ''
  const email = oneLine(signup.email) || ''
  const phone = oneLine(signup.phone) || ''
  const skipTrial = Boolean(signup.skipTrial || signup.skip_trial)
  const plan = signup.plan === 'onetime'
    ? (skipTrial ? '$4,000 one-time (immediate, trial skipped)' : '$4,000 one-time (after 30-day trial)')
    : signup.plan === 'monthly'
      ? (skipTrial ? '$500/month for 12 months (immediate, trial skipped)' : '$500/month for 12 months (after 30-day trial)')
      : oneLine(signup.plan)
  const platform = signup.platform === 'mac'
    ? 'Mac'
    : signup.platform === 'windows'
      ? 'Windows'
      : oneLine(signup.platform)
  const safeSubjectCompany = company.replace(/[^\x20-\x7e]/g, '?').slice(0, 80)
  const isLead = signup.stage === 'lead'
  const subject = isLead
    ? `Simple Harvest trial lead (checkout started): ${safeSubjectCompany}`
    : (skipTrial
      ? `Simple Harvest paid signup completed: ${safeSubjectCompany}`
      : `Simple Harvest trial completed: ${safeSubjectCompany}`)
  const intro = isLead
    ? (skipTrial
      ? 'A customer submitted the immediate paid signup form on Simple Harvest (30-day trial skipped) and was sent to Stripe Checkout. They have NOT completed Stripe checkout yet.'
      : 'A customer submitted the 30-day trial form on Simple Harvest and was sent to Stripe Checkout. They have NOT completed Stripe checkout yet.')
    : (skipTrial
      ? 'An immediate paid signup (30-day trial skipped) has completed Stripe Checkout on Simple Harvest. Stripe checkout is verified and the app download is unlocked.'
      : 'A 30-day trial signup has completed Stripe Checkout on Simple Harvest. Stripe checkout is verified and the app download is unlocked.')
  const body = [
    intro,
    '',
    `Name: ${fullName}`,
    `Company: ${company}`,
    `Address: ${address}`,
    `Email: ${email}`,
    `Phone: ${phone}`,
    `Plan: ${plan}`,
    `Platform: ${platform}`,
    '',
  ].join('\n')
  const encoded = (Buffer.from(body, 'utf8').toString('base64').match(/.{1,76}/g) || []).join('\r\n')
  return [
    `From: ${settings.from}`,
    `To: ${settings.to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    `Date: ${new Date().toUTCString()}`,
    '',
    encoded,
    '.',
    '',
  ].join('\r\n')
}

function licenseCredentialsBytes(settings, details) {
  const fullName = oneLine(details.fullName || details.full_name) || 'there'
  const company = oneLine(details.companyName || details.company_name) || 'your company'
  const licenseKey = oneLine(details.licenseKey)
  const ownerToken = oneLine(details.ownerToken)
  const maxSeats = Math.max(1, Math.min(4, Math.floor(Number(details.maxSeats)) || 1))
  const skipTrial = Boolean(details.skipTrial || details.skip_trial)
  const safeSubjectCompany = company.replace(/[^\x20-\x7e]/g, '?').slice(0, 80)
  const subject = `Your Simple Harvest license key: ${safeSubjectCompany}`
  const seatsLabel = maxSeats === 1 ? '1 computer' : `up to ${maxSeats} computers`
  const intro = skipTrial
    ? `Thank you for subscribing to Simple Harvest for ${company}. Your paid subscription is active.`
    : `Thank you for starting your Simple Harvest 30-day trial for ${company}. Your signup is verified.`
  const body = [
    `Hi ${fullName},`,
    '',
    intro,
    '',
    'Save these two credentials for your company:',
    '',
    `Company License Key: ${licenseKey}`,
    `Use this key inside Simple Harvest to activate ${seatsLabel} for your company.`,
    '',
    `Company Owner Reset Token: ${ownerToken}`,
    'Keep this token private. Only the company owner should use it to reset/revoke a computer seat if a computer is lost, broken, or replaced so a new computer can be activated.',
    '',
    'Simple Harvest, Fort Morgan, Colorado',
    '',
  ].join('\n')
  const encoded = (Buffer.from(body, 'utf8').toString('base64').match(/.{1,76}/g) || []).join('\r\n')
  return [
    `From: ${settings.from}`,
    `To: ${settings.to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    `Date: ${new Date().toUTCString()}`,
    '',
    encoded,
    '.',
    '',
  ].join('\r\n')
}

async function ehlo(io, socket) {
  const response = await command(io, socket, 'EHLO simple-harvest', 250)
  return response.lines
}

async function command(io, socket, line, code) {
  socket.write(`${line}\r\n`)
  return expectCode(io, code)
}

async function expectCode(io, code) {
  const response = await io.next()
  if (response.code !== code) throw new Error('mail refused')
  return response
}

function openPlain(settings) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: settings.host, port: settings.port })
    const fail = (error) => {
      socket.destroy()
      reject(error)
    }
    socket.once('error', fail)
    socket.once('connect', () => {
      socket.off('error', fail)
      resolve({ socket, io: reader(socket) })
    })
  })
}

function openTls(settings, tlsOptions, existing) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: settings.host,
      port: existing ? undefined : settings.port,
      socket: existing,
      servername: tlsOptions?.servername || settings.host,
      rejectUnauthorized: tlsOptions?.rejectUnauthorized !== false,
      ca: tlsOptions?.ca,
    })
    const fail = (error) => {
      socket.destroy()
      reject(error)
    }
    socket.once('error', fail)
    socket.once('secureConnect', () => {
      socket.off('error', fail)
      resolve({ socket, io: reader(socket) })
    })
  })
}

function reader(socket) {
  let buf = ''
  let waiting = null
  const onData = (chunk) => {
    buf += chunk.toString('utf8')
    pump()
  }
  const onError = (error) => finishReject(error)
  const onClose = () => finishReject(new Error('mail closed'))
  function finishReject(error) {
    if (!waiting) return
    const current = waiting
    waiting = null
    current.reject(error)
  }
  function pump() {
    if (!waiting) return
    const lines = []
    while (waiting) {
      const idx = buf.indexOf('\n')
      if (idx === -1) return
      let line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      lines.push(line)
      if (line.length >= 4 && line[3] === ' ') {
        const current = waiting
        waiting = null
        current.resolve({ code: Number(line.slice(0, 3)), lines })
        return
      }
    }
  }
  socket.on('data', onData)
  socket.on('error', onError)
  socket.on('close', onClose)
  return {
    next() {
      return new Promise((resolve, reject) => {
        if (socket.destroyed) {
          reject(new Error('mail closed'))
          return
        }
        waiting = { resolve, reject }
        pump()
      })
    },
    stop() {
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('close', onClose)
    },
  }
}

function oneLine(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\r\n\0]/g, ' ').trim()
  return text
}

function mailbox(value) {
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)
}

function withTimeout(ms, promise) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mail timeout')), ms)
    promise.then((value) => {
      clearTimeout(timer)
      resolve(value)
    }, (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}
