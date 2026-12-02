const { test } = require('node:test')
const assert = require('node:assert/strict')

const releases = require('./githubReleases.cjs')

function release(tag, overrides = {}) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    body: `notes ${tag}`,
    html_url: `https://github.com/skraft05/hmc-harvest-manager/releases/tag/${tag}`,
    published_at: '2026-12-02T00:00:00Z',
    assets: [{ id: Number(tag.replace(/\D/g, '')), name: `HMC-Harvest-Manager-${tag.slice(1)}-mac.zip` }],
    ...overrides,
  }
}

function fakeFetch({ list, latest }) {
  const calls = []
  const respond = (spec) => {
    if (spec instanceof Error) return Promise.reject(spec)
    if (typeof spec === 'number') {
      return Promise.resolve({ ok: false, status: spec, json: async () => ({}) })
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => spec })
  }
  const fetchImpl = (url, options) => {
    calls.push({ url, options })
    if (url === releases.githubReleasesApiUrl()) return respond(list)
    if (url === releases.githubLatestReleaseApiUrl()) return respond(latest)
    throw new Error(`unexpected url ${url}`)
  }
  return { fetchImpl, calls }
}

test('uses /releases/latest when the list endpoint is missing the newest release', async () => {
  const { fetchImpl, calls } = fakeFetch({
    list: [release('v1.20.78'), release('v1.20.77')],
    latest: release('v1.20.79'),
  })
  const feed = await releases.fetchLatestReleaseFeed({ fetchImpl, token: 'tok' })
  assert.equal(feed.version, '1.20.79')
  assert.equal(feed.notes, 'notes v1.20.79')
  assert.match(feed.urls.darwin, /\/releases\/assets\/\d+$/)
  assert.equal(feed.feedUrl, releases.githubReleasesApiUrl())
  assert.equal(feed.feed, 'github-releases')
  assert.equal(feed.privateRepo, true)
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.options.headers.Authorization, 'Bearer tok')
    assert.equal(call.options.headers['User-Agent'], 'hmc-harvest-manager')
  }
})

test('falls back to the list alone when /releases/latest fails', async () => {
  for (const latest of [500, 404, new Error('network down')]) {
    const { fetchImpl } = fakeFetch({
      list: [release('v1.20.77'), release('v1.20.78')],
      latest,
    })
    const feed = await releases.fetchLatestReleaseFeed({ fetchImpl })
    assert.equal(feed.version, '1.20.78')
  }
})

test('still succeeds from /releases/latest when the list fails', async () => {
  const { fetchImpl } = fakeFetch({ list: 502, latest: release('v1.20.79') })
  const feed = await releases.fetchLatestReleaseFeed({ fetchImpl })
  assert.equal(feed.version, '1.20.79')
})

test('reports the list error when both requests fail', async () => {
  const { fetchImpl } = fakeFetch({ list: 404, latest: 404 })
  await assert.rejects(
    () => releases.fetchLatestReleaseFeed({ fetchImpl }),
    /HTTP 404/,
  )
})

test('de-duplicates when the list and /releases/latest agree', async () => {
  const { fetchImpl } = fakeFetch({
    list: [release('v1.20.79'), release('v1.20.78')],
    latest: release('v1.20.79'),
  })
  const feed = await releases.fetchLatestReleaseFeed({ fetchImpl })
  assert.equal(feed.version, '1.20.79')
})

test('ignores a draft or prerelease /releases/latest', async () => {
  for (const override of [{ draft: true }, { prerelease: true }]) {
    const { fetchImpl } = fakeFetch({
      list: [release('v1.20.78')],
      latest: release('v1.20.79', override),
    })
    const feed = await releases.fetchLatestReleaseFeed({ fetchImpl })
    assert.equal(feed.version, '1.20.78')
  }
})

test('ignores a /releases/latest with an unparseable tag', async () => {
  const { fetchImpl } = fakeFetch({
    list: [release('v1.20.78')],
    latest: release('nightly'),
  })
  const feed = await releases.fetchLatestReleaseFeed({ fetchImpl })
  assert.equal(feed.version, '1.20.78')
})

test('prefers a release with an installer over a newer one without', async () => {
  const { fetchImpl } = fakeFetch({
    list: [release('v1.20.78')],
    latest: release('v1.20.79', { assets: [{ id: 1, name: 'notes.txt' }] }),
  })
  const feed = await releases.fetchLatestReleaseFeed({ fetchImpl })
  assert.equal(feed.version, '1.20.78')
})

test('isGitHubReleasesFeed still accepts the saved list URL', () => {
  assert.equal(releases.isGitHubReleasesFeed(releases.githubReleasesApiUrl()), true)
  assert.equal(releases.isGitHubReleasesFeed(releases.githubLatestReleaseApiUrl()), true)
  assert.equal(releases.isGitHubReleasesFeed('https://example.com/releases'), false)
})
