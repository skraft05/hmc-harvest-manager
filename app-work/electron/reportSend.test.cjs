/**
 * node --test app-work/electron/reportSend.test.cjs
 * Every fetch here is a mock; nothing touches the network. The token below is a
 * made-up test value, not a real one.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const RS = require('./reportSend.cjs')

const TOKEN = 'test-token-'.padEnd(40, 'x')
const REPORT = { text: 'Simple Harvest — Math Check report\nStep 3 differs.', subject: '[Simple Harvest Math Check] Corn Silage: Shrink' }

function reply(status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    text: async () => text,
  })
}

function recorder(status = 200, body = { ok: true }) {
  const calls = []
  const inner = reply(status, body)
  return { calls, fetchImpl: async (url, options) => { calls.push({ url, options }); return inner() } }
}

test('send: posts JSON to the production report endpoint with the client and token headers', async () => {
  const { calls, fetchImpl } = recorder()
  const result = await RS.sendReport(REPORT, { fetchImpl, token: ` ${TOKEN} `, version: '1.20.80' })
  assert.deepEqual(result, { ok: true, message: RS.MESSAGES.sent })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://simple-harvest.apps.grok.bot/api/report')
  const { options } = calls[0]
  assert.equal(options.method, 'POST')
  assert.equal(options.headers['Content-Type'], 'application/json')
  assert.equal(options.headers['X-Simple-Harvest-Client'], 'hmc-desktop')
  assert.equal(options.headers['X-Simple-Harvest-Token'], TOKEN)
  assert.equal(options.redirect, 'error')
  assert.equal(options.credentials, 'omit')
  assert.deepEqual(JSON.parse(options.body), { text: REPORT.text, subject: REPORT.subject, version: '1.20.80' })
})

test('send: never sends an Origin header', async () => {
  const { calls, fetchImpl } = recorder()
  await RS.sendReport(REPORT, { fetchImpl, token: TOKEN })
  const names = Object.keys(calls[0].options.headers).map((name) => name.toLowerCase())
  assert.equal(names.includes('origin'), false)
  assert.equal(names.includes('referer'), false)
})

test('send: the constants match the ones the site checks', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../site/server.mjs'), 'utf8')
  const grab = (name) => new RegExp(`export const ${name} = ('[^']+'|\\d+)`).exec(server)[1].replace(/'/g, '')
  assert.equal(RS.CLIENT_HEADER.toLowerCase(), grab('REPORT_ADDRESS_HEADER'))
  assert.equal(RS.CLIENT_NAME, grab('REPORT_ADDRESS_CLIENT'))
  assert.equal(RS.TOKEN_HEADER.toLowerCase(), grab('REPORT_ADDRESS_TOKEN_HEADER'))
  assert.equal(RS.REPORT_URL, `https://simple-harvest.apps.grok.bot${grab('REPORT_PATH')}`)
  assert.equal(RS.TOKEN_MIN, Number(grab('REPORT_TOKEN_MIN')))
  assert.equal(RS.TEXT_MAX, Number(grab('REPORT_TEXT_MAX')))
  assert.equal(RS.SUBJECT_MAX, Number(grab('REPORT_SUBJECT_MAX')))
  assert.equal(RS.BODY_MAX_BYTES, Number(grab('REPORT_BODY_MAX')))
})

test('send: subject and version are optional, cleaned, and cut to the site limits', async () => {
  const { calls, fetchImpl } = recorder()
  await RS.sendReport({ text: 'x' }, { fetchImpl, token: TOKEN })
  assert.deepEqual(JSON.parse(calls[0].options.body), { text: 'x' })
  await RS.sendReport({ text: 'x', subject: `a\r\nb${'s'.repeat(300)}` }, { fetchImpl, token: TOKEN, version: 'v'.repeat(90) })
  const sent = JSON.parse(calls[1].options.body)
  assert.equal(sent.subject.length <= RS.SUBJECT_MAX, true)
  assert.equal(/[\r\n]/.test(sent.subject), false)
  assert.equal(sent.version.length, RS.VERSION_MAX)
})

test('send: a missing, short, or odd token says reports are not set up and sends nothing', async () => {
  for (const token of ['', '   ', 'short-token', 'x'.repeat(31), `${'x'.repeat(40)}\nInjected: 1`]) {
    const { calls, fetchImpl } = recorder()
    const result = await RS.sendReport(REPORT, { fetchImpl, token })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'not-set-up')
    assert.match(result.message, /not set up in this build/)
    assert.equal(calls.length, 0)
  }
  const { fetchImpl } = recorder()
  const exact = await RS.sendReport(REPORT, { fetchImpl, token: 'x'.repeat(32) })
  assert.equal(exact.ok, true)
})

test('send: without a packed reportToken.cjs this build is not set up (no file in the repo)', async () => {
  assert.equal(fs.existsSync(path.join(__dirname, 'reportToken.cjs')), false)
  const { calls, fetchImpl } = recorder()
  const result = await RS.sendReport(REPORT, { fetchImpl })
  assert.equal(result.reason, 'not-set-up')
  assert.equal(calls.length, 0)
})

test('send: a plain message for each answer, and no retry on any of them', async () => {
  const cases = [
    [400, 'rejected', /could not accept this report/],
    [403, 'denied', /not allowed to send reports/],
    [413, 'too-large', /too large to send/],
    [429, 'busy', /Too many reports/],
    [503, 'unavailable', /not available right now/],
    [500, 'failed', /could not be sent/],
    [302, 'failed', /could not be sent/],
  ]
  for (const [status, reason, pattern] of cases) {
    let asked = 0
    const inner = reply(status, { error: 'site words that must not be shown' })
    const result = await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: async (...args) => { asked += 1; return inner(...args) } })
    assert.equal(result.ok, false, String(status))
    assert.equal(result.reason, reason, String(status))
    assert.match(result.message, pattern, String(status))
    assert.doesNotMatch(result.message, /site words/, String(status))
    assert.equal(asked, 1, `${status} is not retried`)
  }
})

test('send: a 429 names the wait from Retry-After, and says about an hour for 3600 or without it', async () => {
  const hour = await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: reply(429, {}, { 'Retry-After': '3600' }) })
  assert.match(hour.message, /Wait about an hour/)
  const waited = await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: reply(429, {}, { 'Retry-After': '600' }) })
  assert.match(waited.message, /Wait about 10 minutes/)
  const short = await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: reply(429, {}, { 'Retry-After': '30' }) })
  assert.match(short.message, /Wait about 1 minute,/)
  const none = await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: reply(429, {}) })
  assert.match(none.message, /Wait about an hour/)
})

test('send: a 200 without ok:true is not counted as sent', async () => {
  for (const body of ['<html>nope</html>', {}, { ok: false }, []]) {
    const result = await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: reply(200, body) })
    assert.equal(result.ok, false)
  }
})

test('send: a network failure gives the offline message', async () => {
  const result = await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: async () => { throw new Error('offline') } })
  assert.deepEqual(result, { ok: false, reason: 'offline', message: RS.MESSAGES.offline })
})

test('send: a slow site is given up on after the timeout and the request is aborted', async () => {
  let aborted = false
  const started = Date.now()
  const result = await RS.sendReport(REPORT, {
    token: TOKEN,
    timeoutMs: 30,
    fetchImpl: (url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
    }),
  })
  assert.equal(result.reason, 'offline')
  assert.equal(aborted, true)
  assert.ok(Date.now() - started < 1000)
})

test('send: an empty or oversized report is refused here without asking the site', async () => {
  const cases = [
    [{ text: '   ' }, 'empty'],
    [{ text: 7 }, 'empty'],
    [null, 'empty'],
    [{ text: 'x'.repeat(RS.TEXT_MAX + 1) }, 'too-large'],
    [{ text: '€'.repeat(RS.TEXT_MAX) }, 'too-large'],
  ]
  for (const [report, reason] of cases) {
    const { calls, fetchImpl } = recorder()
    const result = await RS.sendReport(report, { fetchImpl, token: TOKEN })
    assert.equal(result.ok, false)
    assert.equal(result.reason, reason)
    assert.equal(calls.length, 0)
  }
  const { fetchImpl } = recorder()
  assert.equal((await RS.sendReport({ text: 'x'.repeat(RS.TEXT_MAX) }, { fetchImpl, token: TOKEN })).ok, true)
})

test('send: a failure never carries the token or the report', async () => {
  const bad = [
    await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: reply(403, {}) }),
    await RS.sendReport(REPORT, { token: TOKEN, fetchImpl: async () => { throw new Error(`boom ${TOKEN} ${REPORT.text}`) } }),
  ]
  for (const result of bad) {
    const shown = JSON.stringify(result)
    assert.equal(shown.includes(TOKEN), false)
    assert.equal(shown.includes('Math Check report'), false)
  }
})

test('source: the token comes from the git-ignored reportToken.cjs, and no address or secret is in the code', () => {
  const source = fs.readFileSync(path.join(__dirname, 'reportSend.cjs'), 'utf8')
  assert.match(source, /require\('\.\/reportToken\.cjs'\)/)
  assert.doesNotMatch(source, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i)
  assert.doesNotMatch(source, /report-address/)
  const ignore = fs.readFileSync(path.join(__dirname, '../../.gitignore'), 'utf8')
  assert.match(ignore, /^app-work\/electron\/reportToken\.cjs$/m)
})

test('wiring: preload bridge, main process handler, and the old address lookup is gone', async () => {
  const preload = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8')
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  assert.match(preload, /sendReport: \(report\) => ipcRenderer\.invoke\('hmc:report-send', report\)/)
  assert.doesNotMatch(preload, /getReportAddress|hmc:report-address/)
  assert.match(main, /reportSend\.register\(\{ ipcMain, getVersion: \(\) => APP_VERSION \}\)/)
  assert.doesNotMatch(main, /reportAddress/)
  assert.equal(fs.existsSync(path.join(__dirname, 'reportAddress.cjs')), false)

  const registered = []
  const { calls, fetchImpl } = recorder()
  RS.register({ ipcMain: { handle: (name, fn) => registered.push([name, fn]) }, getVersion: () => '9.9.9', fetchImpl })
  assert.equal(registered[0][0], 'hmc:report-send')
  const result = await registered[0][1]({}, { text: 'hello', subject: 'S', version: 'renderer-claims-this', token: TOKEN })
  assert.equal(result.reason, 'not-set-up', 'a renderer cannot supply a token')
  assert.equal(calls.length, 0)
})

test('wiring: the handler sends the app version from the main process, not the renderer', async () => {
  const { calls, fetchImpl } = recorder()
  const handlers = {}
  RS.register({ ipcMain: { handle: (name, fn) => { handlers[name] = fn } }, getVersion: () => '9.9.9', fetchImpl, token: TOKEN })
  const result = await handlers['hmc:report-send']({}, { text: 'hello', subject: 'S', version: 'renderer-claims-this' })
  assert.equal(result.ok, true)
  const sent = JSON.parse(calls[0].options.body)
  assert.equal(sent.version, '9.9.9')
  assert.equal(calls[0].options.headers['X-Simple-Harvest-Token'], TOKEN)
})

test('screen: Math Check sends through the desktop bridge only, with no address field, lookup, or direct fetch', () => {
  const jsx = fs.readFileSync(path.join(__dirname, '../src/cass/mathCheck.jsx'), 'utf8')
  assert.match(jsx, /window\.hmcDesktop\.sendReport\(\{ text: report\.text, subject: report\.subject \}\)/)
  assert.match(jsx, /data-math-report-send="1"/)
  assert.doesNotMatch(jsx, /reportAddressSuggestion|getReportAddress|data-math-report-to|mailto|Email draft/)
  assert.doesNotMatch(jsx, /fetch\(/)
  assert.doesNotMatch(jsx, /grok\.bot/)
  const logic = fs.readFileSync(path.join(__dirname, '../src/cass/mathCheck.cjs'), 'utf8')
  assert.doesNotMatch(logic, /reportAddressSuggestion/)
})

test('built app: the compiled CASS bundle sends reports and no longer looks up an address', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')
  assert.match(bundle, /hmcDesktop\.sendReport\(/)
  assert.doesNotMatch(bundle, /getReportAddress/)
  assert.doesNotMatch(bundle, /data-math-report-to/)
  assert.match(bundle, /Send report/)
})
