import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import pg from 'pg'
import { createServer as createRealServer, createHandler as createRealHandler, acceptWeb, rememberHit, takeVisitorSlot, takeMailSend, takeVisitorMail, verifyStripeSignature, REPORT_ADDRESS_HEADER, REPORT_ADDRESS_CLIENT, REPORT_ADDRESS_TOKEN_HEADER, VISITOR_COOKIE, SIGNUP_CONSENT_VERSION } from './server.mjs'
import { sendQuestionMail, sendReportMail, sendTrialMail, sendLicenseCredentialsMail } from './mail.mjs'
import { addSubmission, activateCompanySeatTx, SELECT_COMPANY_FOR_UPDATE_SQL, COUNT_ACTIVE_SEATS_SQL, decideKeep, VISITOR_SHARE, TAG_SECRET_MIN, visitorKey, savedVisitorTag, visitorTag, hitRowRefused, quotaRowRefused, refusedHit, refusedQuota, applyLimitUpdate, sweepLimitRows, SWEEP_EVERY_MS, SWEEP_MARGIN_MS, prepareSchema, sqlStatements, postgresClientConfig, LIST_REVIEWS_SQL, INSERT_SQL, DELETE_OWN_SQL, DELETE_STALE_OLDEST_SQL, DELETE_EXPIRED_SQL, DELETE_STALE_HITS_SQL, DELETE_STALE_QUOTAS_SQL, DELETE_STALE_MAIL_VISITORS_SQL, COUNT_KIND_SQL, COUNT_OWN_SQL, NOTE_MAX_AGE_MS, QUOTA_WINDOW_MS, RATE_WINDOW_MS, MAIL_VISITOR_GAP_MS, openStore } from './store.mjs'
import { hashSecret, normalizeLicenseKey, verifyLease, signLease, buildLeasePayload } from './license.mjs'
import { parseCompLicenseArgs, buildCompCompanyRecord, createCompLicense } from './scripts/make-comp-license.mjs'

const ROOT = path.dirname(new URL(import.meta.url).pathname)

// The server names a visitor by the socket alone. Most tests need several
// visitors, so they stand in for a host that supplies an address by reading it
// from this header. Pass addressOf: undefined to run the real default.
function onlyAddress(value) {
  const text = Array.isArray(value) ? (value.length === 1 ? value[0] : '') : value
  if (typeof text !== 'string') return ''
  const address = text.trim()
  return net.isIP(address) ? address.toLowerCase() : ''
}

function testVisitor(req) {
  return onlyAddress(req.headers && req.headers['x-vercel-forwarded-for'])
    || onlyAddress(req.socket && req.socket.remoteAddress)
    || 'no-address'
}

const REPORT_TOKEN = 'test-report-token-0123456789abcdef-0123'

function createHandler(options = {}) {
  return createRealHandler({ addressOf: testVisitor, reportToken: () => REPORT_TOKEN, ceilingMax: 100000, ...options })
}

function createServer(options = {}) {
  return createRealServer({ addressOf: testVisitor, reportToken: () => REPORT_TOKEN, ceilingMax: 100000, ...options })
}

const FAKE_ALERT_ADDRESS = 'alerts@example.com'

const TRIAL_DOWNLOADS = [
  {
    label: 'Mac download',
    href: 'trial.html?platform=mac',
  },
  {
    label: 'Windows download',
    href: 'trial.html?platform=windows',
  },
]

function assertTrialDownloads(html) {
  assert.match(html, /A 30-day demo comes first/)
  assert.match(html, /Unzip and open the app, and the 30-day demo starts\./)
  assert.doesNotMatch(html, /github\.com\/skraft05\/hmc-harvest-manager\/releases/)
  for (const asset of TRIAL_DOWNLOADS) {
    const href = asset.href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    assert.match(html, new RegExp(`<a class="ask" href="${href}">${asset.label}</a>`))
  }
}

function start(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-site-'))
  const dataPath = path.join(dir, 'submissions.json')
  const server = createServer({
    dataPath,
    root: ROOT,
    storage: 'file',
    mail: async () => ({ sent: true }),
    ...options,
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        server,
        dataPath,
        dir,
        base: `http://127.0.0.1:${port}`,
        port,
      })
    })
  })
}

async function stop(ctx) {
  await new Promise((resolve, reject) => ctx.server.close((error) => error ? reject(error) : resolve()))
  fs.rmSync(ctx.dir, { recursive: true, force: true })
}

function rawStatus(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET' }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end()
  })
}

test('home page states the product, seller, prices, and demo', async () => {
  const ctx = await start()
  try {
    const html = await (await fetch(`${ctx.base}/`)).text()
    assert.match(html, /A desktop app for High Moisture Corn, Corn Silage, Sorghum Silage, Small Grains Silage, Alfalfa Haylage, and Dry Corn/)
    assert.match(html, /contracts, scale tickets, shrink and cost, RFV pricing, and CME quotes/)
    assert.match(html, /\$4,000 once, or \$500 a month for 12 months/)
    assert.match(html, /\$1,000 a year/)
    assert.match(html, /30-day demo/)
    assert.match(html, /<p class="kicker keep-case">The Simple part of Harvest\.\.\.\.Program<\/p>/)
    const css = await (await fetch(`${ctx.base}/styles.css`)).text()
    assert.match(css, /\.kicker\.keep-case\s*\{[^}]*text-transform:\s*none/)
    assert.match(css, /\.kicker\s*\{[^}]*text-transform:\s*uppercase/)
    assertTrialDownloads(html)
    assert.match(html, /Simple Harvest, Fort Morgan, Colorado/)
    assert.doesNotMatch(html, /Stratton/)
    assert.match(html, /<a href="https:\/\/www\.facebook\.com\/profile\.php\?id=61597208992272">Facebook<\/a>/)
    assert.match(html, /simple-harvest-icon\.jpg/)
    assert.match(html, /review<\/a> is saved for us to read/)
    for (const shot of [
      '/shots/season-board.png',
      '/shots/alfalfa-cuttings.png',
      '/shots/harvest-ticket.png',
      '/shots/shrink-and-cost.png',
      '/shots/rfv-and-board.png',
      '/shots/payout-calendar.png',
      '/shots/state-assessment.png',
    ]) {
      assert.match(html, new RegExp(shot.slice(1).replaceAll('.', '\\.')))
      const res = await fetch(`${ctx.base}${shot}`)
      assert.equal(res.status, 200, shot)
      assert.match(res.headers.get('content-type'), /image\/png/)
      const bytes = Buffer.from(await res.arrayBuffer())
      assert.equal(bytes[0], 0x89)
      assert.equal(bytes[1], 0x50)
    }
  } finally {
    await stop(ctx)
  }
})

test('home page describes Simple Track with what the app does and nothing more', async () => {
  const ctx = await start()
  try {
    const html = await (await fetch(`${ctx.base}/`)).text()
    const start = html.indexOf('<section class="ticket" id="simple-track">')
    assert.notEqual(start, -1)
    const section = html.slice(start, html.indexOf('</section>', start))
    assert.match(section, /<h2>Tag the sample, pack the box, send the sheet to the lab<\/h2>/)
    for (const phrase of [
      /Simple Track is its own tab in the app/,
      /its own Sample ID/,
      /QR code that holds only the Sample ID/,
      /thermal label printer/,
      /Search any text, or narrow it by date and time, type, grower, and field/,
      /Print the catalog, or save it as a CSV/,
      /Scan each sample's QR code into the box/,
      /print a label for every box/,
      /printed manifest/,
      /every sample its own QR code/,
      /saves as one CSV for the lab/,
    ]) assert.match(section, phrase)
    assert.doesNotMatch(section, /<img|<video/)
    assert.match(html, /Simple Track makes a sample, prints its QR label, and packs the boxes for a lab shipment\./)
    assert.equal((html.match(/<section class="ticket"/g) || []).length, 10)
    assert.match(html, /we can help tailor the program to your exact needs/i)
    assert.match(html, /shots\/label-setup\.png/)
  } finally {
    await stop(ctx)
  }
})

test('the demo page plays a narrated walkthrough instead of a typed request', async () => {
  const ctx = await start()
  try {
    const html = await (await fetch(`${ctx.base}/question.html`)).text()
    assert.match(html, /Watch the demo/)
    assert.match(html, /<video[^>]*controls/)
    assert.match(html, /media\/simple-harvest-demo\.mp4/)
    assert.match(html, /media\/simple-harvest-demo\.vtt/)
    assert.match(html, /\$4,000 once, or \$500 a month for 12 months/)
    assert.match(html, /\$1,000 a year/)
    assert.match(html, /30-day demo/)
    assertTrialDownloads(html)
    assert.match(html, /Simple Harvest, Fort Morgan, Colorado/)
    assert.match(html, /Ask us a question/)
    assert.doesNotMatch(html, /Stratton/)
    assert.match(html, /Pounds typed in the tons box/)
    assert.match(html, /blank basis until the load is priced/)
    assert.match(html, /all-in cost of the pile/)
    assert.match(html, /RFV forage on its own tab/)
    assert.match(html, /without replacing a price you typed/)
    assert.match(html, /office still running the rest of the day/)
    assert.match(html, /<form method="post" action="question.html">/)
    assert.match(html, /id="ask"/)
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.match(home, /href="question.html">Watch the demo</)
    assert.match(home, /href="question.html#ask">Ask us a question</)
    assert.doesNotMatch(home, /Ask for the demo|Ask Stratton|Stratton/)
    const feature = await (await fetch(`${ctx.base}/feature.html`)).text()
    const review = await (await fetch(`${ctx.base}/review.html`)).text()
    assert.match(feature, /<form method="post" action="feature.html">/)
    assert.match(review, /<form method="post" action="review.html">/)
    const video = await fetch(`${ctx.base}/media/simple-harvest-demo.mp4`, {
      headers: { Range: 'bytes=0-15' },
    })
    assert.equal(video.status, 206)
    assert.match(video.headers.get('content-type'), /video\/mp4/)
    assert.match(video.headers.get('accept-ranges'), /bytes/)
    assert.match(video.headers.get('content-range'), /^bytes 0-15\//)
    const bytes = Buffer.from(await video.arrayBuffer())
    assert.equal(bytes.length, 16)
    assert.equal(bytes.subarray(4, 8).toString(), 'ftyp')
    const captions = await fetch(`${ctx.base}/media/simple-harvest-demo.vtt`)
    assert.equal(captions.status, 200)
    assert.match(captions.headers.get('content-type'), /text\/vtt/)
    const vtt = await captions.text()
    assert.match(vtt, /^WEBVTT/)
    assert.match(vtt, /Simple Harvest/)
    assert.match(vtt, /High Moisture Corn, Corn Silage, Sorghum Silage, Small Grains Silage, Alfalfa Haylage, and Dry Corn/)
    assert.match(vtt, /Colorado Corn Promotion Council/)
    assert.match(vtt, /Pull-out, feed, and pad docks belong to the grower, so they stay on the grower's check/)
    assert.match(vtt, /That number leaves out the corn assessment and the docks, because those are not the buyer's cost/)
    assert.match(vtt, /we can help tailor the program to your exact needs/i)
    assert.match(vtt, /four thousand dollars once, or five hundred dollars a month for twelve months, then one thousand dollars a year/)
    assert.match(vtt, /thirty-day demo/)
    assert.doesNotMatch(vtt, /Stratton|you still pay them out/)
  } finally {
    await stop(ctx)
  }
})

test('every crop list on the public pages has the five crops and Dry Corn as the sixth', async () => {
  const six = 'High Moisture Corn, Corn Silage, Sorghum Silage, Small Grains Silage, Alfalfa Haylage, and Dry Corn'
  const five = 'High Moisture Corn, Corn Silage, Sorghum Silage, Small Grains Silage, and Alfalfa Haylage'
  const ctx = await start()
  try {
    const home = await (await fetch(`${ctx.base}/`)).text()
    const demo = await (await fetch(`${ctx.base}/question.html`)).text()
    assert.match(home, new RegExp(`<meta name="description" content="[^"]*is for ${six}\\.">`))
    assert.match(home, /<ul class="crops">\s*<li>High Moisture Corn<\/li>\s*<li>Corn Silage<\/li>\s*<li>Sorghum Silage<\/li>\s*<li>Small Grains Silage<\/li>\s*<li>Alfalfa Haylage<\/li>\s*<li>Dry Corn<\/li>\s*<\/ul>/)
    assert.equal(home.split(six).length - 1, 3)
    const left = home.split(five).length - 1
    assert.equal(left, 1, 'only the RFV screenshot description keeps the five-crop wording')
    assert.match(home, new RegExp(`alt="RFV pricing with the December CME corn price and rows for ${five}\\."`))
    assert.match(demo, new RegExp(`<li>${six}</li>`))
    assert.equal(demo.includes(five), false)
  } finally {
    await stop(ctx)
  }
})

test('the home page has a Math Check line and a Harvest Day line', async () => {
  const ctx = await start()
  try {
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.match(home, /<p class="follow">Harvest Day holds the HMC and Dry Corn load entry\. A load can be saved before it has a grower\. It waits in a "Needs grower \/ field" list until someone assigns a grower and field\.<\/p>/)
    assert.match(home, /<p class="follow">Math Check checks the figures before a season is closed\. It sits between Export and Season Archive\.<\/p>/)
  } finally {
    await stop(ctx)
  }
})

test('the demo video, its captions, and the demo script cover all six crops, recent upgrades, and tailoring', () => {
  const vtt = fs.readFileSync(path.join(ROOT, 'media', 'simple-harvest-demo.vtt'), 'utf8')
  const script = fs.readFileSync(path.join(ROOT, 'simple-harvest-demo-script.txt'), 'utf8')
  for (const text of [vtt, script]) {
    assert.match(text, /High Moisture Corn, Corn Silage, Sorghum Silage, Small Grains Silage, Alfalfa Haylage, and Dry Corn/)
    assert.match(text, /Simple Track/)
    assert.match(text, /Math Check/)
    assert.match(text, /calibration label/)
    assert.match(text, /we can help tailor the program to your exact needs/i)
  }
  assert.match(script, /Voice: Kokoro \(af_heart, speed 0\.95\)/)
})

test('the home page, demo captions, and script say a company can choose its state assessment, with no rate', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  const start = html.indexOf('<section class="ticket" id="state-assessment">')
  assert.ok(start > 0)
  const section = html.slice(start, html.indexOf('</section>', start))
  assert.match(section, /Choose the state assessment for where you operate/)
  assert.match(section, /for the High Moisture Corn and Dry Corn you buy/)
  assert.match(section, /One state covers the whole company/)
  assert.match(section, /shots\/state-assessment\.png/)
  const vtt = fs.readFileSync(path.join(ROOT, 'media', 'simple-harvest-demo.vtt'), 'utf8')
  const script = fs.readFileSync(path.join(ROOT, 'simple-harvest-demo-script.txt'), 'utf8')
  const spoken = vtt.split('\n\n').slice(1).map((cue) => cue.trim().split('\n').slice(2).join(' '))
  for (const line of spoken) assert.ok(script.includes(line), `script is missing: ${line}`)
  const step = spoken.filter((line) => /assessment|your own state|your state/i.test(line)).join(' ')
  assert.match(step, /I'll choose Nebraska/)
  assert.match(step, /check your state's current rules/i)
  for (const text of [section, step]) assert.doesNotMatch(text, /\$|\bcents?\b|¢|%|per bushel|Wisconsin/i)
})

test('the home page says how settlements reach QuickBooks Desktop and QuickBooks Online, and the question page links to it', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  const start = html.indexOf('<section class="ticket" id="quickbooks">')
  assert.ok(start > 0)
  const section = html.slice(start, html.indexOf('</section>', start))
  assert.match(section, /QuickBooks Desktop\.<\/strong> Export settlements and payouts as an \.IIF file, ready to import/)
  assert.match(section, /QuickBooks Online\.<\/strong> Connect the app straight to your live QuickBooks company/)
  assert.match(section, /never asks for your QuickBooks password and never stores it/)
  assert.match(section, /needs a Client ID and Client Secret from an Intuit developer account/)
  const stubs = [...html.matchAll(/<p class="stub">(\d+)<\/p>/g)].map((match) => Number(match[1]))
  assert.deepEqual(stubs, stubs.map((_, index) => index + 1))
  const question = fs.readFileSync(path.join(ROOT, 'question.html'), 'utf8')
  assert.match(question, /QuickBooks Desktop as \.IIF files, or straight to QuickBooks Online, <a href="index\.html#quickbooks">/)
})

test('icon is the jpeg shipped with the site', async () => {
  const ctx = await start()
  try {
    const res = await fetch(`${ctx.base}/simple-harvest-icon.jpg`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /image\/jpeg/)
    const bytes = Buffer.from(await res.arrayBuffer())
    assert.equal(bytes[0], 0xff)
    assert.equal(bytes[1], 0xd8)
    assert.ok(bytes.length > 10000)
  } finally {
    await stop(ctx)
  }
})

test('a review is saved for us to read and is not shown', async () => {
  const ctx = await start()
  try {
    const posted = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ada', text: 'Works on harvest day.', website: '' }),
    })
    const html = await posted.text()
    assert.match(html, /A review is saved for us to read/)
    assert.match(html, /Saved\. Your review is saved for us to read\./)
    assert.doesNotMatch(html, /Works on harvest day\./)
    assert.doesNotMatch(html, />Ada</)
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.doesNotMatch(home, /Works on harvest day\./)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.reviews[0].text, 'Works on harvest day.')
    assert.equal(saved.reviews[0].name, 'Ada')
    const api = await (await fetch(`${ctx.base}/api/reviews`)).json()
    assert.deepEqual(api.reviews, [])
  } finally {
    await stop(ctx)
  }
})

function postRaw(port, urlPath, { headers, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...headers,
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('a same-origin hello is saved and mailed', async () => {
  const sent = []
  const ctx = await start({
    mail: async (message) => {
      sent.push(message)
    },
  })
  try {
    const posted = await fetch(`${ctx.base}/api/question`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: ctx.base,
      },
      body: JSON.stringify({ text: 'hello' }),
    })
    assert.equal(posted.status, 200)
    assert.deepEqual(await posted.json(), { ok: true })
    assert.deepEqual(sent, [{ name: '', text: 'hello' }])
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions[0].text, 'hello')
    const script = fs.readFileSync(path.join(ROOT, 'site.js'), 'utf8')
    assert.match(script, /function submitTarget\(form\)/)
    assert.match(script, /return new URL\('\/api\/question', window\.location\.origin\)/)
    assert.match(script, /fetch\(submitTarget\(form\)/)
    assert.doesNotMatch(script, /fetch\(form\.action/)
  } finally {
    await stop(ctx)
  }
})

test('the default https port still counts as the same host', async () => {
  const ctx = await start()
  try {
    const saved = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: 'simpleharvestmanager.com:443',
        Origin: 'https://simpleharvestmanager.com',
      },
      body: JSON.stringify({ text: 'hello' }),
    })
    assert.equal(saved.status, 200)
    assert.equal(JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8')).questions[0].text, 'hello')
    const otherPort = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: 'simpleharvestmanager.com:443',
        Origin: 'http://simpleharvestmanager.com',
      },
      body: JSON.stringify({ text: 'wrong scheme' }),
    })
    assert.equal(otherPort.status, 403)
    const otherHost = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: 'simpleharvestmanager.com:443',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ text: 'other site' }),
    })
    assert.equal(otherHost.status, 403)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    assert.equal(JSON.parse(raw).questions.map((row) => row.text).join('\n'), 'hello')
    assert.doesNotMatch(raw, /wrong scheme|other site/)
  } finally {
    await stop(ctx)
  }
})

test('a hello from the public site is saved when the platform host differs', async () => {
  const ctx = await start()
  try {
    const saved = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: '10.0.0.8:8080',
        Origin: 'https://simple-harvest.apps.grok.bot',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: JSON.stringify({ kind: 'questions', text: 'hello' }),
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body, '{"ok":true}')
    const again = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: 'cdn.example:8443',
        Origin: 'https://simple-harvest.apps.grok.bot',
      },
      body: JSON.stringify({ kind: 'questions', text: 'hello again' }),
    })
    assert.equal(again.status, 200)
    const wrongScheme = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: '10.0.0.8:8080',
        Origin: 'http://simple-harvest.apps.grok.bot',
      },
      body: JSON.stringify({ text: 'wrong scheme' }),
    })
    assert.equal(wrongScheme.status, 403)
    const otherHost = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: '10.0.0.8:8080',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ text: 'other site' }),
    })
    assert.equal(otherHost.status, 403)
    const crossSite = await postRaw(ctx.port, '/api/question', {
      headers: {
        Host: '10.0.0.8:8080',
        Origin: 'https://simple-harvest.apps.grok.bot',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ text: 'from another site' }),
    })
    assert.equal(crossSite.status, 403)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    assert.equal(JSON.parse(raw).questions.map((row) => row.text).join('\n'), 'hello\nhello again')
    assert.doesNotMatch(raw, /wrong scheme|other site|from another site/)
  } finally {
    await stop(ctx)
  }
})

test('a web request from the public site saves hello', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-'))
  const dataPath = path.join(dir, 'submissions.json')
  const handler = createHandler({
    dataPath,
    root: ROOT,
    storage: 'file',
    mail: async () => ({ sent: true }),
  })
  try {
    const saved = await acceptWeb(new Request('https://10.0.0.8/api/question', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://simple-harvest.apps.grok.bot',
      },
      body: JSON.stringify({ kind: 'questions', text: 'hello' }),
    }), '/api/question', handler)
    assert.equal(saved.status, 200)
    assert.deepEqual(await saved.json(), { ok: true })
    assert.equal(JSON.parse(fs.readFileSync(dataPath, 'utf8')).questions[0].text, 'hello')
    const blocked = await acceptWeb(new Request('https://10.0.0.8/api/question', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://evil.example',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ text: 'from another site' }),
    }), '/api/question', handler)
    assert.equal(blocked.status, 403)
    assert.doesNotMatch(fs.readFileSync(dataPath, 'utf8'), /from another site/)
    for (const name of ['question', 'feature', 'review']) {
      const route = await import(`./api/${name}.mjs`)
      assert.equal(typeof route.default, 'function', name)
      assert.equal(typeof route.POST, 'function', name)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('web requests with no readable address share one limited bucket and spoofed headers pick no visitor', async () => {
  const previous = process.env.VERCEL
  delete process.env.VERCEL
  const secret = 'web-visitor-key-0123456789abcdef0123456789abcdef'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-visitor-'))
  const dataPath = path.join(dir, 'submissions.json')
  const shared = {
    dataPath,
    root: ROOT,
    storage: 'file',
    tagSecret: secret,
    mailMax: 20,
    mail: async () => ({ sent: false }),
  }
  const spoofed = {
    'x-forwarded-for': '198.51.100.20',
    'x-real-ip': '198.51.100.21',
  }
  async function post(handler, pathname, text, extra) {
    return acceptWeb(new Request(`https://10.0.0.8${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://simple-harvest.apps.grok.bot',
        ...extra,
      },
      body: JSON.stringify({ text }),
    }), pathname, handler)
  }
  try {
    const open = createHandler({ ...shared, visitorMax: 1, maxHits: 1 })
    assert.equal((await post(open, '/api/question', 'one question', spoofed)).status, 200)
    const sharedFeature = await post(open, '/api/feature', 'one feature', spoofed)
    assert.equal(sharedFeature.status, 429)
    assert.equal((await sharedFeature.json()).error, 'Please wait a little while before sending another one.')
    assert.equal((await post(open, '/api/review', 'one review', { 'x-forwarded-for': '198.51.100.99' })).status, 429)
    const raw = fs.readFileSync(dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((row) => row.text), ['one question'])
    assert.deepEqual(saved.features, [])
    assert.deepEqual(saved.reviews, [])
    assert.equal(Object.keys(saved.hits).length, 1)
    assert.equal(Object.keys(saved.visitors).length, 1)
    assert.equal('tag' in saved.questions[0], false)
    const unknownTag = crypto.createHmac('sha256', secret).update('unknown').digest('hex')
    assert.equal(Object.hasOwn(saved.hits, unknownTag), false)
    assert.equal(raw.includes(unknownTag), false)
    assert.equal(raw.includes('unknown'), false)
    assert.equal(raw.includes('198.51.100.20'), false)
    assert.equal(raw.includes('198.51.100.21'), false)
    assert.equal(raw.includes('local-visitor-tag'), false)

    process.env.VERCEL = '1'
    const separate = createHandler({
      ...shared,
      dataPath: path.join(dir, 'separated.json'),
      visitorMax: 1,
      maxHits: 30,
    })
    assert.equal((await post(separate, '/api/question', 'first', { 'x-vercel-forwarded-for': '203.0.113.10' })).status, 200)
    const again = await post(separate, '/api/question', 'same visitor', { 'x-vercel-forwarded-for': '203.0.113.10' })
    assert.equal(again.status, 429)
    assert.equal((await again.json()).error, 'You have sent enough of these for now.')
    assert.equal((await post(separate, '/api/question', 'other question', { 'x-vercel-forwarded-for': '203.0.113.11' })).status, 200)
    assert.equal((await post(separate, '/api/feature', 'other feature', { 'x-vercel-forwarded-for': '203.0.113.11' })).status, 200)
    assert.equal((await post(separate, '/api/review', 'other review', { 'x-vercel-forwarded-for': '203.0.113.11' })).status, 200)
    const separated = JSON.parse(fs.readFileSync(path.join(dir, 'separated.json'), 'utf8'))
    assert.deepEqual(separated.questions.map((row) => row.text), ['first', 'other question'])
    assert.deepEqual(separated.features.map((row) => row.text), ['other feature'])
    assert.deepEqual(separated.reviews.map((row) => row.text), ['other review'])
    assert.deepEqual(Object.values(separated.hits).map((row) => row.count).sort(), [1, 3])
    const quotas = Object.values(separated.visitors).filter((row) => row.questions + row.features + row.reviews < 4)
    assert.equal(quotas.filter((row) => row.questions === 1 && row.features === 0 && row.reviews === 0).length, 1)
    assert.equal(quotas.filter((row) => row.questions === 1 && row.features === 1 && row.reviews === 1).length, 1)
    assert.equal(JSON.stringify(separated).includes('203.0.113'), false)
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a web request stops reading once the body passes the size limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-body-'))
  const dataPath = path.join(dir, 'submissions.json')
  const handler = createHandler({
    dataPath,
    root: ROOT,
    storage: 'file',
    mail: async () => ({ sent: false }),
  })
  const chunk = new Uint8Array(1000)
  chunk.fill(120)
  let pulled = 0
  const total = 50000
  const stream = new ReadableStream({
    pull(controller) {
      if (pulled >= total) {
        controller.close()
        return
      }
      pulled += chunk.byteLength
      controller.enqueue(chunk)
    },
  })
  try {
    const refused = await acceptWeb(new Request('https://10.0.0.8/api/question', {
      method: 'POST',
      duplex: 'half',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://simple-harvest.apps.grok.bot',
      },
      body: stream,
    }), '/api/question', handler)
    assert.equal(refused.status, 413)
    assert.equal((await refused.json()).error, 'That message is too large.')
    assert.ok(pulled < total, `read ${pulled}`)
    assert.ok(pulled <= 8000 + chunk.byteLength, `read ${pulled}`)
    const saved = await acceptWeb(new Request('https://10.0.0.8/api/question', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://simple-harvest.apps.grok.bot',
      },
      body: JSON.stringify({ text: 'short note' }),
    }), '/api/question', handler)
    assert.equal(saved.status, 200)
    assert.equal(JSON.parse(fs.readFileSync(dataPath, 'utf8')).questions.map((row) => row.text).join('\n'), 'short note')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('schema statements are sent one at a time', async () => {
  const seen = []
  await prepareSchema({
    async query(text) {
      seen.push(text)
      assert.equal(text.includes(';'), false)
    },
  })
  assert.ok(seen.length >= 5)
  assert.match(seen[0], /^create table if not exists submissions/i)
  assert.equal(seen.filter((text) => text.includes(';')).length, 0)
  const files = ['001_submissions.sql', '002_visitor.sql', '003_limits.sql', '004_mail_visitors.sql', '005_trial_signups.sql']
  for (const name of files) {
    const sql = fs.readFileSync(path.join(ROOT, 'migrations', name), 'utf8')
    const parts = sqlStatements(sql)
    assert.ok(parts.length >= 1, name)
    for (const part of parts) assert.equal(part.includes(';'), false, name)
  }
  const source = fs.readFileSync(path.join(ROOT, 'store.mjs'), 'utf8')
  assert.match(source, /prepareSchema\(db\)/)
  assert.doesNotMatch(source, /db\.query\(SCHEMA_SQL\)/)
})

test('a question is mailed and stays off the public pages', async () => {
  const sent = []
  const ctx = await start({
    mail: async (message) => {
      sent.push(message)
    },
  })
  try {
    const question = await fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: 'Sam', text: 'How does the demo start?' }),
    })
    assert.equal(question.status, 200)
    const feature = await fetch(`${ctx.base}/feature.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'A printed load sheet.' }),
    })
    assert.equal(feature.status, 200)
    assert.deepEqual(sent, [{ name: 'Sam', text: 'How does the demo start?' }])
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions[0].text, 'How does the demo start?')
    const home = await (await fetch(`${ctx.base}/`)).text()
    const reviewPage = await (await fetch(`${ctx.base}/review.html`)).text()
    assert.doesNotMatch(home, /How does the demo start/)
    assert.doesNotMatch(reviewPage, /How does the demo start/)
    assert.doesNotMatch(home, /@gmail\.com/)
  } finally {
    await stop(ctx)
  }
})

test('a question is still saved when mail is down', async () => {
  const ctx = await start({
    mail: async () => {
      throw new Error('smtp down')
    },
  })
  try {
    const question = await fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'Still save this question.' }),
    })
    assert.equal(question.status, 200)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions[0].text, 'Still save this question.')
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.doesNotMatch(home, /Still save this question/)
  } finally {
    await stop(ctx)
  }
})

test('mail is skipped when the settings are absent and sent when they are present', async () => {
  let opened = false
  const skipped = await sendQuestionMail(
    { name: 'Sam', text: 'Hello' },
    { env: {}, to: FAKE_ALERT_ADDRESS, connect: () => { opened = true } },
  )
  assert.deepEqual(skipped, { sent: false })
  assert.equal(opened, false)
  const mailEnv = { SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525', SMTP_USER: 'site@example.com', SMTP_PASS: 'pass-value-1234', MAIL_FROM: 'site@example.com' }
  for (const to of [undefined, '', 'not an address']) {
    const options = { env: mailEnv, connect: () => { opened = true } }
    if (to !== undefined) options.to = to
    assert.deepEqual(await sendQuestionMail({ name: 'Sam', text: 'Hello' }, options), { sent: false })
  }
  assert.equal(opened, false)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-mail-'))
  const keyPath = path.join(dir, 'key.pem')
  const certPath = path.join(dir, 'cert.pem')
  const made = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-nodes', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const cert = fs.readFileSync(certPath)
  const key = fs.readFileSync(keyPath)
  const pass = crypto.randomBytes(9).toString('hex')
  const smtp = await startSmtp({ cert, key })
  try {
    const sent = await sendQuestionMail(
      { name: 'Sam\nInjected', text: '.How does shrink work?' },
      {
        env: {
          SMTP_HOST: '127.0.0.1',
          SMTP_PORT: String(smtp.port),
          SMTP_USER: 'site@example.com',
          SMTP_PASS: pass,
          MAIL_FROM: 'site@example.com',
        },
        to: FAKE_ALERT_ADDRESS,
        tls: { ca: cert, servername: 'localhost' },
        timeoutMs: 3000,
      },
    )
    assert.deepEqual(sent, { sent: true })
    const transcript = smtp.lines.join('\n')
    assert.match(transcript, new RegExp(`RCPT TO:<${FAKE_ALERT_ADDRESS}>`))
    assert.match(transcript, /From: site@example.com/)
    assert.match(transcript, /Name: Sam Injected/)
    assert.match(transcript, /\.\.How does shrink work\?/)
    assert.match(transcript, new RegExp(Buffer.from('site@example.com').toString('base64')))
    assert.match(transcript, new RegExp(Buffer.from(pass).toString('base64')))
    const source = fs.readFileSync(path.join(ROOT, 'mail.mjs'), 'utf8')
    assert.match(source, /env\.SMTP_HOST/)
    assert.match(source, /env\.SMTP_PASS/)
    assert.doesNotMatch(source, new RegExp(pass))
  } finally {
    await new Promise((resolve) => smtp.server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('questions and feature requests are saved and are not shown', async () => {
  const ctx = await start()
  try {
    const question = await fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: 'Sam', text: 'How does the demo start?' }),
    })
    assert.equal(question.status, 200)
    const feature = await fetch(`${ctx.base}/feature.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'A printed load sheet.' }),
    })
    assert.equal(feature.status, 200)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions[0].text, 'How does the demo start?')
    assert.equal(saved.features[0].text, 'A printed load sheet.')
    assert.equal(saved.features[0].name, '')
    assert.deepEqual(saved.reviews, [])
    const reviewPage = await (await fetch(`${ctx.base}/review.html`)).text()
    const home = await (await fetch(`${ctx.base}/`)).text()
    const api = await (await fetch(`${ctx.base}/api/reviews`)).json()
    assert.doesNotMatch(reviewPage, /How does the demo start/)
    assert.doesNotMatch(reviewPage, /printed load sheet/)
    assert.doesNotMatch(home, /How does the demo start/)
    assert.doesNotMatch(home, /printed load sheet/)
    assert.equal(api.reviews.length, 0)
    assert.equal(await rawStatus(ctx.port, '/api/questions'), 404)
  } finally {
    await stop(ctx)
  }
})

test('review text is saved and is not placed on the page', async () => {
  const ctx = await start()
  try {
    await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: '<b>Ann</b>', text: '<script>alert(1)</script>' }),
    })
    const html = await (await fetch(`${ctx.base}/review.html`)).text()
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
    assert.doesNotMatch(html, /alert\(1\)/)
    assert.doesNotMatch(home, /alert\(1\)/)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.reviews[0].text, '<script>alert(1)</script>')
    assert.equal(saved.reviews[0].name, '<b>Ann</b>')
  } finally {
    await stop(ctx)
  }
})

test('private files and paths outside the site are not served', async () => {
  const ctx = await start()
  try {
    for (const urlPath of [
      '/data/submissions.json',
      '/server.mjs',
      '/server.test.mjs',
      '/store.mjs',
      '/mail.mjs',
      '/facebook.txt',
      '/cursor-app.json',
      '/vercel.json',
      '/package.json',
      '/package-lock.json',
      '/migrations/001_submissions.sql',
      '/scripts/migrate.mjs',
      '/scripts/build-public.mjs',
      '/node_modules/pg/package.json',
      '/../package.json',
      '/%2e%2e/package.json',
      '/styles.css/../../package.json',
    ]) {
      assert.equal(await rawStatus(ctx.port, urlPath), 404, urlPath)
    }
  } finally {
    await stop(ctx)
  }
})

test('empty, oversized, and honeypot posts are refused', async () => {
  const ctx = await start()
  try {
    const empty = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: 'A', text: '   ' }),
    })
    assert.equal(empty.status, 400)
    const huge = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'x'.repeat(9000) }),
    })
    assert.equal(huge.status, 413)
    const bait = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'Buy followers', website: 'http://spam.example' }),
    })
    assert.equal(bait.status, 200)
    if (fs.existsSync(ctx.dataPath)) {
      const raw = fs.readFileSync(ctx.dataPath, 'utf8')
      const saved = JSON.parse(raw)
      assert.deepEqual(saved.reviews, [])
      assert.deepEqual(saved.questions, [])
      assert.deepEqual(saved.features, [])
      assert.doesNotMatch(raw, /Buy followers|spam\.example|127\.0\.0\.1|local-visitor-tag/)
      for (const key of Object.keys(saved.hits || {})) assert.match(key, /^[0-9a-f]{64}$/)
    }
  } finally {
    await stop(ctx)
  }
})

test('posts slow down after too many from one address', async () => {
  const ctx = await start({ maxHits: 2, windowMs: 60000 })
  try {
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${ctx.base}/review.html`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ text: `Review ${i}` }),
      })
      assert.equal(res.status, 200)
    }
    const blocked = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'One more' }),
    })
    assert.equal(blocked.status, 429)
  } finally {
    await stop(ctx)
  }
})

test('facebook paste text names the page, about, and first post', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'facebook.txt')), false)
  const text = fs.readFileSync(path.join(ROOT, '..', 'branding', 'facebook-paste.txt'), 'utf8')
  assert.match(text, /PAGE NAME\nSimple Harvest/)
  assert.match(text, /ABOUT\n/)
  assert.match(text, /FIRST POST\n/)
  assert.doesNotMatch(text, /Stratton/)
  assert.match(text, /High Moisture Corn, Corn Silage, Sorghum Silage, Small Grains Silage, Alfalfa Haylage, and Dry Corn/)
  assert.doesNotMatch(text, /Small Grains Silage, and Alfalfa Haylage/)
  assert.match(text, /Fort Morgan, Colorado/)
  assert.match(text, /\$4,000 once/)
  assert.match(text, /\$500 a month for 12 months/)
  assert.match(text, /\$1,000 a year/)
  assert.match(text, /30-day demo/)
  assert.doesNotMatch(text, /@/)
  assert.doesNotMatch(text, /\b\d{3}[-.)]\d{3}\b/)
})

test('a post from another site is refused', async () => {
  const ctx = await start()
  try {
    const res = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ text: 'Posted from another site' }),
    })
    assert.equal(res.status, 403)
    if (fs.existsSync(ctx.dataPath)) {
      const raw = fs.readFileSync(ctx.dataPath, 'utf8')
      const saved = JSON.parse(raw)
      assert.deepEqual(saved.reviews, [])
      assert.deepEqual(saved.questions, [])
      assert.doesNotMatch(raw, /Posted from another site|127\.0\.0\.1|local-visitor-tag/)
    }
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.doesNotMatch(home, /Posted from another site/)
  } finally {
    await stop(ctx)
  }
})

test('the json file is the fallback and the database queries stay parameterized', async () => {
  const previous = process.env.DATABASE_URL
  delete process.env.DATABASE_URL
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-fallback-'))
  const dataPath = path.join(dir, 'submissions.json')
  const server = createServer({ dataPath, root: ROOT })
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    const res = await fetch(`http://127.0.0.1:${port}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: 'Ada', text: 'Saved in the file.' }),
    })
    assert.equal(res.status, 200)
    const saved = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
    assert.equal(saved.reviews[0].text, 'Saved in the file.')
    assert.deepEqual(saved.questions, [])
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  }

  assert.match(LIST_REVIEWS_SQL, /kind = \$1/)
  assert.match(INSERT_SQL, /values \(\$1, \$2, \$3, \$4, \$5, \$6\)/)
  assert.match(INSERT_SQL, /\$6/)
  assert.match(DELETE_EXPIRED_SQL, /kind = \$1/)
  assert.match(DELETE_EXPIRED_SQL, /created_at < \$2/)
  assert.doesNotMatch(DELETE_EXPIRED_SQL, /visitor/)
  assert.equal(NOTE_MAX_AGE_MS, 30 * 24 * 60 * 60 * 1000)
  assert.doesNotMatch(LIST_REVIEWS_SQL, /questions|features/)
  const source = fs.readFileSync(path.join(ROOT, 'store.mjs'), 'utf8')
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
  assert.doesNotMatch(source, /\$\{/)
  assert.doesNotMatch(source, /postgres(ql)?:\/\//i)
  assert.doesNotMatch(serverSource, /createHash/)
  assert.match(serverSource, /createHmac\('sha256', key\)/)
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'cursor-app.json'), 'utf8'))
  assert.deepEqual(config, { database: 'postgres' })
})

function memoryClient(rows) {
  const queries = []
  return {
    queries,
    async query(text, params) {
      queries.push({ text, params })
      if (text === COUNT_KIND_SQL) {
        return { rows: [{ n: rows.filter((row) => row.kind === params[0]).length }] }
      }
      if (text === COUNT_OWN_SQL) {
        return { rows: [{ n: rows.filter((row) => row.kind === params[0] && row.visitor === params[1]).length }] }
      }
      if (text === DELETE_EXPIRED_SQL) {
        const kind = params[0]
        const cutoff = params[1] instanceof Date ? params[1].getTime() : Date.parse(params[1])
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const at = Date.parse(rows[i].at || '')
          if (rows[i].kind === kind && Number.isFinite(at) && Number.isFinite(cutoff) && at < cutoff) {
            rows.splice(i, 1)
          }
        }
        return { rows: [] }
      }
      if (text === DELETE_STALE_OLDEST_SQL) {
        const cutoff = params[1] instanceof Date ? params[1].getTime() : Date.parse(params[1])
        const stale = rows
          .filter((row) => row.kind === params[0] && Date.parse(row.at || '') < cutoff)
          .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
          .slice(0, params[2])
        for (const row of stale) rows.splice(rows.indexOf(row), 1)
        return { rows: [] }
      }
      if (text === DELETE_OWN_SQL) {
        const kind = params[0]
        const tag = params[1]
        let left = params[2]
        for (let i = 0; i < rows.length && left > 0; i += 1) {
          if (rows[i].kind === kind && rows[i].visitor === tag) {
            rows.splice(i, 1)
            left -= 1
            i -= 1
          }
        }
        return { rows: [] }
      }
      if (text === INSERT_SQL) {
        rows.push({
          id: params[0],
          kind: params[1],
          name: params[2],
          text: params[3],
          at: params[4],
          visitor: params[5],
        })
        return { rows: [] }
      }
      return { rows: [] }
    },
  }
}

function limitTables(hits, quotas) {
  const queries = []
  const mail = { start_ms: null, count: 0 }
  function removeOlder(rows, cutoff) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].start_ms < cutoff) rows.splice(i, 1)
    }
  }
  function removeTag(rows, tag) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].tag === tag) rows.splice(i, 1)
    }
  }
  return {
    queries,
    mail,
    async query(text, params) {
      const sql = String(text)
      queries.push({ text: sql, params })
      if (sql.includes('submissions')) throw new Error('limit update touched a note')
      if (sql === DELETE_STALE_HITS_SQL) {
        removeOlder(hits, params[0])
        return { rows: [] }
      }
      if (sql === DELETE_STALE_QUOTAS_SQL) {
        removeOlder(quotas, params[0])
        return { rows: [] }
      }
      if (sql.includes('from limit_hits where tag = any')) {
        return { rows: hits.filter((row) => params[0].includes(row.tag)) }
      }
      if (sql.includes('from limit_quotas where tag = any')) {
        return { rows: quotas.filter((row) => params[0].includes(row.tag)) }
      }
      if (sql.includes('from limit_mail')) return { rows: [{ start_ms: mail.start_ms, count: mail.count }] }
      if (sql.startsWith('insert into limit_hits')) {
        const [tag, start_ms, count] = params
        const row = hits.find((item) => item.tag === tag)
        if (row) {
          row.start_ms = start_ms
          row.count = count
        } else hits.push({ tag, start_ms, count })
        return { rows: [] }
      }
      if (sql.startsWith('insert into limit_quotas')) {
        const [tag, questions, features, reviews, start_ms] = params
        const row = quotas.find((item) => item.tag === tag)
        if (row) Object.assign(row, { questions, features, reviews, start_ms })
        else quotas.push({ tag, questions, features, reviews, start_ms })
        return { rows: [] }
      }
      if (sql === 'delete from limit_hits where tag = $1') {
        removeTag(hits, params[0])
        return { rows: [] }
      }
      if (sql === 'delete from limit_quotas where tag = $1') {
        removeTag(quotas, params[0])
        return { rows: [] }
      }
      if (sql.startsWith('insert into limit_mail')) {
        mail.start_ms = params[0]
        mail.count = params[1]
        return { rows: [] }
      }
      return { rows: [] }
    },
  }
}

test('a full list refuses a new visitor and leaves every stored note in place', async () => {
  const secret = 'alpha-key-0123456789abcdef0123456789abcdef'
  const rows = [
    { id: 'old', kind: 'questions', visitor: visitorTag('203.0.113.10', secret), text: 'real note', at: '2020-01-01T00:00:00.000Z' },
    { id: 'other', kind: 'questions', visitor: visitorTag('203.0.113.11', secret), text: 'other note', at: '2020-01-02T00:00:00.000Z' },
  ]
  const before = JSON.stringify(rows)
  const client = memoryClient(rows)
  const saved = await addSubmission(client, 'questions', {
    id: 'new',
    name: 'Sam',
    text: 'push them off',
    at: '2026-11-28T00:00:00.000Z',
    visitor: '203.0.113.12',
  }, { listMax: 2, visitorMax: 2, tagSecret: secret, now: Date.parse('2020-01-03T00:00:00.000Z') })
  assert.deepEqual(saved, { full: true })
  assert.equal(JSON.stringify(rows), before)
  assert.equal(client.queries.some((query) => query.text === DELETE_OWN_SQL), false)
  assert.equal(client.queries.some((query) => query.text === INSERT_SQL), false)
  assert.equal(client.queries.some((query) => /^delete/i.test(query.text) && query.text !== DELETE_EXPIRED_SQL && query.text !== DELETE_STALE_OLDEST_SQL), false)
  assert.equal(JSON.stringify(client.queries).includes('203.0.113.12'), false)
  for (let i = 0; i < 25; i += 1) {
    const again = await addSubmission(memoryClient(rows), 'questions', {
      id: `flood${i}`,
      name: '',
      text: 'flood',
      at: '2026-11-28T00:00:00.000Z',
      visitor: `198.51.100.${i}`,
    }, { listMax: 2, visitorMax: 2, tagSecret: secret, now: Date.parse('2020-01-03T00:00:00.000Z') })
    assert.deepEqual(again, { full: true })
  }
  assert.equal(JSON.stringify(rows), before)
  const own = memoryClient(rows)
  const replaced = await addSubmission(own, 'questions', {
    id: 'later',
    name: 'Sam',
    text: 'later own note',
    at: '2020-01-03T00:00:01.000Z',
    visitor: '203.0.113.10',
  }, { listMax: 2, visitorMax: 2, tagSecret: secret, now: Date.parse('2020-01-03T00:00:00.000Z') })
  assert.deepEqual(replaced, { full: false })
  assert.deepEqual(rows.map((row) => row.text), ['other note', 'later own note'])
  const dropped = own.queries.find((query) => query.text === DELETE_OWN_SQL)
  assert.deepEqual(dropped.params, ['questions', visitorTag('203.0.113.10', secret), 1])
  assert.equal(JSON.stringify(own.queries).includes('203.0.113.10'), false)
})

test('a later note replaces that visitor own oldest row', async () => {
  const secret = 'alpha-key-0123456789abcdef0123456789abcdef'
  const mark = 'ab'.repeat(32)
  const rows = [
    { id: 'old', kind: 'questions', visitor: visitorTag('203.0.113.10', secret), text: 'oldest own', at: '2026-11-28T00:00:00.000Z' },
    { id: 'mid', kind: 'questions', visitor: visitorTag('203.0.113.10', secret), text: 'second own', at: '2026-11-28T00:00:01.000Z' },
    { id: 'keep', kind: 'questions', visitor: visitorTag('203.0.113.11', secret), text: 'kept other', at: '2026-11-28T00:00:02.000Z' },
  ]
  const client = memoryClient(rows)
  const saved = await addSubmission(client, 'questions', {
    id: 'later',
    name: 'Sam',
    text: 'later honest note',
    at: '2026-11-28T00:00:03.000Z',
    visitor: '203.0.113.10',
  }, { listMax: 500, visitorMax: 2, tagSecret: secret, now: Date.parse('2026-11-28T00:00:03.000Z') })
  assert.deepEqual(saved, { full: false })
  assert.deepEqual(rows.map((row) => row.text), ['second own', 'kept other', 'later honest note'])
  const insert = client.queries.find((query) => query.text === INSERT_SQL)
  assert.equal(insert.params[0], 'later')
  assert.equal(insert.params[2], 'Sam')
  assert.equal(insert.params[3], 'later honest note')
  assert.equal(insert.params[5], visitorTag('203.0.113.10', secret))
  assert.equal(insert.params.includes('203.0.113.10'), false)
  const dropped = client.queries.find((query) => query.text === DELETE_OWN_SQL)
  assert.deepEqual(dropped.params, ['questions', visitorTag('203.0.113.10', secret), 1])
  assert.equal(JSON.stringify(client.queries).includes(mark), false)
  assert.match(DELETE_OWN_SQL, /visitor = \$2/)
  assert.match(DELETE_OWN_SQL, /limit \$3/)
  assert.doesNotMatch(DELETE_OWN_SQL, /offset/)
})

test('a new row does not store the address or a client mark', async () => {
  const secret = 'alpha-key-0123456789abcdef0123456789abcdef'
  const mark = 'ab'.repeat(32)
  const rows = []
  const client = memoryClient(rows)
  const saved = await addSubmission(client, 'features', {
    id: 'abc',
    name: 'Sam',
    text: 'Private request',
    at: '2026-11-28T00:00:00.000Z',
    visitor: mark,
  }, { listMax: 2, tagSecret: secret })
  assert.deepEqual(saved, { full: false })
  const insert = client.queries.find((query) => query.text === INSERT_SQL)
  assert.equal(insert.params[5], visitorTag(mark, secret))
  assert.notEqual(insert.params[5], '')
  assert.equal(JSON.stringify(client.queries).includes(mark), false)
  assert.equal(client.queries.some((query) => query.text === DELETE_OWN_SQL), false)
  assert.equal(rows[0].text, 'Private request')
  assert.equal(rows[0].visitor, visitorTag(mark, secret))
  const bare = memoryClient([])
  await addSubmission(bare, 'features', {
    id: 'bare',
    name: 'Sam',
    text: 'Private request',
    at: '2026-11-28T00:00:00.000Z',
    visitor: mark,
  }, { listMax: 2, tagSecret: '' })
  const bareInsert = bare.queries.find((query) => query.text === INSERT_SQL)
  assert.equal(bareInsert.params[5], '')
  assert.equal(JSON.stringify(bare.queries).includes(mark), false)
  const known = memoryClient([])
  await addSubmission(known, 'features', {
    id: 'known',
    name: 'Sam',
    text: 'Private request',
    at: '2026-11-28T00:00:00.000Z',
    visitor: mark,
  }, { listMax: 2, tagSecret: 'local-visitor-tag' })
  const knownInsert = known.queries.find((query) => query.text === INSERT_SQL)
  const knownTag = crypto.createHmac('sha256', 'local-visitor-tag').update(mark).digest('hex')
  assert.equal(knownInsert.params[5], '')
  assert.equal(JSON.stringify(known.queries).includes(mark), false)
  assert.equal(JSON.stringify(known.queries).includes(knownTag), false)
})

test('the visitor tag is a keyed hash and not the address', () => {
  const address = '203.0.113.10'
  const tag = visitorTag(address, 'alpha-key-0123456789abcdef0123456789abcdef')
  assert.equal(visitorTag(address, 'alpha-key-0123456789abcdef0123456789abcdef'), tag)
  assert.notEqual(visitorTag(address, 'beta-key'), tag)
  assert.equal(tag.includes(address), false)
  assert.equal(tag.includes('alpha-key-0123456789abcdef0123456789abcdef'), false)
  assert.match(tag, /^[0-9a-f]{64}$/)
  const plain = crypto.createHash('sha256').update(address).digest('hex')
  const prefixed = crypto.createHash('sha256').update('simple-harvest-note\0').update(address).digest('hex')
  const known = crypto.createHmac('sha256', 'local-visitor-tag').update(address).digest('hex')
  assert.notEqual(tag, plain)
  assert.notEqual(tag, prefixed)
  assert.notEqual(tag, known)
  assert.equal(visitorTag(address, ''), '')
  assert.equal(visitorTag(address, 'local-visitor-tag'), '')
  const source = fs.readFileSync(path.join(ROOT, 'store.mjs'), 'utf8')
  assert.match(source, /createHmac/)
  assert.match(source, /VISITOR_TAG_SECRET/)
  assert.doesNotMatch(source, /createHmac\([^)]*local-visitor-tag/)
  assert.doesNotMatch(source, /return ['"]local-visitor-tag['"]/)
})

test('a limit refusal reads one row and does not take the advisory lock', async () => {
  const tag = visitorTag('203.0.113.10', 'alpha-key-0123456789abcdef0123456789abcdef')
  const queries = []
  const client = {
    async query(text, params) {
      queries.push({ text, params })
      if (String(text).includes('limit_hits')) return { rows: [{ start_ms: 0, count: 5 }] }
      if (String(text).includes('limit_quotas')) return { rows: [{ questions: 2, features: 0, reviews: 0 }] }
      return { rows: [] }
    },
  }
  assert.equal(await refusedHit(client, tag, 1000, 60000, 5), true)
  assert.equal(await refusedHit(client, tag, 60000, 60000, 5), false)
  assert.equal(await refusedQuota(client, tag, 'questions', 2), true)
  assert.equal(await refusedQuota(client, tag, 'features', 2), false)
  assert.equal(queries.some((query) => String(query.text).includes('pg_advisory')), false)
  assert.match(queries[0].text, /limit_hits where tag = \$1/)
  assert.deepEqual(queries[0].params, [tag])
  assert.equal(hitRowRefused(undefined, 0, 60000, 5), false)
  assert.equal(hitRowRefused({ start_ms: 0, count: 4 }, 1000, 60000, 5), false)
  assert.equal(quotaRowRefused({ questions: 1 }, 'questions', 2), false)
  assert.equal(await refusedHit(client, '', 1000, 60000, 5), false)
})

test('a limit update writes only that visitor', async () => {
  const tag = visitorTag('203.0.113.10', 'alpha-key-0123456789abcdef0123456789abcdef')
  const other = visitorTag('203.0.113.11', 'alpha-key-0123456789abcdef0123456789abcdef')
  const queries = []
  const client = {
    async query(text, params) {
      queries.push({ text: String(text), params })
      if (String(text).includes('from limit_hits')) return { rows: [{ tag, start_ms: 5, count: 1 }] }
      if (String(text).includes('from limit_quotas')) {
        return { rows: [{ tag, questions: 0, features: 0, reviews: 0, start_ms: 5 }] }
      }
      if (String(text).includes('from limit_mail')) return { rows: [{ start_ms: 0, count: 0 }] }
      return { rows: [] }
    },
  }
  const result = await applyLimitUpdate(client, [tag], (state) => {
    const hit = state.hits.get(tag)
    hit.count += 1
    state.visitors.get(tag).questions += 1
    state.mail.count += 1
    return 'saved'
  })
  assert.equal(result, 'saved')
  const text = queries.map((query) => query.text).join('\n')
  const hitRead = queries.find((query) => /from limit_hits where tag = any/.test(query.text))
  assert.match(hitRead.text, /from limit_hits where tag = any\(\$1::text\[\]\)/)
  assert.deepEqual(hitRead.params, [[tag]])
  assert.match(text, /from limit_quotas where tag = any\(\$1::text\[\]\)/)
  assert.match(text, /insert into limit_hits \(tag, start_ms, count\) values \(\$1, \$2, \$3\) on conflict/)
  assert.match(text, /insert into limit_quotas \(tag, questions, features, reviews, start_ms\) values/)
  assert.match(text, /on conflict \(tag\) do update set questions/)
  assert.equal(queries.some((query) => query.text === DELETE_STALE_HITS_SQL), false)
  assert.equal(queries.some((query) => query.text === DELETE_STALE_QUOTAS_SQL), false)
  assert.equal(queries.some((query) => query.text === 'delete from limit_hits where tag = $1'), false)
  assert.equal(queries.some((query) => query.text === 'delete from limit_quotas where tag = $1'), false)
  assert.equal(JSON.stringify(queries).includes(other), false)
  const hitWrite = queries.find((query) => query.text.startsWith('insert into limit_hits'))
  assert.deepEqual(hitWrite.params, [tag, 5, 2])
  const swept = []
  await sweepLimitRows({ async query(text, params) { swept.push({ text, params }); return { rows: [] } } })
  assert.deepEqual(swept.map((query) => query.text), [DELETE_STALE_HITS_SQL, DELETE_STALE_QUOTAS_SQL, DELETE_STALE_MAIL_VISITORS_SQL])
  assert.ok(Math.abs(swept[0].params[0] - (Date.now() - RATE_WINDOW_MS - SWEEP_MARGIN_MS)) < 10000)
  const dropped = []
  const dropping = {
    async query(sql, params) {
      dropped.push({ text: String(sql), params })
      if (String(sql).includes('from limit_hits')) return { rows: [{ tag, start_ms: 1, count: 1 }] }
      if (String(sql).includes('from limit_quotas')) return { rows: [] }
      if (String(sql).includes('from limit_mail')) return { rows: [] }
      return { rows: [] }
    },
  }
  await applyLimitUpdate(dropping, [tag], (state) => {
    state.hits.delete(tag)
  })
  const removal = dropped.find((query) => query.text === 'delete from limit_hits where tag = $1')
  assert.match(removal.text, /where tag = \$1/)
  assert.deepEqual(removal.params, [tag])
  const quotaRemoval = dropped.find((query) => query.text === 'delete from limit_quotas where tag = $1')
  assert.deepEqual(quotaRemoval.params, [tag])
  assert.equal(dropped.some((query) => query.text === DELETE_STALE_HITS_SQL), false)
  assert.equal(dropped.some((query) => query.text === DELETE_STALE_QUOTAS_SQL), false)
  assert.equal(JSON.stringify(dropped).includes(other), false)
  const source = fs.readFileSync(path.join(ROOT, 'store.mjs'), 'utf8')
  assert.doesNotMatch(source, /delete from limit_hits['"`]/)
  assert.doesNotMatch(source, /delete from limit_quotas['"`]/)
  assert.match(source, /delete from limit_hits where tag = \$1/)
  assert.match(source, /delete from limit_quotas where tag = \$1/)
  assert.match(source, /delete from limit_hits where start_ms < \$1/)
  assert.match(source, /delete from limit_quotas where start_ms < \$1/)
})

test('old limit rows are removed and a current visitor stays', async () => {
  const secret = 'alpha-key-0123456789abcdef0123456789abcdef'
  const current = visitorTag('203.0.113.20', secret)
  const recentOther = visitorTag('203.0.113.21', secret)
  const stale = visitorTag('203.0.113.22', secret)
  const now = Date.parse('2026-06-15T00:00:00.000Z')
  const age = NOTE_MAX_AGE_MS
  const hits = [
    { tag: current, start_ms: now - 60 * 1000, count: 2 },
    { tag: recentOther, start_ms: now - RATE_WINDOW_MS, count: 5 },
    { tag: stale, start_ms: now - RATE_WINDOW_MS - 1, count: 5 },
  ]
  const quotas = [
    { tag: current, questions: 1, features: 0, reviews: 0, start_ms: now - 10 * 60 * 1000 },
    { tag: recentOther, questions: 2, features: 1, reviews: 0, start_ms: now - QUOTA_WINDOW_MS },
    { tag: stale, questions: 2, features: 2, reviews: 2, start_ms: now - QUOTA_WINDOW_MS - 1 },
  ]
  const notes = [
    { id: 'current-note', visitor: recentOther, text: 'still here', at: new Date(now - 1000).toISOString() },
    { id: 'old-note', visitor: stale, text: 'aged note', at: new Date(now - age - 1).toISOString() },
  ]
  const client = limitTables(hits, quotas)
  const result = await applyLimitUpdate(client, [current], (state) => {
    state.hits.get(current).count += 1
    state.visitors.get(current).questions += 1
    state.mail.count += 1
    return 'saved'
  }, now)
  assert.equal(result, 'saved')
  assert.equal(hits.some((row) => row.tag === stale), true)
  assert.equal(client.queries.some((query) => query.text.startsWith('delete')), false)
  await sweepLimitRows(client, now)
  assert.equal(quotas.some((row) => row.tag === stale), true)
  assert.equal(hits.some((row) => row.tag === stale), true)
  await sweepLimitRows(client, now + SWEEP_MARGIN_MS)
  assert.deepEqual(hits.map((row) => row.tag).sort(), [current, recentOther].sort())
  assert.equal(hits.find((row) => row.tag === current).count, 3)
  assert.equal(hits.find((row) => row.tag === current).start_ms, now - 60 * 1000)
  assert.equal(hits.find((row) => row.tag === recentOther).count, 5)
  const currentQuota = quotas.find((row) => row.tag === current)
  assert.equal(currentQuota.questions, 2)
  assert.equal(currentQuota.features, 0)
  assert.equal(currentQuota.reviews, 0)
  assert.equal(currentQuota.start_ms, now - 10 * 60 * 1000)
  assert.deepEqual(quotas.find((row) => row.tag === recentOther), {
    tag: recentOther,
    questions: 2,
    features: 1,
    reviews: 0,
    start_ms: now - QUOTA_WINDOW_MS,
  })
  assert.equal(quotas.some((row) => row.tag === stale), false)
  assert.equal(hits.some((row) => row.tag === stale), false)
  assert.deepEqual(notes.map((row) => row.text), ['still here', 'aged note'])
  assert.equal(client.queries.some((query) => query.text.includes('submissions')), false)
  assert.equal(client.mail.count, 1)
  const staleHit = client.queries.find((query) => query.text === DELETE_STALE_HITS_SQL)
  const staleQuota = client.queries.find((query) => query.text === DELETE_STALE_QUOTAS_SQL)
  assert.deepEqual(staleHit.params, [now - RATE_WINDOW_MS - SWEEP_MARGIN_MS])
  assert.deepEqual(staleQuota.params, [now - QUOTA_WINDOW_MS - SWEEP_MARGIN_MS])
  const writes = client.queries.filter((query) => query.text.startsWith('insert into limit_'))
  assert.equal(writes.length, 3)
  for (const query of writes) {
    if (query.text.startsWith('insert into limit_mail')) continue
    assert.equal(query.params[0], current)
  }
  assert.equal(JSON.stringify(client.queries).includes(stale), false)
  assert.equal(JSON.stringify(client.queries).includes(recentOther), false)
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
  assert.match(serverSource, /const LIST_MAX = 500/)
})

test('old limit rows are swept outside the limit lock and only once in a while', async () => {
  const tag = visitorTag('203.0.113.30', 'sweep-key')
  const log = []
  let sweepFails = false
  const answer = (where, text) => {
    log.push(`${where}: ${text}`)
    if (where === 'pool' && text.startsWith('delete') && sweepFails) throw new Error('sweep down')
    if (text.includes('from limit_mail')) return { rows: [] }
    return { rows: [] }
  }
  const pool = {
    async query(text) {
      return answer('pool', String(text))
    },
    async connect() {
      return {
        async query(text) {
          return answer('client', String(text))
        },
        release() {
          log.push('release')
        },
      }
    },
  }
  const store = openStore({ storage: 'postgres', pool })
  const now = Date.parse('2026-11-30T12:00:00.000Z')
  const update = (at) => store.withLimits((state) => {
    state.hits.set(tag, { start: at, count: 1 })
    return 'ok'
  }, tag, at)
  const run = (step) => log.filter((line) => !/create |alter table/.test(line)).slice(step)

  assert.equal(await update(now), 'ok')
  const first = run(0)
  const locked = first.findIndex((line) => line.includes('pg_advisory_xact_lock'))
  const committed = first.indexOf('client: commit')
  const released = first.indexOf('release')
  assert.ok(locked >= 0 && committed > locked && released > committed)
  assert.equal(first.slice(locked, released).some((line) => /_ms </.test(line)), false)
  assert.deepEqual(first.slice(released + 1), [`pool: ${DELETE_STALE_HITS_SQL}`, `pool: ${DELETE_STALE_QUOTAS_SQL}`, `pool: ${DELETE_STALE_MAIL_VISITORS_SQL}`])

  let mark = run(0).length
  assert.equal(await update(now + SWEEP_EVERY_MS - 1), 'ok')
  assert.equal(run(mark).some((line) => line.includes('start_ms <')), false)

  mark = run(0).length
  sweepFails = true
  assert.equal(await update(now + SWEEP_EVERY_MS), 'ok')
  assert.deepEqual(run(mark).filter((line) => line.includes('start_ms <')), [`pool: ${DELETE_STALE_HITS_SQL}`])
})

test('with a real database, concurrent posts still meet every limit and the sweep keeps live rows', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to a scratch database to run' }, async () => {
  const schema = `harvest_test_${crypto.randomBytes(4).toString('hex')}`
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL })
  await admin.connect()
  await admin.query(`create schema ${schema}`)
  const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${schema}`, max: 10 })
  const secret = 'real-db-key-0123456789abcdef0123456789abcdef'
  const store = openStore({ storage: 'postgres', pool })
  const handler = (extra = {}) => createHandler({ root: ROOT, store, tagSecret: secret, mail: async () => ({ sent: true }), ...extra })
  const post = (run, kind, address, text) => acceptWeb(new Request(`https://10.0.0.8/api/${kind}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://simple-harvest.apps.grok.bot',
      'x-vercel-forwarded-for': address,
    },
    body: JSON.stringify({ text }),
  }), `/api/${kind}`, run)
  const count = async (sql, params) => (await pool.query(sql, params)).rows[0].n
  const now = Date.now()
  try {
    await prepareSchema(pool)
    const old = visitorTag('192.0.2.1', secret)
    const expired = visitorTag('192.0.2.2', secret)
    const live = visitorTag('192.0.2.3', secret)
    await pool.query('insert into limit_hits values ($1, $2, 5)', [old, now - NOTE_MAX_AGE_MS - 1000])
    await pool.query('insert into limit_quotas values ($1, 5, 5, 5, $2)', [expired, now - QUOTA_WINDOW_MS - SWEEP_MARGIN_MS - 1000])
    await pool.query('insert into limit_quotas values ($1, 0, 5, 0, $2)', [live, now - 30 * 60 * 1000])

    const plain = handler()
    const kinds = ['question', 'feature', 'review']
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => post(plain, kinds[i % 3], '203.0.113.10', `burst ${i}`)))
    assert.equal(burst.filter((res) => res.status === 200).length, 5)
    assert.equal(await count('select count(*)::int as n from submissions'), 5)
    assert.equal(await count('select count(*)::int as n from limit_hits where tag = $1', [old]), 0)
    assert.equal(await count('select count(*)::int as n from limit_quotas where tag = $1', [expired]), 0)
    assert.equal(await count('select count(*)::int as n from limit_quotas where tag = $1', [live]), 1)
    assert.equal((await post(plain, 'feature', '192.0.2.3', 'live quota')).status, 429)
    assert.equal((await post(plain, 'question', '192.0.2.3', 'other kind')).status, 200)

    const quick = handler({ windowMs: 300 })
    const first = await Promise.all(Array.from({ length: 8 }, (_, i) => post(quick, 'review', '203.0.113.20', `review ${i}`)))
    assert.equal(first.filter((res) => res.status === 200).length, 5)
    await new Promise((resolve) => setTimeout(resolve, 350))
    const later = await Promise.all(Array.from({ length: 3 }, (_, i) => post(quick, 'review', '203.0.113.20', `later ${i}`)))
    assert.deepEqual(later.map((res) => res.status), [429, 429, 429])
    assert.equal((await later[0].json()).error, 'You have sent enough of these for now.')
    assert.equal((await post(quick, 'question', '203.0.113.20', 'new kind')).status, 200)

    await pool.query("delete from submissions where kind = 'features'")
    for (let i = 0; i < 499; i += 1) {
      await pool.query(INSERT_SQL, [`pre${i}`, 'features', '', 'pre', new Date(now - 1000), visitorTag(`198.18.${i >> 8}.${i & 255}`, secret)])
    }
    const race = await Promise.all(Array.from({ length: 10 }, (_, i) => post(plain, 'feature', `198.51.100.${i + 1}`, `race ${i}`)))
    assert.deepEqual(race.map((res) => res.status).sort(), [200, ...Array(9).fill(409)])
    assert.equal(await count("select count(*)::int as n from submissions where kind = 'features'"), 500)
    assert.equal((await post(plain, 'feature', '198.51.100.99', 'one more')).status, 409)
    assert.equal(await count("select count(*)::int as n from submissions where kind = 'features'"), 500)
  } finally {
    await pool.end()
    await admin.query(`drop schema ${schema} cascade`)
    await admin.end()
  }
})

test('a refused post does not take the limit lock', async () => {
  const calls = []
  const state = () => ({ hits: new Map(), visitors: new Map(), mail: { start: null, count: 0 } })
  const store = {
    async listReviews() {
      return []
    },
    async add() {
      calls.push('add')
      return { full: false }
    },
    async hitRefused() {
      calls.push('peek-hit')
      return false
    },
    async quotaRefused() {
      calls.push('peek-quota')
      return false
    },
    async withLimits(fn) {
      calls.push('lock')
      return fn(state())
    },
  }
  const ctx = await start({ store, tagSecret: 'test-visitor-key-0123456789abcdef0123456789abcdef', mailMax: 20 })
  try {
    const empty = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    })
    assert.equal(empty.status, 400)
    const foreign = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ text: 'from elsewhere' }),
    })
    assert.equal(foreign.status, 403)
    const huge = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'x'.repeat(9000) }),
    })
    assert.equal(huge.status, 413)
    assert.deepEqual(calls, [])
    const saved = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'A real note' }),
    })
    assert.equal(saved.status, 200)
    assert.deepEqual(calls, ['peek-hit', 'peek-quota', 'lock', 'add'])
    const question = await fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'A real question' }),
    })
    assert.equal(question.status, 200)
    assert.deepEqual(calls, [
      'peek-hit', 'peek-quota', 'lock', 'add',
      'peek-hit', 'peek-quota', 'lock', 'add',
    ])
  } finally {
    await stop(ctx)
  }
})

test('a visitor already over a limit does not take the lock again', async () => {
  const calls = []
  const state = () => ({ hits: new Map(), visitors: new Map(), mail: { start: null, count: 0 } })
  const store = {
    async listReviews() {
      return []
    },
    async add() {
      calls.push('add')
      return { full: false }
    },
    async hitRefused() {
      calls.push('peek-hit')
      return true
    },
    async quotaRefused() {
      calls.push('peek-quota')
      return false
    },
    async withLimits(fn) {
      calls.push('lock')
      return fn(state())
    },
  }
  const ctx = await start({ store, tagSecret: 'test-visitor-key-0123456789abcdef0123456789abcdef', mailMax: 20 })
  try {
    const blocked = await fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'One more' }),
    })
    assert.equal(blocked.status, 429)
    assert.equal((await blocked.json()).error, 'Please wait a little while before sending another one.')
    assert.deepEqual(calls, ['peek-hit'])
  } finally {
    await stop(ctx)
  }
})

test('a visitor already at the kind quota does not take the lock again', async () => {
  const calls = []
  const state = () => ({ hits: new Map(), visitors: new Map(), mail: { start: null, count: 0 } })
  const store = {
    async listReviews() {
      return []
    },
    async add() {
      calls.push('add')
      return { full: false }
    },
    async hitRefused() {
      calls.push('peek-hit')
      return false
    },
    async quotaRefused() {
      calls.push('peek-quota')
      return true
    },
    async withLimits(fn) {
      calls.push('lock')
      return fn(state())
    },
  }
  const ctx = await start({ store, tagSecret: 'test-visitor-key-0123456789abcdef0123456789abcdef', mailMax: 20 })
  try {
    const blocked = await fetch(`${ctx.base}/feature.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'Another feature' }),
    })
    assert.equal(blocked.status, 429)
    assert.equal((await blocked.json()).error, 'You have sent enough of these for now.')
    assert.deepEqual(calls, ['peek-hit', 'peek-quota'])
  } finally {
    await stop(ctx)
  }
})

test('a known visitor key is not stored and the quota still applies', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const ctx = await start({ tagSecret: 'local-visitor-tag', maxHits: 30, visitorMax: 2, mailMax: 20 })
  async function post(text, ip) {
    return fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-vercel-forwarded-for': ip,
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    assert.equal((await post('first question', '203.0.113.10')).status, 200)
    assert.equal((await post('second question', '203.0.113.10')).status, 200)
    const third = await post('third question', '203.0.113.10')
    assert.equal(third.status, 429)
    assert.equal((await third.json()).error, 'You have sent enough of these for now.')
    assert.equal((await post('other question', '203.0.113.11')).status, 200)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((row) => row.text), ['first question', 'second question', 'other question'])
    const known = crypto.createHmac('sha256', 'local-visitor-tag').update('203.0.113.10').digest('hex')
    assert.equal(raw.includes(known), false)
    assert.equal(raw.includes('203.0.113.10'), false)
    assert.equal(raw.includes('local-visitor-tag'), false)
    assert.equal('visitor' in saved.questions[0], false)
    assert.equal('tag' in saved.questions[0], false)
    assert.deepEqual(saved.hits, {})
    assert.deepEqual(saved.visitors, {})
    assert.equal(saved.mail.count, 0)
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('an abandoned note ages out and a current note stays', async () => {
  const age = 30 * 24 * 60 * 60 * 1000
  const june1 = Date.parse('2020-06-01T00:00:00.000Z')
  const june2 = Date.parse('2020-06-02T00:00:00.000Z')
  const rows = [
    { id: 'old', kind: 'questions', visitor: visitorTag('203.0.113.10'), text: 'abandoned', at: '2020-01-01T00:00:00.000Z' },
    { id: 'keep', kind: 'questions', visitor: visitorTag('203.0.113.11'), text: 'current', at: '2020-06-01T00:00:00.000Z' },
  ]
  const client = memoryClient(rows)
  const saved = await addSubmission(client, 'questions', {
    id: 'new',
    name: '',
    text: 'from a new visitor',
    at: '2020-06-02T00:00:00.000Z',
    visitor: '203.0.113.12',
  }, { listMax: 2, visitorMax: 2, noteMaxAgeMs: age, now: june2 })
  assert.deepEqual(saved, { full: false })
  assert.deepEqual(rows.map((row) => row.text), ['current', 'from a new visitor'])
  assert.equal(client.queries.some((query) => query.text === DELETE_OWN_SQL), false)
  assert.equal(JSON.stringify(client.queries).includes('203.0.113.12'), false)
  const held = [
    { id: 'a', kind: 'questions', visitor: visitorTag('203.0.113.10'), text: 'current one', at: '2020-06-01T00:00:00.000Z' },
    { id: 'b', kind: 'questions', visitor: visitorTag('203.0.113.11'), text: 'current two', at: '2020-06-01T01:00:00.000Z' },
  ]
  const blockedClient = memoryClient(held)
  const blocked = await addSubmission(blockedClient, 'questions', {
    id: 'nope',
    name: '',
    text: 'no room',
    at: '2020-06-02T01:00:00.000Z',
    visitor: '203.0.113.13',
  }, { listMax: 2, visitorMax: 2, noteMaxAgeMs: age, now: Date.parse('2020-06-02T01:00:00.000Z') })
  assert.deepEqual(blocked, { full: true })
  assert.deepEqual(held.map((row) => row.text), ['current one', 'current two'])
  assert.equal(blockedClient.queries.some((query) => query.text === DELETE_OWN_SQL), false)
  assert.equal(blockedClient.queries.some((query) => query.text === INSERT_SQL), false)
  assert.equal(JSON.stringify(blockedClient.queries).includes('203.0.113.13'), false)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-age-'))
  const dataPath = path.join(dir, 'submissions.json')
  const store = openStore({ storage: 'file', dataPath })
  const row = (id, text, visitor, at) => ({ id, name: '', text, at, visitor })
  try {
    assert.deepEqual(await store.add('questions', row('old', 'abandoned', '203.0.113.10', '2020-01-01T00:00:00.000Z'), {
      listMax: 5,
      visitorMax: 2,
      noteMaxAgeMs: age,
      now: Date.parse('2020-01-01T00:00:00.000Z'),
    }), { full: false })
    assert.deepEqual(JSON.parse(fs.readFileSync(dataPath, 'utf8')).questions.map((item) => item.text), ['abandoned'])
    assert.deepEqual(await store.add('questions', row('keep', 'current', '203.0.113.11', '2020-06-01T00:00:00.000Z'), {
      listMax: 5,
      visitorMax: 2,
      noteMaxAgeMs: age,
      now: june1,
    }), { full: false })
    assert.deepEqual(await store.add('questions', row('new', 'from a new visitor', '203.0.113.12', '2020-06-02T00:00:00.000Z'), {
      listMax: 2,
      visitorMax: 2,
      noteMaxAgeMs: age,
      now: june2,
    }), { full: false })
    const raw = fs.readFileSync(dataPath, 'utf8')
    const listed = JSON.parse(raw)
    assert.deepEqual(listed.questions.map((item) => item.text), ['current', 'from a new visitor'])
    assert.equal('tag' in listed.questions[0], false)
    assert.equal('visitor' in listed.questions[0], false)
    assert.doesNotMatch(raw, /203\.0\.113|local-visitor-tag|abandoned/)
    assert.deepEqual(await store.add('questions', row('nope', 'no room', '203.0.113.13', '2020-06-02T01:00:00.000Z'), {
      listMax: 2,
      visitorMax: 2,
      noteMaxAgeMs: age,
      now: Date.parse('2020-06-02T01:00:00.000Z'),
    }), { full: true })
    assert.deepEqual(JSON.parse(fs.readFileSync(dataPath, 'utf8')).questions.map((item) => item.text), ['current', 'from a new visitor'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a stalled post does not block page or file reads', async () => {
  const ctx = await start({ bodyTimeoutMs: 400, requestTimeoutMs: 5000 })
  let postStatus = 'pending'
  const post = new Promise((resolve) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: ctx.port,
      path: '/review.html',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': 40,
      },
    }, (res) => {
      postStatus = res.statusCode
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', () => resolve(postStatus))
    req.flushHeaders()
  })
  try {
    const started = Date.now()
    const home = await fetch(`${ctx.base}/`)
    const css = await fetch(`${ctx.base}/styles.css`)
    const elapsed = Date.now() - started
    assert.equal(home.status, 200)
    assert.equal(css.status, 200)
    assert.ok(elapsed < 300, String(elapsed))
    assert.equal(await post, 408)
  } finally {
    await stop(ctx)
  }
})

test('a full list replaces that visitor oldest note and reviews stay off the page', async () => {
  const ctx = await start({ listMax: 2, visitorMax: 5, maxHits: 30, tagSecret: 'list-cap-key-0123456789abcdef0123456789abcdef' })
  async function post(path, text, id) {
    const res = await fetch(`${ctx.base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: `sh=${id}`,
      },
      body: JSON.stringify({ text }),
    })
    return res
  }
  try {
    assert.equal((await post('/question.html', 'oldest question', 'a'.repeat(32))).status, 200)
    assert.equal((await post('/question.html', 'middle question', 'b'.repeat(32))).status, 200)
    assert.equal((await post('/question.html', 'newest question', 'c'.repeat(32))).status, 200)
    assert.equal((await post('/feature.html', 'oldest feature', 'd'.repeat(32))).status, 200)
    assert.equal((await post('/feature.html', 'middle feature', 'e'.repeat(32))).status, 200)
    assert.equal((await post('/feature.html', 'newest feature', 'f'.repeat(32))).status, 200)
    assert.equal((await post('/review.html', 'oldest review', 'a'.repeat(32))).status, 200)
    assert.equal((await post('/review.html', 'middle review', 'b'.repeat(32))).status, 200)
    assert.equal((await post('/review.html', 'newest review', 'c'.repeat(32))).status, 200)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.deepEqual(saved.questions.map((row) => row.text), ['middle question', 'newest question'])
    assert.deepEqual(saved.features.map((row) => row.text), ['middle feature', 'newest feature'])
    assert.deepEqual(saved.reviews.map((row) => row.text), ['middle review', 'newest review'])
    const home = await (await fetch(`${ctx.base}/`)).text()
    const api = await (await fetch(`${ctx.base}/api/reviews`)).json()
    assert.deepEqual(api.reviews, [])
    assert.doesNotMatch(home, /oldest review|middle review|newest review/)
    assert.doesNotMatch(home, /oldest question|newest question|oldest feature|newest feature/)
  } finally {
    await stop(ctx)
  }
})

test('a public visitor cannot push another note off a full list', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const ctx = await start({ listMax: 2, visitorMax: 5, maxHits: 30, mailMax: 20, tagSecret: 'public-list-key-0123456789abcdef0123456789abcdef' })
  async function post(text, ip) {
    return fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-vercel-forwarded-for': ip,
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    assert.equal((await post('kept one', '203.0.113.10')).status, 200)
    assert.equal((await post('kept two', '203.0.113.11')).status, 200)
    const extra = await post('still saved', '203.0.113.12')
    assert.equal(extra.status, 409)
    assert.equal((await extra.json()).error, 'That list is full right now.')
    const later = await post('later honest note', '203.0.113.10')
    assert.equal(later.status, 200)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((row) => row.text), ['kept two', 'later honest note'])
    assert.doesNotMatch(raw, /203\.0\.113/)
    assert.equal('visitor' in saved.questions[0], false)
    assert.equal('tag' in saved.questions[0], false)
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.doesNotMatch(home, /kept one|kept two|still saved|later honest note/)
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('one saved visitor cannot crowd out another while a later note still saves', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-own-'))
  const dataPath = path.join(dir, 'submissions.json')
  const store = openStore({ storage: 'file', dataPath })
  const opts = { listMax: 10, visitorMax: 2, tagSecret: 'alpha-key-0123456789abcdef0123456789abcdef', now: Date.parse('2026-11-28T00:00:00.000Z') }
  const row = (id, text, visitor) => ({ id, name: '', text, at: '2026-11-28T00:00:00.000Z', visitor })
  try {
    assert.deepEqual(await store.add('questions', row('a1', 'first', '203.0.113.10'), opts), { full: false })
    assert.deepEqual(await store.add('questions', row('a2', 'second', '203.0.113.10'), opts), { full: false })
    assert.deepEqual(await store.add('questions', row('b1', 'other', '203.0.113.11'), opts), { full: false })
    assert.deepEqual(await store.add('questions', row('a3', 'later', '203.0.113.10'), opts), { full: false })
    const raw = fs.readFileSync(dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((item) => item.text), ['second', 'other', 'later'])
    assert.doesNotMatch(raw, /203\.0\.113/)
    assert.equal('visitor' in saved.questions[0], false)
    assert.equal('tag' in saved.questions[0], false)
    assert.deepEqual(decideKeep(500, 0, 500, 2), { full: true, drop: 0 })
    assert.deepEqual(decideKeep(499, 0, 500, 2), { full: false, drop: 0 })
    assert.deepEqual(decideKeep(500, 1, 500, 2), { full: false, drop: 1 })
    assert.deepEqual(decideKeep(3, 2, 500, 2), { full: false, drop: 1 })
    assert.deepEqual(decideKeep(500, 2, 500, 2), { full: false, drop: 1 })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('one browser cannot fill a list or push out older private entries', async () => {
  const ctx = await start({ listMax: 10, visitorMax: 2, maxHits: 30 })
  const browser = 'a'.repeat(32)
  const mark = 'cd'.repeat(32)
  async function post(path, text) {
    return fetch(`${ctx.base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: `sh=${browser}`,
      },
      body: JSON.stringify({ text, visitor: mark }),
    })
  }
  try {
    assert.equal((await post('/question.html', 'first question')).status, 200)
    assert.equal((await post('/question.html', 'second question')).status, 200)
    const extraQuestion = await post('/question.html', 'third question')
    assert.equal(extraQuestion.status, 429)
    assert.equal((await extraQuestion.json()).error, 'You have sent enough of these for now.')
    assert.equal((await post('/feature.html', 'first feature')).status, 200)
    assert.equal((await post('/feature.html', 'second feature')).status, 200)
    assert.equal((await post('/feature.html', 'third feature')).status, 429)
    assert.equal((await post('/review.html', 'first review')).status, 200)
    assert.equal((await post('/review.html', 'second review')).status, 200)
    assert.equal((await post('/review.html', 'third review')).status, 429)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.doesNotMatch(raw, new RegExp(browser))
    assert.doesNotMatch(raw, new RegExp(mark))
    assert.equal('visitor' in saved.questions[0], false)
    assert.deepEqual(saved.questions.map((row) => row.text), ['first question', 'second question'])
    assert.deepEqual(saved.features.map((row) => row.text), ['first feature', 'second feature'])
    assert.deepEqual(saved.reviews.map((row) => row.text), ['first review', 'second review'])
    const home = await (await fetch(`${ctx.base}/`)).text()
    const reviewPage = await (await fetch(`${ctx.base}/review.html`)).text()
    assert.doesNotMatch(home, /first review|second review|third review|first question|first feature/)
    assert.doesNotMatch(reviewPage, /first review|second review|third review|first question|first feature/)
    const api = await (await fetch(`${ctx.base}/api/reviews`)).json()
    assert.deepEqual(api.reviews, [])
  } finally {
    await stop(ctx)
  }
})

test('a visitor cannot pick the address the cap keys on', async () => {
  const ctx = await start({ visitorMax: 1, maxHits: 20, mailMax: 20 })
  async function post(text, extra) {
    return fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...extra,
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    assert.equal((await post('from the socket')).status, 200)
    const again = await post('same socket, other headers', { 'x-forwarded-for': '203.0.113.11', forwarded: 'for=203.0.113.12' })
    assert.equal(again.status, 429)
    assert.equal((await again.json()).error, 'You have sent enough of these for now.')
    const listed = await post('client listed a chain', { 'x-vercel-forwarded-for': '198.51.100.9, 203.0.113.12' })
    assert.equal(listed.status, 429)
    const otherHeaders = await post('other client headers', {
      'x-forwarded-for': '198.51.100.20',
      'x-real-ip': '198.51.100.21',
    })
    assert.equal(otherHeaders.status, 429)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    assert.doesNotMatch(raw, /203\.0\.113\.11/)
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((row) => row.text), ['from the socket'])
    assert.equal('visitor' in saved.questions[0], false)
  } finally {
    await stop(ctx)
  }
})

test('a host-supplied address names the visitor and no request header does', async () => {
  let hostAddress = '203.0.113.10'
  const ctx = await start({ visitorMax: 1, maxHits: 20, mailMax: 20, addressOf: () => hostAddress })
  async function post(text, extra) {
    return fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...extra },
      body: JSON.stringify({ text }),
    })
  }
  try {
    assert.equal((await post('from the host')).status, 200)
    const again = await post('same visitor', { 'x-vercel-forwarded-for': '203.0.113.99', 'x-forwarded-for': '198.51.100.9', 'x-real-ip': '198.51.100.8' })
    assert.equal(again.status, 429)
    assert.equal((await again.json()).error, 'You have sent enough of these for now.')
    hostAddress = '203.0.113.11'
    assert.equal((await post('other visitor')).status, 200)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    assert.doesNotMatch(raw, /203\.0\.113\.1[01]/)
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((row) => row.text), ['from the host', 'other visitor'])
    assert.equal('visitor' in saved.questions[0], false)
  } finally {
    await stop(ctx)
  }
})

test('the ten minute post limit ignores an address the visitor supplied', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const ctx = await start({ visitorMax: 30, maxHits: 1, mailMax: 30 })
  async function post(text, extra) {
    return fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...extra,
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    assert.equal((await post('host one', { 'x-vercel-forwarded-for': '203.0.113.10' })).status, 200)
    const again = await post('host one again', { 'x-vercel-forwarded-for': '203.0.113.10' })
    assert.equal(again.status, 429)
    assert.equal((await again.json()).error, 'Please wait a little while before sending another one.')
    assert.equal((await post('host two', { 'x-vercel-forwarded-for': '2001:db8::2' })).status, 200)
    assert.equal((await post('chain', { 'x-vercel-forwarded-for': '198.51.100.8, 203.0.113.10' })).status, 200)
    const otherChain = await post('other chain', {
      'x-forwarded-for': '203.0.113.40',
      'x-real-ip': '203.0.113.41',
      'x-vercel-forwarded-for': '198.51.100.9, 203.0.113.99',
    })
    assert.equal(otherChain.status, 429)
    assert.equal((await otherChain.json()).error, 'Please wait a little while before sending another one.')
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('rotating addresses cannot fill the question inbox', async () => {
  const sent = []
  const ctx = await start({
    visitorMax: 5,
    maxHits: 20,
    mailMax: 2,
    mailWindowMs: 60000,
    mail: async (message) => {
      sent.push(message.text)
    },
  })
  try {
    for (let i = 0; i < 4; i += 1) {
      const res = await fetch(`${ctx.base}/question.html`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-vercel-forwarded-for': `203.0.113.${i + 20}`,
        },
        body: JSON.stringify({ text: `question ${i}` }),
      })
      assert.equal(res.status, 200, String(i))
    }
    assert.deepEqual(sent, ['question 0', 'question 1'])
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.deepEqual(saved.questions.map((row) => row.text), ['question 0', 'question 1', 'question 2', 'question 3'])
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.doesNotMatch(home, /question 0|question 3/)
  } finally {
    await stop(ctx)
  }
})

test('a slow question email is waited for only briefly and the visitor is told', async () => {
  let release
  const hung = new Promise((resolve) => {
    release = resolve
  })
  const ctx = await start({
    mail: () => hung,
    mailWaitMs: 150,
  })
  try {
    const started = Date.now()
    const posted = await fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'Saved while mail waits.' }),
    })
    const elapsed = Date.now() - started
    assert.equal(posted.status, 200)
    assert.deepEqual(await posted.json(), { ok: true, mailed: false })
    assert.ok(elapsed < 1500, String(elapsed))
    const homeStarted = Date.now()
    const home = await fetch(`${ctx.base}/`)
    assert.equal(home.status, 200)
    assert.ok(Date.now() - homeStarted < 400)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions[0].text, 'Saved while mail waits.')
    assert.doesNotMatch(await home.text(), /Saved while mail waits/)
  } finally {
    release({ sent: false })
    await stop(ctx)
  }
})

async function postQuestion(ctx, text) {
  return fetch(`${ctx.base}/question.html`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ text }),
  })
}

async function postQuestionFrom(ctx, text, address) {
  return fetch(`${ctx.base}/question.html`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-vercel-forwarded-for': address },
    body: JSON.stringify({ text }),
  })
}

async function withLoggedErrors(run) {
  const logged = []
  const original = console.error
  console.error = (...args) => {
    logged.push(args.map(String).join(' '))
  }
  try {
    await run(logged)
  } finally {
    console.error = original
  }
}

test('a saved question tells the visitor when the email was refused, and logs no secret', async () => {
  const secret = crypto.randomBytes(9).toString('hex')
  const ctx = await start({
    mail: async () => {
      throw new Error('mail refused')
    },
  })
  try {
    await withLoggedErrors(async (logged) => {
      const posted = await postQuestion(ctx, `hello ${secret}`)
      assert.equal(posted.status, 200)
      assert.deepEqual(await posted.json(), { ok: true, mailed: false })
      assert.deepEqual(logged, ['question mail failed: mail refused'])
      assert.doesNotMatch(logged.join('\n'), new RegExp(secret))
    })
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions.length, 1)
  } finally {
    await stop(ctx)
  }
})

test('a saved question tells the visitor when the mail settings are missing', async () => {
  const ctx = await start({ mail: (message) => sendQuestionMail(message, { env: {} }) })
  try {
    await withLoggedErrors(async (logged) => {
      const posted = await postQuestion(ctx, 'hello')
      assert.deepEqual(await posted.json(), { ok: true, mailed: false })
      assert.equal(logged.length, 1)
      assert.match(logged[0], /mail settings are missing/)
    })
  } finally {
    await stop(ctx)
  }
})

test('question alerts go to the QUESTION_ALERT_ADDRESS secret, read per request, and a missing address skips the alert but saves the question', async () => {
  const previous = {}
  const names = ['QUESTION_ALERT_ADDRESS', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']
  for (const name of names) {
    previous[name] = process.env[name]
    delete process.env[name]
  }
  const ctx = await start({ mail: undefined, visitorMax: 20, maxHits: 50, mailMax: 50 })
  try {
    await withLoggedErrors(async (logged) => {
      const unset = [undefined, '', '   ', 'not an address', 'a@b']
      for (const [i, value] of unset.entries()) {
        if (value === undefined) delete process.env.QUESTION_ALERT_ADDRESS
        else process.env.QUESTION_ALERT_ADDRESS = value
        const posted = await postQuestionFrom(ctx, `no address ${i}`, `203.0.113.${i + 1}`)
        assert.equal(posted.status, 200)
        assert.deepEqual(await posted.json(), { ok: true, mailed: false })
      }
      assert.deepEqual(logged, Array(unset.length).fill('question mail not sent: QUESTION_ALERT_ADDRESS is not set to a valid address'))
      logged.length = 0
      process.env.QUESTION_ALERT_ADDRESS = FAKE_ALERT_ADDRESS
      const posted = await postQuestionFrom(ctx, 'address set', '203.0.113.50')
      assert.deepEqual(await posted.json(), { ok: true, mailed: false })
      assert.equal(logged.length, 1)
      assert.match(logged[0], /mail settings are missing/)
      assert.equal(logged.join('\n').includes(FAKE_ALERT_ADDRESS), false)
      delete process.env.QUESTION_ALERT_ADDRESS
      const again = await postQuestionFrom(ctx, 'address removed', '203.0.113.51')
      assert.deepEqual(await again.json(), { ok: true, mailed: false })
      assert.match(logged[1], /QUESTION_ALERT_ADDRESS is not set/)
    })
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions.length, 7)
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
    await stop(ctx)
  }
})

test('no email address is kept in the site code or pages', () => {
  const files = ['mail.mjs', 'server.mjs', 'store.mjs', 'index.html', 'question.html', 'feature.html', 'review.html', 'trial.html', 'site.js', 'vercel.json', 'cursor-app.json']
  const shape = /[A-Za-z0-9._%+-]+@(?!example\.(com|org)\b)[A-Za-z0-9-]+\.[A-Za-z]{2,}/
  for (const name of files) {
    const text = fs.readFileSync(path.join(ROOT, name), 'utf8')
    assert.doesNotMatch(text, shape, name)
    assert.doesNotMatch(text, /QUESTION_TO\b/, name)
  }
  const walkApi = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walkApi(full)
      else assert.doesNotMatch(fs.readFileSync(full, 'utf8'), shape, full)
    }
  }
  walkApi(path.join(ROOT, 'api'))
  const checklist = fs.readFileSync(path.join(ROOT, '..', 'RELEASE_CHECKLIST.md'), 'utf8')
  assert.match(checklist, /QUESTION_ALERT_ADDRESS/)
  assert.doesNotMatch(checklist, shape)
})

test('a saved question tells the visitor when the mail limit is used up', async () => {
  const sent = []
  const ctx = await start({
    visitorMax: 5,
    maxHits: 20,
    mailMax: 1,
    mailWindowMs: 60000,
    mail: async (message) => {
      sent.push(message.text)
    },
  })
  try {
    await withLoggedErrors(async (logged) => {
      const first = await postQuestionFrom(ctx, 'one', '203.0.113.71')
      assert.deepEqual(await first.json(), { ok: true })
      const second = await postQuestionFrom(ctx, 'two', '203.0.113.72')
      assert.deepEqual(await second.json(), { ok: true, mailed: false })
      assert.deepEqual(logged, ['question mail not sent: the mail limit for this window is used up'])
    })
    assert.deepEqual(sent, ['one'])
  } finally {
    await stop(ctx)
  }
})

test('a form post with no email sent shows the not-emailed note, and an emailed one does not', async () => {
  const ctx = await start({ mail: async () => ({ sent: false }), visitorMax: 5, maxHits: 20 })
  try {
    await withLoggedErrors(async () => {
      const posted = await fetch(`${ctx.base}/question.html`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'text=hello',
      })
      assert.equal(posted.status, 303)
      assert.equal(posted.headers.get('location'), 'question.html?saved=nomail')
    })
    const page = await (await fetch(`${ctx.base}/question.html?saved=nomail`)).text()
    assert.match(page, /Saved, but the email alert did not go out/)
    const plain = await (await fetch(`${ctx.base}/question.html?saved=1`)).text()
    assert.doesNotMatch(plain, /email alert did not go out/)
    const feature = await (await fetch(`${ctx.base}/feature.html?saved=nomail`)).text()
    assert.doesNotMatch(feature, /email alert did not go out/)
  } finally {
    await stop(ctx)
  }
})

test('a new cookie cannot add another question or feature', async () => {
  const ctx = await start({ listMax: 10, visitorMax: 1, maxHits: 20 })
  async function post(path, text, id) {
    return fetch(`${ctx.base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: `sh=${id}`,
      },
      body: JSON.stringify({ text, visitor: id }),
    })
  }
  const a = 'a'.repeat(32)
  const b = 'b'.repeat(32)
  const c = 'c'.repeat(32)
  try {
    assert.equal((await post('/question.html', 'kept question', a)).status, 200)
    const extra = await post('/question.html', 'minted cookie', b)
    assert.equal(extra.status, 429)
    assert.equal((await extra.json()).error, 'You have sent enough of these for now.')
    assert.equal((await post('/question.html', 'another cookie', c)).status, 429)
    assert.equal((await post('/feature.html', 'kept feature', b)).status, 200)
    const extraFeature = await post('/feature.html', 'minted feature', c)
    assert.equal(extraFeature.status, 429)
    assert.equal((await extraFeature.json()).error, 'You have sent enough of these for now.')
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.doesNotMatch(raw, new RegExp(`${a}|${b}|${c}`))
    assert.equal('visitor' in saved.questions[0], false)
    assert.deepEqual(saved.questions.map((item) => item.text), ['kept question'])
    assert.deepEqual(saved.features.map((item) => item.text), ['kept feature'])
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.doesNotMatch(home, /kept question|minted cookie|kept feature/)
  } finally {
    await stop(ctx)
  }
})

test('one address can send only a few posts in ten minutes', async () => {
  const ctx = await start({ visitorMax: 30 })
  try {
    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(`${ctx.base}/question.html`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Cookie: `sh=${String(i).repeat(32)}`,
        },
        body: JSON.stringify({ text: `note ${i}` }),
      })
      assert.equal(res.status, 200, String(i))
    }
    const extra = await fetch(`${ctx.base}/feature.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: `sh=${'f'.repeat(32)}`,
      },
      body: JSON.stringify({ text: 'one more' }),
    })
    assert.equal(extra.status, 429)
    assert.equal((await extra.json()).error, 'Please wait a little while before sending another one.')
    const source = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
    assert.match(source, /const DEFAULT_HITS = 5/)
    assert.match(source, /const DEFAULT_WINDOW_MS = RATE_WINDOW_MS/)
    assert.equal(RATE_WINDOW_MS, 10 * 60 * 1000)
    assert.match(source, /const DEFAULT_MAIL_MAX = 5/)
    assert.match(source, /const VISITOR_MAX = VISITOR_SHARE/)
    assert.doesNotMatch(source, /process\.env\.VERCEL/)
    assert.match(source, /net\.isIP\(address\)/)
    assert.match(source, /function limited\(ctx, ip/)
    assert.match(source, /rememberHit\(ctx\.hits, ip/)
    assert.doesNotMatch(source, /sharedMaxHits|sharedVisitorMax|rememberSharedHit|sharedHits/)
    assert.doesNotMatch(source, /split\(','\)/)
    assert.doesNotMatch(source, /createHash/)
    assert.match(source, /function readVisitorCookie\(req, key\)/)
    assert.match(source, /crypto\.timingSafeEqual\(expected, given\)/)
  } finally {
    await stop(ctx)
  }
})

test('with Postgres storage a post is refused until VISITOR_TAG_SECRET is a usable value', async () => {
  const added = []
  const store = {
    mode: 'postgres',
    async listReviews() { return [] },
    async add(kind, row) { added.push(row.text); return { full: false } },
    async hitRefused() { return false },
    async quotaRefused() { return false },
    async withLimits(fn) {
      return fn({ hits: new Map(), visitors: new Map(), mail: { start: null, count: 0 }, mailVisitors: new Map() })
    },
  }
  const post = (ctx, text) => fetch(`${ctx.base}/api/question`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot' },
    body: JSON.stringify({ text }),
  })
  const previous = process.env.VISITOR_TAG_SECRET
  const logged = []
  const originalError = console.error
  console.error = (...args) => logged.push(args.join(' '))
  try {
    for (const secret of [undefined, '', '   ', 'local-visitor-tag', ' local-visitor-tag ', 'x'.repeat(31), `  ${'y'.repeat(31)}  `]) {
      const options = secret === undefined ? {} : { tagSecret: secret }
      delete process.env.VISITOR_TAG_SECRET
      const ctx = await start({ store, ...options })
      try {
        const res = await post(ctx, `refused ${JSON.stringify(secret)}`)
        assert.equal(res.status, 503, JSON.stringify(secret))
        assert.equal((await res.json()).error, 'Saving is not available right now. Try again later.')
      } finally {
        await stop(ctx)
      }
    }
    for (const short of ['local-visitor-tag', 'z'.repeat(31)]) {
      process.env.VISITOR_TAG_SECRET = short
      const weak = await start({ store })
      try {
        assert.equal((await post(weak, 'env weak value')).status, 503)
      } finally {
        await stop(weak)
      }
    }
    assert.deepEqual(added, [])
    const exact = await start({ store, tagSecret: 'e'.repeat(32) })
    try {
      assert.equal((await post(exact, 'exactly 32')).status, 200)
    } finally {
      await stop(exact)
    }
    added.length = 0
    const good = await start({ store, tagSecret: 'a-real-visitor-secret-value-0123456789abcdef0123456789abcdef' })
    try {
      assert.equal((await post(good, 'saved')).status, 200)
    } finally {
      await stop(good)
    }
    process.env.VISITOR_TAG_SECRET = 'another-real-visitor-secret-0123456789abcdef0123456789abcdef'
    const fromEnv = await start({ store })
    try {
      assert.equal((await post(fromEnv, 'saved from env')).status, 200)
    } finally {
      await stop(fromEnv)
    }
    assert.deepEqual(added, ['saved', 'saved from env'])
    const text = logged.join('\n')
    assert.match(text, /VISITOR_TAG_SECRET is not set to a usable value/)
    assert.equal(text.includes('another-real-visitor-secret-0123456789abcdef0123456789abcdef'), false)
    assert.equal(text.includes('a-real-visitor-secret-value-0123456789abcdef0123456789abcdef'), false)
  } finally {
    console.error = originalError
    if (previous === undefined) delete process.env.VISITOR_TAG_SECRET
    else process.env.VISITOR_TAG_SECRET = previous
  }
})

test('a visitor secret under 32 characters is never used as a key', () => {
  assert.equal(TAG_SECRET_MIN, 32)
  assert.equal(visitorKey('k'.repeat(31)), '')
  assert.equal(visitorKey(`  ${'k'.repeat(31)}  `), '')
  assert.equal(visitorTag('203.0.113.10', 'k'.repeat(31)), '')
  assert.equal(visitorKey('k'.repeat(32)), 'k'.repeat(32))
  assert.equal(visitorKey(`  ${'k'.repeat(32)}  `), 'k'.repeat(32))
  assert.match(visitorTag('203.0.113.10', 'k'.repeat(32)), /^[0-9a-f]{64}$/)
  assert.equal(savedVisitorTag('203.0.113.10', 'k'.repeat(31)), '')
})

test('the local JSON store still works without a visitor secret, and the known value is never used as a key', async () => {
  const ctx = await start({ tagSecret: undefined })
  const previous = process.env.VISITOR_TAG_SECRET
  delete process.env.VISITOR_TAG_SECRET
  try {
    const res = await fetch(`${ctx.base}/api/question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'local note' }),
    })
    assert.equal(res.status, 200)
    assert.equal(visitorTag('203.0.113.10', undefined), '')
    assert.equal(visitorTag('203.0.113.10', 'local-visitor-tag'), '')
    const source = fs.readFileSync(path.join(ROOT, 'store.mjs'), 'utf8')
    assert.doesNotMatch(source, /createHmac\([^)]*local-visitor-tag/)
    assert.doesNotMatch(source, /return ['"]local-visitor-tag['"]/)
  } finally {
    if (previous === undefined) delete process.env.VISITOR_TAG_SECRET
    else process.env.VISITOR_TAG_SECRET = previous
    await stop(ctx)
  }
})

test('screenshots stay on the page and contain only the picture', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  const shots = [
    ['season-board.png', 1440, 900],
    ['alfalfa-cuttings.png', 1921, 1153],
    ['harvest-ticket.png', 1901, 1124],
    ['shrink-and-cost.png', 1440, 900],
    ['rfv-and-board.png', 1500, 1000],
    ['payout-calendar.png', 1901, 1124],
    ['state-assessment.png', 1400, 875],
  ]
  assert.equal(shots.length, 7)
  for (const [name, width, height] of shots) {
    assert.match(html, new RegExp(`shots/${name}`))
    const bytes = fs.readFileSync(path.join(ROOT, 'shots', name))
    const types = pngChunkTypes(bytes)
    assert.deepEqual([...new Set(types)], ['IHDR', 'IDAT', 'IEND'])
    assert.deepEqual(pngSize(bytes), { width, height })
  }
})

test('the visitor cap map stays within its cap', () => {
  const visitors = new Map()
  const opts = { visitorMax: 1, visitorCap: 2, windowMs: 1000, now: 1 }
  assert.equal(takeVisitorSlot(visitors, 'a', 'questions', opts), true)
  assert.equal(takeVisitorSlot(visitors, 'a', 'questions', { ...opts, now: 2 }), false)
  assert.equal(takeVisitorSlot(visitors, 'b', 'reviews', { ...opts, now: 3 }), true)
  assert.equal(takeVisitorSlot(visitors, 'c', 'features', { ...opts, now: 4 }), true)
  assert.equal(visitors.size, 2)
  assert.equal(visitors.has('a'), false)
  assert.equal(visitors.has('c'), true)
})

test('a visitor quota clears one hour after it started', () => {
  const visitors = new Map()
  const hour = 60 * 60 * 1000
  const opts = { visitorMax: 5, visitorCap: 5, now: 0 }
  const id = '203.0.113.10'
  for (let i = 0; i < 5; i += 1) {
    assert.equal(takeVisitorSlot(visitors, id, 'questions', { ...opts, now: i * 1000 }), true)
  }
  assert.equal(takeVisitorSlot(visitors, id, 'questions', { ...opts, now: 10 * 60 * 1000 }), false)
  assert.equal(takeVisitorSlot(visitors, id, 'questions', { ...opts, now: hour - 1 }), false)
  assert.equal(visitors.get(id).questions, 5)
  assert.equal(takeVisitorSlot(visitors, id, 'questions', { ...opts, now: hour }), true)
  assert.equal(visitors.get(id).questions, 1)
  assert.equal(visitors.get(id).start, hour)
  assert.equal(takeVisitorSlot(visitors, id, 'features', { ...opts, now: hour + 1 }), true)
  assert.equal(QUOTA_WINDOW_MS, hour)
})

test('a quota row older than one hour never refuses a visitor', async () => {
  const tag = visitorTag('203.0.113.10', 'alpha-key-0123456789abcdef0123456789abcdef')
  const hour = QUOTA_WINDOW_MS
  const full = { questions: 5, features: 5, reviews: 5, start_ms: 1000 }
  assert.equal(quotaRowRefused(full, 'questions', 5, 1000 + hour - 1), true)
  assert.equal(quotaRowRefused(full, 'questions', 5, 1000 + hour), false)
  assert.equal(quotaRowRefused({ ...full, questions: 4 }, 'questions', 5, 1000 + hour - 1), false)
  assert.equal(quotaRowRefused({ start_ms: 1000, questions: 5 }, 'reviews', 5, 1000 + hour - 1), false)
  const client = {
    async query() {
      return { rows: [full] }
    },
  }
  assert.equal(await refusedQuota(client, tag, 'reviews', 5, 1000 + hour - 1), true)
  assert.equal(await refusedQuota(client, tag, 'reviews', 5, 1000 + hour), false)

  const now = Date.parse('2026-06-15T12:00:00.000Z')
  const other = visitorTag('203.0.113.30', 'alpha-key-0123456789abcdef0123456789abcdef')
  const quotas = [
    { tag, questions: 5, features: 5, reviews: 5, start_ms: now - hour - 1 },
    { tag: other, questions: 5, features: 0, reviews: 0, start_ms: now - hour - 1 },
  ]
  const db = limitTables([], quotas)
  const result = await applyLimitUpdate(db, [tag], (state) => {
    assert.equal(takeVisitorSlot(state.visitors, tag, 'questions', { visitorMax: 5, visitorCap: 1000, quotaWindowMs: hour, now }), true)
    return 'fresh'
  }, now)
  assert.equal(result, 'fresh')
  assert.deepEqual(quotas, [
    { tag, questions: 1, features: 0, reviews: 0, start_ms: now },
    { tag: other, questions: 5, features: 0, reviews: 0, start_ms: now - hour - 1 },
  ])
  await sweepLimitRows(db, now + SWEEP_MARGIN_MS)
  assert.deepEqual(quotas, [{ tag, questions: 1, features: 0, reviews: 0, start_ms: now }])
})

test('the count clears after one hour and the post limit still applies', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const realNow = Date.now
  let clock = Date.parse('2026-06-15T12:00:00.000Z')
  Date.now = () => clock
  const ctx = await start({ tagSecret: 'hour-window-key-0123456789abcdef0123456789abcdef', listMax: 50, mailMax: 50 })
  async function post(path, text) {
    return fetch(`${ctx.base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-vercel-forwarded-for': '203.0.113.77',
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await post('/question.html', `a${i}`)).status, 200, String(i))
    }
    const sixth = await post('/question.html', 'a5')
    assert.equal(sixth.status, 429)
    assert.equal((await sixth.json()).error, 'Please wait a little while before sending another one.')
    clock += 11 * 60 * 1000
    const quota = await post('/question.html', 'a5')
    assert.equal(quota.status, 429)
    assert.equal((await quota.json()).error, 'You have sent enough of these for now.')
    clock += 48 * 60 * 1000
    assert.equal((await post('/question.html', 'still blocked')).status, 429)
    clock += 2 * 60 * 1000
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await post('/question.html', `b${i}`)).status, 200, `b${i}`)
    }
    assert.equal((await post('/question.html', 'b5')).status, 429)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.deepEqual(saved.questions.map((row) => row.text), ['b0', 'b1', 'b2', 'b3', 'b4'])
  } finally {
    Date.now = realNow
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('one visitor stops at five of a kind and another visitor can still save', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const sent = []
  const ctx = await start({
    listMax: 50,
    maxHits: 30,
    mailMax: 30,
    mail: async (message) => {
      sent.push(message.text)
    },
  })
  async function post(path, text, ip, extra) {
    return fetch(`${ctx.base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-vercel-forwarded-for': ip,
        ...extra,
      },
      body: JSON.stringify({ text, visitor: 'client-picked' }),
    })
  }
  try {
    const questions = ['q1', 'q2', 'q3', 'q4', 'q5']
    for (const text of questions) {
      assert.equal((await post('/question.html', text, '203.0.113.1')).status, 200, text)
    }
    const sixth = await post('/question.html', 'q6', '203.0.113.1', {
      'x-forwarded-for': '203.0.113.50',
      'x-real-ip': '203.0.113.51',
    })
    assert.equal(sixth.status, 429)
    assert.equal((await sixth.json()).error, 'You have sent enough of these for now.')
    assert.equal((await post('/question.html', 'other visitor', '203.0.113.2')).status, 200)
    const features = ['f1', 'f2', 'f3', 'f4', 'f5']
    for (const text of features) {
      assert.equal((await post('/feature.html', text, '198.51.100.8')).status, 200, text)
    }
    const featureSix = await post('/feature.html', 'f6', '198.51.100.8')
    assert.equal(featureSix.status, 429)
    assert.equal((await featureSix.json()).error, 'You have sent enough of these for now.')
    assert.equal((await post('/feature.html', 'other feature', '198.51.100.9')).status, 200)
    const reviews = ['r1', 'r2', 'r3', 'r4', 'r5']
    for (const text of reviews) {
      assert.equal((await post('/review.html', text, '198.51.100.20')).status, 200, text)
    }
    assert.equal((await post('/review.html', 'r6', '198.51.100.20')).status, 429)
    assert.equal((await post('/question.html', 'later', '203.0.113.3')).status, 200)
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((row) => row.text), [...questions, 'other visitor', 'later'])
    assert.deepEqual(saved.features.map((row) => row.text), [...features, 'other feature'])
    assert.deepEqual(saved.reviews.map((row) => row.text), reviews)
    assert.deepEqual(sent, ['q1', 'other visitor', 'later'])
    assert.equal('visitor' in saved.questions[0], false)
    assert.doesNotMatch(raw, /client-picked|203\.0\.113\.1/)
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('a few questions do not lock the form for the next visitor', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const sent = []
  const ctx = await start({ maxHits: 20, mailMax: 20, windowMs: 60000, mail: async (message) => {
    sent.push(message.text)
  } })
  async function post(text, ip) {
    return fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-vercel-forwarded-for': ip,
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    assert.equal((await post('kept one', '203.0.113.1')).status, 200)
    assert.equal((await post('kept two', '203.0.113.2')).status, 200)
    assert.equal((await post('kept three', '203.0.113.3')).status, 200)
    assert.equal((await post('second from the first', '203.0.113.1')).status, 200)
    assert.equal((await post('third from the first', '203.0.113.1')).status, 200)
    assert.equal((await post('fourth from the first', '203.0.113.1')).status, 200)
    assert.equal((await post('fifth from the first', '203.0.113.1')).status, 200)
    const blocked = await post('sixth from the first', '203.0.113.1')
    assert.equal(blocked.status, 429)
    assert.equal((await blocked.json()).error, 'You have sent enough of these for now.')
    assert.equal((await post('still open', '203.0.113.4')).status, 200)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.deepEqual(saved.questions.map((row) => row.text), [
      'kept one',
      'kept two',
      'kept three',
      'second from the first',
      'third from the first',
      'fourth from the first',
      'fifth from the first',
      'still open',
    ])
    assert.deepEqual(sent, ['kept one', 'kept two', 'kept three', 'still open'])
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('five posts from one visitor do not lock the forms for everyone', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const sent = []
  const ctx = await start({
    visitorMax: 30,
    windowMs: 1000,
    mailMax: 30,
    mail: async (message) => {
      sent.push(message.text)
    },
  })
  async function post(path, text, ip) {
    return fetch(`${ctx.base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-vercel-forwarded-for': ip,
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    for (let i = 0; i < 5; i += 1) {
      const res = await post('/review.html', `note ${i}`, '203.0.113.1')
      assert.equal(res.status, 200, String(i))
    }
    const extra = await post('/question.html', 'one more', '203.0.113.1')
    assert.equal(extra.status, 429)
    assert.equal((await extra.json()).error, 'Please wait a little while before sending another one.')
    const other = await post('/question.html', 'from someone else', '198.51.100.20')
    assert.equal(other.status, 200)
    const chained = await post('/review.html', 'listed chain', '198.51.100.21, 203.0.113.40')
    assert.equal(chained.status, 200)
    const chainedAgain = await post('/review.html', 'listed chain again', '203.0.113.50, 198.51.100.22')
    assert.equal(chainedAgain.status, 200)
    await new Promise((resolve) => setTimeout(resolve, 1200))
    assert.equal((await post('/review.html', 'after the window', '203.0.113.1')).status, 200)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.deepEqual(saved.reviews.map((row) => row.text), [
      'note 0',
      'note 1',
      'note 2',
      'note 3',
      'note 4',
      'listed chain',
      'listed chain again',
      'after the window',
    ])
    assert.deepEqual(saved.questions.map((row) => row.text), ['from someone else'])
    assert.deepEqual(sent, ['from someone else'])
    assert.doesNotMatch(JSON.stringify(saved), /one more/)
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('saved limits still apply after a restart', async () => {
  const previous = process.env.VERCEL
  process.env.VERCEL = '1'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-restart-'))
  const dataPath = path.join(dir, 'submissions.json')
  const sent = []
  const servers = []
  function boot() {
    const server = createServer({
      dataPath,
      root: ROOT,
      storage: 'file',
      visitorMax: 2,
      maxHits: 5,
      windowMs: 60000,
      mailMax: 1,
      mailWindowMs: 60000,
      tagSecret: 'restart-visitor-key-0123456789abcdef0123456789abcdef',
      mail: (message) => {
        sent.push(message.text)
      },
    })
    return new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        servers.push(server)
        resolve(`http://127.0.0.1:${server.address().port}`)
      })
    })
  }
  async function post(base, text, ip, path = '/question.html') {
    return fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-vercel-forwarded-for': ip,
      },
      body: JSON.stringify({ text }),
    })
  }
  try {
    const first = await boot()
    assert.equal((await post(first, 'one', '203.0.113.10')).status, 200)
    assert.equal((await post(first, 'two', '203.0.113.10')).status, 200)
    assert.equal((await post(first, 'b1', '203.0.113.11')).status, 200)
    assert.equal((await post(first, 'b2', '203.0.113.11', '/feature.html')).status, 200)
    assert.equal((await post(first, 'b3', '203.0.113.11', '/review.html')).status, 200)
    assert.equal((await post(first, 'b4', '203.0.113.11', '/feature.html')).status, 200)
    assert.equal((await post(first, 'b5', '203.0.113.11', '/review.html')).status, 200)
    const limited = await post(first, 'b6', '203.0.113.11', '/question.html')
    assert.equal(limited.status, 429)
    assert.equal((await limited.json()).error, 'Please wait a little while before sending another one.')
    assert.deepEqual(sent, ['one'])
    const second = await boot()
    const quota = await post(second, 'three', '203.0.113.10')
    assert.equal(quota.status, 429)
    assert.equal((await quota.json()).error, 'You have sent enough of these for now.')
    const again = await post(second, 'b7', '203.0.113.11', '/question.html')
    assert.equal(again.status, 429)
    assert.equal((await again.json()).error, 'Please wait a little while before sending another one.')
    assert.equal((await post(second, 'other', '203.0.113.12')).status, 200)
    assert.deepEqual(sent, ['one'])
    const raw = fs.readFileSync(dataPath, 'utf8')
    const saved = JSON.parse(raw)
    assert.deepEqual(saved.questions.map((row) => row.text), ['one', 'two', 'b1', 'other'])
    assert.equal('visitor' in saved.questions[0], false)
    assert.equal('tag' in saved.questions[0], false)
    assert.doesNotMatch(raw, /203\.0\.113|local-visitor-tag/)
    for (const key of [...Object.keys(saved.hits), ...Object.keys(saved.visitors), ...Object.keys(saved.mailVisitors)]) {
      assert.match(key, /^[0-9a-f]{64}$/)
    }
    assert.equal(saved.mail.count, 1)
    assert.equal(Object.keys(saved.mailVisitors).length, 1)
  } finally {
    if (previous === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previous
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('question mail stays inside a short window', () => {
  const sends = { start: 0, count: 0 }
  assert.equal(takeMailSend(sends, 0, 2, 1000), true)
  assert.equal(takeMailSend(sends, 10, 2, 1000), true)
  assert.equal(takeMailSend(sends, 20, 2, 1000), false)
  assert.equal(takeMailSend(sends, 1000, 2, 1000), true)
  assert.equal(sends.count, 1)
})

test('the rate limit map stays within its cap', () => {
  const hits = new Map()
  const opts = { windowMs: 1000, maxHits: 100, hitCap: 2 }
  assert.equal(rememberHit(hits, 'a', 0, opts), false)
  assert.equal(rememberHit(hits, 'b', 10, opts), false)
  assert.equal(rememberHit(hits, 'c', 20, opts), false)
  assert.equal(hits.size, 2)
  assert.equal(hits.has('a'), false)
  assert.equal(hits.has('c'), true)

  const later = new Map()
  rememberHit(later, 'old', 0, { windowMs: 50, maxHits: 100, hitCap: 10 })
  rememberHit(later, 'new', 50, { windowMs: 50, maxHits: 100, hitCap: 10 })
  assert.equal(later.has('old'), false)
  assert.equal(later.has('new'), true)

  const flood = new Map()
  const floodOpts = { windowMs: 100000, maxHits: 100, hitCap: 5 }
  for (let i = 0; i < 40; i += 1) rememberHit(flood, 'ip-' + String(i), i, floodOpts)
  assert.equal(flood.size, 5)
  assert.equal(flood.has('ip-39'), true)
  assert.equal(flood.has('ip-0'), false)
})

test('migrate does nothing when the database setting is absent', () => {
  const env = { ...process.env }
  delete env.DATABASE_URL
  delete env.DATABASE_URL_UNPOOLED
  delete env.POSTGRES_URL
  delete env.POSTGRES_URL_NON_POOLING
  const child = spawnSync(process.execPath, ['scripts/migrate.mjs'], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
  })
  assert.equal(child.status, 0)
  assert.match(child.stdout, /migrate: nothing to do/)
  assert.doesNotMatch(`${child.stdout}${child.stderr}`, /postgres(ql)?:\/\//i)
})

async function postFrom(ctx, pathname, text, headers) {
  return fetch(`${ctx.base}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: JSON.stringify({ text }),
  })
}

test('a header changed on every request runs into the socket limit and gets no fresh bucket', async () => {
  const previous = process.env.VERCEL
  delete process.env.VERCEL
  const sent = []
  const ctx = await start({ visitorMax: 100, maxHits: 2, ceilingMax: 20, mailMax: 100, mail: async (m) => { sent.push(m.text); return { sent: true } } })
  try {
    const statuses = []
    for (let i = 0; i < 30; i += 1) {
      const res = await postFrom(ctx, '/question.html', `forged ${i}`, { 'x-vercel-forwarded-for': `203.0.113.${i + 1}` })
      statuses.push(res.status)
      if (res.status === 429) assert.equal((await res.json()).error, 'Please wait a little while before sending another one.')
    }
    assert.deepEqual(statuses.slice(0, 20), Array(20).fill(200))
    assert.deepEqual(statuses.slice(20), Array(10).fill(429))
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions.length, 20)
    assert.equal(sent.length, 20)
    assert.equal((await postFrom(ctx, '/feature.html', 'forged feature', { 'x-vercel-forwarded-for': '203.0.113.200' })).status, 429)
  } finally {
    if (previous !== undefined) process.env.VERCEL = previous
    await stop(ctx)
  }
})

test('a header changed on every request is held to the ceiling, which clears one short window after the flood', async () => {
  const ctx = await start({ visitorMax: 1, maxHits: 100, mailMax: 100, ceilingMax: 10, ceilingWindowMs: 150, ceilingHourMax: 20 })
  try {
    const statuses = []
    for (let i = 0; i < 14; i += 1) {
      const res = await postFrom(ctx, '/review.html', `forged ${i}`, { 'x-vercel-forwarded-for': `198.51.100.${i + 1}` })
      statuses.push(res.status)
      if (res.status === 429) assert.equal((await res.json()).error, 'Please wait a little while before sending another one.')
    }
    assert.deepEqual(statuses, [...Array(10).fill(200), ...Array(4).fill(429)])
    assert.equal((await postFrom(ctx, '/question.html', 'other kind', { 'x-vercel-forwarded-for': '198.51.100.99' })).status, 429)
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal((await postFrom(ctx, '/question.html', 'after the window', { 'x-vercel-forwarded-for': '198.51.100.100' })).status, 200)
    assert.equal((await postFrom(ctx, '/review.html', 'after the window too', { 'x-vercel-forwarded-for': '198.51.100.101' })).status, 200)
  } finally {
    await stop(ctx)
  }
})

test('a real visitor with one address is limited on their own and a refusal does not use the socket slot', async () => {
  const ctx = await start({ visitorMax: 1, maxHits: 100, ceilingMax: 10, mailMax: 100 })
  try {
    const mine = { 'x-vercel-forwarded-for': '203.0.113.10' }
    assert.equal((await postFrom(ctx, '/question.html', 'mine', mine)).status, 200)
    for (let i = 0; i < 25; i += 1) {
      const again = await postFrom(ctx, '/question.html', 'again', mine)
      assert.equal(again.status, 429)
      assert.equal((await again.json()).error, 'You have sent enough of these for now.')
    }
    for (let i = 0; i < 9; i += 1) {
      const res = await postFrom(ctx, '/question.html', `other ${i}`, { 'x-vercel-forwarded-for': `203.0.113.${20 + i}` })
      assert.equal(res.status, 200, String(i))
    }
    assert.equal((await postFrom(ctx, '/question.html', 'tenth other', { 'x-vercel-forwarded-for': '203.0.113.60' })).status, 429)
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.questions.length, 10)
  } finally {
    await stop(ctx)
  }
})

test('a list, a bad value, or no header all land in the socket bucket and stay limited', async () => {
  const ctx = await start({ visitorMax: 100, maxHits: 3, mailMax: 100 })
  try {
    const odd = [
      { 'x-vercel-forwarded-for': '203.0.113.1, 203.0.113.2' },
      { 'x-vercel-forwarded-for': 'not-an-address' },
      { 'x-vercel-forwarded-for': '203.0.113.3:8080' },
      { 'x-vercel-forwarded-for': '' },
      {},
      { 'x-forwarded-for': '203.0.113.4' },
      { 'x-vercel-forwarded-for': '999.1.1.1' },
    ]
    const statuses = []
    for (let i = 0; i < odd.length; i += 1) {
      statuses.push((await postFrom(ctx, '/feature.html', `odd ${i}`, odd[i])).status)
    }
    assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429, 429])
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.features.length, 3)
  } finally {
    await stop(ctx)
  }
})

test('with no socket at all, each forwarded source has its own ceiling row and one backstop holds the total', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-ceiling-'))
  const handler = createHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    tagSecret: 'web-ceiling-key-0123456789abcdef0123456789abcdef',
    visitorMax: 100,
    maxHits: 1,
    ceilingMax: 10,
    hintedMax: 12,
    mailMax: 100,
    mail: async () => ({ sent: true }),
  })
  async function post(extra) {
    return acceptWeb(new Request('https://10.0.0.8/api/question', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://simple-harvest.apps.grok.bot',
        ...extra,
      },
      body: JSON.stringify({ text: 'hello' }),
    }), '/api/question', handler)
  }
  try {
    const statuses = []
    for (let i = 0; i < 14; i += 1) {
      statuses.push((await post({ 'x-vercel-forwarded-for': `203.0.113.${i + 1}` })).status)
    }
    assert.deepEqual(statuses, [...Array(12).fill(200), ...Array(2).fill(429)])
    const raw = fs.readFileSync(path.join(dir, 'submissions.json'), 'utf8')
    assert.equal(raw.includes('203.0.113'), false)
    assert.equal((await post({})).status, 200)
    assert.equal((await post({})).status, 429)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('one address flooding the forms cannot lock out other addresses', async () => {
  const secret = 'flood-ceiling-key-0123456789abcdef0123456789abcdef'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-flood-'))
  const web = (dataPath, tagSecret) => {
    const handler = createHandler({ dataPath, root: ROOT, storage: 'file', tagSecret, ceilingMax: 50, hintedMax: 1000, mail: async () => ({ sent: true }) })
    return async (address, text) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://simple-harvest.apps.grok.bot',
        'x-vercel-forwarded-for': address,
      },
      body: JSON.stringify({ text }),
    }), '/api/feature', handler)
  }
  const node = async (tagSecret) => {
    const ctx = await start(tagSecret ? { tagSecret, ceilingMax: 50, hintedMax: 1000 } : { ceilingMax: 50, hintedMax: 1000 })
    const send = (address, text) => postFrom(ctx, '/feature.html', text, { 'x-vercel-forwarded-for': address })
    send.close = () => stop(ctx)
    return send
  }
  const setups = [
    ['web, saved limits', web(path.join(dir, 'web.json'), secret), path.join(dir, 'web.json')],
    ['node, saved limits', await node(secret)],
    ['node, memory limits', await node('')],
  ]
  try {
    for (const [label, send, dataPath] of setups) {
      const flood = []
      for (let i = 0; i < 60; i += 1) flood.push((await send('203.0.113.10', `flood ${i}`)).status)
      assert.deepEqual(flood, [...Array(5).fill(200), ...Array(55).fill(429)], label)
      for (let v = 0; v < 9; v += 1) {
        for (let i = 0; i < 5; i += 1) {
          assert.equal((await send(`198.51.100.${v + 1}`, `other ${v} ${i}`)).status, 200, `${label} ${v} ${i}`)
        }
      }
      const later = await send('198.51.100.50', 'a new address after the flood')
      if (dataPath) {
        assert.equal(later.status, 200, label)
        const saved = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
        assert.equal(saved.features.length, 51, label)
        assert.equal(saved.visitors[visitorTag('198.51.100.50', secret)].features, 1, label)
        assert.equal(saved.visitors[visitorTag('203.0.113.10', secret)].features, 5, label)
      } else {
        assert.equal(later.status, 429, label)
        assert.equal((await later.json()).error, 'Please wait a little while before sending another one.')
      }
    }
  } finally {
    for (const [, send] of setups) if (send.close) await send.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function startSmtp(identity) {
  const lines = []
  const server = net.createServer((socket) => {
    let secure = socket
    let mode = 'command'
    let buf = ''
    const write = (text) => secure.write(text)
    const onData = (chunk) => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).replace(/\r$/, '')
        buf = buf.slice(idx + 1)
        if (mode === 'data') {
          lines.push(line)
          if (line === '.') {
            mode = 'command'
            write('250 queued\r\n')
          }
          continue
        }
        lines.push(line)
        if (line.startsWith('EHLO')) {
          if (secure === socket) write('250-ready\r\n250-STARTTLS\r\n250 HELP\r\n')
          else write('250-ready\r\n250 AUTH LOGIN\r\n')
        } else if (line === 'STARTTLS') {
          write('220 go\r\n')
          secure.removeListener('data', onData)
          secure = new tls.TLSSocket(socket, { isServer: true, key: identity.key, cert: identity.cert })
          buf = ''
          mode = 'command'
          secure.on('data', onData)
        } else if (line === 'AUTH LOGIN') {
          mode = 'auth-user'
          write('334 VXNlcm5hbWU6\r\n')
        } else if (mode === 'auth-user') {
          mode = 'auth-pass'
          write('334 UGFzc3dvcmQ6\r\n')
        } else if (mode === 'auth-pass') {
          mode = 'command'
          write('235 ok\r\n')
        } else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) {
          write('250 ok\r\n')
        } else if (line === 'DATA') {
          mode = 'data'
          write('354 go\r\n')
        } else if (line === 'QUIT') {
          write('221 bye\r\n')
          secure.end()
        } else {
          write('250 ok\r\n')
        }
      }
    }
    socket.on('data', onData)
    write('220 ready\r\n')
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, lines })
    })
  })
}

function pngChunkTypes(bytes) {
  assert.equal(bytes[0], 0x89)
  assert.equal(bytes.toString('ascii', 1, 4), 'PNG')
  const types = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    types.push(type)
    offset += 12 + length
    if (type === 'IEND') break
  }
  assert.equal(offset, bytes.length)
  return types
}

function pngSize(bytes) {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function uploadSkipped(ignoreText, rel) {
  const rules = ignoreText.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
  const parts = rel.split('/')
  return rules.some((rule) => {
    const dirOnly = rule.endsWith('/')
    const pattern = (dirOnly ? rule.slice(0, -1) : rule).replace(/^\//, '')
    const glob = new RegExp(`^${pattern.split('*').map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
    if (pattern.includes('/')) {
      return parts.some((_, i) => glob.test(parts.slice(0, i + 1).join('/')) && (!dirOnly || i < parts.length - 1))
    }
    return parts.some((part, i) => glob.test(part) && (!dirOnly || i < parts.length - 1))
  })
}

const UPLOAD_KEPT = [
  '.vercelignore',
  'api/download.mjs',
  'api/feature.mjs',
  'api/license/activate.mjs',
  'api/license/deactivate.mjs',
  'api/license/owner-reset.mjs',
  'api/license/refresh.mjs',
  'api/owner/audit.mjs',
  'api/owner/company.mjs',
  'api/owner/overview.mjs',
  'api/qbo/callback.mjs',
  'api/question.mjs',
  'api/report-address.mjs',
  'api/report.mjs',
  'api/review.mjs',
  'api/stripe/webhook.mjs',
  'api/sync/pull.mjs',
  'api/sync/push.mjs',
  'api/sync/status.mjs',
  'api/trial/checkout.mjs',
  'api/trial/report.mjs',
  'api/trial/status.mjs',
  'api/version.mjs',
  'cursor-app.json',
  'feature.html',
  'index.html',
  'license.mjs',
  'mail.mjs',
  'media/demo-poster.jpg',
  'media/simple-harvest-demo.mp4',
  'media/simple-harvest-demo.vtt',
  'migrations/001_submissions.sql',
  'migrations/002_visitor.sql',
  'migrations/003_limits.sql',
  'migrations/004_mail_visitors.sql',
  'migrations/005_trial_signups.sql',
  'migrations/006_company_licensing.sql',
  'migrations/007_license_delivery.sql',
  'migrations/008_company_sync.sql',
  'migrations/009_owner_read_audit.sql',
  'migrations/010_signup_consent.sql',
  'owner.html',
  'owner.js',
  'ownerOverview.mjs',
  'package-lock.json',
  'package.json',
  'question.html',
  'review.html',
  'robots.txt',
  'scripts/build-public.mjs',
  'scripts/migrate.mjs',
  'server.mjs',
  'shots/alfalfa-cuttings.png',
  'shots/harvest-ticket.png',
  'shots/label-setup.png',
  'shots/payout-calendar.png',
  'shots/rfv-and-board.png',
  'shots/season-board.png',
  'shots/shrink-and-cost.png',
  'shots/state-assessment.png',
  'simple-harvest-icon.jpg',
  'site.js',
  'sitemap.xml',
  'store.mjs',
  'styles.css',
  'trial.html',
  'vercel.json',
]

function uploadedFiles() {
  const ignore = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8')
  const out = []
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name
      if (uploadSkipped(ignore, entry.isDirectory() ? `${rel}/x` : rel)) continue
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel)
      else out.push(rel)
    }
  }
  walk(ROOT, '')
  return out.sort()
}

test('the build writes a public directory and leaves private files out of it', () => {
  const privateNames = [
    'data/submissions.json',
    'server.test.mjs',
    'facebook.txt',
  ]
  const ignore = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8')
  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')
  const rootIgnore = fs.readFileSync(path.join(ROOT, '..', '.gitignore'), 'utf8')
  for (const name of privateNames) {
    assert.equal(uploadSkipped(ignore, name), true, name)
    assert.equal(uploadSkipped(gitignore, name), true, `gitignore ${name}`)
    assert.equal(uploadSkipped(rootIgnore, `site/${name}`), true, `site/${name}`)
  }
  for (const name of ['server.mjs', 'store.mjs', 'mail.mjs', 'package.json', 'package-lock.json', 'migrations/001_submissions.sql', 'api/question.mjs']) {
    assert.equal(uploadSkipped(ignore, name), false, name)
    assert.equal(uploadSkipped(gitignore, name), false, `gitignore ${name}`)
    assert.equal(uploadSkipped(rootIgnore, `site/${name}`), false, `site/${name}`)
  }
  for (const name of ['scripts/migrate.mjs', 'scripts/build-public.mjs', 'index.html', 'styles.css', 'site.js', 'question.html']) {
    assert.equal(uploadSkipped(ignore, name), false, name)
    assert.equal(uploadSkipped(gitignore, name), false, `gitignore ${name}`)
    assert.equal(uploadSkipped(rootIgnore, `site/${name}`), false, `site/${name}`)
    assert.equal(fs.existsSync(path.join(ROOT, name)), true, name)
  }
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))
  assert.equal(vercel.framework, null)
  assert.equal(vercel.outputDirectory, 'public')
  assert.match(vercel.buildCommand, /scripts\/migrate\.mjs/)
  assert.match(vercel.buildCommand, /scripts\/build-public\.mjs/)
  assert.equal(vercel.functions['api/*.mjs'].includeFiles, 'migrations/*.sql')
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.match(pkg.scripts.build, /scripts\/migrate\.mjs/)
  assert.match(pkg.scripts.build, /scripts\/build-public\.mjs/)

  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-public-'))
  const built = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-public.mjs')], {
    env: { ...process.env, PUBLIC_DIR: dest },
    encoding: 'utf8',
  })
  assert.equal(built.status, 0, built.stderr)
  for (const name of ['index.html', 'question.html', 'feature.html', 'review.html', 'trial.html', 'robots.txt', 'sitemap.xml', 'styles.css', 'site.js', 'simple-harvest-icon.jpg', 'shots/season-board.png', 'media/simple-harvest-demo.mp4', 'media/simple-harvest-demo.vtt', 'media/demo-poster.jpg']) {
    assert.equal(fs.existsSync(path.join(dest, name)), true, name)
  }
  for (const name of ['privacy.html', 'server.mjs', 'server.test.mjs', 'store.mjs', 'mail.mjs', 'package.json', 'package-lock.json', 'facebook.txt', 'cursor-app.json', 'vercel.json', 'data/submissions.json', 'migrations/001_submissions.sql', 'scripts/migrate.mjs', 'scripts/build-public.mjs', 'api/question.mjs', 'api/feature.mjs', 'api/review.mjs', 'api/report-address.mjs', 'api/report.mjs']) {
    assert.equal(fs.existsSync(path.join(dest, name)), false, name)
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'facebook.txt')), false)
  const served = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else served.push(full)
    }
  }
  walk(dest)
  const address = Buffer.from('@gmail.com')
  for (const file of served) {
    assert.equal(fs.readFileSync(file).includes(address), false, file)
  }
  const packed = []
  const walkPacked = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'public') continue
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name
      if (uploadSkipped(gitignore, rel) || uploadSkipped(rootIgnore, `site/${rel}`)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walkPacked(full, rel)
      else packed.push(rel)
    }
  }
  walkPacked(ROOT, '')
  for (const name of ['server.test.mjs', 'facebook.txt', 'data/submissions.json']) {
    assert.equal(packed.includes(name), false, name)
  }
  for (const name of ['scripts/migrate.mjs', 'scripts/build-public.mjs', 'index.html', 'vercel.json', 'server.mjs', 'store.mjs', 'mail.mjs', 'package.json', 'migrations/001_submissions.sql', 'api/question.mjs', 'api/feature.mjs', 'api/review.mjs', 'api/report-address.mjs', 'api/report.mjs']) {
    assert.equal(packed.includes(name), true, name)
  }
  for (const rel of packed) {
    assert.equal(fs.readFileSync(path.join(ROOT, rel)).includes(address), false, rel)
  }
  const dataFile = path.join(ROOT, 'data', 'submissions.json')
  if (fs.existsSync(dataFile)) {
    const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
    assert.deepEqual(saved, { questions: [], features: [], reviews: [] })
  }
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(top.status, 0, top.stderr)
  const listed = spawnSync('git', ['ls-files', '--', 'site/data/submissions.json'], {
    cwd: top.stdout.trim(),
    encoding: 'utf8',
  })
  assert.equal(listed.status, 0, listed.stderr)
  assert.equal(listed.stdout.trim(), '')
  fs.rmSync(dest, { recursive: true, force: true })
})

test('the upload keeps only what the host builds and runs, and the site starts from that set', async () => {
  assert.deepEqual(uploadedFiles(), UPLOAD_KEPT)
  const ignore = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8')
  for (const name of ['data/submissions.json', 'data/submissions.json.123.tmp', 'server.test.mjs', 'facebook.txt', 'simple-harvest-demo-script.txt', 'node_modules/pg/package.json', 'public/index.html', '.env', '.env.local', 'debug.log', 'index.html.bak', 'store.mjs~', 'media/.DS_Store']) {
    assert.equal(uploadSkipped(ignore, name), true, name)
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-upload-'))
  const env = { PATH: process.env.PATH, HOST: '127.0.0.1' }
  let child
  try {
    for (const rel of uploadedFiles()) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.copyFileSync(path.join(ROOT, rel), path.join(dir, rel))
    }
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir')
    for (const script of ['scripts/migrate.mjs', 'scripts/build-public.mjs']) {
      const built = spawnSync(process.execPath, [script], { cwd: dir, env, encoding: 'utf8' })
      assert.equal(built.status, 0, `${script} ${built.stderr}`)
    }
    for (const name of ['index.html', 'question.html', 'feature.html', 'review.html', 'styles.css', 'site.js', 'simple-harvest-icon.jpg', 'shots/season-board.png', 'media/simple-harvest-demo.mp4', 'media/simple-harvest-demo.vtt', 'media/demo-poster.jpg']) {
      assert.equal(fs.existsSync(path.join(dir, 'public', name)), true, name)
    }

    const routed = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const results = []
      for (const kind of ['question', 'feature', 'review']) {
        const { POST } = await import('./api/' + kind + '.mjs')
        const res = await POST(new Request('https://10.0.0.8/api/' + kind, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', 'x-vercel-forwarded-for': '203.0.113.77' },
          body: JSON.stringify({ text: 'from the packed copy' }),
        }))
        results.push(res.status)
      }
      console.log(JSON.stringify(results))
    `], { cwd: dir, env, encoding: 'utf8' })
    assert.equal(routed.status, 0, routed.stderr)
    assert.deepEqual(JSON.parse(routed.stdout.trim().split('\n').pop()), [200, 200, 200])

    const port = await new Promise((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address()
        probe.close(() => resolve(free))
      })
    })
    child = spawn(process.execPath, ['server.mjs'], { cwd: dir, env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server did not start')), 10000)
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('listening')) {
          clearTimeout(timer)
          resolve()
        }
      })
      child.on('exit', (code) => reject(new Error(`server exited ${code}`)))
    })
    const base = `http://127.0.0.1:${port}`
    for (const page of ['/', '/question.html', '/feature.html', '/review.html', '/styles.css', '/site.js', '/simple-harvest-icon.jpg', '/shots/season-board.png', '/media/simple-harvest-demo.vtt', '/media/demo-poster.jpg']) {
      const res = await fetch(`${base}${page}`)
      assert.equal(res.status, 200, page)
      await res.arrayBuffer()
    }
    const video = await fetch(`${base}/media/simple-harvest-demo.mp4`, { headers: { Range: 'bytes=0-99' } })
    assert.equal(video.status, 206)
    assert.equal((await video.arrayBuffer()).byteLength, 100)
    const saved = await postFrom({ base }, '/question.html', 'from the packed server', { 'x-vercel-forwarded-for': '203.0.113.78' })
    assert.equal(saved.status, 200)
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill()
      await exited
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('in-site links stay on one document so Back can return', () => {
  const script = fs.readFileSync(path.join(ROOT, 'site.js'), 'utf8')
  assert.match(script, /addEventListener\('popstate'/)
  assert.match(script, /history\.pushState/)
  assert.match(script, /source: 'cursor-app'/)
  assert.doesNotMatch(script, /@gmail\.com/)
  for (const name of ['index.html', 'question.html', 'feature.html', 'review.html']) {
    const html = fs.readFileSync(path.join(ROOT, name), 'utf8')
    assert.match(html, /<script src="site\.js"><\/script>/, name)
    assert.match(html, /<a href="https:\/\/www\.facebook\.com\/profile\.php\?id=61597208992272">Facebook<\/a>/, name)
  }
})

test('a page can be restored when the browser goes back', async () => {
  const ctx = await start()
  try {
    const home = await fetch(`${ctx.base}/`)
    assert.equal(home.status, 200)
    assert.match(home.headers.get('content-type'), /text\/html/)
    assert.equal(home.headers.get('cache-control'), 'private, no-cache')
    const question = await fetch(`${ctx.base}/question.html`)
    assert.equal(question.headers.get('cache-control'), 'private, no-cache')
    const posted = await fetch(`${ctx.base}/question.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'Back should not store this.' }),
    })
    assert.equal(posted.headers.get('cache-control'), 'no-store')
  } finally {
    await stop(ctx)
  }
})

test('the Facebook paste text lists the same six crops as the site', () => {
  const six = 'High Moisture Corn, Corn Silage, Sorghum Silage, Small Grains Silage, Alfalfa Haylage, and Dry Corn'
  const paste = fs.readFileSync(path.join(ROOT, '..', 'branding', 'facebook-paste.txt'), 'utf8')
  const home = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  assert.equal(paste.split(six).length - 1, 2)
  assert.ok(home.includes(`A desktop app for ${six}.`))
  assert.ok(paste.includes(`A desktop app for ${six}.`))
})

test('pages do not invent an email address or phone number', () => {
  const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
  const phone = /\b\d{3}[-.)]\s*\d{3}[-.)]\s*\d{4}\b/
  for (const name of ['index.html', 'question.html', 'feature.html', 'review.html', '../branding/facebook-paste.txt']) {
    const text = fs.readFileSync(path.join(ROOT, name), 'utf8')
    assert.doesNotMatch(text, email, name)
    assert.doesNotMatch(text, phone, name)
    assert.doesNotMatch(text, /\b(?:e-?mail|phone)\b/i, name)
    assert.doesNotMatch(text, /mailto:/i, name)
    assert.doesNotMatch(text, /tel:/i, name)
    if (name.endsWith('.html')) {
      assert.match(text, /<a href="https:\/\/www\.facebook\.com\/profile\.php\?id=61597208992272">Facebook<\/a>/, name)
    }
  }
})

const COOKIE_KEY = 'cookie-visitor-test-key-0123456789abcdef0123456789abcdef'
const COOKIE_SHAPE = new RegExp(`^${VISITOR_COOKIE}=[0-9a-f]{32}\\.[0-9a-f]{64}$`)

function cookieOf(res) {
  const header = res.headers.get('set-cookie')
  return header ? header.split(';')[0].trim() : ''
}

function cookiePost(base, path, text, extra = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...extra },
    body: JSON.stringify({ text }),
  })
}


test('without a trusted address a signed cookie names the visitor, and forged headers or cookies do not', async () => {
  const ctx = await start({ visitorMax: 1, maxHits: 20, mailMax: 20, addressOf: undefined, tagSecret: COOKIE_KEY })
  try {
    const first = await cookiePost(ctx.base, '/api/question', 'first')
    assert.equal(first.status, 200)
    const header = first.headers.get('set-cookie')
    assert.match(header, /; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/)
    const mine = cookieOf(first)
    assert.match(mine, COOKIE_SHAPE)
    const forgedHeaders = { 'x-vercel-forwarded-for': '203.0.113.10', 'x-forwarded-for': '198.51.100.9', 'x-real-ip': '198.51.100.8', forwarded: 'for=198.51.100.7' }
    const again = await cookiePost(ctx.base, '/api/question', 'same visitor', { Cookie: mine, ...forgedHeaders })
    assert.equal(again.status, 429)
    assert.equal((await again.json()).error, 'You have sent enough of these for now.')
    assert.equal(again.headers.get('set-cookie'), null)
    const [name, value] = mine.split('=')
    const [id, sig] = value.split('.')
    const flipped = `${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`
    const otherKey = crypto.createHmac('sha256', 'some-other-key').update(`visitor-cookie\0${id}`).digest('hex')
    for (const forged of [`${name}=${id}.${flipped}`, `${name}=${id}.${otherKey}`, `${name}=${id}`, `${name}=${'0'.repeat(32)}.${sig}`, `${name}=${id}.${sig}.x`]) {
      const res = await cookiePost(ctx.base, '/api/question', 'forged cookie', { Cookie: forged })
      assert.equal(res.status, 200, forged)
      const minted = cookieOf(res)
      assert.match(minted, COOKIE_SHAPE)
      assert.notEqual(minted.split('.')[0], `${name}=${id}`)
    }
    const raw = fs.readFileSync(ctx.dataPath, 'utf8')
    assert.equal(raw.includes(id), false)
  } finally {
    await stop(ctx)
  }
})

test('a flooder rotating forwarded addresses uses up the backstop for new visitors only, and cookie holders keep posting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-ceiling-'))
  const dataPath = path.join(dir, 'submissions.json')
  const handler = createRealHandler({ dataPath, root: ROOT, storage: 'file', tagSecret: COOKIE_KEY, visitorMax: 5, maxHits: 2, ceilingMax: 20, mailMax: 100, listMax: 500, mail: async () => ({ sent: true }) })
  const post = (text, extra = {}) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', ...extra },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  try {
    const kept = await post('kept visitor')
    assert.equal(kept.status, 200)
    const keptCookie = cookieOf(kept)
    assert.match(keptCookie, COOKIE_SHAPE)
    const statuses = []
    for (let i = 0; i < 25; i += 1) {
      statuses.push((await post(`cookieless ${i}`, { 'x-vercel-forwarded-for': `203.0.113.${i + 1}` })).status)
    }
    assert.equal(statuses.filter((code) => code === 200).length, 20)
    assert.equal(statuses.slice(20).every((code) => code === 429), true)
    const brandNew = await post('a new visitor during the flood', { 'x-vercel-forwarded-for': '198.51.100.200' })
    assert.equal(brandNew.status, 429)
    assert.equal(brandNew.headers['set-cookie'] ?? brandNew.headers.get?.('set-cookie') ?? null, null)
    const holder = await post('cookie holder during the flood', { Cookie: keptCookie })
    assert.equal(holder.status, 200)
    assert.equal(holder.headers.get('set-cookie'), null)
    const again = await post('cookie holder over their own limit', { Cookie: keptCookie })
    assert.equal(again.status, 429)
    const saved = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
    assert.equal(saved.features.length, 22)
    assert.ok(Object.keys(saved.hits || {}).length <= 22, 'a refused new visitor writes no limit row')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function webCeiling(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-source-ceiling-'))
  const handler = createRealHandler({ dataPath: path.join(dir, 'submissions.json'), root: ROOT, storage: 'file', tagSecret: COOKIE_KEY, mailMax: 1000, listMax: 500, mail: async () => ({ sent: true }), ...options })
  const post = async (extra = {}) => (await acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', ...extra },
    body: JSON.stringify({ text: 'hello' }),
  }), '/api/feature', handler)).status
  return { post, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('a cookieless flood from one source cannot lock out first-time visitors from other sources', async () => {
  const web = webCeiling()
  try {
    const from = (n) => web.post({ 'x-vercel-forwarded-for': `203.0.113.${n}` })
    const flood = []
    for (let i = 0; i < 40; i += 1) flood.push(await from(1))
    assert.deepEqual(flood, [...Array(5).fill(200), ...Array(35).fill(429)])
    for (let n = 2; n <= 16; n += 1) assert.equal(await from(n), 200, `source ${n}`)
    assert.equal(await web.post(), 200)
    assert.equal(await from(17), 429)
  } finally {
    web.done()
  }
})

test('a source is the forwarded address the host adds, and sender-chosen leftmost entries do not pick a new row', async () => {
  const web = webCeiling({ hintedMax: 1000 })
  try {
    const spoofed = []
    for (let i = 0; i < 8; i += 1) spoofed.push(await web.post({ 'x-forwarded-for': `${i + 10}.1.1.1, 198.51.100.7` }))
    assert.deepEqual(spoofed, [...Array(5).fill(200), ...Array(3).fill(429)])
    assert.equal(await web.post({ 'x-forwarded-for': '198.51.100.8' }), 200)
    const preferred = []
    for (let i = 0; i < 6; i += 1) preferred.push(await web.post({ 'x-vercel-forwarded-for': '198.51.100.20', 'x-forwarded-for': `10.9.${i}.1` }))
    assert.deepEqual(preferred, [...Array(5).fill(200), 429])
    const real = []
    for (let i = 0; i < 6; i += 1) real.push(await web.post({ 'x-real-ip': '198.51.100.30' }))
    assert.deepEqual(real, [...Array(5).fill(200), 429])
    for (const junk of ['not-an-address', '203.0.113.3:8080', '999.1.1.1', '']) {
      const row = []
      for (let i = 0; i < 6; i += 1) row.push(await web.post({ 'x-vercel-forwarded-for': junk }))
      assert.equal(row.filter((code) => code === 200).length <= 5, true, junk)
    }
  } finally {
    web.done()
  }
})

test('an IPv6 sender gets one ceiling row for its whole /64, and another /64 gets its own', async () => {
  const web = webCeiling({ hintedMax: 1000 })
  try {
    const codes = []
    for (let i = 0; i < 8; i += 1) codes.push(await web.post({ 'x-vercel-forwarded-for': `2001:db8:1:2::${i + 1}` }))
    assert.deepEqual(codes.slice(0, 5), Array(5).fill(200))
    assert.deepEqual(codes.slice(5), Array(3).fill(429))
    const spread = []
    for (let i = 0; i < 6; i += 1) spread.push(await web.post({ 'x-vercel-forwarded-for': `2001:db8:1:2:${(i + 1).toString(16)}:aaaa:bbbb:cccc` }))
    assert.deepEqual(spread, Array(6).fill(429))
    assert.equal(await web.post({ 'x-vercel-forwarded-for': '2001:db8:1:3::1' }), 200)
    assert.equal(await web.post({ 'x-vercel-forwarded-for': '::ffff:203.0.113.77' }), 200)
    for (let i = 0; i < 4; i += 1) assert.equal(await web.post({ 'x-vercel-forwarded-for': '203.0.113.77' }), 200)
    assert.equal(await web.post({ 'x-vercel-forwarded-for': '203.0.113.77' }), 429)
  } finally {
    web.done()
  }
})

test('the default ceiling is five new visitors in a minute, and it clears one window after a flood stops', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-window-'))
  const handler = createRealHandler({ dataPath: path.join(dir, 'submissions.json'), root: ROOT, storage: 'file', tagSecret: COOKIE_KEY, mailMax: 100, mail: async () => ({ sent: true }) })
  const post = (text) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot' },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  const realNow = Date.now
  let clock = realNow()
  Date.now = () => clock
  try {
    const first = []
    for (let i = 0; i < 12; i += 1) first.push((await post(`flood ${i}`)).status)
    assert.deepEqual(first, [...Array(5).fill(200), ...Array(7).fill(429)])
    clock += 59 * 1000
    assert.equal((await post('still inside the minute')).status, 429)
    clock += 2 * 1000
    const next = []
    for (let i = 0; i < 6; i += 1) next.push((await post(`after ${i}`)).status)
    assert.deepEqual(next, [...Array(5).fill(200), 429])
  } finally {
    Date.now = realNow
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a ceiling hit never clears another visitor ten-minute limit row', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-rows-'))
  const handler = createHandler({ dataPath: path.join(dir, 'submissions.json'), root: ROOT, storage: 'file', tagSecret: '', maxHits: 2, visitorMax: 50, ceilingMax: 100, ceilingWindowMs: 60 * 1000, mailMax: 100, mail: async () => ({ sent: true }) })
  const post = (text, address) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', 'x-vercel-forwarded-for': address },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  const realNow = Date.now
  let clock = realNow()
  Date.now = () => clock
  try {
    assert.equal((await post('one', '203.0.113.1')).status, 200)
    assert.equal((await post('two', '203.0.113.1')).status, 200)
    assert.equal((await post('three', '203.0.113.1')).status, 429)
    clock += 5 * 60 * 1000
    assert.equal((await post('another visitor five minutes later', '203.0.113.2')).status, 200)
    assert.equal((await post('four', '203.0.113.1')).status, 429)
  } finally {
    Date.now = realNow
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a full list refuses new visitors through the web and every stored note stays', async () => {
  const ctx = await start({ listMax: 3, visitorMax: 5, maxHits: 30, mailMax: 100, tagSecret: 'full-list-key-0123456789abcdef0123456789abcdef' })
  const read = () => JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
  try {
    for (let i = 1; i <= 3; i += 1) {
      assert.equal((await postFrom(ctx, '/feature.html', `note ${i}`, { 'x-vercel-forwarded-for': `203.0.113.${i}` })).status, 200)
    }
    for (let i = 4; i <= 15; i += 1) {
      const res = await postFrom(ctx, '/feature.html', `note ${i}`, { 'x-vercel-forwarded-for': `203.0.113.${i}` })
      assert.equal(res.status, 409, `note ${i}`)
      assert.equal((await res.json()).error, 'That list is full right now.')
    }
    assert.deepEqual(read().features.map((row) => row.text), ['note 1', 'note 2', 'note 3'])
    assert.deepEqual(read().questions, [])
  } finally {
    await stop(ctx)
  }
})

test('a forged or tampered cookie gets no bypass and meets the ceiling like a new visitor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-forged-'))
  const handler = createRealHandler({ dataPath: path.join(dir, 'submissions.json'), root: ROOT, storage: 'file', tagSecret: COOKIE_KEY, visitorMax: 5, maxHits: 2, ceilingMax: 20, mailMax: 100, listMax: 500, mail: async () => ({ sent: true }) })
  const post = (text, extra = {}) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', ...extra },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  try {
    const mine = cookieOf(await post('mine'))
    for (let i = 0; i < 25; i += 1) await post(`flood ${i}`)
    const [name, value] = mine.split('=')
    const [id, sig] = value.split('.')
    const flipped = `${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`
    for (const forged of [`${name}=${id}.${flipped}`, `${name}=${'1'.repeat(32)}.${'a'.repeat(64)}`, `${name}=${id}`]) {
      assert.equal((await post('forged', { Cookie: forged })).status, 429, forged)
    }
    assert.equal((await post('the real holder', { Cookie: mine })).status, 200)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a note can be replaced only by the visitor whose cookie owns it', async () => {
  const ctx = await start({ listMax: 10, visitorMax: 2, maxHits: 30, mailMax: 30, addressOf: undefined, tagSecret: COOKIE_KEY })
  try {
    const a1 = await cookiePost(ctx.base, '/api/review', 'a1')
    assert.equal(a1.status, 200)
    const alice = cookieOf(a1)
    const b1 = await cookiePost(ctx.base, '/api/review', 'b1')
    assert.equal(b1.status, 200)
    const bob = cookieOf(b1)
    assert.notEqual(alice, bob)
    const texts = () => JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8')).reviews.map((row) => row.text).sort()
    assert.equal((await cookiePost(ctx.base, '/api/review', 'a2', { Cookie: alice })).status, 200)
    assert.deepEqual(texts(), ['a1', 'a2', 'b1'])
    assert.equal((await cookiePost(ctx.base, '/api/review', 'a3', { Cookie: alice })).status, 429)
    const tampered = `${alice.slice(0, -1)}${alice.endsWith('0') ? '1' : '0'}`
    assert.equal((await cookiePost(ctx.base, '/api/review', 'tampered', { Cookie: tampered })).status, 200)
    assert.deepEqual(texts(), ['a1', 'a2', 'b1', 'tampered'])
    assert.equal((await cookiePost(ctx.base, '/api/review', 'b2', { Cookie: bob })).status, 200)
    assert.deepEqual(texts(), ['a1', 'a2', 'b1', 'b2', 'tampered'])
  } finally {
    await stop(ctx)
  }
})

test('without a usable visitor key no cookie is set and the visitor is the socket', async () => {
  const previous = process.env.VISITOR_TAG_SECRET
  delete process.env.VISITOR_TAG_SECRET
  const ctx = await start({ visitorMax: 1, maxHits: 20, mailMax: 20, addressOf: undefined, tagSecret: undefined })
  try {
    const first = await cookiePost(ctx.base, '/api/question', 'first')
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('set-cookie'), null)
    const forged = await cookiePost(ctx.base, '/api/question', 'forged', { 'x-vercel-forwarded-for': '203.0.113.10', 'x-forwarded-for': '198.51.100.9' })
    assert.equal(forged.status, 429)
  } finally {
    if (previous === undefined) delete process.env.VISITOR_TAG_SECRET
    else process.env.VISITOR_TAG_SECRET = previous
    await stop(ctx)
  }
})

test('the per-visitor limits read no request header, and only the new-visitor ceiling reads a forwarding hint', () => {
  const source = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const visitorBody = code.slice(code.indexOf('function socketVisitor(req)'), code.indexOf('const COOKIE_ID'))
  assert.doesNotMatch(visitorBody, /headers|forwarded|x-real-ip/i)
  const visitorFn = code.slice(code.indexOf('function visitorFor(req, ctx)'), code.indexOf('function singleAddress'))
  assert.doesNotMatch(visitorFn, /forwardedSource|FORWARD_HEADERS|headers\.(?!cookie)/)
  assert.deepEqual([...code.matchAll(/forwardedSource\(/g)].length, 2)
  assert.match(code, /const FORWARD_HEADERS = \['x-vercel-forwarded-for', 'x-forwarded-for', 'x-real-ip'\]/)
  assert.doesNotMatch(code, /process\.env\.VERCEL/)
  assert.match(code, /function socketVisitor\(req\)/)
  assert.match(code, /req\.socket && req\.socket\.remoteAddress/)
})

test('a request with no readable address is still held to both limits', async () => {
  for (const tagSecret of ['no-address-key-0123456789abcdef0123456789abcdef', undefined]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-no-address-'))
    const dataPath = path.join(dir, 'submissions.json')
    const handler = createHandler({
      dataPath,
      root: ROOT,
      storage: 'file',
      tagSecret,
      visitorMax: 5,
      maxHits: 5,
      mail: async () => ({ sent: true }),
    })
    async function post(pathname, text, extra) {
      const res = await acceptWeb(new Request(`https://10.0.0.8${pathname}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://simple-harvest.apps.grok.bot',
          ...extra,
        },
        body: JSON.stringify({ text }),
      }), pathname, handler)
      return { status: res.status, body: await res.json() }
    }
    try {
      for (let i = 0; i < 5; i += 1) {
        const sent = await post('/api/question', `q ${i}`, { 'x-forwarded-for': `198.51.100.${i + 1}`, 'x-vercel-forwarded-for': 'junk' })
        assert.equal(sent.status, 200, `${tagSecret} ${i}`)
      }
      const rate = await post('/api/question', 'q 6', { 'x-forwarded-for': '198.51.100.99' })
      assert.equal(rate.status, 429)
      assert.equal(rate.body.error, 'Please wait a little while before sending another one.')
      const other = await post('/api/feature', 'f 1')
      assert.equal(other.status, 429)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-no-address-quota-'))
  const handler = createHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    tagSecret: 'no-address-key-0123456789abcdef0123456789abcdef',
    visitorMax: 2,
    maxHits: 50,
    mail: async () => ({ sent: true }),
  })
  async function post(text) {
    const res = await acceptWeb(new Request('https://10.0.0.8/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot' },
      body: JSON.stringify({ text }),
    }), '/api/review', handler)
    return { status: res.status, body: await res.json() }
  }
  try {
    assert.equal((await post('r 1')).status, 200)
    assert.equal((await post('r 2')).status, 200)
    const quota = await post('r 3')
    assert.equal(quota.status, 429)
    assert.equal(quota.body.error, 'You have sent enough of these for now.')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a full list recovers as its oldest rows pass seven days and the 500 stop holds', async () => {
  const secret = 'recover-key-0123456789abcdef0123456789abcdef'
  const day = 24 * 60 * 60 * 1000
  const now = Date.parse('2026-11-30T12:00:00.000Z')
  const at = (days) => new Date(now - days * day).toISOString()
  const row = (id, days, who) => ({ id, kind: 'questions', visitor: visitorTag(who, secret), text: id, at: at(days) })
  const next = (id, who) => ({ id, name: '', text: id, at: at(0), visitor: who })
  const opts = { listMax: 3, visitorMax: 5, tagSecret: secret, now }

  const stale = [row('a', 20, '203.0.113.1'), row('b', 9, '203.0.113.2'), row('c', 1, '203.0.113.3')]
  assert.deepEqual(await addSubmission(memoryClient(stale), 'questions', next('n1', '203.0.113.9'), opts), { full: false })
  assert.deepEqual(stale.map((item) => item.id), ['b', 'c', 'n1'])
  assert.deepEqual(await addSubmission(memoryClient(stale), 'questions', next('n2', '203.0.113.9'), opts), { full: false })
  assert.deepEqual(stale.map((item) => item.id), ['c', 'n1', 'n2'])
  assert.deepEqual(await addSubmission(memoryClient(stale), 'questions', next('n3', '203.0.113.8'), opts), { full: true })
  assert.deepEqual(stale.map((item) => item.id), ['c', 'n1', 'n2'])

  const fresh = [row('x', 6, '203.0.113.1'), row('y', 3, '203.0.113.2'), row('z', 1, '203.0.113.3')]
  const blocked = memoryClient(fresh)
  assert.deepEqual(await addSubmission(blocked, 'questions', next('late', '203.0.113.9'), opts), { full: true })
  assert.deepEqual(fresh.map((item) => item.id), ['x', 'y', 'z'])
  assert.equal(blocked.queries.some((query) => query.text === INSERT_SQL), false)

  const own = [row('o1', 10, '203.0.113.1'), row('o2', 9, '203.0.113.1'), row('p', 8, '203.0.113.2')]
  assert.deepEqual(await addSubmission(memoryClient(own), 'questions', next('o3', '203.0.113.1'), { ...opts, visitorMax: 2 }), { full: false })
  assert.deepEqual(own.map((item) => item.id), ['o2', 'p', 'o3'])

  const mine = []
  for (let i = 0; i < 8; i += 1) {
    assert.deepEqual(await addSubmission(memoryClient(mine), 'questions', next(`k${i}`, '203.0.113.5'), { ...opts, listMax: 500 }), { full: false })
  }
  assert.deepEqual(mine.map((item) => item.id), ['k3', 'k4', 'k5', 'k6', 'k7'])

  const flood = Array.from({ length: 500 }, (_, i) => row(`f${i}`, 0.5, `198.51.100.${i}`))
  const all = { listMax: 500, visitorMax: 5, tagSecret: secret, now }
  assert.deepEqual(await addSubmission(memoryClient(flood), 'questions', next('one-more', '203.0.113.200'), all), { full: true })
  assert.equal(flood.length, 500)
  const old = Array.from({ length: 500 }, (_, i) => row(`g${i}`, 8 + i / 1000, `198.51.100.${i}`))
  assert.deepEqual(await addSubmission(memoryClient(old), 'questions', next('room', '203.0.113.200'), all), { full: false })
  assert.equal(old.length, 500)
  assert.equal(old.some((item) => item.id === 'room'), true)
  assert.equal(old.some((item) => item.id === 'g499'), false)
  assert.deepEqual(await addSubmission(memoryClient(old), 'questions', next('room2', '203.0.113.201'), all), { full: false })
  assert.equal(old.length, 500)
})

test('the file store lets a full list recover and still stops at the cap', async () => {
  const day = 24 * 60 * 60 * 1000
  const now = Date.parse('2026-11-30T12:00:00.000Z')
  const at = (days) => new Date(now - days * day).toISOString()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-recover-'))
  const dataPath = path.join(dir, 'submissions.json')
  const store = openStore({ storage: 'file', dataPath })
  const opts = { listMax: 3, visitorMax: 5, tagSecret: 'recover-key-0123456789abcdef0123456789abcdef', now }
  const row = (id, days, who) => ({ id, name: '', text: id, at: at(days), visitor: who })
  const ids = () => JSON.parse(fs.readFileSync(dataPath, 'utf8')).questions.map((item) => item.id)
  try {
    assert.deepEqual(await store.add('questions', row('a', 12, '203.0.113.1'), opts), { full: false })
    assert.deepEqual(await store.add('questions', row('b', 8, '203.0.113.2'), opts), { full: false })
    assert.deepEqual(await store.add('questions', row('c', 1, '203.0.113.3'), opts), { full: false })
    assert.deepEqual(await store.add('questions', row('d', 0, '203.0.113.4'), opts), { full: false })
    assert.deepEqual(ids(), ['b', 'c', 'd'])
    assert.deepEqual(await store.add('questions', row('e', 0, '203.0.113.5'), opts), { full: false })
    assert.deepEqual(ids(), ['c', 'd', 'e'])
    assert.deepEqual(await store.add('questions', row('f', 0, '203.0.113.6'), opts), { full: true })
    assert.deepEqual(ids(), ['c', 'd', 'e'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('each visitor holds at most the five-row share and never touches another visitor note', async () => {
  const secret = 'share-key-0123456789abcdef0123456789abcdef'
  const now = Date.parse('2026-11-30T12:00:00.000Z')
  const at = (minutes) => new Date(now - minutes * 60 * 1000).toISOString()
  const others = ['203.0.113.1', '203.0.113.2', '203.0.113.3'].map((who, i) => ({ id: `other${i}`, kind: 'questions', visitor: visitorTag(who, secret), text: `other ${i}`, at: at(1000 + i) }))
  const rows = [...others]
  const opts = { listMax: 500, visitorMax: VISITOR_SHARE, tagSecret: secret, now }
  assert.equal(VISITOR_SHARE, 5)
  for (let i = 0; i < 12; i += 1) {
    assert.deepEqual(await addSubmission(memoryClient(rows), 'questions', { id: `mine${i}`, name: '', text: `mine ${i}`, at: at(10 - i), visitor: '198.51.100.7' }, opts), { full: false })
  }
  assert.deepEqual(rows.filter((row) => row.id.startsWith('mine')).map((row) => row.id), ['mine7', 'mine8', 'mine9', 'mine10', 'mine11'])
  assert.deepEqual(rows.filter((row) => row.id.startsWith('other')).map((row) => row.id), ['other0', 'other1', 'other2'])
})

test('a visitor at their share replaces their own oldest note even on a full list and reclaims nobody', async () => {
  const secret = 'share-key-0123456789abcdef0123456789abcdef'
  const day = 24 * 60 * 60 * 1000
  const now = Date.parse('2026-11-30T12:00:00.000Z')
  const at = (days) => new Date(now - days * day).toISOString()
  const mine = (id, days) => ({ id, kind: 'questions', visitor: visitorTag('198.51.100.7', secret), text: id, at: at(days) })
  const rows = [
    { id: 'stale1', kind: 'questions', visitor: visitorTag('203.0.113.1', secret), text: 'stale1', at: at(20) },
    { id: 'stale2', kind: 'questions', visitor: visitorTag('203.0.113.2', secret), text: 'stale2', at: at(15) },
    mine('m1', 6), mine('m2', 5), mine('m3', 4), mine('m4', 3), mine('m5', 2),
  ]
  const opts = { listMax: 7, visitorMax: 5, tagSecret: secret, now }
  assert.deepEqual(await addSubmission(memoryClient(rows), 'questions', { id: 'm6', name: '', text: 'm6', at: at(0), visitor: '198.51.100.7' }, opts), { full: false })
  assert.deepEqual(rows.map((row) => row.id), ['stale1', 'stale2', 'm2', 'm3', 'm4', 'm5', 'm6'])
})

test('a flood of visitors at their share cannot push out a note inside seven days, and old rows free up one per new note', async () => {
  const secret = 'flood-share-key-0123456789abcdef0123456789abcdef'
  const day = 24 * 60 * 60 * 1000
  const start = Date.parse('2026-11-30T12:00:00.000Z')
  const rows = []
  const opts = (now) => ({ listMax: 500, visitorMax: 5, tagSecret: secret, now })
  for (let v = 0; v < 100; v += 1) {
    for (let i = 0; i < 5; i += 1) {
      const now = start + (v * 5 + i) * 1000
      const who = `198.51.100.${v}`
      assert.deepEqual(await addSubmission(memoryClient(rows), 'questions', { id: `v${v}n${i}`, name: '', text: `v${v}n${i}`, at: new Date(now).toISOString(), visitor: who }, opts(now)), { full: false })
    }
  }
  assert.equal(rows.length, 500)
  const held = JSON.stringify(rows)
  const sixDays = start + 6 * day
  for (let i = 0; i < 20; i += 1) {
    const refused = memoryClient(rows)
    assert.deepEqual(await addSubmission(refused, 'questions', { id: `late${i}`, name: '', text: 'late', at: new Date(sixDays).toISOString(), visitor: `203.0.113.${i}` }, opts(sixDays)), { full: true })
    assert.equal(refused.queries.some((query) => query.text === INSERT_SQL), false)
  }
  assert.equal(JSON.stringify(rows), held)
  const eightDays = start + 8 * day
  assert.deepEqual(await addSubmission(memoryClient(rows), 'questions', { id: 'fresh1', name: '', text: 'fresh', at: new Date(eightDays).toISOString(), visitor: '203.0.113.200' }, opts(eightDays)), { full: false })
  assert.equal(rows.length, 500)
  assert.equal(rows.some((row) => row.id === 'v0n0'), false)
  assert.equal(rows.some((row) => row.id === 'v0n1'), true)
  assert.equal(rows.some((row) => row.id === 'fresh1'), true)
})

const FAKE_REPORT_ADDRESS = 'reports@example.com'
const APP_HEADERS = { [REPORT_ADDRESS_HEADER]: REPORT_ADDRESS_CLIENT, [REPORT_ADDRESS_TOKEN_HEADER]: REPORT_TOKEN }

function askAddress(base, headers = {}) {
  return fetch(`${base}/api/report-address`, { headers: { ...APP_HEADERS, ...headers } })
}

function sendReport(base, body, headers = APP_HEADERS) {
  return fetch(`${base}/api/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function reportSink(extra = {}) {
  const sent = []
  return { sent, options: { reportAddress: () => FAKE_REPORT_ADDRESS, sendReport: async (message, to) => { sent.push({ message, to }); return { sent: true } }, ...extra } }
}

test('the old report address route always answers null and never returns the mailbox', async () => {
  const previous = process.env.REPORT_TO_ADDRESS
  const ctx = await start({ addressMax: 50, reportAddress: () => FAKE_REPORT_ADDRESS })
  try {
    process.env.REPORT_TO_ADDRESS = FAKE_REPORT_ADDRESS
    const requests = [
      {},
      APP_HEADERS,
      { [REPORT_ADDRESS_HEADER]: REPORT_ADDRESS_CLIENT },
      { ...APP_HEADERS, 'Sec-Fetch-Site': 'same-origin', Origin: ctx.base },
      { ...APP_HEADERS, 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' },
    ]
    for (const headers of requests) {
      const res = await fetch(`${ctx.base}/api/report-address`, { headers })
      assert.equal(res.status, 200)
      assert.match(res.headers.get('content-type'), /^application\/json/)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('access-control-allow-origin'), null)
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin')
      const text = await res.text()
      assert.deepEqual(JSON.parse(text), { address: null }, JSON.stringify(headers))
      assert.equal(text.includes(FAKE_REPORT_ADDRESS), false)
    }
    const post = await fetch(`${ctx.base}/api/report-address`, { method: 'POST', body: '{}' })
    assert.equal(post.status, 405)
    const preflight = await fetch(`${ctx.base}/api/report-address`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': REPORT_ADDRESS_HEADER },
    })
    assert.equal(preflight.status, 403)
    for (const [name] of preflight.headers) assert.equal(name.startsWith('access-control-'), false, name)
    const source = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const handler = code.slice(code.indexOf('function reportAddress('), code.indexOf('function refuseReportPreflight'))
    assert.doesNotMatch(handler, /readReportAddress|REPORT_TO_ADDRESS/)
  } finally {
    if (previous === undefined) delete process.env.REPORT_TO_ADDRESS
    else process.env.REPORT_TO_ADDRESS = previous
    await stop(ctx)
  }
})

test('both report web routes are part of the upload and the old one answers null on the web path', async () => {
  const previous = { to: process.env.REPORT_TO_ADDRESS, token: process.env.REPORT_ADDRESS_TOKEN }
  process.env.REPORT_TO_ADDRESS = FAKE_REPORT_ADDRESS
  process.env.REPORT_ADDRESS_TOKEN = REPORT_TOKEN
  try {
    const old = await import('./api/report-address.mjs')
    assert.equal(typeof old.default, 'function')
    const res = await old.GET(new Request('https://10.0.0.8/api/report-address', { headers: APP_HEADERS }))
    assert.deepEqual(await res.json(), { address: null })
    const route = await import('./api/report.mjs')
    assert.equal(typeof route.default, 'function')
    assert.equal(typeof route.POST, 'function')
    assert.equal(typeof route.OPTIONS, 'function')
    const denied = await route.POST(new Request('https://10.0.0.8/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [REPORT_ADDRESS_HEADER]: REPORT_ADDRESS_CLIENT },
      body: JSON.stringify({ text: 'hello' }),
    }))
    assert.equal(denied.status, 403)
    const preflight = await route.OPTIONS(new Request('https://10.0.0.8/api/report', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': REPORT_ADDRESS_TOKEN_HEADER },
    }))
    assert.equal(preflight.status, 403)
    for (const [name] of preflight.headers) assert.equal(name.startsWith('access-control-'), false, name)
    for (const file of ['api/report-address.mjs', 'api/report.mjs']) {
      assert.equal(uploadedFiles().includes(file), true, file)
    }
  } finally {
    for (const [name, value] of [['REPORT_TO_ADDRESS', previous.to], ['REPORT_ADDRESS_TOKEN', previous.token]]) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('POST /api/report emails the report to the REPORT_TO_ADDRESS secret and says only ok', async () => {
  const sink = reportSink({ reportAddress: () => `  ${FAKE_REPORT_ADDRESS}  ` })
  const ctx = await start({ ...sink.options, addressMax: 100, reportMax: 100, reportCeiling: 100 })
  try {
    const res = await sendReport(ctx.base, { subject: 'Math Check\nBcc: x@example.com', version: '1.20.81', text: '  Line one\n\nLine two  ' })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^application\/json/)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('access-control-allow-origin'), null)
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin')
    const text = await res.text()
    assert.deepEqual(JSON.parse(text), { ok: true })
    assert.equal(text.includes(FAKE_REPORT_ADDRESS), false)
    assert.equal(sink.sent.length, 1)
    assert.equal(sink.sent[0].to, FAKE_REPORT_ADDRESS)
    assert.deepEqual(sink.sent[0].message, { subject: 'Math Check Bcc: x@example.com', version: '1.20.81', text: 'Line one\n\nLine two' })
    const minimal = await sendReport(ctx.base, { text: 'only text' })
    assert.equal(minimal.status, 200)
    assert.deepEqual(sink.sent[1].message, { subject: '', version: '', text: 'only text' })
    const long = await sendReport(ctx.base, { text: 'x'.repeat(30000) })
    assert.equal(long.status, 200)
    assert.equal(sink.sent[2].message.text.length, 30000)
  } finally {
    await stop(ctx)
  }
})

test('a report needs the app client header and the token, and nothing else sends mail', async () => {
  const sink = reportSink()
  const ctx = await start({ ...sink.options, addressMax: 100, reportMax: 2 })
  try {
    const client = { [REPORT_ADDRESS_HEADER]: REPORT_ADDRESS_CLIENT }
    const refused = [
      {},
      client,
      { ...client, [REPORT_ADDRESS_TOKEN_HEADER]: '' },
      { ...client, [REPORT_ADDRESS_TOKEN_HEADER]: 'wrong' },
      { ...client, [REPORT_ADDRESS_TOKEN_HEADER]: REPORT_TOKEN.slice(0, -1) },
      { ...client, [REPORT_ADDRESS_TOKEN_HEADER]: `${REPORT_TOKEN}x` },
      { ...client, [REPORT_ADDRESS_TOKEN_HEADER]: REPORT_TOKEN.toUpperCase() },
      { ...client, [REPORT_ADDRESS_TOKEN_HEADER]: `${REPORT_TOKEN}, other` },
      { [REPORT_ADDRESS_TOKEN_HEADER]: REPORT_TOKEN },
      { [REPORT_ADDRESS_HEADER]: 'other-app', [REPORT_ADDRESS_TOKEN_HEADER]: REPORT_TOKEN },
      { ...APP_HEADERS, 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' },
      { ...APP_HEADERS, 'Sec-Fetch-Site': 'same-site', Origin: 'https://other.apps.grok.bot' },
      { ...APP_HEADERS, Origin: 'https://evil.example' },
      { ...APP_HEADERS, Origin: 'null' },
    ]
    for (const headers of refused) {
      for (let i = 0; i < 3; i += 1) {
        const res = await sendReport(ctx.base, { text: 'hello' }, headers)
        assert.equal(res.status, 403, JSON.stringify(headers))
        assert.deepEqual(await res.json(), { error: 'This request is not allowed.' })
      }
    }
    assert.equal(sink.sent.length, 0)
    assert.equal((await sendReport(ctx.base, { text: 'real report' })).status, 200)
    assert.equal((await sendReport(ctx.base, { text: 'padded token' }, { ...APP_HEADERS, [REPORT_ADDRESS_TOKEN_HEADER]: `  ${REPORT_TOKEN}  ` })).status, 200)
    assert.equal((await sendReport(ctx.base, { text: 'third' })).status, 429)
    assert.equal(sink.sent.length, 2)
    const get = await fetch(`${ctx.base}/api/report`, { headers: APP_HEADERS })
    assert.equal(get.status, 405)
    assert.equal(get.headers.get('allow'), 'POST')
    const preflight = await fetch(`${ctx.base}/api/report`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': REPORT_ADDRESS_TOKEN_HEADER },
    })
    assert.equal(preflight.status, 403)
    for (const [name] of preflight.headers) assert.equal(name.startsWith('access-control-'), false, name)
  } finally {
    await stop(ctx)
  }
})

test('with no usable REPORT_ADDRESS_TOKEN every report is refused', async () => {
  const weak = ['', '   ', 'short', 'x'.repeat(31), undefined, null, 42]
  for (const configured of weak) {
    const sink = reportSink()
    const ctx = await start({ ...sink.options, reportToken: () => configured })
    try {
      const given = typeof configured === 'string' ? configured.trim() : 'x'.repeat(40)
      for (const headers of [APP_HEADERS, { ...APP_HEADERS, [REPORT_ADDRESS_TOKEN_HEADER]: given }, { [REPORT_ADDRESS_HEADER]: REPORT_ADDRESS_CLIENT }]) {
        assert.equal((await sendReport(ctx.base, { text: 'hello' }, headers)).status, 403)
      }
      assert.equal(sink.sent.length, 0)
    } finally {
      await stop(ctx)
    }
  }
  const throwing = reportSink({ reportToken: () => { throw new Error('boom') } })
  const ctx = await start(throwing.options)
  try {
    assert.equal((await sendReport(ctx.base, { text: 'hello' })).status, 403)
    assert.equal(throwing.sent.length, 0)
  } finally {
    await stop(ctx)
  }
})

test('a bad report body is refused before any mail goes out', async () => {
  const sink = reportSink()
  const ctx = await start({ ...sink.options, reportMax: 100, reportCeiling: 100 })
  try {
    const bad = [
      ['not json', 400],
      ['[]', 400],
      ['null', 400],
      ['"text"', 400],
      [{}, 400],
      [{ text: '' }, 400],
      [{ text: '   \n  ' }, 400],
      [{ text: 7 }, 400],
      [{ text: ['a'] }, 400],
      [{ text: 'ok', subject: 7 }, 400],
      [{ text: 'ok', subject: 'x'.repeat(101) }, 400],
      [{ text: 'ok', version: 'x'.repeat(41) }, 400],
      [{ text: 'ok', version: { v: 1 } }, 400],
      [{ text: 'x'.repeat(40001) }, 400],
      [JSON.stringify({ text: 'x'.repeat(70000) }), 413],
    ]
    for (const [body, status] of bad) {
      const res = await sendReport(ctx.base, body)
      assert.equal(res.status, status, typeof body === 'string' ? body.slice(0, 40) : JSON.stringify(body).slice(0, 80))
      assert.equal(typeof (await res.json()).error, 'string')
    }
    assert.equal(sink.sent.length, 0)
    const edge = await sendReport(ctx.base, { text: 'x'.repeat(40000), subject: 'x'.repeat(100), version: 'x'.repeat(40) })
    assert.equal(edge.status, 200)
  } finally {
    await stop(ctx)
  }
})

test('a report says unavailable, and logs no secret, when the address or the mail is not usable', async () => {
  const logged = []
  const originals = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  for (const name of Object.keys(originals)) console[name] = (...args) => logged.push(args.join(' '))
  const secretText = 'private report text 12345'
  try {
    const cases = [
      ['unset address', { reportAddress: () => undefined }],
      ['broken address', { reportAddress: () => 'not an address' }],
      ['throwing address', { reportAddress: () => { throw new Error('boom') } }],
      ['mail not configured', { sendReport: async () => ({ sent: false }) }],
      ['mail throws', { sendReport: async () => { throw Object.assign(new Error(`failed for ${FAKE_REPORT_ADDRESS}`), { code: 'ECONNREFUSED' }) } }],
      ['mail times out', { sendReport: () => new Promise(() => {}), mailWaitMs: 50 }],
    ]
    for (const [label, extra] of cases) {
      const sink = reportSink(extra)
      const ctx = await start({ ...sink.options, reportMax: 100, reportCeiling: 100 })
      try {
        const res = await sendReport(ctx.base, { text: secretText })
        assert.equal(res.status, 503, label)
        const text = await res.text()
        assert.deepEqual(JSON.parse(text), { error: 'Reports are not available right now. Try again later.' }, label)
        assert.equal(text.includes(FAKE_REPORT_ADDRESS), false, label)
      } finally {
        await stop(ctx)
      }
    }
  } finally {
    Object.assign(console, originals)
  }
  const out = logged.join('\n')
  assert.equal(out.includes(FAKE_REPORT_ADDRESS), false)
  assert.equal(out.includes(secretText), false)
  assert.equal(out.includes(REPORT_TOKEN), false)
  assert.match(out, /report mail/)
})

test('reports are limited per source and by one site-wide ceiling', async () => {
  const sink = reportSink()
  const ctx = await start({ ...sink.options, reportMax: 2, reportCeiling: 5 })
  try {
    const from = (address) => sendReport(ctx.base, { text: 'hello' }, { ...APP_HEADERS, 'x-vercel-forwarded-for': address })
    assert.equal((await from('203.0.113.1')).status, 200)
    assert.equal((await from('203.0.113.1')).status, 200)
    const refused = await from('203.0.113.1')
    assert.equal(refused.status, 429)
    assert.equal(refused.headers.get('retry-after'), '3600')
    assert.deepEqual(await refused.json(), { error: 'Please wait a little while before sending another one.' })
    assert.equal((await from('203.0.113.2')).status, 200)
    assert.equal((await from('203.0.113.3')).status, 200)
    const ceilingReached = await from('203.0.113.4')
    assert.equal(ceilingReached.status, 200)
    assert.equal((await from('203.0.113.5')).status, 429)
    assert.equal((await from('203.0.113.6')).status, 429)
    assert.equal(sink.sent.length, 5)
    const source = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
    assert.match(source, /const DEFAULT_REPORT_MAX = 2\n/)
    assert.match(source, /const DEFAULT_REPORT_CEILING = 6\n/)
    assert.match(source, /const DEFAULT_REPORT_WINDOW_MS = 60 \* 60 \* 1000\n/)
  } finally {
    await stop(ctx)
  }
})

test('by default a leaked token buys two reports per source and six site-wide in an hour', async () => {
  const sink = reportSink()
  const ctx = await start({ ...sink.options })
  try {
    const from = (address) => sendReport(ctx.base, { text: 'hello' }, { ...APP_HEADERS, 'x-vercel-forwarded-for': address })
    assert.equal((await from('203.0.113.1')).status, 200)
    assert.equal((await from('203.0.113.1')).status, 200)
    const third = await from('203.0.113.1')
    assert.equal(third.status, 429)
    assert.equal(third.headers.get('retry-after'), '3600')
    assert.deepEqual(await third.json(), { error: 'Please wait a little while before sending another one.' })
    for (const n of [2, 3]) {
      assert.equal((await from(`203.0.113.${n}`)).status, 200)
      assert.equal((await from(`203.0.113.${n}`)).status, 200)
    }
    assert.equal(sink.sent.length, 6)
    const ceiling = await from('203.0.113.9')
    assert.equal(ceiling.status, 429)
    assert.deepEqual(await ceiling.json(), { error: 'Please wait a little while before sending another one.' })
    assert.equal(sink.sent.length, 6)
  } finally {
    await stop(ctx)
  }
})

test('the report limits clear when their window passes', async () => {
  const sink = reportSink()
  const ctx = await start({ ...sink.options, reportMax: 1, reportCeiling: 1, reportWindowMs: 200 })
  try {
    const send = () => sendReport(ctx.base, { text: 'hello' }, { ...APP_HEADERS, 'x-vercel-forwarded-for': '203.0.113.1' })
    assert.equal((await send()).status, 200)
    assert.equal((await send()).status, 429)
    await new Promise((resolve) => setTimeout(resolve, 260))
    assert.equal((await send()).status, 200)
  } finally {
    await stop(ctx)
  }
})

test('reports on the web route share one ceiling, a forged header adds no source, and a 20000 character report fits', async () => {
  const sink = reportSink()
  const handler = createRealHandler({ root: ROOT, storage: 'file', dataPath: path.join(os.tmpdir(), 'simple-harvest-unused.json'), tagSecret: COOKIE_KEY, reportCeiling: 4, reportToken: () => REPORT_TOKEN, ...sink.options })
  const send = (text, extra) => acceptWeb(new Request('https://10.0.0.8/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...APP_HEADERS, ...extra },
    body: JSON.stringify({ text }),
  }), '/api/report', handler)
  const statuses = []
  for (let i = 0; i < 7; i += 1) {
    const res = await send(i === 0 ? 'x'.repeat(20000) : `report ${i}`, { 'x-vercel-forwarded-for': `203.0.113.${i + 1}`, 'x-forwarded-for': `198.51.100.${i + 1}` })
    assert.equal(res.headers.get('set-cookie'), null)
    statuses.push(res.status)
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 429, 429, 429])
  assert.equal(sink.sent[0].message.text.length, 20000)
  const big = await acceptWeb(new Request('https://10.0.0.8/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...APP_HEADERS },
    body: JSON.stringify({ text: 'y'.repeat(70000) }),
  }), '/api/report', createRealHandler({ root: ROOT, storage: 'file', dataPath: path.join(os.tmpdir(), 'simple-harvest-unused.json'), tagSecret: COOKIE_KEY, reportToken: () => REPORT_TOKEN, ...reportSink().options }))
  assert.equal(big.status, 413)
})

test('the report token comes from REPORT_ADDRESS_TOKEN, unset means closed, and rotation has no grace', async () => {
  const previous = { token: process.env.REPORT_ADDRESS_TOKEN, to: process.env.REPORT_TO_ADDRESS }
  const sent = []
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-report-token-'))
  const server = createRealServer({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    reportMax: 100,
    reportCeiling: 100,
    sendReport: async (message, to) => { sent.push(to); return { sent: true } },
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const oldToken = 'old-build-token-0123456789abcdef-0123456'
  const newToken = 'new-build-token-fedcba9876543210-6543210'
  const post = async (token) => (await sendReport(base, { text: 'hello' }, { ...APP_HEADERS, [REPORT_ADDRESS_TOKEN_HEADER]: token })).status
  try {
    process.env.REPORT_TO_ADDRESS = FAKE_REPORT_ADDRESS
    delete process.env.REPORT_ADDRESS_TOKEN
    assert.equal(await post(oldToken), 403)
    process.env.REPORT_ADDRESS_TOKEN = oldToken
    assert.equal(await post(oldToken), 200)
    assert.equal(await post(newToken), 403)
    process.env.REPORT_ADDRESS_TOKEN = newToken
    assert.equal(await post(oldToken), 403)
    assert.equal(await post(newToken), 200)
    process.env.REPORT_ADDRESS_TOKEN = 'short'
    assert.equal(await post('short'), 403)
    assert.deepEqual(sent, [FAKE_REPORT_ADDRESS, FAKE_REPORT_ADDRESS])
    const source = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
    assert.doesNotMatch(source, new RegExp(REPORT_TOKEN))
    assert.doesNotMatch(source, /console\.(log|error|warn|info)\([^)]*(token|REPORT_ADDRESS_TOKEN)/i)
    const checklist = fs.readFileSync(path.join(ROOT, '..', 'RELEASE_CHECKLIST.md'), 'utf8')
    assert.match(checklist, /Rotate the report address token/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
    for (const [name, value] of [['REPORT_ADDRESS_TOKEN', previous.token], ['REPORT_TO_ADDRESS', previous.to]]) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('sendReportMail delivers to the address it is given over SMTP and comes from the caller, not from code', async () => {
  const skipped = await sendReportMail({ text: 'hello' }, { env: {}, to: FAKE_REPORT_ADDRESS })
  assert.deepEqual(skipped, { sent: false })
  const env = { SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525', SMTP_USER: 'site@example.com', SMTP_PASS: 'pass-value-1234', MAIL_FROM: 'site@example.com' }
  assert.deepEqual(await sendReportMail({ text: 'hello' }, { env, to: 'not an address' }), { sent: false })
  assert.deepEqual(await sendReportMail({ text: 'hello' }, { env }), { sent: false })

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-report-mail-'))
  const keyPath = path.join(dir, 'key.pem')
  const certPath = path.join(dir, 'cert.pem')
  const made = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-nodes', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const cert = fs.readFileSync(certPath)
  const key = fs.readFileSync(keyPath)
  const smtp = await startSmtp({ cert, key })
  try {
    const body = 'Math Check found 2 problems.\n.A line that starts with a dot\nCafé résumé'
    const sent = await sendReportMail(
      { subject: 'Season 2026\nBcc: x@example.com', version: '1.20.81', text: body },
      { env: { ...env, SMTP_PORT: String(smtp.port) }, to: FAKE_REPORT_ADDRESS, tls: { ca: cert, servername: 'localhost' }, timeoutMs: 3000 },
    )
    assert.deepEqual(sent, { sent: true })
    const transcript = smtp.lines.join('\n')
    assert.match(transcript, new RegExp(`RCPT TO:<${FAKE_REPORT_ADDRESS}>`))
    assert.match(transcript, new RegExp(`To: ${FAKE_REPORT_ADDRESS}`))
    assert.match(transcript, /Subject: Simple Harvest report: Season 2026 Bcc: x@example.com/)
    assert.doesNotMatch(transcript, /^Bcc:/m)
    assert.match(transcript, /Content-Transfer-Encoding: base64/)
    const start = smtp.lines.indexOf('') + 1
    const encoded = smtp.lines.slice(start, smtp.lines.lastIndexOf('.')).join('')
    const decoded = Buffer.from(encoded, 'base64').toString('utf8')
    assert.match(decoded, /Sent by the HMC Harvest Manager desktop app 1\.20\.81\./)
    assert.ok(decoded.includes(body))
    const source = fs.readFileSync(path.join(ROOT, 'mail.mjs'), 'utf8')
    const reportPath = source.slice(source.indexOf('export function sendReportMail'), source.indexOf('async function sendMail'))
    assert.doesNotMatch(reportPath, /QUESTION_TO|@/)
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8'), /gmail\.com/i)
  } finally {
    await new Promise((resolve) => smtp.server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the demo video stays small, starts fast, and carries no script, markup, or links', () => {
  const file = path.join(ROOT, 'media', 'simple-harvest-demo.mp4')
  const bytes = fs.readFileSync(file)
  assert.ok(bytes.length <= 6 * 1024 * 1024, `demo video is ${bytes.length} bytes`)
  assert.equal(bytes.subarray(4, 8).toString('latin1'), 'ftyp')
  const moov = bytes.indexOf('moov')
  const mdat = bytes.indexOf('mdat')
  assert.ok(moov > 0 && mdat > 0 && moov < mdat, 'moov comes before mdat')
  const lower = Buffer.from(bytes.toString('latin1').toLowerCase(), 'latin1')
  for (const marker of ['script', 'javascript', '<html', '<svg', 'http:', 'https:', 'data:', 'eval(']) {
    assert.equal(lower.indexOf(marker), -1, marker)
  }
  for (const page of ['index.html', 'question.html']) {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8')
    assert.match(html, /<source src="media\/simple-harvest-demo\.mp4" type="video\/mp4">/, page)
  }
})

test('one visitor gets one question alert in the gap, and their extra questions leave alerts for others', async () => {
  const sent = []
  const ctx = await start({
    visitorMax: 10,
    maxHits: 30,
    mailMax: 3,
    mailWindowMs: 60000,
    mail: async (message) => {
      sent.push(message.text)
    },
  })
  try {
    await withLoggedErrors(async (logged) => {
      assert.deepEqual(await (await postQuestionFrom(ctx, 'a1', '203.0.113.81')).json(), { ok: true })
      for (const text of ['a2', 'a3', 'a4', 'a5']) {
        const res = await postQuestionFrom(ctx, text, '203.0.113.81')
        assert.equal(res.status, 200, text)
        assert.deepEqual(await res.json(), { ok: true, mailed: false }, text)
      }
      assert.deepEqual(logged, Array(4).fill('question mail not sent: this visitor already had an alert in this window'))
      assert.deepEqual(await (await postQuestionFrom(ctx, 'b1', '203.0.113.82')).json(), { ok: true })
      assert.deepEqual(await (await postQuestionFrom(ctx, 'c1', '203.0.113.83')).json(), { ok: true })
      assert.deepEqual(await (await postQuestionFrom(ctx, 'd1', '203.0.113.84')).json(), { ok: true, mailed: false })
      assert.equal(logged.at(-1), 'question mail not sent: the mail limit for this window is used up')
    })
    assert.deepEqual(sent, ['a1', 'b1', 'c1'])
    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.deepEqual(saved.questions.map((row) => row.text), ['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'c1', 'd1'])
    const page = await (await fetch(`${ctx.base}/question.html?saved=nomail`)).text()
    assert.match(page, /Saved, but the email alert did not go out/)
  } finally {
    await stop(ctx)
  }
})

test('a visitor gets another question alert once their gap has passed', async () => {
  const sent = []
  const ctx = await start({
    visitorMax: 10,
    maxHits: 30,
    mailMax: 10,
    mailWindowMs: 60000,
    mailVisitorGapMs: 150,
    mail: async (message) => {
      sent.push(message.text)
    },
  })
  try {
    await withLoggedErrors(async () => {
      assert.deepEqual(await (await postQuestionFrom(ctx, 'first', '203.0.113.91')).json(), { ok: true })
      assert.deepEqual(await (await postQuestionFrom(ctx, 'too soon', '203.0.113.91')).json(), { ok: true, mailed: false })
      await new Promise((resolve) => setTimeout(resolve, 200))
      assert.deepEqual(await (await postQuestionFrom(ctx, 'later', '203.0.113.91')).json(), { ok: true })
    })
    assert.deepEqual(sent, ['first', 'later'])
  } finally {
    await stop(ctx)
  }
})

test('a question that is not saved gives back its alert for that visitor and the site', async () => {
  let adds = 0
  const sent = []
  const store = {
    mode: 'memory',
    async add() {
      adds += 1
      return { full: adds === 1 }
    },
  }
  const ctx = await start({ store, visitorMax: 10, maxHits: 30, mailMax: 1, mailWindowMs: 60000, mail: async (message) => { sent.push(message.text) } })
  try {
    const full = await postQuestionFrom(ctx, 'refused', '203.0.113.95')
    assert.equal(full.status, 409)
    assert.deepEqual(await (await postQuestionFrom(ctx, 'saved', '203.0.113.95')).json(), { ok: true })
    assert.deepEqual(sent, ['saved'])
  } finally {
    await stop(ctx)
  }
})

test('the visitor alert gap is checked before the site-wide count and its map stays within its cap', () => {
  const sends = { start: null, count: 0 }
  const visitors = new Map()
  const opts = { mailMax: 2, mailWindowMs: 1000, gapMs: 500, visitorCap: 2 }
  assert.deepEqual(takeVisitorMail(sends, visitors, 'a', 0, opts), { mail: true, mailAt: 0 })
  assert.deepEqual(takeVisitorMail(sends, visitors, 'a', 10, opts), { mail: false, mailHeld: 'visitor' })
  assert.equal(sends.count, 1)
  assert.deepEqual(takeVisitorMail(sends, visitors, 'b', 20, opts), { mail: true, mailAt: 20 })
  assert.deepEqual(takeVisitorMail(sends, visitors, 'c', 30, opts), { mail: false, mailHeld: 'site' })
  assert.equal(visitors.has('c'), false)
  assert.deepEqual(takeVisitorMail(sends, visitors, 'a', 499, opts), { mail: false, mailHeld: 'visitor' })
  assert.deepEqual(takeVisitorMail(sends, visitors, 'c', 1000, opts), { mail: true, mailAt: 1000 })
  assert.deepEqual([...visitors.keys()], ['c'])
  takeVisitorMail(sends, visitors, 'd', 1001, opts)
  takeVisitorMail({ start: null, count: 0 }, visitors, 'e', 1002, opts)
  assert.ok(visitors.size <= 2)
  assert.equal(MAIL_VISITOR_GAP_MS, 10 * 60 * 1000)
})

test('with a real database, one visitor gets one alert under a burst and the sweep keeps only rows inside their window', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to a scratch database to run' }, async () => {
  const schema = `harvest_test_${crypto.randomBytes(4).toString('hex')}`
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL })
  await admin.connect()
  await admin.query(`create schema ${schema}`)
  const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${schema}`, max: 10 })
  const secret = 'real-db-mail-key-0123456789abcdef0123456789abcdef'
  const store = openStore({ storage: 'postgres', pool })
  const sent = []
  const run = createHandler({ root: ROOT, store, tagSecret: secret, mailMax: 5, mail: async (message) => { sent.push(message.text); return { sent: true } } })
  const ask = (address, text) => acceptWeb(new Request('https://10.0.0.8/api/question', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://simple-harvest.apps.grok.bot',
      'x-vercel-forwarded-for': address,
    },
    body: JSON.stringify({ text }),
  }), '/api/question', run)
  const count = async (sql, params) => (await pool.query(sql, params)).rows[0].n
  const now = Date.now()
  const margin = SWEEP_MARGIN_MS
  try {
    await prepareSchema(pool)
    const tag = (n) => visitorTag(`192.0.2.${n}`, secret)
    await pool.query('insert into limit_hits values ($1, $2, 1)', [tag(1), now - RATE_WINDOW_MS - margin - 1000])
    await pool.query('insert into limit_hits values ($1, $2, 1)', [tag(2), now - RATE_WINDOW_MS - margin + 60000])
    await pool.query('insert into limit_mail_visitors values ($1, $2)', [tag(3), now - MAIL_VISITOR_GAP_MS - margin - 1000])
    await pool.query('insert into limit_mail_visitors values ($1, $2)', [tag(4), now - 60000])

    const burst = await Promise.all(Array.from({ length: 4 }, (_, i) => ask('203.0.113.10', `burst ${i}`)))
    const bodies = await Promise.all(burst.map((res) => res.json()))
    assert.deepEqual(burst.map((res) => res.status), [200, 200, 200, 200])
    assert.equal(bodies.filter((body) => body.mailed === false).length, 3)
    assert.equal(sent.length, 1)
    assert.equal(await count('select count(*)::int as n from limit_mail_visitors where tag = $1', [visitorTag('203.0.113.10', secret)]), 1)

    assert.equal(await count('select count(*)::int as n from limit_hits where tag = $1', [tag(1)]), 0)
    assert.equal(await count('select count(*)::int as n from limit_hits where tag = $1', [tag(2)]), 1)
    assert.equal(await count('select count(*)::int as n from limit_mail_visitors where tag = $1', [tag(3)]), 0)
    assert.equal(await count('select count(*)::int as n from limit_mail_visitors where tag = $1', [tag(4)]), 1)

    const others = await Promise.all(Array.from({ length: 6 }, (_, i) => ask(`198.51.100.${i + 1}`, `other ${i}`)))
    assert.deepEqual(others.map((res) => res.status), Array(6).fill(200))
    assert.equal(sent.length, 5)
    assert.equal(await count('select count(*)::int as n from submissions'), 10)
    assert.equal(await count('select count(*)::int as n from limit_mail_visitors'), 6)
  } finally {
    await pool.end()
    await admin.query(`drop schema ${schema} cascade`)
    await admin.end()
  }
})

test('a single source clearing cookies hits the per-source hourly new-visitor cap while another source still passes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-hourly-'))
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    tagSecret: COOKIE_KEY,
    ceilingMax: 2,
    ceilingWindowMs: 60 * 1000,
    ceilingHourMax: 3,
    ceilingHourWindowMs: 60 * 60 * 1000,
    hintedMax: 100,
    mailMax: 100,
    mail: async () => ({ sent: true }),
  })
  const postFromIp = (ip, text) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', 'x-vercel-forwarded-for': ip },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  const realNow = Date.now
  let clock = realNow()
  Date.now = () => clock
  try {
    assert.equal((await postFromIp('203.0.113.91', 's1-0')).status, 200)
    assert.equal((await postFromIp('203.0.113.91', 's1-1')).status, 200)
    clock += 61 * 1000 // clear per-minute window, still inside hourly window
    assert.equal((await postFromIp('203.0.113.91', 's1-2')).status, 200)
    assert.equal((await postFromIp('203.0.113.91', 's1-3')).status, 429)
    assert.equal((await postFromIp('203.0.113.92', 's2-0')).status, 200)
  } finally {
    Date.now = realNow
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('default per-source new-visitor caps enforce 5 per minute, 10 per hour, and 30 per day', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-default-caps-'))
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    tagSecret: COOKIE_KEY,
    mailMax: 100,
    mail: async () => ({ sent: true }),
  })
  const postFromIp = (ip, text) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', 'x-vercel-forwarded-for': ip },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  const realNow = Date.now
  let clock = realNow()
  Date.now = () => clock
  try {
    // Hour 1: 5 per minute, then 6th in the same minute is refused
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await postFromIp('203.0.113.93', `h1-m1-${i}`)).status, 200)
    }
    assert.equal((await postFromIp('203.0.113.93', 'h1-m1-blocked')).status, 429)

    // Clear minute window: 5 more pass (10 total in hour 1), 11th is refused by hourly cap
    clock += 61 * 1000
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await postFromIp('203.0.113.93', `h1-m2-${i}`)).status, 200)
    }
    assert.equal((await postFromIp('203.0.113.93', 'h1-hour-blocked')).status, 429)

    // Hours 2 and 3: 10 more each hour (30 total in the day)
    for (let hour = 2; hour <= 3; hour += 1) {
      clock += 61 * 60 * 1000
      for (let i = 0; i < 5; i += 1) {
        assert.equal((await postFromIp('203.0.113.93', `h${hour}-m1-${i}`)).status, 200)
      }
      clock += 61 * 1000
      for (let i = 0; i < 5; i += 1) {
        assert.equal((await postFromIp('203.0.113.93', `h${hour}-m2-${i}`)).status, 200)
      }
    }

    // Hour 4: hourly window reset, but 31st in the same day hits per-source daily cap of 30
    clock += 61 * 60 * 1000
    assert.equal((await postFromIp('203.0.113.93', 'h4-day-blocked')).status, 429)
    // Another source still passes
    assert.equal((await postFromIp('203.0.113.94', 'other-source-ok')).status, 200)

    // Next day: daily window reset, original source passes again
    clock += 24 * 60 * 60 * 1000
    assert.equal((await postFromIp('203.0.113.93', 'next-day-ok')).status, 200)
  } finally {
    Date.now = realNow
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /api/report refuses browser cross-site fetch metadata while keeping the desktop app contract', async () => {
  const token = 't'.repeat(32)
  const sent = []
  const ctx = await start({
    reportAddress: () => 'owner@example.com',
    reportToken: () => token,
    sendReport: async (report) => {
      sent.push(report)
      return { sent: true }
    },
  })
  try {
    const blocked = await fetch(`${ctx.base}/api/report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Simple-Harvest-Client': 'hmc-desktop',
        'X-Simple-Harvest-Token': token,
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ subject: 'Test', version: '1.20.83', text: 'blocked cross-site' }),
    })
    assert.equal(blocked.status, 403)
    const ok = await fetch(`${ctx.base}/api/report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Simple-Harvest-Client': 'hmc-desktop',
        'X-Simple-Harvest-Token': token,
      },
      body: JSON.stringify({ subject: 'Test', version: '1.20.83', text: 'desktop report ok' }),
    })
    assert.equal(ok.status, 200)
    assert.equal(sent.length, 1)
  } finally {
    await stop(ctx)
  }
})

test('global hourly and daily new-visitor caps stop multi-source floods while signed-cookie visitors still pass', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-global-'))
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    tagSecret: COOKIE_KEY,
    ceilingMax: 5,
    ceilingWindowMs: 60 * 1000,
    ceilingHourMax: 5,
    ceilingHourWindowMs: 60 * 60 * 1000,
    globalHourMax: 3,
    globalDayMax: 5,
    globalDayWindowMs: 24 * 60 * 60 * 1000,
    hintedMax: 100,
    mailMax: 100,
    mail: async () => ({ sent: true }),
  })
  const postFromIp = (ip, text, extra = {}) => acceptWeb(new Request('https://10.0.0.8/api/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://simple-harvest.apps.grok.bot', 'x-vercel-forwarded-for': ip, ...extra },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  const realNow = Date.now
  let clock = realNow()
  Date.now = () => clock
  try {
    const first = await postFromIp('203.0.113.101', 'visitor-a')
    assert.equal(first.status, 200)
    const cookie = (first.headers.get('set-cookie') || '').split(';')[0]
    assert.ok(cookie.startsWith(`${VISITOR_COOKIE}=`))
    assert.equal((await postFromIp('203.0.113.102', 'visitor-b')).status, 200)
    assert.equal((await postFromIp('203.0.113.103', 'visitor-c')).status, 200)
    // 4th distinct source in the same hour hits globalHourMax=3
    assert.equal((await postFromIp('203.0.113.104', 'visitor-d-blocked-hour')).status, 429)
    // Returning visitor with a valid signed cookie still passes
    assert.equal((await postFromIp('203.0.113.101', 'visitor-a-again', { Cookie: cookie })).status, 200)
    // Advance past 1 hour (hourly resets, daily cap of 5 still applies: 3 used so 2 left)
    clock += 61 * 60 * 1000
    assert.equal((await postFromIp('203.0.113.105', 'visitor-e')).status, 200)
    assert.equal((await postFromIp('203.0.113.106', 'visitor-f')).status, 200)
    // 6th distinct new visitor in the same day hits globalDayMax=5
    assert.equal((await postFromIp('203.0.113.107', 'visitor-g-blocked-day')).status, 429)
    // Returning signed-cookie visitor is still unaffected
    assert.equal((await postFromIp('203.0.113.101', 'visitor-a-third', { Cookie: cookie })).status, 200)
  } finally {
    Date.now = realNow
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('serves robots.txt, sitemap.xml, and canonical links for simpleharvestmanager.com', async () => {
  const ctx = await start()
  try {
    const robots = await fetch(`${ctx.base}/robots.txt`)
    assert.equal(robots.status, 200)
    assert.match(robots.headers.get('content-type') || '', /^text\/plain/)
    const robotsBody = await robots.text()
    assert.match(robotsBody, /User-agent:\s*\*/)
    assert.match(robotsBody, /Sitemap:\s*https:\/\/simpleharvestmanager\.com\/sitemap\.xml/)

    const sitemap = await fetch(`${ctx.base}/sitemap.xml`)
    assert.equal(sitemap.status, 200)
    assert.match(sitemap.headers.get('content-type') || '', /^application\/xml/)
    const sitemapBody = await sitemap.text()
    const expectedUrls = [
      'https://simpleharvestmanager.com/',
      'https://simpleharvestmanager.com/question.html',
      'https://simpleharvestmanager.com/feature.html',
      'https://simpleharvestmanager.com/review.html',
      'https://simpleharvestmanager.com/trial.html',
    ]
    for (const loc of expectedUrls) {
      assert.ok(sitemapBody.includes(`<loc>${loc}</loc>`), `sitemap missing ${loc}`)
    }
    assert.equal(sitemapBody.includes('privacy.html'), false)

    assert.equal((await fetch(`${ctx.base}/simple-harvest-demo-script.txt`)).status, 404)
    assert.equal((await fetch(`${ctx.base}/privacy.html`)).status, 404)

    const pages = [
      ['/', 'https://simpleharvestmanager.com/'],
      ['/question.html', 'https://simpleharvestmanager.com/question.html'],
      ['/feature.html', 'https://simpleharvestmanager.com/feature.html'],
      ['/review.html', 'https://simpleharvestmanager.com/review.html'],
      ['/trial.html', 'https://simpleharvestmanager.com/trial.html'],
    ]
    for (const [route, canonical] of pages) {
      const res = await fetch(`${ctx.base}${route}`)
      assert.equal(res.status, 200, route)
      const html = await res.text()
      assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`), `${route} missing canonical`)
    }
  } finally {
    await stop(ctx)
  }
})

test('accepts POSTs from simpleharvestmanager.com and keeps simple-harvest.apps.grok.bot working', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-custom-domain-'))
  const handler = createHandler({
    dataPath: path.join(dir, 'submissions.json'),
    mail: async () => ({ sent: true }),
  })
  try {
    for (const origin of ['https://simpleharvestmanager.com', 'https://simple-harvest.apps.grok.bot']) {
      const res = await acceptWeb(new Request('https://10.0.0.8/api/feature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: origin },
        body: JSON.stringify({ text: `note from ${origin}` }),
      }), '/api/feature', handler)
      assert.equal(res.status, 200, origin)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('server.mjs exports a default request handler function and openStore falls back to POSTGRES_URL', async () => {
  const mod = await import('./server.mjs')
  assert.equal(typeof mod.default, 'function')
  const server = http.createServer(mod.default)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address()
    const res = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(res.status, 200)
    assert.match(await res.text(), /Simple Harvest/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }

  const prevDb = process.env.DATABASE_URL
  const prevPg = process.env.POSTGRES_URL
  try {
    delete process.env.DATABASE_URL
    delete process.env.POSTGRES_URL
    assert.equal(openStore().mode, 'file')
    process.env.POSTGRES_URL = 'postgresql://user:pass@localhost:5432/db'
    assert.equal(openStore().mode, 'postgres')
  } finally {
    if (prevDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = prevDb
    if (prevPg === undefined) delete process.env.POSTGRES_URL
    else process.env.POSTGRES_URL = prevPg
  }
})

function signStripePayload(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
  return `t=${timestamp},v1=${sig}`
}

const VALID_TRIAL_PAYLOAD = {
  fullName: 'Jane Miller',
  companyName: 'Miller Feedlot, LLC',
  address: '1234 County Rd 19, Fort Morgan, CO 80701',
  email: 'jane@example.com',
  phone: '970-555-0142',
  platform: 'mac',
  plan: 'onetime',
  consentAccepted: true,
}

test('no site HTML page contains hardcoded GitHub release download URLs and all include Vercel Web Analytics', () => {
  const htmlFiles = fs.readdirSync(ROOT).filter((name) => name.endsWith('.html'))
  assert.ok(htmlFiles.length >= 5)
  for (const name of htmlFiles) {
    const html = fs.readFileSync(path.join(ROOT, name), 'utf8')
    assert.doesNotMatch(html, /github\.com\/skraft05\/hmc-harvest-manager\/releases/i, `${name} still has a hardcoded GitHub release URL`)
    assert.match(html, /<script defer src="\/_vercel\/insights\/script\.js"><\/script>/, `${name} missing Vercel Web Analytics script`)
  }
})

test('trial checkout validates all required fields and rejects foreign origins or missing Stripe config', async () => {
  const ctx = await start({
    stripeSecretKey: () => 'sk_test_123456',
    stripePriceOnetime: () => 'price_onetime_123',
    stripePriceMonthly: () => 'price_monthly_123',
    fetch: async () => {
      throw new Error('fetch should not be called on invalid input')
    },
  })
  try {
    const cases = [
      [{ ...VALID_TRIAL_PAYLOAD, fullName: '' }, /full name/i],
      [{ ...VALID_TRIAL_PAYLOAD, companyName: '   ' }, /company name/i],
      [{ ...VALID_TRIAL_PAYLOAD, address: '' }, /street address/i],
      [{ ...VALID_TRIAL_PAYLOAD, email: 'not-an-email' }, /valid email/i],
      [{ ...VALID_TRIAL_PAYLOAD, phone: '123' }, /valid phone/i],
      [{ ...VALID_TRIAL_PAYLOAD, platform: 'linux' }, /Mac or Windows/i],
      [{ ...VALID_TRIAL_PAYLOAD, plan: 'free' }, /Choose a plan/i],
    ]
    for (const [payload, pattern] of cases) {
      const res = await fetch(`${ctx.base}/api/trial/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      })
      assert.equal(res.status, 400)
      const data = await res.json()
      assert.match(data.error, pattern)
    }

    const foreign = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })
    assert.equal(foreign.status, 403)
  } finally {
    await stop(ctx)
  }

  const unconfigured = await start({
    stripeSecretKey: () => '',
    stripePriceOnetime: () => '',
    stripePriceMonthly: () => '',
  })
  try {
    const res = await fetch(`${unconfigured.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })
    assert.equal(res.status, 503)
  } finally {
    await stop(unconfigured)
  }
})

test('trial checkout creates a Stripe Checkout Session with 30-day trial, card up front, and persists pending signup', async () => {
  const stripeCalls = []
  const ctx = await start({
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripePriceOnetime: () => 'price_onetime_4000',
    stripePriceMonthly: () => 'price_monthly_500',
    fetch: async (url, init) => {
      stripeCalls.push({ url, init })
      const idx = stripeCalls.length
      return new Response(JSON.stringify({
        id: `cs_test_session_${idx}`,
        url: `https://checkout.stripe.com/c/pay/cs_test_session_${idx}`,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
  })
  try {
    const resOne = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })
    assert.equal(resOne.status, 200)
    const dataOne = await resOne.json()
    assert.equal(dataOne.session_id, 'cs_test_session_1')
    assert.equal(dataOne.url, 'https://checkout.stripe.com/c/pay/cs_test_session_1')
    assert.ok(dataOne.trial_id)

    assert.equal(stripeCalls.length, 1)
    assert.equal(stripeCalls[0].url, 'https://api.stripe.com/v1/checkout/sessions')
    assert.equal(stripeCalls[0].init.method, 'POST')
    assert.equal(stripeCalls[0].init.headers.Authorization, 'Bearer sk_test_secret_abc')
    const paramsOne = new URLSearchParams(stripeCalls[0].init.body)
    assert.equal(paramsOne.get('mode'), 'subscription')
    assert.equal(paramsOne.get('payment_method_collection'), 'always')
    assert.equal(paramsOne.get('line_items[0][price]'), 'price_onetime_4000')
    assert.equal(paramsOne.get('subscription_data[trial_period_days]'), '30')
    assert.equal(paramsOne.get('customer_email'), 'jane@example.com')
    assert.equal(paramsOne.get('metadata[trial_id]'), dataOne.trial_id)
    assert.equal(paramsOne.get('metadata[plan]'), 'onetime')
    assert.equal(paramsOne.get('metadata[platform]'), 'mac')
    assert.equal(paramsOne.get('success_url'), 'https://simpleharvestmanager.com/trial.html?session_id={CHECKOUT_SESSION_ID}')
    assert.equal(paramsOne.get('cancel_url'), 'https://simpleharvestmanager.com/trial.html?canceled=1')

    const resMonthly = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, plan: 'monthly', platform: 'windows', consentAccepted: undefined }),
    })
    assert.equal(resMonthly.status, 200)
    const paramsMonthly = new URLSearchParams(stripeCalls[1].init.body)
    assert.equal(paramsMonthly.get('line_items[0][price]'), 'price_monthly_500')
    assert.equal(paramsMonthly.get('metadata[plan]'), 'monthly')
    assert.equal(paramsMonthly.get('metadata[platform]'), 'windows')

    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8'))
    assert.equal(saved.trialSignups.length, 2)
    assert.equal(saved.trialSignups[0].status, 'pending')
    assert.equal(saved.trialSignups[0].stripe_session_id, 'cs_test_session_1')
    assert.equal(saved.trialSignups[0].consent_version, SIGNUP_CONSENT_VERSION)
    assert.ok(saved.trialSignups[0].consent_accepted_at)
    assert.ok(!Number.isNaN(Date.parse(saved.trialSignups[0].consent_accepted_at)))
    assert.equal(saved.trialSignups[1].consent_version, null)
    assert.equal(saved.trialSignups[1].consent_accepted_at, null)
  } finally {
    await stop(ctx)
  }
})

test('Stripe webhook verifies HMAC-SHA256 signature, marks signup verified, generates token, and emails owner once', async () => {
  const webhookSecret = 'whsec_test_signing_secret_0123456789'
  const emailed = []
  const ctx = await start({
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripePriceOnetime: () => 'price_onetime_4000',
    stripeWebhookSecret: () => webhookSecret,
    reportAddress: () => FAKE_ALERT_ADDRESS,
    sendTrialMail: async (signup, to, stage) => {
      emailed.push({ signup, to, stage })
      return { sent: true }
    },
    fetch: async () => new Response(JSON.stringify({
      id: 'cs_test_wh_1',
      url: 'https://checkout.stripe.com/c/pay/cs_test_wh_1',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  })
  try {
    const checkout = await (await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })).json()

    // Lead email is sent immediately on form submit before Stripe checkout completes
    assert.equal(emailed.length, 1)
    assert.equal(emailed[0].stage, 'lead')
    assert.equal(emailed[0].to, FAKE_ALERT_ADDRESS)
    assert.equal(emailed[0].signup.full_name, 'Jane Miller')
    assert.equal(emailed[0].signup.company_name, 'Miller Feedlot, LLC')
    assert.equal(emailed[0].signup.address, VALID_TRIAL_PAYLOAD.address)
    assert.equal(emailed[0].signup.email, 'jane@example.com')
    assert.equal(emailed[0].signup.phone, VALID_TRIAL_PAYLOAD.phone)
    assert.equal(emailed[0].signup.plan, 'onetime')
    assert.equal(emailed[0].signup.platform, 'mac')

    const eventPayload = JSON.stringify({
      id: 'evt_test_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_wh_1',
          status: 'complete',
          payment_status: 'no_payment_required',
          customer: 'cus_test_123',
          subscription: 'sub_test_123',
          metadata: { trial_id: checkout.trial_id, plan: 'onetime', platform: 'mac' },
        },
      },
    })

    // Missing signature -> 400
    const noSig = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: eventPayload,
    })
    assert.equal(noSig.status, 400)

    // Wrong signature -> 400
    const badSig = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': signStripePayload(eventPayload, 'whsec_wrong'),
      },
      body: eventPayload,
    })
    assert.equal(badSig.status, 400)

    // Expired timestamp -> 400
    const oldSig = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': signStripePayload(eventPayload, webhookSecret, Math.floor(Date.now() / 1000) - 600),
      },
      body: eventPayload,
    })
    assert.equal(oldSig.status, 400)
    assert.equal(verifyStripeSignature(eventPayload, signStripePayload(eventPayload, webhookSecret), webhookSecret), true)

    // Valid signature -> 200, verified + completion email sent once
    const goodSigHeader = signStripePayload(eventPayload, webhookSecret)
    const ok = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': goodSigHeader },
      body: eventPayload,
    })
    assert.equal(ok.status, 200)
    assert.equal(emailed.length, 2)
    assert.equal(emailed[1].stage, 'completed')
    assert.equal(emailed[1].to, FAKE_ALERT_ADDRESS)
    assert.equal(emailed[1].signup.full_name, 'Jane Miller')
    assert.equal(emailed[1].signup.company_name, 'Miller Feedlot, LLC')
    assert.equal(emailed[1].signup.email, 'jane@example.com')
    assert.equal(emailed[1].signup.plan, 'onetime')
    assert.equal(emailed[1].signup.platform, 'mac')

    // Replaying the webhook must NOT double-email or change download_token
    const firstSaved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8')).trialSignups[0]
    assert.equal(firstSaved.status, 'verified')
    assert.match(firstSaved.download_token, /^[0-9a-f]{64}$/)

    const replay = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': goodSigHeader },
      body: eventPayload,
    })
    assert.equal(replay.status, 200)
    assert.equal(emailed.length, 2)
    const secondSaved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8')).trialSignups[0]
    assert.equal(secondSaved.download_token, firstSaved.download_token)
  } finally {
    await stop(ctx)
  }
})

test('trial status verifies with Stripe when webhook has not arrived, and download endpoint gates on verified token with GitHub cache and fallback', async () => {
  const emailed = []
  let stripeGetCalls = 0
  let githubCalls = 0
  let githubShouldFail = false
  let trialIdCreated = ''

  const ctx = await start({
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripePriceMonthly: () => 'price_monthly_500',
    questionAddress: () => FAKE_ALERT_ADDRESS,
    sendTrialMail: async (signup, to, stage) => {
      emailed.push({ signup, to, stage })
      return { sent: true }
    },
    fetch: async (url, init) => {
      if (url === 'https://api.stripe.com/v1/checkout/sessions' && init.method === 'POST') {
        const params = new URLSearchParams(init.body)
        trialIdCreated = params.get('metadata[trial_id]')
        return new Response(JSON.stringify({
          id: 'cs_test_status_1',
          url: 'https://checkout.stripe.com/c/pay/cs_test_status_1',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === 'https://api.stripe.com/v1/checkout/sessions/cs_test_status_1') {
        stripeGetCalls += 1
        return new Response(JSON.stringify({
          id: 'cs_test_status_1',
          status: 'complete',
          payment_status: 'no_payment_required',
          customer: 'cus_status_1',
          subscription: 'sub_status_1',
          metadata: { trial_id: trialIdCreated, plan: 'monthly', platform: 'windows' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === 'https://api.github.com/repos/skraft05/hmc-harvest-manager/releases/latest') {
        githubCalls += 1
        if (githubShouldFail) return new Response('rate limited', { status: 403 })
        return new Response(JSON.stringify({
          tag_name: 'v1.20.99',
          assets: [
            {
              name: 'HMC-Harvest-Manager-1.20.99-mac.zip',
              browser_download_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.99/HMC-Harvest-Manager-1.20.99-mac.zip',
            },
            {
              name: 'HMC-Harvest-Manager-1.20.99-windows.zip',
              browser_download_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.99/HMC-Harvest-Manager-1.20.99-windows.zip',
            },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    },
  })
  try {
    // Missing or invalid download token -> 403
    assert.equal((await fetch(`${ctx.base}/api/download?platform=mac`, { redirect: 'manual' })).status, 403)
    assert.equal((await fetch(`${ctx.base}/api/download?token=deadbeef&platform=mac`, { redirect: 'manual' })).status, 403)
    assert.equal((await fetch(`${ctx.base}/api/download?token=${'a'.repeat(64)}&platform=mac`, { redirect: 'manual' })).status, 403)
    assert.equal((await fetch(`${ctx.base}/api/download?token=${'a'.repeat(64)}&platform=linux`, { redirect: 'manual' })).status, 400)

    // Create pending signup -> sends lead email immediately
    const checkoutRes = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, plan: 'monthly', platform: 'windows' }),
    })
    assert.equal(checkoutRes.status, 200)
    assert.equal(emailed.length, 1)
    assert.equal(emailed[0].stage, 'lead')

    // Status poll verifies with Stripe, returns download_token, and sends completion email once
    const statusRes = await fetch(`${ctx.base}/api/trial/status?session_id=cs_test_status_1`)
    assert.equal(statusRes.status, 200)
    const statusData = await statusRes.json()
    assert.equal(statusData.verified, true)
    assert.equal(statusData.platform, 'windows')
    assert.equal(statusData.plan, 'monthly')
    assert.match(statusData.download_token, /^[0-9a-f]{64}$/)
    assert.equal(stripeGetCalls, 1)
    assert.equal(emailed.length, 2)
    assert.equal(emailed[1].stage, 'completed')

    // Second status poll does not hit Stripe again or re-email
    const statusRes2 = await fetch(`${ctx.base}/api/trial/status?session_id=cs_test_status_1`)
    const statusData2 = await statusRes2.json()
    assert.equal(statusData2.download_token, statusData.download_token)
    assert.equal(stripeGetCalls, 1)
    assert.equal(emailed.length, 2)

    // Verified token gets 302 to latest GitHub release assets and caches GitHub lookup
    const dlWin = await fetch(`${ctx.base}/api/download?token=${statusData.download_token}&platform=windows`, { redirect: 'manual' })
    assert.equal(dlWin.status, 302)
    assert.equal(
      dlWin.headers.get('location'),
      'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.99/HMC-Harvest-Manager-1.20.99-windows.zip',
    )
    assert.equal(githubCalls, 1)

    const dlMac = await fetch(`${ctx.base}/api/download?token=${statusData.download_token}&platform=mac`, { redirect: 'manual' })
    assert.equal(dlMac.status, 302)
    assert.equal(
      dlMac.headers.get('location'),
      'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.99/HMC-Harvest-Manager-1.20.99-mac.zip',
    )
    assert.equal(githubCalls, 1) // served from 5-min cache

    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8')).trialSignups[0]
    assert.equal(saved.download_count, 2)
    assert.ok(saved.last_downloaded_at)
  } finally {
    await stop(ctx)
  }

  // Verify safe fallback when GitHub API fails and cache is empty
  const fallbackCtx = await start({
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripePriceOnetime: () => 'price_onetime_4000',
    fetch: async (url) => {
      if (url.includes('api.github.com')) return new Response('down', { status: 503 })
      if (url.endsWith('/checkout/sessions')) {
        return new Response(JSON.stringify({ id: 'cs_test_fb_1', url: 'https://checkout.stripe.com/fb' }), { status: 200 })
      }
      return new Response(JSON.stringify({
        id: 'cs_test_fb_1',
        status: 'complete',
        payment_status: 'no_payment_required',
        metadata: {},
      }), { status: 200 })
    },
  })
  try {
    await fetch(`${fallbackCtx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })
    const st = await (await fetch(`${fallbackCtx.base}/api/trial/status?session_id=cs_test_fb_1`)).json()
    const dl = await fetch(`${fallbackCtx.base}/api/download?token=${st.download_token}&platform=mac`, { redirect: 'manual' })
    assert.equal(dl.status, 302)
    assert.equal(dl.headers.get('location'), 'https://github.com/skraft05/hmc-harvest-manager/releases/latest')
  } finally {
    await stop(fallbackCtx)
  }
})

test('trial report endpoint enforces Bearer ADMIN_REPORT_TOKEN and returns JSON or CSV with download counts', async () => {
  const adminToken = 'admin-secret-token-0123456789abcdef'

  const noTokenCtx = await start({ adminReportToken: () => '' })
  try {
    const res = await fetch(`${noTokenCtx.base}/api/trial/report`)
    assert.equal(res.status, 503)
  } finally {
    await stop(noTokenCtx)
  }

  const ctx = await start({
    adminReportToken: () => adminToken,
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripePriceOnetime: () => 'price_onetime_4000',
    fetch: async (url) => {
      if (url.endsWith('/checkout/sessions')) {
        return new Response(JSON.stringify({ id: 'cs_test_rep_1', url: 'https://checkout.stripe.com/rep' }), { status: 200 })
      }
      if (url.includes('/checkout/sessions/cs_test_rep_1')) {
        return new Response(JSON.stringify({
          id: 'cs_test_rep_1',
          status: 'complete',
          payment_status: 'no_payment_required',
          metadata: {},
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        assets: [
          {
            name: 'HMC-Harvest-Manager-1.20.99-mac.zip',
            browser_download_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.99/HMC-Harvest-Manager-1.20.99-mac.zip',
          },
        ],
      }), { status: 200 })
    },
  })
  try {
    // Missing or wrong Bearer token -> 401
    assert.equal((await fetch(`${ctx.base}/api/trial/report`)).status, 401)
    assert.equal((await fetch(`${ctx.base}/api/trial/report`, {
      headers: { Authorization: 'Bearer wrong-token' },
    })).status, 401)

    await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })
    const st = await (await fetch(`${ctx.base}/api/trial/status?session_id=cs_test_rep_1`)).json()
    await fetch(`${ctx.base}/api/download?token=${st.download_token}&platform=mac`, { redirect: 'manual' })

    // JSON report
    const jsonRes = await fetch(`${ctx.base}/api/trial/report`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(jsonRes.status, 200)
    const jsonData = await jsonRes.json()
    assert.equal(jsonData.signups.length, 1)
    assert.equal(jsonData.signups[0].full_name, 'Jane Miller')
    assert.equal(jsonData.signups[0].company_name, 'Miller Feedlot, LLC')
    assert.equal(jsonData.signups[0].address, '1234 County Rd 19, Fort Morgan, CO 80701')
    assert.equal(jsonData.signups[0].email, 'jane@example.com')
    assert.equal(jsonData.signups[0].phone, '970-555-0142')
    assert.equal(jsonData.signups[0].plan, 'onetime')
    assert.equal(jsonData.signups[0].platform, 'mac')
    assert.equal(jsonData.signups[0].download_count, 1)
    assert.equal(jsonData.signups[0].download_token, undefined)

    // CSV report (checks RFC 4180 quoting of commas in company & address)
    const csvRes = await fetch(`${ctx.base}/api/trial/report?format=csv`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(csvRes.status, 200)
    assert.match(csvRes.headers.get('content-type') || '', /^text\/csv/)
    const csv = await csvRes.text()
    const lines = csv.trim().split('\r\n')
    assert.equal(lines[0], 'full_name,company_name,address,email,phone,plan,platform,status,created_at,verified_at,download_count,last_downloaded_at')
    assert.match(lines[1], /^Jane Miller,"Miller Feedlot, LLC","1234 County Rd 19, Fort Morgan, CO 80701",jane@example\.com,970-555-0142,onetime,mac,verified,.*,1,/)
  } finally {
    await stop(ctx)
  }
})

test('acceptWeb preserves query parameters for Vercel API routes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-web-qs-'))
  const adminToken = 'web-admin-token-0123456789abcdef'
  const handler = createHandler({
    dataPath: path.join(dir, 'submissions.json'),
    adminReportToken: () => adminToken,
  })
  try {
    const csvRes = await acceptWeb(new Request('https://simpleharvestmanager.com/api/trial/report?format=csv', {
      method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` },
    }), '/api/trial/report', handler)
    assert.equal(csvRes.status, 200)
    assert.match(csvRes.headers.get('content-type') || '', /^text\/csv/)

    const dlRes = await acceptWeb(new Request('https://simpleharvestmanager.com/api/download?platform=mac&token=bad', {
      method: 'GET',
    }), '/api/download', handler)
    assert.equal(dlRes.status, 403)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('checkout completion idempotently creates Stripe Subscription Schedules for monthly and onetime plans with STRIPE_PRICE_RENEWAL', async () => {
  const webhookSecret = 'whsec_test_schedule_secret_0123456789'
  const scheduleCalls = []
  let checkoutCount = 0

  const ctx = await start({
    stripeSecretKey: () => 'sk_test_schedule_key',
    stripePriceOnetime: () => 'price_onetime_4000',
    stripePriceMonthly: () => 'price_monthly_500',
    stripePriceRenewal: () => 'price_renewal_1000',
    stripeWebhookSecret: () => webhookSecret,
    reportAddress: () => FAKE_ALERT_ADDRESS,
    sendTrialMail: async () => ({ sent: true }),
    fetch: async (url, init) => {
      if (url === 'https://api.stripe.com/v1/checkout/sessions' && init.method === 'POST') {
        checkoutCount += 1
        return new Response(JSON.stringify({
          id: `cs_test_sched_${checkoutCount}`,
          url: `https://checkout.stripe.com/c/pay/cs_test_sched_${checkoutCount}`,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === 'https://api.stripe.com/v1/subscription_schedules' && init.method === 'POST') {
        const params = new URLSearchParams(init.body)
        const subId = params.get('from_subscription')
        scheduleCalls.push({ kind: 'create', url, headers: init.headers, params })
        return new Response(JSON.stringify({
          id: `sub_sched_for_${subId}`,
          phases: [{ start_date: 1700000000, trial_end: 1702592000 }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.startsWith('https://api.stripe.com/v1/subscription_schedules/') && init.method === 'POST') {
        const params = new URLSearchParams(init.body)
        scheduleCalls.push({ kind: 'update', url, headers: init.headers, params })
        return new Response(JSON.stringify({ id: url.split('/').pop(), status: 'active' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === 'https://api.stripe.com/v1/checkout/sessions/cs_test_sched_1') {
        return new Response(JSON.stringify({
          id: 'cs_test_sched_1',
          status: 'complete',
          payment_status: 'no_payment_required',
          customer: 'cus_sched_1',
          subscription: 'sub_monthly_1',
          metadata: {},
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    },
  })
  try {
    // 1. Monthly plan via webhook + subsequent status poll (idempotency check)
    const monthlyCheckout = await (await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, plan: 'monthly', platform: 'mac' }),
    })).json()

    const monthlyEvent = JSON.stringify({
      id: 'evt_sched_monthly',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_sched_1',
          status: 'complete',
          payment_status: 'no_payment_required',
          customer: 'cus_sched_1',
          subscription: 'sub_monthly_1',
          metadata: { trial_id: monthlyCheckout.trial_id, plan: 'monthly', platform: 'mac' },
        },
      },
    })
    const monthlySig = signStripePayload(monthlyEvent, webhookSecret)
    const whMonthly = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': monthlySig },
      body: monthlyEvent,
    })
    assert.equal(whMonthly.status, 200)

    // Verify monthly Subscription Schedule create + update
    assert.equal(scheduleCalls.length, 2)
    assert.equal(scheduleCalls[0].kind, 'create')
    assert.equal(scheduleCalls[0].params.get('from_subscription'), 'sub_monthly_1')
    assert.equal(scheduleCalls[0].headers['Idempotency-Key'], 'trial-schedule-create-sub_monthly_1')
    assert.equal(scheduleCalls[1].kind, 'update')
    assert.equal(scheduleCalls[1].url, 'https://api.stripe.com/v1/subscription_schedules/sub_sched_for_sub_monthly_1')
    assert.equal(scheduleCalls[1].headers['Idempotency-Key'], 'trial-schedule-update-sub_monthly_1')
    assert.equal(scheduleCalls[1].params.get('end_behavior'), 'release')
    assert.equal(scheduleCalls[1].params.get('phases[0][start_date]'), '1700000000')
    assert.equal(scheduleCalls[1].params.get('phases[0][trial_end]'), '1702592000')
    assert.equal(scheduleCalls[1].params.get('phases[0][items][0][price]'), 'price_monthly_500')
    assert.equal(scheduleCalls[1].params.get('phases[0][iterations]'), '12')
    assert.equal(scheduleCalls[1].params.get('phases[1][items][0][price]'), 'price_renewal_1000')
    assert.equal(scheduleCalls[1].params.get('phases[1][iterations]'), '1')

    // Replaying webhook AND polling /api/trial/status must NOT call subscription_schedules again
    assert.equal((await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': monthlySig },
      body: monthlyEvent,
    })).status, 200)
    assert.equal((await fetch(`${ctx.base}/api/trial/status?session_id=cs_test_sched_1`)).status, 200)
    assert.equal(scheduleCalls.length, 2)

    // 2. One-time plan via webhook
    const onetimeCheckout = await (await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, plan: 'onetime', platform: 'windows' }),
    })).json()

    const onetimeEvent = JSON.stringify({
      id: 'evt_sched_onetime',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_sched_2',
          status: 'complete',
          payment_status: 'no_payment_required',
          customer: 'cus_sched_2',
          subscription: 'sub_onetime_1',
          metadata: { trial_id: onetimeCheckout.trial_id, plan: 'onetime', platform: 'windows' },
        },
      },
    })
    const whOnetime = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signStripePayload(onetimeEvent, webhookSecret) },
      body: onetimeEvent,
    })
    assert.equal(whOnetime.status, 200)

    assert.equal(scheduleCalls.length, 4)
    assert.equal(scheduleCalls[2].params.get('from_subscription'), 'sub_onetime_1')
    assert.equal(scheduleCalls[2].headers['Idempotency-Key'], 'trial-schedule-create-sub_onetime_1')
    assert.equal(scheduleCalls[3].headers['Idempotency-Key'], 'trial-schedule-update-sub_onetime_1')
    assert.equal(scheduleCalls[3].params.get('end_behavior'), 'release')
    assert.equal(scheduleCalls[3].params.get('phases[0][start_date]'), '1700000000')
    assert.equal(scheduleCalls[3].params.get('phases[0][trial_end]'), '1702592000')
    assert.equal(scheduleCalls[3].params.get('phases[0][items][0][price]'), 'price_onetime_4000')
    assert.equal(scheduleCalls[3].params.get('phases[0][iterations]'), '1')
    assert.equal(scheduleCalls[3].params.get('phases[1][items][0][price]'), 'price_renewal_1000')
    assert.equal(scheduleCalls[3].params.get('phases[1][iterations]'), '1')

    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8')).trialSignups
    assert.equal(saved[0].stripe_schedule_id, 'sub_sched_for_sub_monthly_1')
    assert.equal(saved[1].stripe_schedule_id, 'sub_sched_for_sub_onetime_1')

    // Verify trial.html copy clearly states the $1,000/yr renewal for both plans
    const trialHtml = await (await fetch(`${ctx.base}/trial.html`)).text()
    assert.match(trialHtml, /\$4,000 on day 30, then \$1,000\/yr renewal starting 12 months later/)
    assert.match(trialHtml, /12 monthly payments starting day 30, then \$1,000\/yr renewal/)
  } finally {
    await stop(ctx)
  }
})

test('grok host requests 301 redirect to simpleharvestmanager.com except POST /api/report', async () => {
  const token = 't'.repeat(32)
  const sent = []
  const ctx = await start({
    reportAddress: () => 'owner@example.com',
    reportToken: () => token,
    sendReport: async (message, to) => {
      sent.push({ message, to })
      return { sent: true }
    },
  })
  const port = Number(new URL(ctx.base).port)
  const rawRequest = ({ method = 'GET', path: reqPath, headers = {}, body = '' }) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
  try {
    // Host: simple-harvest.apps.grok.bot redirects / and /index.html and other routes with 301
    const rootRes = await rawRequest({ path: '/', headers: { Host: 'simple-harvest.apps.grok.bot' } })
    assert.equal(rootRes.status, 301)
    assert.equal(rootRes.headers.location, 'https://simpleharvestmanager.com/')

    const indexRes = await rawRequest({ path: '/index.html', headers: { Host: 'simple-harvest.apps.grok.bot' } })
    assert.equal(indexRes.status, 301)
    assert.equal(indexRes.headers.location, 'https://simpleharvestmanager.com/index.html')

    const trialRes = await rawRequest({ path: '/trial.html?plan=monthly', headers: { Host: 'simple-harvest.apps.grok.bot' } })
    assert.equal(trialRes.status, 301)
    assert.equal(trialRes.headers.location, 'https://simpleharvestmanager.com/trial.html?plan=monthly')

    const dlRes = await rawRequest({ path: '/api/download?platform=mac', headers: { Host: 'simple-harvest.apps.grok.bot' } })
    assert.equal(dlRes.status, 301)
    assert.equal(dlRes.headers.location, 'https://simpleharvestmanager.com/api/download?platform=mac')

    const headRes = await rawRequest({ method: 'HEAD', path: '/', headers: { Host: 'simple-harvest.apps.grok.bot' } })
    assert.equal(headRes.status, 301)
    assert.equal(headRes.headers.location, 'https://simpleharvestmanager.com/')
    assert.equal(headRes.body, '')

    // X-Forwarded-Host ending in .apps.grok.bot also redirects
    const fwdRes = await rawRequest({ path: '/index.html', headers: { 'X-Forwarded-Host': 'simple-harvest.apps.grok.bot' } })
    assert.equal(fwdRes.status, 301)
    assert.equal(fwdRes.headers.location, 'https://simpleharvestmanager.com/index.html')

    // POST /api/report on *.apps.grok.bot is NOT redirected
    const reportBody = JSON.stringify({ subject: 'Legacy report', version: '1.20.80', text: 'Still works on old host' })
    const reportRes = await rawRequest({
      method: 'POST',
      path: '/api/report',
      headers: {
        Host: 'simple-harvest.apps.grok.bot',
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(reportBody)),
        'X-Simple-Harvest-Client': 'hmc-desktop',
        'X-Simple-Harvest-Token': token,
      },
      body: reportBody,
    })
    assert.equal(reportRes.status, 200)
    assert.deepEqual(JSON.parse(reportRes.body), { ok: true })
    assert.equal(sent.length, 1)

    // Non-grok hosts are NOT redirected
    for (const allowedHost of [
      'simpleharvestmanager.com',
      'www.simpleharvestmanager.com',
      'localhost',
      'simple-harvest.vercel.app',
    ]) {
      const okRes = await rawRequest({ path: '/', headers: { Host: allowedHost } })
      assert.equal(okRes.status, 200, `expected 200 for Host: ${allowedHost}`)
    }
  } finally {
    await stop(ctx)
  }
})

test('trial checkout still redirects to Stripe when lead email fails over SMTP', async () => {
  let mailAttempts = 0
  const ctx = await start({
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripePriceOnetime: () => 'price_onetime_4000',
    reportAddress: () => FAKE_ALERT_ADDRESS,
    sendTrialMail: async () => {
      mailAttempts += 1
      throw new Error('SMTP connection refused')
    },
    fetch: async () => new Response(JSON.stringify({
      id: 'cs_test_smtp_fail_1',
      url: 'https://checkout.stripe.com/c/pay/cs_test_smtp_fail_1',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  })
  try {
    const res = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.url, 'https://checkout.stripe.com/c/pay/cs_test_smtp_fail_1')
    assert.equal(data.session_id, 'cs_test_smtp_fail_1')
    assert.ok(data.trial_id)
    assert.equal(mailAttempts, 1)

    const saved = JSON.parse(fs.readFileSync(ctx.dataPath, 'utf8')).trialSignups
    assert.equal(saved.length, 1)
    assert.equal(saved[0].status, 'pending')
    assert.equal(saved[0].stripe_session_id, 'cs_test_smtp_fail_1')
  } finally {
    await stop(ctx)
  }
})

test('sendTrialMail distinguishes lead (checkout started) and completed emails over SMTP', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-trial-mail-'))
  const keyPath = path.join(dir, 'key.pem')
  const certPath = path.join(dir, 'cert.pem')
  const made = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-nodes', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const cert = fs.readFileSync(certPath)
  const key = fs.readFileSync(keyPath)
  const env = {
    SMTP_HOST: '127.0.0.1',
    SMTP_USER: 'site@example.com',
    SMTP_PASS: 'pass-value-1234',
    MAIL_FROM: 'site@example.com',
  }

  async function sendAndDecode(stage) {
    const smtp = await startSmtp({ cert, key })
    try {
      const sent = await sendTrialMail(
        {
          full_name: 'Jane Miller',
          company_name: 'Miller Feedlot, LLC',
          address: '1420 County Rd 12, Kearney, NE 68845',
          email: 'jane@example.com',
          phone: '308-555-0192',
          plan: 'onetime',
          platform: 'mac',
        },
        {
          env: { ...env, SMTP_PORT: String(smtp.port) },
          to: FAKE_ALERT_ADDRESS,
          stage,
          tls: { ca: cert, servername: 'localhost' },
          timeoutMs: 3000,
        },
      )
      assert.deepEqual(sent, { sent: true })
      const transcript = smtp.lines.join('\n')
      const startIdx = smtp.lines.indexOf('') + 1
      const encoded = smtp.lines.slice(startIdx, smtp.lines.lastIndexOf('.')).join('')
      const body = Buffer.from(encoded, 'base64').toString('utf8')
      return { transcript, body }
    } finally {
      await new Promise((resolve) => smtp.server.close(resolve))
    }
  }

  try {
    const lead = await sendAndDecode('lead')
    assert.match(lead.transcript, /Subject: Simple Harvest trial lead \(checkout started\): Miller Feedlot, LLC/)
    assert.match(lead.body, /NOT completed Stripe checkout yet/)
    assert.match(lead.body, /Name: Jane Miller/)
    assert.match(lead.body, /Company: Miller Feedlot, LLC/)
    assert.match(lead.body, /Address: 1420 County Rd 12, Kearney, NE 68845/)
    assert.match(lead.body, /Email: jane@example\.com/)
    assert.match(lead.body, /Phone: 308-555-0192/)
    assert.match(lead.body, /Plan: \$4,000 one-time \(after 30-day trial\)/)
    assert.match(lead.body, /Platform: Mac/)

    const completed = await sendAndDecode('completed')
    assert.match(completed.transcript, /Subject: Simple Harvest trial completed: Miller Feedlot, LLC/)
    assert.match(completed.body, /Stripe checkout is verified and the app download is unlocked/)
    assert.match(completed.body, /Name: Jane Miller/)
    assert.match(completed.body, /Company: Miller Feedlot, LLC/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('vercel.json redirects non-primary hosts to simpleharvestmanager.com except /api/report and /api/qbo/callback', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))
  assert.ok(Array.isArray(cfg.redirects) && cfg.redirects.length >= 7)
  const expectedHosts = ['simpleharvestmanager.com', 'www.simpleharvestmanager.com']
  for (const rule of cfg.redirects) {
    assert.equal(rule.statusCode, 301)
    assert.ok(rule.destination.startsWith('https://simpleharvestmanager.com/'))
    const missingHosts = (rule.missing || []).filter((m) => m.type === 'host').map((m) => m.value)
    assert.deepEqual(missingHosts, expectedHosts)
  }
  const bySource = new Map(cfg.redirects.map((r) => [r.source, r.destination]))
  assert.equal(bySource.get('/'), 'https://simpleharvestmanager.com/')
  assert.equal(bySource.get('/index.html'), 'https://simpleharvestmanager.com/index.html')
  assert.equal(bySource.get('/trial.html'), 'https://simpleharvestmanager.com/trial.html')
  assert.equal(bySource.get('/question.html'), 'https://simpleharvestmanager.com/question.html')
  assert.equal(bySource.get('/feature.html'), 'https://simpleharvestmanager.com/feature.html')
  assert.equal(bySource.get('/review.html'), 'https://simpleharvestmanager.com/review.html')

  const catchAll = cfg.redirects[cfg.redirects.length - 1]
  assert.equal(catchAll.destination, 'https://simpleharvestmanager.com/')
  const re = new RegExp(`^${catchAll.source}$`)
  assert.equal(re.test('/api/report'), false)
  assert.equal(re.test('/api/report/'), false)
  assert.equal(re.test('/api/qbo/callback'), false)
  assert.equal(re.test('/api/qbo/callback/x'), false)
  assert.equal(re.test('/api/qbo/other'), true)
  assert.equal(re.test('/api/download'), true)
  assert.equal(re.test('/anything-else'), true)
})

test('POST /api/trial/checkout enforces per-source rate limits with 429 and Retry-After', async () => {
  const ctx = await start({
    trialCheckoutMax: 2,
    trialCheckoutCeiling: 10,
    stripeSecretKey: () => '',
    stripePriceOnetime: () => '',
    stripePriceMonthly: () => '',
  })
  try {
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${ctx.base}/api/trial/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(VALID_TRIAL_PAYLOAD),
      })
      assert.equal(res.status, 503)
    }
    const limited = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(VALID_TRIAL_PAYLOAD),
    })
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get('retry-after')) > 0)
  } finally {
    await stop(ctx)
  }
})

test('GET /api/trial/report?format=csv neutralizes spreadsheet formula cells', async () => {
  const adminToken = 'csv-formula-token-0123456789abcdef'
  const ctx = await start({
    adminReportToken: () => adminToken,
    stripeSecretKey: () => 'sk_test_formula',
    stripePriceOnetime: () => 'price_onetime_formula',
    stripePriceMonthly: () => 'price_monthly_formula',
    sendTrialMail: async () => ({ sent: true }),
    fetch: async () => new Response(JSON.stringify({ id: 'cs_test_formula', url: 'https://checkout.stripe.com/c/pay/cs_test_formula' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  })
  try {
    const res = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        ...VALID_TRIAL_PAYLOAD,
        fullName: '=HYPERLINK("https://evil.example","Click")',
        companyName: '+cmd|calc',
        address: '-1+1',
        phone: '+1-970-555-0142',
      }),
    })
    assert.equal(res.status, 200)

    const csvRes = await fetch(`${ctx.base}/api/trial/report?format=csv`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(csvRes.status, 200)
    const lines = (await csvRes.text()).trim().split('\r\n')
    assert.ok(lines[1].startsWith('"\'=HYPERLINK(""https://evil.example"",""Click"")",\'+cmd|calc,\'-1+1,jane@example.com,\'+1-970-555-0142,'))
  } finally {
    await stop(ctx)
  }
})

test('site.js tellHost does not broadcast full href with wildcard target origin', () => {
  const js = fs.readFileSync(path.join(ROOT, 'site.js'), 'utf8')
  assert.doesNotMatch(js, /postMessage\([^)]*window\.location\.href/)
  assert.doesNotMatch(js, /postMessage\([^)]*['"]\*['"]/)
})

test('POST /api/trial/checkout enforces per-source rate limit without a socket address', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-trial-nosock-'))
  const handler = createHandler({
    dataPath: path.join(dir, 'submissions.json'),
    trialCheckoutMax: 2,
    trialCheckoutCeiling: 10,
    stripeSecretKey: () => '',
    stripePriceOnetime: () => '',
    stripePriceMonthly: () => '',
  })
  const send = (forwardedIp) => acceptWeb(new Request('https://simpleharvestmanager.com/api/trial/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(forwardedIp ? { 'x-vercel-forwarded-for': forwardedIp } : {}),
    },
    body: JSON.stringify(VALID_TRIAL_PAYLOAD),
  }), '/api/trial/checkout', handler)
  try {
    // Forwarded IP 203.0.113.5 hits its own per-source cap of 2
    assert.equal((await send('203.0.113.5')).status, 503)
    assert.equal((await send('203.0.113.5')).status, 503)
    assert.equal((await send('203.0.113.5')).status, 429)

    // A different forwarded IP still gets its own allowance
    assert.equal((await send('203.0.113.6')).status, 503)

    // Requests with no socket and no forwarding header share the fallback bucket and are still limited
    assert.equal((await send('')).status, 503)
    assert.equal((await send('')).status, 503)
    assert.equal((await send('')).status, 429)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('7-day new-visitor cap blocks fresh anonymous visitors while returning cookie visitors still post', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-week-cap-'))
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    tagSecret: COOKIE_KEY,
    ceilingMax: 10,
    ceilingHourMax: 10,
    ceilingDayMax: 10,
    ceilingWeekMax: 10,
    globalHourMax: 10,
    globalDayMax: 10,
    globalWeekMax: 2,
    hintedMax: 10,
    mailMax: 100,
    mail: async () => ({ sent: true }),
  })
  const postFromIp = (ip, text, extra = {}) => acceptWeb(new Request('https://simpleharvestmanager.com/api/feature', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://simpleharvestmanager.com',
      'x-vercel-forwarded-for': ip,
      ...extra,
    },
    body: JSON.stringify({ text }),
  }), '/api/feature', handler)
  try {
    // First visitor gets a signed cookie
    const first = await postFromIp('203.0.113.10', 'first anonymous visitor')
    assert.equal(first.status, 200)
    const cookie = (first.headers.get('set-cookie') || '').split(';')[0]
    assert.ok(cookie.startsWith(`${VISITOR_COOKIE}=`))

    // Second distinct new visitor succeeds (hits globalWeekMax = 2)
    const second = await postFromIp('203.0.113.11', 'second anonymous visitor')
    assert.equal(second.status, 200)

    // Third distinct new visitor is refused by the 7-day cap
    const third = await postFromIp('203.0.113.12', 'third anonymous visitor')
    assert.equal(third.status, 429)

    // Returning visitor with a valid signed cookie can still post
    const returning = await postFromIp('203.0.113.10', 'returning visitor note', { Cookie: cookie })
    assert.equal(returning.status, 200)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /api/trial/report rejects admin tokens shorter than 32 characters with 503', async () => {
  const shortToken = 'too-short-admin-token'
  const ctx = await start({ adminReportToken: () => shortToken })
  try {
    const res = await fetch(`${ctx.base}/api/trial/report`, {
      headers: { Authorization: `Bearer ${shortToken}` },
    })
    assert.equal(res.status, 503)
  } finally {
    await stop(ctx)
  }
})

test('POST /api/trial/checkout enforces shared hinted-source backstop when forwarded headers rotate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-trial-hinted-'))
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    trialCheckoutMax: 5,
    trialCheckoutHintedMax: 3,
    trialCheckoutCeiling: 10,
    stripeSecretKey: () => '',
    stripePriceOnetime: () => '',
    stripePriceMonthly: () => '',
  })
  const send = (ip) => acceptWeb(new Request('https://simpleharvestmanager.com/api/trial/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://simpleharvestmanager.com',
      'x-vercel-forwarded-for': ip,
    },
    body: JSON.stringify(VALID_TRIAL_PAYLOAD),
  }), '/api/trial/checkout', handler)
  try {
    assert.equal((await send('203.0.113.1')).status, 503)
    assert.equal((await send('203.0.113.2')).status, 503)
    assert.equal((await send('203.0.113.3')).status, 503)
    const blocked = await send('203.0.113.4')
    assert.equal(blocked.status, 429)
    assert.ok(Number(blocked.headers.get('retry-after')) > 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /api/trial/status enforces per-source and global rate limits with 429 and Retry-After', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-status-rate-'))
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    trialStatusMax: 2,
    trialStatusHintedMax: 3,
    trialStatusCeiling: 4,
  })
  const check = (ip) => acceptWeb(new Request('https://simpleharvestmanager.com/api/trial/status?session_id=cs_test_1234567890', {
    method: 'GET',
    headers: ip ? { 'x-vercel-forwarded-for': ip } : {},
  }), '/api/trial/status', handler)
  try {
    assert.equal((await check('203.0.113.20')).status, 404)
    assert.equal((await check('203.0.113.20')).status, 404)
    const perSource = await check('203.0.113.20')
    assert.equal(perSource.status, 429)
    assert.ok(Number(perSource.headers.get('retry-after')) > 0)

    // Another forwarded IP gets 1 more before hinted backstop (3) trips
    assert.equal((await check('203.0.113.21')).status, 404)
    assert.equal((await check('203.0.113.22')).status, 429)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('vercel.json applies security headers to static and dynamic responses', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))
  assert.ok(Array.isArray(cfg.headers) && cfg.headers.length >= 1)
  const catchAll = cfg.headers.find((entry) => entry.source === '/(.*)')
  assert.ok(catchAll)
  const byKey = new Map(catchAll.headers.map((h) => [h.key, h.value]))
  assert.equal(byKey.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(byKey.get('Referrer-Policy'), 'no-referrer')
  assert.equal(byKey.get('X-Frame-Options'), 'DENY')
  assert.match(byKey.get('Content-Security-Policy') || '', /default-src 'self'/)
  assert.match(byKey.get('Content-Security-Policy') || '', /frame-ancestors 'none'/)
})

const TEST_EXTRA_STATION_PRICE = 'price_1UnLC4DmjzhKB8QBqKwenG6s'

function makeEd25519Pair() {
  const pair = crypto.generateKeyPairSync('ed25519')
  return {
    privatePem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicPem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
  }
}

function fpHash(machineId) {
  return crypto.createHash('sha256').update(machineId, 'utf8').digest('hex')
}

function signWebhookBody(rawBody, secret, nowS = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${nowS}.${rawBody}`).digest('hex')
  return `t=${nowS},v1=${sig}`
}

test('activateCompanySeatTx uses SELECT ... FOR UPDATE and enforces activeSeats < max_seats in Postgres', async () => {
  const queries = []
  const seats = []
  const companyRow = {
    id: 'co_pg_1',
    name: 'Prairie Grain Co',
    owner_email: 'owner@prairie.example',
    license_key_hash: hashSecret('SH-AAAA-BBBB-CCCC-DDDD'),
    owner_token_hash: hashSecret('sho_owner_token_1234567890abcdef'),
    stripe_customer_id: 'cus_pg_1',
    base_subscription_id: 'sub_base_1',
    addon_subscription_id: null,
    max_seats: 2,
    billing_status: 'active',
    current_period_end: null,
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    updated_at: new Date('2026-01-01T00:00:00.000Z'),
  }
  const fakeClient = {
    async query(sql, params = []) {
      queries.push(sql)
      if (sql === 'begin' || sql === 'commit' || sql === 'rollback') return { rows: [] }
      if (sql === SELECT_COMPANY_FOR_UPDATE_SQL) {
        return { rows: params[0] === companyRow.license_key_hash ? [companyRow] : [] }
      }
      if (sql === COUNT_ACTIVE_SEATS_SQL) {
        return { rows: [{ n: seats.filter((s) => s.status === 'active').length }] }
      }
      if (sql.includes('from company_seats where company_id = $1 and machine_fingerprint_hash = $2')) {
        const found = seats.find((s) => s.company_id === params[0] && s.machine_fingerprint_hash === params[1] && s.status === 'active')
        return { rows: found ? [found] : [] }
      }
      if (sql.startsWith('insert into company_seats')) {
        const row = {
          id: params[0],
          company_id: params[1],
          machine_fingerprint_hash: params[2],
          machine_code: params[3],
          station_label: params[4],
          status: 'active',
          seat_token_hash: params[5],
          activated_at: params[6],
          last_seen_at: params[6],
          lease_expires_at: params[7],
          revoked_at: null,
        }
        seats.push(row)
        return { rows: [row] }
      }
      if (sql.startsWith('update company_seats')) {
        const row = seats.find((s) => s.id === params[0])
        row.seat_token_hash = params[1]
        row.last_seen_at = params[4]
        row.lease_expires_at = params[5]
        return { rows: [row] }
      }
      throw new Error(`unexpected SQL: ${sql}`)
    },
  }

  const base = {
    licenseKeyHash: companyRow.license_key_hash,
    now: '2026-01-01T00:00:00.000Z',
    leaseExpiresAt: '2026-01-22T00:00:00.000Z',
  }
  const first = await activateCompanySeatTx(fakeClient, {
    ...base,
    seatId: 'seat_1',
    machineFingerprintHash: fpHash('win:PC-1'),
    machineCode: 'AAAA-BBBB-CCCC',
    stationLabel: 'Scale House',
    seatTokenHash: hashSecret('tok_1'),
  })
  assert.equal(first.ok, true)
  assert.equal(first.activeSeats, 1)
  assert.ok(queries.includes(SELECT_COMPANY_FOR_UPDATE_SQL))
  assert.ok(queries.includes(COUNT_ACTIVE_SEATS_SQL))

  // Second computer fits under max_seats = 2
  const second = await activateCompanySeatTx(fakeClient, {
    ...base,
    seatId: 'seat_2',
    machineFingerprintHash: fpHash('mac:PC-2'),
    machineCode: 'DDDD-EEEE-FFFF',
    stationLabel: 'Office',
    seatTokenHash: hashSecret('tok_2'),
  })
  assert.equal(second.ok, true)
  assert.equal(second.activeSeats, 2)

  // Re-activating an already active machine succeeds without consuming a 3rd slot
  const repeat = await activateCompanySeatTx(fakeClient, {
    ...base,
    seatId: 'seat_ignored',
    machineFingerprintHash: fpHash('win:PC-1'),
    machineCode: 'AAAA-BBBB-CCCC',
    stationLabel: 'Scale House',
    seatTokenHash: hashSecret('tok_1_rotated'),
  })
  assert.equal(repeat.ok, true)
  assert.equal(repeat.reactivated, true)
  assert.equal(repeat.activeSeats, 2)

  // Third distinct computer is refused at max_seats = 2
  const third = await activateCompanySeatTx(fakeClient, {
    ...base,
    seatId: 'seat_3',
    machineFingerprintHash: fpHash('win:PC-3'),
    machineCode: 'GGGG-HHHH-JJJJ',
    stationLabel: 'Lab',
    seatTokenHash: hashSecret('tok_3'),
  })
  assert.equal(third.ok, false)
  assert.equal(third.reason, 'seat_limit')
  assert.equal(third.activeSeats, 2)
  assert.equal(third.maxSeats, 2)
})

test('company license endpoints enforce seat limits, Ed25519 leases, refresh, deactivate, owner reset, and rate limits', async () => {
  const { privatePem, publicPem } = makeEd25519Pair()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-license-'))
  const dataPath = path.join(dir, 'submissions.json')
  const store = openStore({ storage: 'file', dataPath })
  const licenseKey = 'SH-FARM-1234-5678-9ABC'
  const ownerToken = 'sho_owner_secret_0123456789abcdef0123456789abcdef'
  await store.createCompany({
    id: 'co_1',
    name: 'Kraft Farms',
    ownerEmail: 'owner@kraft.example',
    licenseKeyHash: hashSecret(normalizeLicenseKey(licenseKey)),
    ownerTokenHash: hashSecret(ownerToken),
    stripeCustomerId: 'cus_kraft_1',
    baseSubscriptionId: 'sub_base_kraft',
    maxSeats: 2,
    billingStatus: 'active',
  })

  const ctx = await start({
    dataPath,
    store,
    licenseSigningPrivateKey: () => privatePem,
    licenseLeaseDays: 21,
    ownerResetMax: 2,
  })
  try {
    // Preflight OPTIONS is refused with no CORS header
    const preflight = await fetch(`${ctx.base}/api/license/activate`, { method: 'OPTIONS' })
    assert.equal(preflight.status, 403)
    assert.equal(preflight.headers.get('access-control-allow-origin'), null)
    assert.equal(preflight.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(preflight.headers.get('x-content-type-options'), 'nosniff')

    // Foreign Origin is refused
    const foreign = await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ licenseKey, machineFingerprintHash: fpHash('win:PC-1'), machineCode: 'AAAA-BBBB-CCCC' }),
    })
    assert.equal(foreign.status, 403)

    // Activate seat 1
    const act1 = await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey,
        machineFingerprintHash: fpHash('win:PC-1'),
        machineCode: 'AAAA-BBBB-CCCC',
        stationLabel: 'Scale House',
      }),
    })
    assert.equal(act1.status, 200)
    const body1 = await act1.json()
    assert.equal(body1.ok, true)
    assert.equal(body1.activeSeats, 1)
    assert.equal(body1.maxSeats, 2)
    const verified1 = verifyLease(body1.lease, publicPem, { expectedFingerprintHash: fpHash('win:PC-1') })
    assert.equal(verified1.valid, true)
    assert.equal(verified1.payload.companyId, 'co_1')

    // Activate seat 2
    const act2 = await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey,
        machineFingerprintHash: fpHash('mac:PC-2'),
        machineCode: 'DDDD-EEEE-FFFF',
        stationLabel: 'Office Mac',
      }),
    })
    assert.equal(act2.status, 200)
    const body2 = await act2.json()
    assert.equal(body2.activeSeats, 2)

    // Seat 3 is rejected with 409 seat limit
    const act3 = await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey,
        machineFingerprintHash: fpHash('win:PC-3'),
        machineCode: 'GGGG-HHHH-JJJJ',
      }),
    })
    assert.equal(act3.status, 409)
    const body3 = await act3.json()
    assert.equal(body3.active_seats, 2)
    assert.equal(body3.max_seats, 2)

    // Refresh lease for seat 1 succeeds and rejects wrong machine
    const refOk = await fetch(`${ctx.base}/api/license/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${body1.seatToken}` },
      body: JSON.stringify({ machineFingerprintHash: fpHash('win:PC-1') }),
    })
    assert.equal(refOk.status, 200)
    const refData = await refOk.json()
    assert.equal(verifyLease(refData.lease, publicPem, { expectedFingerprintHash: fpHash('win:PC-1') }).valid, true)

    const refWrongMachine = await fetch(`${ctx.base}/api/license/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${body1.seatToken}` },
      body: JSON.stringify({ machineFingerprintHash: fpHash('mac:PC-2') }),
    })
    assert.equal(refWrongMachine.status, 403)

    // Deactivate seat 1 frees the slot so PC-3 can activate
    const deact1 = await fetch(`${ctx.base}/api/license/deactivate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${body1.seatToken}` },
      body: JSON.stringify({ machineFingerprintHash: fpHash('win:PC-1') }),
    })
    assert.equal(deact1.status, 200)

    // Refreshing revoked seat 1 returns 403 with revoked: true
    const refRevoked = await fetch(`${ctx.base}/api/license/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${body1.seatToken}` },
      body: JSON.stringify({ machineFingerprintHash: fpHash('win:PC-1') }),
    })
    assert.equal(refRevoked.status, 403)
    assert.equal((await refRevoked.json()).revoked, true)

    // Now PC-3 activates into the freed slot
    const act3Now = await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey,
        machineFingerprintHash: fpHash('win:PC-3'),
        machineCode: 'GGGG-HHHH-JJJJ',
      }),
    })
    assert.equal(act3Now.status, 200)

    // Owner reset rejects missing/wrong owner credential with 401
    const badOwner = await fetch(`${ctx.base}/api/license/owner-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sho_wrong_token_0000000000000000' },
      body: JSON.stringify({ machineCode: 'DDDD-EEEE-FFFF' }),
    })
    assert.equal(badOwner.status, 401)

    // Owner reset with valid owner credential revokes dead PC-2 so PC-4 can activate
    const ownerReset = await fetch(`${ctx.base}/api/license/owner-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ machineCode: 'DDDD-EEEE-FFFF' }),
    })
    assert.equal(ownerReset.status, 200)
    const resetData = await ownerReset.json()
    assert.equal(resetData.ok, true)
    assert.equal(resetData.revokedSeat.machineCode, 'DDDD-EEEE-FFFF')
    assert.equal(resetData.activeSeats, 1)

    // Owner reset enforces rate limit (ownerResetMax: 2; 3rd request hits 429)
    const thirdReset = await fetch(`${ctx.base}/api/license/owner-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ machineCode: 'GGGG-HHHH-JJJJ' }),
    })
    assert.equal(thirdReset.status, 429)
    assert.ok(Number(thirdReset.headers.get('retry-after')) > 0)

    // Replacement PC-4 activates into the owner-revoked slot
    const act4 = await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey,
        machineFingerprintHash: fpHash('win:PC-4'),
        machineCode: 'KKKK-MMMM-NNNN',
      }),
    })
    assert.equal(act4.status, 200)
    assert.equal((await act4.json()).activeSeats, 2)
  } finally {
    await stop(ctx)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Stripe extra-station add-on creates a separate annual subscription with Idempotency-Key and webhooks sync seat counts', async () => {
  const webhookSecret = 'whsec_test_extra_station_0123456789'
  const stripeCalls = []
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-stripe-seats-'))
  const dataPath = path.join(dir, 'submissions.json')
  const store = openStore({ storage: 'file', dataPath })

  const ctx = await start({
    dataPath,
    store,
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripeWebhookSecret: () => webhookSecret,
    stripePriceMonthly: () => 'price_monthly_500',
    stripePriceRenewal: () => 'price_renewal_1000',
    stripePriceExtraStation: () => TEST_EXTRA_STATION_PRICE,
    fetch: async (url, init) => {
      stripeCalls.push({ url, init })
      if (url === 'https://api.stripe.com/v1/checkout/sessions') {
        return new Response(JSON.stringify({
          id: 'cs_test_multi_1',
          url: 'https://checkout.stripe.com/c/pay/cs_test_multi_1',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === 'https://api.stripe.com/v1/subscription_schedules') {
        return new Response(JSON.stringify({
          id: 'sub_sched_1',
          phases: [{ start_date: 1700000000, trial_end: 1702592000 }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.startsWith('https://api.stripe.com/v1/subscription_schedules/')) {
        return new Response(JSON.stringify({ id: 'sub_sched_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === 'https://api.stripe.com/v1/subscriptions') {
        return new Response(JSON.stringify({ id: 'sub_addon_annual_1', status: 'active' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      throw new Error(`unexpected Stripe call ${url}`)
    },
  })

  try {
    // Reject extraStations > 3
    const badExtra = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, plan: 'monthly', extraStations: 4 }),
    })
    assert.equal(badExtra.status, 400)

    // Start monthly checkout with 2 extra stations (3 total seats)
    const checkout = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, plan: 'monthly', extraStations: 2 }),
    })
    assert.equal(checkout.status, 200)
    const { trial_id: trialId } = await checkout.json()
    assert.equal(stripeCalls[0].init.headers['Idempotency-Key'], `trial-checkout-${trialId}`)
    const checkoutParams = new URLSearchParams(stripeCalls[0].init.body)
    assert.equal(checkoutParams.get('metadata[extra_stations]'), '2')

    // Complete checkout via webhook -> creates base monthly schedule AND separate annual add-on subscription
    const completeBody = JSON.stringify({
      id: 'evt_checkout_done',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_multi_1',
          status: 'complete',
          payment_status: 'no_payment_required',
          customer: 'cus_multi_1',
          subscription: 'sub_base_monthly_1',
          metadata: { trial_id: trialId, plan: 'monthly', platform: 'mac', extra_stations: '2' },
        },
      },
    })
    const wh1 = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(completeBody, webhookSecret) },
      body: completeBody,
    })
    assert.equal(wh1.status, 200)

    const addonCall = stripeCalls.find((c) => c.url === 'https://api.stripe.com/v1/subscriptions')
    assert.ok(addonCall, 'separate annual add-on subscription was created')
    assert.ok(addonCall.init.headers['Idempotency-Key'], 'Idempotency-Key header was sent')
    const addonParams = new URLSearchParams(addonCall.init.body)
    assert.equal(addonParams.get('customer'), 'cus_multi_1')
    assert.equal(addonParams.get('items[0][price]'), TEST_EXTRA_STATION_PRICE)
    assert.equal(addonParams.get('items[0][quantity]'), '2')
    assert.equal(addonParams.get('trial_period_days'), null, 'extra-station add-on never includes a 30-day trial')
    assert.equal(addonParams.get('trial_end'), null, 'extra-station add-on charges immediately')

    let company = await store.getCompanyByStripeCustomerId('cus_multi_1')
    assert.ok(company)
    assert.equal(company.max_seats, 3)
    assert.equal(company.addon_subscription_id, 'sub_addon_annual_1')
    assert.equal(company.base_subscription_id, 'sub_base_monthly_1')

    // Webhook customer.subscription.updated expands extra stations to 3 (max 4 seats)
    const subUpdBody = JSON.stringify({
      id: 'evt_sub_upd',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_addon_annual_1',
          customer: 'cus_multi_1',
          status: 'active',
          items: { data: [{ price: { id: TEST_EXTRA_STATION_PRICE }, quantity: 3 }] },
        },
      },
    })
    const wh2 = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(subUpdBody, webhookSecret) },
      body: subUpdBody,
    })
    assert.equal(wh2.status, 200)
    company = await store.getCompanyByStripeCustomerId('cus_multi_1')
    assert.equal(company.max_seats, 4)

    // Webhook invoice.paid updates billing_status to active for base and syncs add-on seats
    const invBaseBody = JSON.stringify({
      id: 'evt_inv_base',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_base_1',
          customer: 'cus_multi_1',
          subscription: 'sub_base_monthly_1',
          amount_paid: 50000,
          billing_reason: 'subscription_cycle',
          lines: { data: [{ price: { id: 'price_monthly_500' }, quantity: 1, period: { end: 1790000000 } }] },
        },
      },
    })
    const wh3 = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(invBaseBody, webhookSecret) },
      body: invBaseBody,
    })
    assert.equal(wh3.status, 200)
    company = await store.getCompanyByStripeCustomerId('cus_multi_1')
    assert.equal(company.billing_status, 'active')
    assert.ok(company.current_period_end)

    const invAddonBody = JSON.stringify({
      id: 'evt_inv_addon',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_addon_1',
          customer: 'cus_multi_1',
          subscription: 'sub_addon_annual_1',
          amount_paid: 100000,
          billing_reason: 'subscription_cycle',
          lines: { data: [{ price: { id: TEST_EXTRA_STATION_PRICE }, quantity: 1, period: { end: 1800000000 } }] },
        },
      },
    })
    const wh4 = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(invAddonBody, webhookSecret) },
      body: invAddonBody,
    })
    assert.equal(wh4.status, 200)
    company = await store.getCompanyByStripeCustomerId('cus_multi_1')
    assert.equal(company.max_seats, 2)

    // Webhook customer.subscription.deleted on add-on drops max_seats back to 1
    const subDelBody = JSON.stringify({
      id: 'evt_sub_del',
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_addon_annual_1',
          customer: 'cus_multi_1',
          status: 'canceled',
          items: { data: [{ price: { id: TEST_EXTRA_STATION_PRICE }, quantity: 1 }] },
        },
      },
    })
    const wh5 = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(subDelBody, webhookSecret) },
      body: subDelBody,
    })
    assert.equal(wh5.status, 200)
    company = await store.getCompanyByStripeCustomerId('cus_multi_1')
    assert.equal(company.max_seats, 1)
    assert.equal(company.addon_subscription_id, null)
  } finally {
    await stop(ctx)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('license API routes stay off the public static path', () => {
  const pubDir = path.join(ROOT, 'public')
  assert.equal(fs.existsSync(path.join(pubDir, 'api')), false)
  assert.equal(fs.existsSync(path.join(pubDir, 'license.mjs')), false)
})

test('verified signup emails buyer licenseKey and ownerToken once (idempotent) while keeping owner alert intact', async () => {
  const { privatePem } = makeEd25519Pair()
  const webhookSecret = 'whsec_test_buyer_creds_0123456789'
  const buyerEmails = []
  const ownerEmails = []
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-buyer-mail-'))
  const dataPath = path.join(dir, 'submissions.json')
  const store = openStore({ storage: 'file', dataPath })

  const ctx = await start({
    dataPath,
    store,
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripeWebhookSecret: () => webhookSecret,
    stripePriceOnetime: () => 'price_onetime_4000',
    stripePriceRenewal: () => 'price_renewal_1000',
    stripePriceExtraStation: () => TEST_EXTRA_STATION_PRICE,
    licenseSigningPrivateKey: () => privatePem,
    reportAddress: () => FAKE_ALERT_ADDRESS,
    sendTrialMail: async (signup, to, stage) => {
      ownerEmails.push({ signup, to, stage })
      return { sent: true }
    },
    sendLicenseCredentials: async (details, to) => {
      buyerEmails.push({ details, to })
      return { sent: true }
    },
    fetch: async (url) => {
      if (url === 'https://api.stripe.com/v1/checkout/sessions') {
        return new Response(JSON.stringify({ id: 'cs_creds_1', url: 'https://checkout.stripe.com/c/pay/cs_creds_1' }), { status: 200 })
      }
      if (url === 'https://api.stripe.com/v1/subscription_schedules') {
        return new Response(JSON.stringify({ id: 'sched_creds_1', phases: [{ start_date: 1700000000, trial_end: 1702592000 }] }), { status: 200 })
      }
      if (url.startsWith('https://api.stripe.com/v1/subscription_schedules/')) {
        return new Response(JSON.stringify({ id: 'sched_creds_1' }), { status: 200 })
      }
      if (url === 'https://api.stripe.com/v1/subscriptions') {
        return new Response(JSON.stringify({ id: 'sub_addon_creds_1', status: 'active' }), { status: 200 })
      }
      throw new Error(`unexpected fetch ${url}`)
    },
  })

  try {
    const checkout = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, extraStations: 1 }),
    })
    assert.equal(checkout.status, 200)
    const { trial_id: trialId } = await checkout.json()

    const payload = JSON.stringify({
      id: 'evt_creds_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_creds_1',
          status: 'complete',
          payment_status: 'no_payment_required',
          customer: 'cus_creds_1',
          subscription: 'sub_creds_1',
          metadata: { trial_id: trialId, plan: 'onetime', platform: 'mac', extra_stations: '1' },
        },
      },
    })
    const first = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(payload, webhookSecret) },
      body: payload,
    })
    assert.equal(first.status, 200)

    // Duplicate webhook must NOT re-send buyer credentials or owner completed alert
    const duplicate = await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(payload, webhookSecret) },
      body: payload,
    })
    assert.equal(duplicate.status, 200)

    assert.equal(buyerEmails.length, 1)
    assert.equal(buyerEmails[0].to, VALID_TRIAL_PAYLOAD.email)
    assert.equal(buyerEmails[0].details.maxSeats, 2)
    assert.ok(buyerEmails[0].details.licenseKey.startsWith('SH-'))
    assert.ok(buyerEmails[0].details.ownerToken.startsWith('sho_'))

    // Owner alert emails remain intact (1 lead + 1 completed)
    assert.equal(ownerEmails.filter((e) => e.stage === 'lead').length, 1)
    assert.equal(ownerEmails.filter((e) => e.stage === 'completed').length, 1)

    // The emailed licenseKey activates a computer, and the emailed ownerToken revokes it
    const act = await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey: buyerEmails[0].details.licenseKey,
        machineFingerprintHash: fpHash('mac:BUYER-PC'),
        machineCode: 'AAAA-BBBB-CCCC',
      }),
    })
    assert.equal(act.status, 200)

    const reset = await fetch(`${ctx.base}/api/license/owner-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerEmails[0].details.ownerToken}` },
      body: JSON.stringify({ machineCode: 'AAAA-BBBB-CCCC' }),
    })
    assert.equal(reset.status, 200)
  } finally {
    await stop(ctx)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('skipping the 30-day trial omits trial_period_days and configures immediate schedules for both onetime and monthly plans', async () => {
  const webhookSecret = 'whsec_test_skip_trial_0123456789'
  const stripeCalls = []
  const buyerEmails = []
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-skip-trial-'))
  const dataPath = path.join(dir, 'submissions.json')
  const store = openStore({ storage: 'file', dataPath })

  let sessionSeq = 0
  let schedSeq = 0
  const ctx = await start({
    dataPath,
    store,
    stripeSecretKey: () => 'sk_test_secret_abc',
    stripeWebhookSecret: () => webhookSecret,
    stripePriceOnetime: () => 'price_onetime_4000',
    stripePriceMonthly: () => 'price_monthly_500',
    stripePriceRenewal: () => 'price_renewal_1000',
    sendLicenseCredentials: async (details, to) => {
      buyerEmails.push({ details, to })
      return { sent: true }
    },
    fetch: async (url, init) => {
      stripeCalls.push({ url, init })
      if (url === 'https://api.stripe.com/v1/checkout/sessions') {
        sessionSeq += 1
        return new Response(JSON.stringify({
          id: `cs_skip_${sessionSeq}`,
          url: `https://checkout.stripe.com/c/pay/cs_skip_${sessionSeq}`,
        }), { status: 200 })
      }
      if (url === 'https://api.stripe.com/v1/subscription_schedules') {
        schedSeq += 1
        return new Response(JSON.stringify({
          id: `sub_sched_skip_${schedSeq}`,
          phases: [{ start_date: 1700000000, trial_end: null }],
        }), { status: 200 })
      }
      if (url.startsWith('https://api.stripe.com/v1/subscription_schedules/')) {
        return new Response(JSON.stringify({ id: `sub_sched_skip_${schedSeq}` }), { status: 200 })
      }
      throw new Error(`unexpected fetch ${url}`)
    },
  })

  try {
    // 1. One-time plan with skipTrial: true
    const co1 = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, plan: 'onetime', skipTrial: true }),
    })
    assert.equal(co1.status, 200)
    const { trial_id: trialOneId } = await co1.json()
    const params1 = new URLSearchParams(stripeCalls[0].init.body)
    assert.equal(params1.get('subscription_data[trial_period_days]'), null)
    assert.equal(params1.get('metadata[skip_trial]'), '1')

    const whOneBody = JSON.stringify({
      id: 'evt_skip_one',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_skip_1',
          status: 'complete',
          payment_status: 'paid',
          customer: 'cus_skip_one',
          subscription: 'sub_skip_one',
          metadata: { trial_id: trialOneId, plan: 'onetime', platform: 'mac', skip_trial: '1' },
        },
      },
    })
    assert.equal((await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(whOneBody, webhookSecret) },
      body: whOneBody,
    })).status, 200)

    const schedUpdate1 = stripeCalls.find((c) => c.url.endsWith('/subscription_schedules/sub_sched_skip_1'))
    assert.ok(schedUpdate1)
    const up1 = new URLSearchParams(schedUpdate1.init.body)
    assert.equal(up1.get('end_behavior'), 'release')
    assert.equal(up1.get('phases[0][trial_end]'), null)
    assert.equal(up1.get('phases[0][items][0][price]'), 'price_onetime_4000')
    assert.equal(up1.get('phases[0][iterations]'), '1')
    assert.equal(up1.get('phases[1][items][0][price]'), 'price_renewal_1000')
    assert.equal(up1.get('phases[1][iterations]'), '1')

    const company1 = await store.getCompanyByStripeCustomerId('cus_skip_one')
    assert.equal(company1.billing_status, 'active')

    const status1 = await (await fetch(`${ctx.base}/api/trial/status?session_id=cs_skip_1`)).json()
    assert.equal(status1.verified, true)
    assert.equal(status1.skip_trial, true)

    // 2. Monthly plan with skipTrial: true
    const co2 = await fetch(`${ctx.base}/api/trial/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...VALID_TRIAL_PAYLOAD, email: 'bob@example.com', plan: 'monthly', skipTrial: true }),
    })
    assert.equal(co2.status, 200)
    const { trial_id: trialMonthId } = await co2.json()
    const monthlyCheckout = stripeCalls.filter((c) => c.url === 'https://api.stripe.com/v1/checkout/sessions')[1]
    const params2 = new URLSearchParams(monthlyCheckout.init.body)
    assert.equal(params2.get('subscription_data[trial_period_days]'), null)
    assert.equal(params2.get('line_items[0][price]'), 'price_monthly_500')

    const whMonthBody = JSON.stringify({
      id: 'evt_skip_month',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_skip_2',
          status: 'complete',
          payment_status: 'paid',
          customer: 'cus_skip_month',
          subscription: 'sub_skip_month',
          metadata: { trial_id: trialMonthId, plan: 'monthly', platform: 'windows', skip_trial: '1' },
        },
      },
    })
    assert.equal((await fetch(`${ctx.base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signWebhookBody(whMonthBody, webhookSecret) },
      body: whMonthBody,
    })).status, 200)

    const schedUpdate2 = stripeCalls.find((c) => c.url.endsWith('/subscription_schedules/sub_sched_skip_2'))
    assert.ok(schedUpdate2)
    const up2 = new URLSearchParams(schedUpdate2.init.body)
    assert.equal(up2.get('end_behavior'), 'release')
    assert.equal(up2.get('phases[0][trial_end]'), null)
    assert.equal(up2.get('phases[0][items][0][price]'), 'price_monthly_500')
    assert.equal(up2.get('phases[0][iterations]'), '12')
    assert.equal(up2.get('phases[1][items][0][price]'), 'price_renewal_1000')
    assert.equal(up2.get('phases[1][iterations]'), '1')

    assert.equal(buyerEmails.length, 2)
    assert.equal(buyerEmails[0].details.skipTrial, true)
    assert.equal(buyerEmails[1].details.skipTrial, true)

    // Verify trial.html exposes the skip-trial option
    const trialHtml = fs.readFileSync(path.join(ROOT, 'trial.html'), 'utf8')
    assert.match(trialHtml, /name="skipTrial"/)
    assert.match(trialHtml, /Skip trial and start paid subscription today/)
  } finally {
    await stop(ctx)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sendLicenseCredentialsMail explains licenseKey and ownerToken clearly over SMTP', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-cred-mail-'))
  const keyPath = path.join(dir, 'key.pem')
  const certPath = path.join(dir, 'cert.pem')
  const made = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-nodes', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const cert = fs.readFileSync(certPath)
  const key = fs.readFileSync(keyPath)
  const smtp = await startSmtp({ cert, key })
  try {
    const result = await sendLicenseCredentialsMail({
      fullName: 'Jane Doe',
      companyName: 'Kraft Farms',
      licenseKey: 'SH-AAAA-BBBB-CCCC-DDDD',
      ownerToken: 'sho_0123456789abcdef',
      maxSeats: 3,
      skipTrial: false,
    }, {
      to: 'jane@example.com',
      env: {
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(smtp.port),
        SMTP_USER: 'site@example.com',
        SMTP_PASS: 'pass-value-1234',
        MAIL_FROM: 'site@example.com',
      },
      tls: { ca: cert, servername: 'localhost' },
      timeoutMs: 3000,
    })
    assert.equal(result.sent, true)
    const startIdx = smtp.lines.indexOf('') + 1
    const encoded = smtp.lines.slice(startIdx, smtp.lines.lastIndexOf('.')).join('')
    const decoded = Buffer.from(encoded, 'base64').toString('utf8')
    assert.match(decoded, /Company License Key: SH-AAAA-BBBB-CCCC-DDDD/)
    assert.match(decoded, /activate up to 3 computers/i)
    assert.match(decoded, /Company Owner Reset Token: sho_0123456789abcdef/)
    assert.match(decoded, /reset\/revoke a computer seat/i)
  } finally {
    await new Promise((resolve) => smtp.server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /api/version returns latest release metadata, gated download URLs, security headers, and enforces rate limits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-version-'))
  const fakeFetch = async (url) => {
    if (String(url).includes('/releases/latest')) {
      return new Response(JSON.stringify({
        tag_name: 'v1.20.85',
        body: 'In-app update banner and gated updates.',
        published_at: '2026-12-16T12:00:00Z',
        html_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/tag/v1.20.85',
        assets: [
          { name: 'HMC-Harvest-Manager-1.20.85-mac.zip', browser_download_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.85/HMC-Harvest-Manager-1.20.85-mac.zip' },
          { name: 'HMC-Harvest-Manager-1.20.85-windows.zip', browser_download_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.85/HMC-Harvest-Manager-1.20.85-windows.zip' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  }
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    fetch: fakeFetch,
    versionMax: 2,
    versionHintedMax: 3,
    versionCeiling: 4,
  })
  const getVer = (ip, method = 'GET') => acceptWeb(new Request('https://simpleharvestmanager.com/api/version', {
    method,
    headers: ip ? { 'x-vercel-forwarded-for': ip } : {},
  }), '/api/version', handler)
  try {
    const res = await getVer('203.0.113.50')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const data = await res.json()
    assert.equal(data.version, '1.20.85')
    assert.equal(data.notes, 'In-app update banner and gated updates.')
    assert.equal(data.publishedAt, '2026-12-16T12:00:00Z')
    assert.equal(data.urls.darwin, 'https://simpleharvestmanager.com/api/download?platform=mac')
    assert.equal(data.urls.win32, 'https://simpleharvestmanager.com/api/download?platform=windows')
    assert.equal(data.trialUrl, 'https://simpleharvestmanager.com/trial.html')
    assert.equal(data.feed, 'simple-harvest-site')
    assert.doesNotMatch(JSON.stringify(data), /releases\/download/)

    const wrongMethod = await getVer('203.0.113.50', 'POST')
    assert.equal(wrongMethod.status, 405)

    assert.equal((await getVer('203.0.113.50')).status, 200)
    const limited = await getVer('203.0.113.50')
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get('retry-after')) > 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /api/version returns 503 when GitHub release metadata is unavailable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-version-503-'))
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    fetch: async () => new Response('upstream error', { status: 502 }),
  })
  try {
    const res = await acceptWeb(new Request('https://simpleharvestmanager.com/api/version', { method: 'GET' }), '/api/version', handler)
    assert.equal(res.status, 503)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /api/download accepts valid Ed25519 signed leases and legacy unlock codes while blocking unauthenticated/invalid requests', async () => {
  const { createRequire } = await import('node:module')
  const { buildLeasePayload, signLease, hashSecret } = await import('./license.mjs')
  const require = createRequire(import.meta.url)
  const demoLicense = require('../app-work/electron/demoLicense.cjs')
  const { privateKey } = crypto.generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

  const machineCode = demoLicense.machineCodeFromId('test-machine-id-paid-update')
  const legacyDigest = (text) => {
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    const hash = crypto.createHash('sha256').update(text).digest()
    let acc = 0n
    let bits = 0n
    let out = ''
    for (const byte of hash) {
      acc = (acc << 8n) | BigInt(byte)
      bits += 8n
      while (bits >= 5n && out.length < 16) {
        bits -= 5n
        out += alphabet[Number((acc >> bits) & 31n)]
      }
      if (out.length >= 16) break
    }
    return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}`
  }
  const normMachine = machineCode.replace(/-/g, '')
  const secret = 'test-only-license-code-secret'
  const onceCode = legacyDigest(`${secret}:${normMachine}`)
  const ownerCode = legacyDigest(`${secret}:owner:${normMachine}`)
  const monthlyCode = `M3-${legacyDigest(`${secret}:monthly:3:${normMachine}`)}`
  const renewalCode = `Y1-${legacyDigest(`${secret}:renewal:1:${normMachine}`)}`

  const now = Date.now()
  const activeLease = signLease(buildLeasePayload({
    company: { id: 'co_1', name: 'Acme Grain', billing_status: 'active', max_seats: 2 },
    seat: { id: 'seat_1', machine_fingerprint_hash: hashSecret('fp-1'), machine_code: machineCode },
    issuedAt: new Date(now - 60_000),
    leaseExpiresAt: new Date(now + 14 * 24 * 60 * 60 * 1000),
  }), privatePem)
  const expiredLease = signLease(buildLeasePayload({
    company: { id: 'co_1', name: 'Acme Grain', billing_status: 'active', max_seats: 2 },
    seat: { id: 'seat_1', machine_fingerprint_hash: hashSecret('fp-1'), machine_code: machineCode },
    issuedAt: new Date(now - 20 * 24 * 60 * 60 * 1000),
    leaseExpiresAt: new Date(now - 60_000),
  }), privatePem)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-license-dl-'))
  const fakeFetch = async () => new Response(JSON.stringify({
    tag_name: 'v1.20.85',
    body: 'Release notes',
    assets: [
      { name: 'HMC-Harvest-Manager-1.20.85-mac.zip', browser_download_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.85/HMC-Harvest-Manager-1.20.85-mac.zip' },
      { name: 'HMC-Harvest-Manager-1.20.85-windows.zip', browser_download_url: 'https://github.com/skraft05/hmc-harvest-manager/releases/download/v1.20.85/HMC-Harvest-Manager-1.20.85-windows.zip' },
    ],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })

  let codeSecret = secret
  const handler = createRealHandler({
    dataPath: path.join(dir, 'submissions.json'),
    root: ROOT,
    storage: 'file',
    fetch: fakeFetch,
    licenseSigningPrivateKey: () => privatePem,
    licenseCodeSecret: () => codeSecret,
    downloadMax: 50,
    downloadHintedMax: 50,
    downloadCeiling: 100,
  })
  const download = (platform, headers = {}) => acceptWeb(new Request(`https://simpleharvestmanager.com/api/download?platform=${platform}`, {
    method: 'GET',
    headers,
  }), '/api/download', handler)

  try {
    // Unauthenticated still blocked
    assert.equal((await download('mac')).status, 403)
    // Wrong client header blocked
    assert.equal((await download('mac', {
      'x-simple-harvest-client': 'browser',
      'x-simple-harvest-machine': machineCode,
      'x-simple-harvest-lease': activeLease,
    })).status, 403)
    // Expired Ed25519 lease blocked
    assert.equal((await download('mac', {
      'x-simple-harvest-client': 'hmc-desktop',
      'x-simple-harvest-machine': machineCode,
      'x-simple-harvest-lease': expiredLease,
    })).status, 403)
    // Forged Ed25519 lease blocked
    assert.equal((await download('mac', {
      'x-simple-harvest-client': 'hmc-desktop',
      'x-simple-harvest-machine': machineCode,
      'x-simple-harvest-lease': `${activeLease.slice(0, -4)}AAAA`,
    })).status, 403)
    // Mismatched machine code for lease blocked
    assert.equal((await download('mac', {
      'x-simple-harvest-client': 'hmc-desktop',
      'x-simple-harvest-machine': 'ZZZZ-ZZZZ-ZZZZ',
      'x-simple-harvest-lease': activeLease,
    })).status, 403)

    // Valid Ed25519 signed lease succeeds for mac and windows
    const leaseMac = await download('mac', {
      'x-simple-harvest-client': 'hmc-desktop',
      'x-simple-harvest-machine': machineCode,
      'x-simple-harvest-lease': activeLease,
    })
    assert.equal(leaseMac.status, 302)
    assert.match(leaseMac.headers.get('location') || '', /1\.20\.85-mac\.zip$/)

    const leaseWin = await download('windows', {
      'x-simple-harvest-client': 'hmc-desktop',
      'x-simple-harvest-machine': machineCode,
      'x-simple-harvest-lease': activeLease,
    })
    assert.equal(leaseWin.status, 302)
    assert.match(leaseWin.headers.get('location') || '', /1\.20\.85-windows\.zip$/)

    // Legacy offline unlock codes still succeed for mac and windows
    for (const code of [onceCode, ownerCode, monthlyCode, renewalCode]) {
      const macRes = await download('mac', {
        'x-simple-harvest-client': 'hmc-desktop',
        'x-simple-harvest-machine': machineCode,
        'x-simple-harvest-license': code,
      })
      assert.equal(macRes.status, 302)
      assert.match(macRes.headers.get('location') || '', /1\.20\.85-mac\.zip$/)

      const winRes = await download('windows', {
        'x-simple-harvest-client': 'hmc-desktop',
        'x-simple-harvest-machine': machineCode,
        'x-simple-harvest-license': code,
      })
      assert.equal(winRes.status, 302)
      assert.match(winRes.headers.get('location') || '', /1\.20\.85-windows\.zip$/)
    }

    // With no secret, or a different one, every legacy code is refused and leases still work
    for (const unset of [undefined, '', '   ', 'another-secret']) {
      codeSecret = unset
      for (const code of [onceCode, ownerCode, monthlyCode, renewalCode]) {
        assert.equal((await download('mac', {
          'x-simple-harvest-client': 'hmc-desktop',
          'x-simple-harvest-machine': machineCode,
          'x-simple-harvest-license': code,
        })).status, 403)
      }
      assert.equal((await download('mac', {
        'x-simple-harvest-client': 'hmc-desktop',
        'x-simple-harvest-machine': machineCode,
        'x-simple-harvest-lease': activeLease,
      })).status, 302)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('company sync API enforces multi-tenant isolation, idempotency, conflict detection, pagination, and seat revocation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-sync-'))
  const dataPath = path.join(dir, 'submissions.json')
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const store = openStore({ storage: 'file', dataPath })
  const licenseKeyA = 'SHM-SYNC-AAAA-1111'
  const licenseKeyB = 'SHM-SYNC-BBBB-2222'
  const ownerTokenA = 'owner-token-sync-company-a-000001'
  const fpA1 = crypto.createHash('sha256').update('mac:sync-a1').digest('hex')
  const fpA2 = crypto.createHash('sha256').update('win:sync-a2').digest('hex')
  const fpB1 = crypto.createHash('sha256').update('mac:sync-b1').digest('hex')

  await store.createCompany({
    id: 'co-sync-a',
    name: 'Alpha Dairy',
    ownerEmail: 'alpha@example.com',
    licenseKeyHash: hashSecret(licenseKeyA),
    ownerTokenHash: hashSecret(ownerTokenA),
    maxSeats: 3,
    billingStatus: 'active',
  })
  await store.createCompany({
    id: 'co-sync-b',
    name: 'Beta Farms',
    ownerEmail: 'beta@example.com',
    licenseKeyHash: hashSecret(licenseKeyB),
    maxSeats: 2,
    billingStatus: 'active',
  })

  const ctx = await start({
    store,
    licenseSigningPrivateKey: () => privateKey,
    licenseSigningPublicKey: () => publicKey,
  })

  try {
    const activate = async (licenseKey, fp, code, label) => {
      const res = await fetch(`${ctx.base}/api/license/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey,
          machineFingerprintHash: fp,
          machineCode: code,
          stationLabel: label,
        }),
      })
      assert.equal(res.status, 200)
      return res.json()
    }

    const seatA1 = await activate(licenseKeyA, fpA1, 'AAAA-1111-2222', 'Scale House')
    const seatA2 = await activate(licenseKeyA, fpA2, 'AAAA-3333-4444', 'Office PC')
    const seatB1 = await activate(licenseKeyB, fpB1, 'BBBB-1111-2222', 'Beta Scale')

    // Missing or invalid Bearer token is rejected
    assert.equal((await fetch(`${ctx.base}/api/sync/status`)).status, 401)
    assert.equal((await fetch(`${ctx.base}/api/sync/status`, {
      headers: { Authorization: 'Bearer not-a-real-seat-token-123456' },
    })).status, 403)

    // Initial workspace status is empty
    const status0 = await (await fetch(`${ctx.base}/api/sync/status`, {
      headers: { Authorization: `Bearer ${seatA1.seatToken}` },
    })).json()
    assert.equal(status0.ok, true)
    assert.equal(status0.companyId, 'co-sync-a')
    assert.equal(status0.lastSeq, 0)
    assert.equal(status0.workspaceVersion, 0)
    assert.equal(status0.entityCount, 0)
    assert.equal(status0.activeSeats, 2)

    // Station A1 pushes 3 entities (including a rogue companyId in body that must be ignored)
    const push1Res = await fetch(`${ctx.base}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${seatA1.seatToken}`,
      },
      body: JSON.stringify({
        companyId: 'co-sync-b',
        ops: [
          { opId: 'op-1', collection: 'growers', entityId: 'g-1', payload: { id: 'g-1', name: 'Smith Farms' } },
          { opId: 'op-2', collection: 'hmc_loads', entityId: 'load-1', payload: { id: 'load-1', ticket: '1042', netLbs: 52000 } },
          { opId: 'op-3', collection: 'cass_contracts', entityId: 'c-1', payload: { id: 'c-1', pricePerTon: 48 } },
        ],
      }),
    })
    assert.equal(push1Res.status, 200)
    assert.equal(push1Res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(push1Res.headers.get('cache-control'), 'no-store')
    const push1 = await push1Res.json()
    assert.equal(push1.companyId, 'co-sync-a')
    assert.equal(push1.appliedCount, 3)
    assert.equal(push1.duplicateCount, 0)
    assert.equal(push1.lastSeq, 3)
    assert.equal(push1.workspaceVersion, 1)

    // Replaying the same opId is idempotent and does not advance sync_seq
    const replay = await (await fetch(`${ctx.base}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${seatA1.seatToken}`,
      },
      body: JSON.stringify({
        ops: [
          { opId: 'op-1', collection: 'growers', entityId: 'g-1', payload: { id: 'g-1', name: 'Smith Farms' } },
        ],
      }),
    })).json()
    assert.equal(replay.appliedCount, 0)
    assert.equal(replay.duplicateCount, 1)
    assert.equal(replay.lastSeq, 3)
    assert.equal(replay.results[0].status, 'duplicate')
    assert.equal(replay.results[0].syncSeq, 1)

    // Multi-tenant isolation: Company B pulls 0 entities
    const pullB = await (await fetch(`${ctx.base}/api/sync/pull?since_seq=0`, {
      headers: { Authorization: `Bearer ${seatB1.seatToken}` },
    })).json()
    assert.equal(pullB.companyId, 'co-sync-b')
    assert.equal(pullB.entities.length, 0)
    assert.equal(pullB.lastSeq, 0)

    // Station A2 pulls with pagination (limit=2)
    const pullA2Page1 = await (await fetch(`${ctx.base}/api/sync/pull?since_seq=0&limit=2`, {
      headers: { Authorization: `Bearer ${seatA2.seatToken}` },
    })).json()
    assert.equal(pullA2Page1.entities.length, 2)
    assert.equal(pullA2Page1.hasMore, true)
    assert.equal(pullA2Page1.nextSeq, 2)

    const pullA2Page2 = await (await fetch(`${ctx.base}/api/sync/pull?since_seq=${pullA2Page1.nextSeq}&limit=2`, {
      headers: { Authorization: `Bearer ${seatA2.seatToken}` },
    })).json()
    assert.equal(pullA2Page2.entities.length, 1)
    assert.equal(pullA2Page2.hasMore, false)
    assert.equal(pullA2Page2.nextSeq, 3)
    assert.equal(pullA2Page2.entities[0].entityId, 'c-1')

    // Optimistic version conflict detection with conflictPolicy: 'reject'
    const updateC1 = await (await fetch(`${ctx.base}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${seatA1.seatToken}`,
      },
      body: JSON.stringify({
        ops: [
          {
            opId: 'op-4',
            collection: 'cass_contracts',
            entityId: 'c-1',
            baseVersion: 1,
            conflictPolicy: 'reject',
            payload: { id: 'c-1', pricePerTon: 50 },
          },
        ],
      }),
    })).json()
    assert.equal(updateC1.appliedCount, 1)
    assert.equal(updateC1.results[0].version, 2)

    const staleUpdateC1 = await (await fetch(`${ctx.base}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${seatA2.seatToken}`,
      },
      body: JSON.stringify({
        ops: [
          {
            opId: 'op-5',
            collection: 'cass_contracts',
            entityId: 'c-1',
            baseVersion: 1,
            conflictPolicy: 'reject',
            payload: { id: 'c-1', pricePerTon: 52 },
          },
        ],
      }),
    })).json()
    assert.equal(staleUpdateC1.appliedCount, 0)
    assert.equal(staleUpdateC1.conflictCount, 1)
    assert.equal(staleUpdateC1.results[0].status, 'conflict')
    assert.equal(staleUpdateC1.results[0].serverVersion, 2)
    assert.equal(staleUpdateC1.results[0].serverPayload.pricePerTon, 50)

    // Soft delete propagates deletedAt
    const deleteLoad = await (await fetch(`${ctx.base}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${seatA2.seatToken}`,
      },
      body: JSON.stringify({
        ops: [
          { opId: 'op-6', collection: 'hmc_loads', entityId: 'load-1', deleted: true, payload: {} },
        ],
      }),
    })).json()
    assert.equal(deleteLoad.appliedCount, 1)
    assert.ok(deleteLoad.results[0].deletedAt)

    // Invalid collection name is rejected with 400
    const badCol = await fetch(`${ctx.base}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${seatA1.seatToken}`,
      },
      body: JSON.stringify({
        ops: [
          { opId: 'op-bad', collection: 'not_a_collection', entityId: 'x-1', payload: {} },
        ],
      }),
    })
    assert.equal(badCol.status, 400)

    // Revoking seat A2 immediately revokes its sync access
    const revokeRes = await fetch(`${ctx.base}/api/license/owner-reset`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerTokenA}`,
      },
      body: JSON.stringify({ seatId: seatA2.seatId }),
    })
    assert.equal(revokeRes.status, 200)

    const revokedPull = await fetch(`${ctx.base}/api/sync/pull?since_seq=0`, {
      headers: { Authorization: `Bearer ${seatA2.seatToken}` },
    })
    assert.equal(revokedPull.status, 403)
    const revokedJson = await revokedPull.json()
    assert.equal(revokedJson.revoked, true)

    // Station A1 still works normally
    const a1Pull = await fetch(`${ctx.base}/api/sync/pull?since_seq=3`, {
      headers: { Authorization: `Bearer ${seatA1.seatToken}` },
    })
    assert.equal(a1Pull.status, 200)
    const a1Data = await a1Pull.json()
    assert.equal(a1Data.entities.length, 2)
  } finally {
    await stop(ctx)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('owner read-only overview enforces >=32-char secret, rejects all write routes, aggregates billing/charges/trends, and audit-logs reads without record contents', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-owner-overview-'))
  const dataPath = path.join(dir, 'submissions.json')
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const store = openStore({ storage: 'file', dataPath })

  // 1. Short (<32 char) OWNER_OVERVIEW_TOKEN returns 503
  const shortCtx = await start({
    store,
    ownerOverviewToken: () => 'too-short-owner-secret',
  })
  try {
    const res = await fetch(`${shortCtx.base}/api/owner/overview`, {
      headers: { Authorization: 'Bearer too-short-owner-secret' },
    })
    assert.equal(res.status, 503)
  } finally {
    await stop(shortCtx)
  }

  // 2. Full test with valid 32+ char owner token
  const ownerOverviewSecret = 'owner-overview-secret-token-0123456789abcdef'
  const licenseKeyA = 'SHM-OWNR-AAAA-1111'
  const licenseKeyB = 'SHM-OWNR-BBBB-2222'
  const fpA1 = crypto.createHash('sha256').update('mac:owner-a1').digest('hex')
  const fpB1 = crypto.createHash('sha256').update('win:owner-b1').digest('hex')

  await store.createCompany({
    id: 'co-owner-a',
    name: 'Prairie Gold Dairy',
    ownerEmail: 'billing@prairiegold.test',
    licenseKeyHash: hashSecret(licenseKeyA),
    ownerTokenHash: hashSecret('company-owner-token-a-0000000000001'),
    stripeCustomerId: 'cus_owner_a',
    maxSeats: 3,
    billingStatus: 'active',
  })
  await store.createCompany({
    id: 'co-owner-b',
    name: 'Ridgeway Feeders',
    ownerEmail: 'office@ridgeway.test',
    licenseKeyHash: hashSecret(licenseKeyB),
    ownerTokenHash: hashSecret('company-owner-token-b-0000000000002'),
    stripeCustomerId: 'cus_owner_b',
    maxSeats: 1,
    billingStatus: 'trialing',
  })

  const ctx = await start({
    store,
    ownerOverviewToken: () => ownerOverviewSecret,
    licenseSigningPrivateKey: () => privateKey,
    licenseSigningPublicKey: () => publicKey,
  })

  try {
    // Activate 1 seat per company and push real commodity/service records
    const actA = await (await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey: licenseKeyA,
        machineFingerprintHash: fpA1,
        machineCode: 'AAAA-1111-2222',
        stationLabel: 'Scale House A',
      }),
    })).json()
    const actB = await (await fetch(`${ctx.base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey: licenseKeyB,
        machineFingerprintHash: fpB1,
        machineCode: 'BBBB-1111-2222',
        stationLabel: 'Office PC B',
      }),
    })).json()

    // Company A pushes sales (with invoice), resell delivery, and HMC load with PGCIL service fees
    const pushA = await fetch(`${ctx.base}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${actA.seatToken}` },
      body: JSON.stringify({
        ops: [
          {
            opId: 'own-op-1',
            collection: 'cass_sales',
            entityId: 'sale-1',
            payload: {
              id: 'sale-1',
              saleNumber: 'S-1001',
              buyerName: 'West Dairy Secret Buyer',
              commodity: 'corn_silage',
              status: 'confirmed',
              tons: 200,
              pricePerTon: 55,
              freightMode: 'per_ton',
              freightRate: 5,
              confirmedAt: '2026-10-05T12:00:00.000Z',
              invoices: [
                { id: 'inv-1', invoiceNumber: 'INV-9001', totalAmount: 12000, paidAmount: 8000, status: 'partial', date: '2026-10-06' },
              ],
            },
          },
          {
            opId: 'own-op-2',
            collection: 'resell_deliveries',
            entityId: 'del-1',
            payload: {
              id: 'del-1',
              bolNumber: 'BOL-501',
              invoiceNumber: 'INV-9002',
              customerName: 'East Feedlot',
              commodity: 'hmc',
              deliveredTons: 25,
              pricePerTon: 180,
              freightAmount: 300,
              paid: true,
              date: '2026-11-02',
            },
          },
          {
            opId: 'own-op-3',
            collection: 'hmc_loads',
            entityId: 'hl-1',
            payload: {
              id: 'hl-1',
              ticketNumber: 'T-777',
              growerName: 'Johnson Acres',
              deliveredTons: 30,
              netPayout: 4200,
              paid: true,
              pgcil: { chopping: 210, hauling: 190 },
              date: '2026-10-12',
            },
          },
        ],
      }),
    })
    assert.equal(pushA.status, 200)

    // Company seat token cannot access /api/owner/*
    assert.equal((await fetch(`${ctx.base}/api/owner/overview`, {
      headers: { Authorization: `Bearer ${actA.seatToken}` },
    })).status, 401)

    // Missing / wrong owner token returns 401
    assert.equal((await fetch(`${ctx.base}/api/owner/overview`)).status, 401)
    assert.equal((await fetch(`${ctx.base}/api/owner/overview`, {
      headers: { Authorization: 'Bearer wrong-token-012345678901234567890123456789' },
    })).status, 401)

    // Server-side read-only enforcement: EVERY write route rejects owner token with 403
    const writeRoutes = [
      ['/api/sync/push', 'POST', { ops: [] }],
      ['/api/license/activate', 'POST', { licenseKey: licenseKeyA }],
      ['/api/license/deactivate', 'POST', {}],
      ['/api/license/owner-reset', 'POST', { seatId: actA.seatId }],
      ['/api/owner/overview', 'POST', {}],
      ['/api/owner/company?id=co-owner-a', 'DELETE', null],
      ['/api/question', 'POST', { text: 'should not write' }],
      ['/api/feature', 'POST', { text: 'should not write' }],
      ['/api/review', 'POST', { text: 'should not write' }],
    ]
    for (const [pathname, method, body] of writeRoutes) {
      const res = await fetch(`${ctx.base}${pathname}`, {
        method,
        headers: {
          Authorization: `Bearer ${ownerOverviewSecret}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      assert.equal(res.status, 403, `${method} ${pathname} must reject owner token with 403`)
    }

    // GET /api/owner/overview returns billing, seats, charges/payments, and trends
    const overviewRes = await fetch(`${ctx.base}/api/owner/overview`, {
      headers: {
        Authorization: `Bearer ${ownerOverviewSecret}`,
        'X-Owner-Actor': 'stratton@simpleharvest',
      },
    })
    assert.equal(overviewRes.status, 200)
    assert.equal(overviewRes.headers.get('x-robots-tag'), 'noindex, nofollow')
    const overview = await overviewRes.json()
    assert.equal(overview.ok, true)
    assert.equal(overview.readOnly, true)
    assert.equal(overview.totals.companyCount, 2)
    assert.equal(overview.totals.seatsUsed, 2)
    assert.equal(overview.totals.seatsMax, 4)
    // Company A: 1 base ($4000 yr1 / $1000 renew) + 2 extra ($2000/yr) = $6000 yr1 / $3000 renew
    // Company B: 1 base ($4000 yr1 / $1000 renew) + 0 extra = $4000 yr1 / $1000 renew
    assert.equal(overview.totals.estimatedFirstYearUsd, 10000)
    assert.equal(overview.totals.estimatedAnnualRecurringUsd, 4000)
    // Sales charged: 12000 (invoice) + 4800 (25*180 + 300 delivery) = 16800; Paid: 8000 + 4800 = 12800
    assert.equal(overview.totals.salesChargedUsd, 16800)
    assert.equal(overview.totals.salesPaidUsd, 12800)
    // Purchases: 4200 charged & paid; Services: 1000 (sale freight) + 300 (delivery freight) + 400 (pgcil) = 1700
    assert.equal(overview.totals.purchasesChargedUsd, 4200)
    assert.equal(overview.totals.purchasesPaidUsd, 4200)
    assert.equal(overview.totals.servicesChargedUsd, 1700)
    assert.equal(overview.trends.length, 2)
    assert.equal(overview.trends[0].month, '2026-10')
    assert.equal(overview.trends[1].month, '2026-11')

    // GET /api/owner/company?id=co-owner-a returns detailed company breakdown without leaking seat secrets
    const detailRes = await fetch(`${ctx.base}/api/owner/company?id=co-owner-a`, {
      headers: {
        Authorization: `Bearer ${ownerOverviewSecret}`,
        'X-Owner-Actor': 'stratton@simpleharvest',
      },
    })
    assert.equal(detailRes.status, 200)
    const detail = await detailRes.json()
    assert.equal(detail.company.id, 'co-owner-a')
    assert.equal(detail.company.seats.active, 1)
    assert.equal(detail.company.seats.max, 3)
    assert.equal(detail.company.seats.list[0].seat_token_hash, undefined)
    assert.equal(detail.company.seats.list[0].machine_fingerprint_hash, undefined)
    assert.equal(detail.company.records.sales.length, 1)
    assert.equal(detail.company.records.invoices.length, 1)
    assert.equal(detail.company.records.deliveries.length, 1)
    assert.equal(detail.company.records.purchases.length, 1)

    // GET /api/owner/audit logs who, which company, and when — never record contents or raw secret
    const auditRes = await fetch(`${ctx.base}/api/owner/audit?limit=10`, {
      headers: {
        Authorization: `Bearer ${ownerOverviewSecret}`,
        'X-Owner-Actor': 'stratton@simpleharvest',
      },
    })
    assert.equal(auditRes.status, 200)
    const audit = await auditRes.json()
    assert.ok(audit.entries.length >= 3)
    assert.ok(audit.entries.some((e) => e.companyId === 'co-owner-a' && e.endpoint === '/api/owner/company'))
    assert.ok(audit.entries.some((e) => e.companyId === '*' && e.endpoint === '/api/owner/overview'))
    const serializedAudit = JSON.stringify(audit.entries)
    assert.doesNotMatch(serializedAudit, /West Dairy Secret Buyer|INV-9001|Johnson Acres/)
    assert.equal(serializedAudit.includes(ownerOverviewSecret), false)
  } finally {
    await stop(ctx)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('postgresClientConfig makes verify-full SSL explicit for pg v9 compatibility without deprecation warnings', () => {
  for (const mode of ['prefer', 'require', 'verify-ca']) {
    const cfg = postgresClientConfig(`postgresql://user:pass@db.example.com:5432/app?sslmode=${mode}`, { max: 5 })
    assert.equal(cfg.max, 5)
    assert.deepEqual(cfg.ssl, { rejectUnauthorized: true })
    assert.equal(new URL(cfg.connectionString).searchParams.get('sslmode'), 'verify-full')

    const warnings = []
    const onWarning = (w) => warnings.push(w)
    process.on('warning', onWarning)
    try {
      const client = new pg.Client(cfg)
      assert.equal(typeof client.ssl, 'object')
      assert.notEqual(client.ssl, null)
      assert.notEqual(client.ssl.rejectUnauthorized, false)
      assert.equal(client.ssl.checkServerIdentity, undefined)
    } finally {
      process.off('warning', onWarning)
    }
    assert.equal(warnings.length, 0, `unexpected warning for sslmode=${mode}`)
  }

  const explicitFull = postgresClientConfig('postgresql://user:pass@db.example.com/app?sslmode=verify-full')
  assert.deepEqual(explicitFull.ssl, { rejectUnauthorized: true })
  assert.equal(new URL(explicitFull.connectionString).searchParams.get('sslmode'), 'verify-full')

  const disabled = postgresClientConfig('postgresql://user:pass@localhost/app?sslmode=disable')
  assert.equal(disabled.ssl, false)

  const localPlain = postgresClientConfig('postgresql://user:pass@localhost/app')
  assert.equal('ssl' in localPlain, false)
})

test('make-comp-license parses and validates arguments', () => {
  assert.deepEqual(
    parseCompLicenseArgs(['--name', 'Stratton', '--email', 'Owner@Example.com']),
    { name: 'Stratton', email: 'owner@example.com', seats: 1 },
  )
  assert.deepEqual(
    parseCompLicenseArgs(['--name=Beta Co', '--email=beta@example.com', '--seats=3']),
    { name: 'Beta Co', email: 'beta@example.com', seats: 3 },
  )

  assert.throws(() => parseCompLicenseArgs(['--email', 'a@b.com']), /Company name is required/)
  assert.throws(() => parseCompLicenseArgs(['--name', '   ', '--email', 'a@b.com']), /Company name is required/)
  assert.throws(() => parseCompLicenseArgs(['--name', 'A'.repeat(121), '--email', 'a@b.com']), /at most 120/)
  assert.throws(() => parseCompLicenseArgs(['--name', 'Co']), /valid owner email/)
  assert.throws(() => parseCompLicenseArgs(['--name', 'Co', '--email', 'not-an-email']), /valid owner email/)
  assert.throws(() => parseCompLicenseArgs(['--name', 'Co', '--email', 'a@b.com', '--seats', '0']), /between 1 and 4/)
  assert.throws(() => parseCompLicenseArgs(['--name', 'Co', '--email', 'a@b.com', '--seats', '5']), /between 1 and 4/)
  assert.throws(() => parseCompLicenseArgs(['--name', 'Co', '--email', 'a@b.com', '--seats', '2.5']), /whole number/)
  assert.throws(() => parseCompLicenseArgs(['--name', 'Co', '--email', 'a@b.com', '--bogus', '1']), /Unknown option/)
  assert.throws(() => parseCompLicenseArgs(['positional']), /Unexpected argument/)
  assert.throws(() => parseCompLicenseArgs(['--name']), /Missing value/)
})

test('make-comp-license builds a valid key format and matching hash', () => {
  const { licenseKey, record } = buildCompCompanyRecord({
    name: 'Stratton',
    email: 'stratton@example.com',
    seats: 3,
    now: '2026-12-17T00:00:00.000Z',
  })

  assert.match(licenseKey, /^SH-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
  assert.match(record.id, /^co_[0-9a-f]{24}$/)
  assert.equal(record.name, 'Stratton')
  assert.equal(record.ownerEmail, 'stratton@example.com')
  assert.equal(record.maxSeats, 3)
  assert.equal(record.billingStatus, 'active')
  assert.equal(record.licenseKeyHash, hashSecret(normalizeLicenseKey(licenseKey)))
  assert.notEqual(record.licenseKeyHash, licenseKey)
})

test('make-comp-license refuses to run without DATABASE_URL and inserts active no-Stripe company', async () => {
  await assert.rejects(
    () => createCompLicense({ argv: ['--name', 'Stratton', '--email', 'a@b.com'], env: {} }),
    /DATABASE_URL is required/,
  )

  const queries = []
  let ended = false
  const fakeClient = {
    async connect() {},
    async query(sql, params) {
      queries.push({ sql, params })
      return {
        rows: [{
          id: params[0],
          name: params[1],
          owner_email: params[2],
          max_seats: params[4],
          billing_status: params[5],
          created_at: params[6],
        }],
      }
    },
    async end() {
      ended = true
    },
  }

  const res = await createCompLicense({
    argv: ['--name', 'Stratton', '--email', 'stratton@example.com', '--seats', '2'],
    env: { DATABASE_URL: 'postgresql://user:secret@localhost/db' },
    createClient: () => fakeClient,
  })

  assert.equal(ended, true)
  assert.equal(queries.length, 1)
  assert.match(queries[0].sql, /insert into companies/i)
  assert.equal(queries[0].params[1], 'Stratton')
  assert.equal(queries[0].params[2], 'stratton@example.com')
  assert.equal(queries[0].params[3], hashSecret(normalizeLicenseKey(res.licenseKey)))
  assert.equal(queries[0].params[4], 2)
  assert.equal(queries[0].params[5], 'active')
  assert.equal(res.company.billing_status, 'active')
  assert.equal(res.company.max_seats, 2)
})

test('the site has no built-in license code secret', () => {
  for (const name of ['license.mjs', 'server.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, name), 'utf8')
    assert.doesNotMatch(src, /DEFAULT_LICENSE_CODE_SECRET|offline-unlock-v1/)
  }
})

const QBO_STATE = 'ab'.repeat(32)

test('the QuickBooks callback hands a complete sign-in to the desktop app from both hosts', async () => {
  const ctx = await start()
  try {
    for (const host of ['simpleharvestmanager.com', 'www.simpleharvestmanager.com', 'simple-harvest.apps.grok.bot']) {
      const get = (query) => new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: ctx.port, path: `/api/qbo/callback?${query}`, headers: { Host: host } }, (res) => {
          let body = ''
          res.on('data', (chunk) => { body += chunk })
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
        }).on('error', reject)
      })
      const done = await get(`code=made-up%2Bcode&state=${QBO_STATE}&realmId=9130350000000001&next=https://example.com`)
      assert.equal(done.status, 303, host)
      assert.equal(done.headers.location, `http://localhost:43821/qbo/callback?state=${QBO_STATE}&code=made-up%2Bcode&realmId=9130350000000001`)
      assert.equal(done.headers['cache-control'], 'no-store')
      assert.equal(done.headers['referrer-policy'], 'no-referrer')
      assert.doesNotMatch(done.body, /made-up|abab|9130350000000001/)

      const cancelled = await get(`error=access_denied&state=${QBO_STATE}`)
      assert.equal(cancelled.headers.location, `http://localhost:43821/qbo/callback?state=${QBO_STATE}&error=access_denied`)
    }
  } finally {
    await stop(ctx)
  }
})

test('the QuickBooks callback refuses incomplete, repeated or malformed values and logs nothing', async (t) => {
  const logged = []
  for (const name of ['log', 'info', 'warn', 'error']) t.mock.method(console, name, (...args) => logged.push(args))
  const ctx = await start()
  try {
    for (const query of [
      '',
      'code=made-up-code&realmId=1',
      `state=${QBO_STATE}&realmId=1`,
      'code=made-up-code&state=short&realmId=1',
      `code=made-up-code&state=${QBO_STATE}&state=${QBO_STATE}&realmId=1`,
      `code=one&code=two&state=${QBO_STATE}&realmId=1`,
      `code=made-up-code&state=${QBO_STATE}&realmId=1/../2`,
      `code=made-up-code&error=access_denied&state=${QBO_STATE}`,
      `code=made%0d%0aup&state=${QBO_STATE}&realmId=1`,
      `error=%3Cb%3E&state=${QBO_STATE}`,
    ]) {
      const res = await fetch(`${ctx.base}/api/qbo/callback?${query}`, { redirect: 'manual' })
      assert.equal(res.status, 400, query)
      assert.equal(res.headers.get('location'), null, query)
      assert.doesNotMatch(await res.text(), /made-up|abab/)
    }
    const posted = await fetch(`${ctx.base}/api/qbo/callback?code=made-up-code&state=${QBO_STATE}`, { method: 'POST', redirect: 'manual' })
    assert.equal(posted.status, 405)
    assert.deepEqual(logged, [])
  } finally {
    await stop(ctx)
  }
})

test('the QuickBooks callback works as a Vercel web function', async () => {
  const { default: route } = await import('./api/qbo/callback.mjs')
  const res = await route(new Request(`https://simpleharvestmanager.com/api/qbo/callback?code=made-up-code&state=${QBO_STATE}&realmId=77`))
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), `http://localhost:43821/qbo/callback?state=${QBO_STATE}&code=made-up-code&realmId=77`)
})
