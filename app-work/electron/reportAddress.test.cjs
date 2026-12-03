/**
 * node --test app-work/electron/reportAddress.test.cjs
 * Every fetch here is a mock; nothing touches the network.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const RA = require('./reportAddress.cjs')
const MC = require('../src/cass/mathCheck.cjs')

const FAKE = 'reports@example.com'

function answer(body, init = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return async () => ({ ok: init.ok !== false, status: init.status || 200, text: async () => text })
}

test('main process: a valid address from the production site is returned', async () => {
  const calls = []
  const result = await RA.fetchReportAddress({
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return { ok: true, status: 200, text: async () => JSON.stringify({ address: ` ${FAKE} ` }) }
    },
  })
  assert.deepEqual(result, { ok: true, address: FAKE })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://simple-harvest.apps.grok.bot/api/report-address')
  assert.equal(new URL(calls[0].url).protocol, 'https:')
  assert.equal(calls[0].options.redirect, 'error')
  assert.equal(calls[0].options.credentials, 'omit')
  assert.equal(calls[0].options.method, 'GET')
  assert.equal(calls[0].options.headers['X-Simple-Harvest-Client'], 'hmc-desktop')
  assert.equal(calls[0].options.headers.Accept, 'application/json')
  assert.equal(RA.REPORT_ADDRESS_TIMEOUT_MS, 3000)
})

test('main process: the client header matches the one the site checks', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../site/server.mjs'), 'utf8')
  const name = /export const REPORT_ADDRESS_HEADER = '([^']+)'/.exec(server)
  const value = /export const REPORT_ADDRESS_CLIENT = '([^']+)'/.exec(server)
  assert.ok(name && value)
  assert.equal(RA.CLIENT_HEADER.toLowerCase(), name[1])
  assert.equal(RA.CLIENT_NAME, value[1])
})

test('main process: the token header is sent only when a build carries a token', async () => {
  const sent = []
  const fetchImpl = async (url, options) => {
    sent.push(options.headers)
    return { ok: true, status: 200, text: async () => JSON.stringify({ address: FAKE }) }
  }
  await RA.fetchReportAddress({ fetchImpl, token: '  packed-token-value  ' })
  assert.equal(sent[0][RA.TOKEN_HEADER], 'packed-token-value')
  assert.equal(sent[0][RA.CLIENT_HEADER], RA.CLIENT_NAME)
  await RA.fetchReportAddress({ fetchImpl, token: '' })
  assert.equal(Object.prototype.hasOwnProperty.call(sent[1], RA.TOKEN_HEADER), false)
  assert.equal(RA.TOKEN_HEADER, 'X-Simple-Harvest-Token')
})

test('main process: the token comes from the git-ignored reportToken.cjs and is never in the repo', () => {
  const source = fs.readFileSync(path.join(__dirname, 'reportAddress.cjs'), 'utf8')
  assert.match(source, /require\('\.\/reportToken\.cjs'\)/)
  assert.equal(fs.existsSync(path.join(__dirname, 'reportToken.cjs')), false)
  const ignore = fs.readFileSync(path.join(__dirname, '../../.gitignore'), 'utf8')
  assert.match(ignore, /^app-work\/electron\/reportToken\.cjs$/m)
})

test('main process: the token header matches the one the site checks', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../site/server.mjs'), 'utf8')
  const name = /export const REPORT_ADDRESS_TOKEN_HEADER = '([^']+)'/.exec(server)
  assert.ok(name)
  assert.equal(RA.TOKEN_HEADER.toLowerCase(), name[1])
})

test('main process: a null answer, as the site gives without the header, offers no address', async () => {
  const result = await RA.fetchReportAddress({ fetchImpl: answer({ address: null }) })
  assert.deepEqual(result, { ok: false, reason: 'none' })
})

test('main process: failures, bad values, and an empty answer give no address', async () => {
  const cases = [
    ['network error', async () => { throw new Error('offline') }],
    ['http error', answer({ address: FAKE }, { ok: false, status: 500 })],
    ['not json', answer('<html>nope</html>')],
    ['null address', answer({ address: null })],
    ['not an email', answer({ address: 'not an email' })],
    ['header injection', answer({ address: `${FAKE}\nBcc: other@example.com` })],
    ['wrong type', answer({ address: 42 })],
    ['array body', answer([FAKE])],
    ['too large', answer({ address: FAKE, pad: 'x'.repeat(5000) })],
  ]
  for (const [label, fetchImpl] of cases) {
    const result = await RA.fetchReportAddress({ fetchImpl })
    assert.equal(result.ok, false, label)
    assert.equal(result.address, undefined, label)
  }
})

test('main process: a slow site is given up on after the timeout and the request is aborted', async () => {
  let aborted = false
  const started = Date.now()
  const result = await RA.fetchReportAddress({
    timeoutMs: 30,
    fetchImpl: (url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        aborted = true
        reject(new Error('aborted'))
      })
    }),
  })
  assert.deepEqual(result, { ok: false, reason: 'timeout' })
  assert.equal(aborted, true)
  assert.ok(Date.now() - started < 1000)
})

test('main process: the bridge is wired through preload and the main process only', () => {
  const preload = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8')
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  assert.match(preload, /getReportAddress: \(\) => ipcRenderer\.invoke\('hmc:report-address'\)/)
  assert.match(main, /reportAddress\.register\(\{ ipcMain \}\)/)
  const registered = []
  RA.register({ ipcMain: { handle: (name, fn) => registered.push([name, fn]) }, fetchImpl: answer({ address: FAKE }) })
  assert.equal(registered[0][0], 'hmc:report-address')
  return registered[0][1]().then((result) => assert.deepEqual(result, { ok: true, address: FAKE }))
})

test('suggestion: an empty field gets the address from the site', async () => {
  let asked = 0
  const result = await MC.reportAddressSuggestion({
    current: '',
    online: true,
    fetcher: async () => { asked += 1; return { ok: true, address: FAKE } },
  })
  assert.deepEqual(result, { status: 'suggested', address: FAKE })
  assert.equal(asked, 1)
})

test('suggestion: a lookup that fails, is invalid, or is empty leaves the typed field', async () => {
  const bad = [
    async () => { throw new Error('boom') },
    async () => ({ ok: false, reason: 'timeout' }),
    async () => ({ ok: true, address: 'nope' }),
    async () => ({ ok: true, address: `${FAKE}, other@example.com` }),
    async () => ({ ok: true, address: null }),
    async () => null,
    async () => undefined,
  ]
  for (const fetcher of bad) {
    assert.deepEqual(await MC.reportAddressSuggestion({ current: '', online: true, fetcher }), { status: 'unavailable', address: '' })
  }
})

test('suggestion: offline or without the desktop bridge asks nothing', async () => {
  let asked = 0
  const fetcher = async () => { asked += 1; return { ok: true, address: FAKE } }
  assert.deepEqual(await MC.reportAddressSuggestion({ current: '', online: false, fetcher }), { status: 'unavailable', address: '' })
  assert.deepEqual(await MC.reportAddressSuggestion({ current: '', online: true, fetcher: undefined }), { status: 'unavailable', address: '' })
  assert.equal(asked, 0)
})

test('suggestion: a slow answer is dropped after the timeout', async () => {
  const result = await MC.reportAddressSuggestion({
    current: '',
    online: true,
    timeoutMs: 20,
    fetcher: () => new Promise(() => {}),
  })
  assert.deepEqual(result, { status: 'unavailable', address: '' })
})

test('suggestion: a typed address is kept and never looked up or overwritten', async () => {
  let asked = 0
  const fetcher = async () => { asked += 1; return { ok: true, address: FAKE } }
  for (const typed of ['mine@example.org', '  mine@example.org  ', 'half-typed', 'a@b']) {
    const result = await MC.reportAddressSuggestion({ current: typed, online: true, fetcher })
    assert.equal(result.status, 'kept')
    assert.equal(result.address, typed.trim())
  }
  assert.equal(asked, 0)
})

test('screen: the field fills only when empty, saves on use, and a typed value wins', () => {
  const jsx = fs.readFileSync(path.join(__dirname, '../src/cass/mathCheck.jsx'), 'utf8')
  assert.match(jsx, /MC\.reportAddressSuggestion\(\{/)
  assert.match(jsx, /fetcher: window\.hmcDesktop\?\.getReportAddress/)
  assert.match(jsx, /if \(!live \|\| typed\.current \|\| stored\.current\.trim\(\)\) return/)
  assert.match(jsx, /typed\.current = true\s+setSuggested\(''\)/)
  assert.match(jsx, /draft\.mathReportTo = suggested/)
  assert.doesNotMatch(jsx, /fetch\(/)
  assert.doesNotMatch(jsx, /grok\.bot/)
})
