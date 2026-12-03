'use strict'

/**
 * Looks up the address Math Check suggests for "Send reports to".
 *
 * The address is never stored in this repo. The Simple Harvest site hands it out
 * at runtime from a host setting. The request runs here, in the main process, so
 * the page never needs a cross-origin read and the site sends no CORS header.
 * Only the production site is asked, over https, with no redirects followed.
 * The site answers null unless the app's client header and its token header are
 * both sent. The client header is a public constant. The token is a host secret
 * (the site's REPORT_ADDRESS_TOKEN setting) that is not in this repo. A release
 * build carries it in electron/reportToken.cjs, a git-ignored file that exports
 * the token string and is packed with the app. A build without that file sends
 * no token, and the site then offers no address.
 */

const REPORT_ADDRESS_URL = 'https://simple-harvest.apps.grok.bot/api/report-address'
const REPORT_ADDRESS_TIMEOUT_MS = 3000
const CLIENT_HEADER = 'X-Simple-Harvest-Client'
const CLIENT_NAME = 'hmc-desktop'
const TOKEN_HEADER = 'X-Simple-Harvest-Token'
const BODY_MAX = 2000
const EMAIL_PATTERN = /^[^@\s,;<>]+@[^@\s,;<>]+\.[A-Za-z]{2,}$/
const EMAIL_MAX = 254

function cleanAddress(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || text.length > EMAIL_MAX) return ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 32 || code === 127) return ''
  }
  return EMAIL_PATTERN.test(text) ? text : ''
}

function packedToken() {
  try {
    const value = require('./reportToken.cjs')
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return ''
  }
}

function onlyProductionHttps(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.href === REPORT_ADDRESS_URL
  } catch {
    return false
  }
}

/**
 * Resolves { ok: true, address } or { ok: false, reason }. It never throws and
 * never includes the response body in a failure.
 */
async function fetchReportAddress(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const timeoutMs = options.timeoutMs ?? REPORT_ADDRESS_TIMEOUT_MS
  const token = typeof options.token === 'string' ? options.token.trim() : packedToken()
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'unavailable' }
  if (!onlyProductionHttps(REPORT_ADDRESS_URL)) return { ok: false, reason: 'unavailable' }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      if (controller) controller.abort()
      resolve({ ok: false, reason: 'timeout' })
    }, timeoutMs)
  })
  const work = (async () => {
    const res = await fetchImpl(REPORT_ADDRESS_URL, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        [CLIENT_HEADER]: CLIENT_NAME,
        ...(token ? { [TOKEN_HEADER]: token } : {}),
      },
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller ? controller.signal : undefined,
    })
    if (!res || !res.ok) return { ok: false, reason: 'http' }
    const text = await res.text()
    if (typeof text !== 'string' || text.length > BODY_MAX) return { ok: false, reason: 'invalid' }
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'invalid' }
    if (data.address == null) return { ok: false, reason: 'none' }
    const address = cleanAddress(data.address)
    return address ? { ok: true, address } : { ok: false, reason: 'invalid' }
  })().catch(() => ({ ok: false, reason: 'failed' }))
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

function register({ ipcMain, fetchImpl }) {
  ipcMain.handle('hmc:report-address', () => fetchReportAddress({ fetchImpl }))
}

module.exports = { REPORT_ADDRESS_URL, REPORT_ADDRESS_TIMEOUT_MS, CLIENT_HEADER, CLIENT_NAME, TOKEN_HEADER, cleanAddress, fetchReportAddress, register }
