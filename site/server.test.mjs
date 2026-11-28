import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createServer } from './server.mjs'

const ROOT = path.dirname(new URL(import.meta.url).pathname)

function start(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-harvest-site-'))
  const dataPath = path.join(dir, 'submissions.json')
  const server = createServer({ dataPath, root: ROOT, ...options })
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
    assert.match(html, /A desktop app for a company that buys corn, sorghum, small grains, and alfalfa/)
    assert.match(html, /contracts, scale tickets, shrink and cost, RFV pricing, and CME quotes/)
    assert.match(html, /\$4,000 once, or \$500 a month for 12 months/)
    assert.match(html, /\$1,000 a year/)
    assert.match(html, /30-day demo/)
    assert.match(html, /Stratton Kraft, Fort Morgan, Colorado/)
    assert.match(html, /simple-harvest-icon\.jpg/)
    assert.match(html, /No reviews yet/)
  } finally {
    await stop(ctx)
  }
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

test('a review is saved and shown on the review page and the home page', async () => {
  const ctx = await start()
  try {
    const posted = await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ada', text: 'Works on harvest day.', website: '' }),
    })
    const html = await posted.text()
    assert.match(html, /Saved\. Your review is on this page\./)
    assert.match(html, /Works on harvest day\./)
    assert.match(html, /Ada/)
    const home = await (await fetch(`${ctx.base}/`)).text()
    assert.match(home, /Works on harvest day\./)
    const api = await (await fetch(`${ctx.base}/api/reviews`)).json()
    assert.equal(api.reviews.length, 1)
    assert.equal(api.reviews[0].text, 'Works on harvest day.')
    assert.equal(api.reviews[0].name, 'Ada')
    assert.deepEqual(Object.keys(api.reviews[0]).sort(), ['at', 'id', 'name', 'text'])
  } finally {
    await stop(ctx)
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

test('review text is shown as text, not markup', async () => {
  const ctx = await start()
  try {
    await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: '<b>Ann</b>', text: '<script>alert(1)</script>' }),
    })
    const html = await (await fetch(`${ctx.base}/review.html`)).text()
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.match(html, /&lt;b&gt;Ann&lt;\/b&gt;/)
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
    await fetch(`${ctx.base}/review.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: 'Cost was $& fair' }),
    })
    const again = await (await fetch(`${ctx.base}/review.html`)).text()
    assert.match(again, /Cost was \$&amp; fair/)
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
      '/facebook.txt',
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
    assert.equal(fs.existsSync(ctx.dataPath), false)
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
  const text = fs.readFileSync(path.join(ROOT, 'facebook.txt'), 'utf8')
  assert.match(text, /PAGE NAME\nSimple Harvest/)
  assert.match(text, /ABOUT\n/)
  assert.match(text, /FIRST POST\n/)
  assert.match(text, /Stratton Kraft/)
  assert.match(text, /Fort Morgan, Colorado/)
  assert.match(text, /\$4,000 once/)
  assert.match(text, /\$500 a month for 12 months/)
  assert.match(text, /\$1,000 a year/)
  assert.match(text, /30-day demo/)
  assert.doesNotMatch(text, /@/)
  assert.doesNotMatch(text, /\b\d{3}[-.)]\d{3}\b/)
})

test('pages do not invent an email address or phone number', () => {
  const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
  const phone = /\b\d{3}[-.)]\s*\d{3}[-.)]\s*\d{4}\b/
  for (const name of ['index.html', 'question.html', 'feature.html', 'review.html', 'facebook.txt']) {
    const text = fs.readFileSync(path.join(ROOT, name), 'utf8')
    assert.doesNotMatch(text, email, name)
    assert.doesNotMatch(text, phone, name)
    assert.doesNotMatch(text, /\b(?:e-?mail|phone)\b/i, name)
    assert.doesNotMatch(text, /mailto:/i, name)
    assert.doesNotMatch(text, /tel:/i, name)
  }
})
