'use strict'

/**
 * Sends a Math Check report to the Simple Harvest site, which emails it itself.
 *
 * The app never knows the mailbox address: the site holds it and the app only
 * posts the report. The request runs here, in the main process, to the production
 * site only, over https, with no redirects followed. No Origin header is sent.
 *
 * The site accepts a report only with the app's client header and its token
 * header. The client header is a public constant. The token is a host secret (the
 * site's REPORT_ADDRESS_TOKEN setting) that is not in this repo. A release build
 * carries it in electron/reportToken.cjs, a git-ignored file that exports the
 * token string and is packed with the app. A build without that file, or with a
 * token under 32 characters, is not set up to send reports.
 *
 * Every result is { ok: true, message } or { ok: false, reason, message }. The
 * message is plain text for the office person. A failure never carries the token,
 * the report, or the site's own answer.
 */

const REPORT_URL = 'https://simple-harvest.apps.grok.bot/api/report'
const REPORT_TIMEOUT_MS = 20000
const CLIENT_HEADER = 'X-Simple-Harvest-Client'
const CLIENT_NAME = 'hmc-desktop'
const TOKEN_HEADER = 'X-Simple-Harvest-Token'
const TOKEN_MIN = 32
const TEXT_MAX = 40000
const SUBJECT_MAX = 100
const VERSION_MAX = 40
const BODY_MAX_BYTES = 64000

const MESSAGES = {
  sent: 'Report sent. Thank you.',
  notSetUp: 'Reports are not set up in this build. Save the report file or copy the report instead.',
  empty: 'There is no report text to send.',
  tooLarge: 'This report is too large to send. Save the report file instead.',
  bad: 'The site could not accept this report. Save the report file instead.',
  denied: 'This build is not allowed to send reports. Update the app, or save the report file instead.',
  busy: 'Too many reports were sent recently. Wait about an hour, then try again.',
  unavailable: 'Reports are not available right now. Try again later.',
  offline: 'Could not reach the site. Check the internet connection, then try again.',
  failed: 'The report could not be sent. Try again later, or save the report file instead.',
}

function packedToken() {
  try {
    const value = require('./reportToken.cjs')
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return ''
  }
}

function usableToken(token) {
  return typeof token === 'string' && token.length >= TOKEN_MIN && !/[\r\n\0]/.test(token)
}

function oneLine(value, max) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n\0]+/g, ' ').trim().slice(0, max).trim()
}

function onlyProductionHttps(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.href === REPORT_URL
  } catch {
    return false
  }
}

function waitText(retryAfter) {
  const seconds = Number(retryAfter)
  if (!Number.isFinite(seconds) || seconds <= 0) return MESSAGES.busy
  const minutes = Math.max(1, Math.min(60, Math.ceil(seconds / 60)))
  if (minutes >= 60) return MESSAGES.busy
  return `Too many reports were sent recently. Wait about ${minutes} minute${minutes === 1 ? '' : 's'}, then try again.`
}

function refused(status, res) {
  if (status === 400) return { ok: false, reason: 'rejected', message: MESSAGES.bad }
  if (status === 403) return { ok: false, reason: 'denied', message: MESSAGES.denied }
  if (status === 413) return { ok: false, reason: 'too-large', message: MESSAGES.tooLarge }
  if (status === 429) {
    const retryAfter = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : ''
    return { ok: false, reason: 'busy', message: waitText(retryAfter) }
  }
  if (status === 503) return { ok: false, reason: 'unavailable', message: MESSAGES.unavailable }
  return { ok: false, reason: 'failed', message: MESSAGES.failed }
}

/**
 * Posts one report. It never throws, never retries (a 4xx will not change, and a
 * 503 is for the person to try again later), and never sends without a usable token.
 */
async function sendReport(report, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const timeoutMs = options.timeoutMs ?? REPORT_TIMEOUT_MS
  const token = typeof options.token === 'string' ? options.token.trim() : packedToken()
  if (!usableToken(token)) return { ok: false, reason: 'not-set-up', message: MESSAGES.notSetUp }
  if (typeof fetchImpl !== 'function' || !onlyProductionHttps(REPORT_URL)) return { ok: false, reason: 'failed', message: MESSAGES.failed }
  const source = report && typeof report === 'object' ? report : {}
  const text = typeof source.text === 'string' ? source.text.trim() : ''
  if (!text) return { ok: false, reason: 'empty', message: MESSAGES.empty }
  if (text.length > TEXT_MAX) return { ok: false, reason: 'too-large', message: MESSAGES.tooLarge }
  const payload = { text }
  const subject = oneLine(source.subject, SUBJECT_MAX)
  const version = oneLine(options.version !== undefined ? options.version : source.version, VERSION_MAX)
  if (subject) payload.subject = subject
  if (version) payload.version = version
  const body = JSON.stringify(payload)
  if (Buffer.byteLength(body, 'utf8') > BODY_MAX_BYTES) return { ok: false, reason: 'too-large', message: MESSAGES.tooLarge }

  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      if (controller) controller.abort()
      resolve({ ok: false, reason: 'offline', message: MESSAGES.offline })
    }, timeoutMs)
  })
  const work = (async () => {
    const res = await fetchImpl(REPORT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        [CLIENT_HEADER]: CLIENT_NAME,
        [TOKEN_HEADER]: token,
      },
      body,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller ? controller.signal : undefined,
    })
    if (res && res.status === 200) {
      let data = null
      try {
        data = JSON.parse(await res.text())
      } catch {
        data = null
      }
      if (data && data.ok === true) return { ok: true, message: MESSAGES.sent }
      return { ok: false, reason: 'failed', message: MESSAGES.failed }
    }
    return refused(res ? res.status : 0, res)
  })().catch(() => ({ ok: false, reason: 'offline', message: MESSAGES.offline }))
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

function register({ ipcMain, getVersion, fetchImpl, token }) {
  ipcMain.handle('hmc:report-send', (_event, report) => {
    const source = report && typeof report === 'object' ? report : {}
    let version = ''
    try {
      version = typeof getVersion === 'function' ? String(getVersion() || '') : ''
    } catch {
      version = ''
    }
    return sendReport({ text: source.text, subject: source.subject }, { fetchImpl, version, token })
  })
}

module.exports = {
  REPORT_URL,
  REPORT_TIMEOUT_MS,
  CLIENT_HEADER,
  CLIENT_NAME,
  TOKEN_HEADER,
  TOKEN_MIN,
  TEXT_MAX,
  SUBJECT_MAX,
  VERSION_MAX,
  BODY_MAX_BYTES,
  MESSAGES,
  sendReport,
  register,
}
