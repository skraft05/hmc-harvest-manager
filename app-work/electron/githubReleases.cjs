/**
 * Mac / desktop update feed via GitHub Releases.
 *
 * Retired Filebin bins (hmc-kfd-updates, hmc-kraft-kfd, …) expire. Help → Updates
 * reads https://api.github.com/repos/skraft05/hmc-harvest-manager/releases
 *
 * Private repos return HTTP 404 without auth. Pass a GitHub token (repo/contents
 * read, or classic repo scope) via options.token / HMC_GITHUB_TOKEN.
 */
const GITHUB_OWNER = 'skraft05'
const GITHUB_REPO = 'hmc-harvest-manager'
const RETIRED_FILEBIN_BINS = ['hmc-kfd-updates', 'hmc-kraft-kfd']

const MAC_NAME = /mac|darwin|osx/i
const MAC_INSTALLER = /\.(dmg|zip)$/i
const WIN_NAME = /win|windows/i
const WIN_INSTALLER = /\.(zip|exe|msi)$/i

function githubReleasesApiUrl(owner = GITHUB_OWNER, repo = GITHUB_REPO) {
  return `https://api.github.com/repos/${owner}/${repo}/releases?per_page=30`
}

function isGitHubReleasesFeed(url) {
  try {
    const u = new URL(String(url || '').trim())
    return (
      u.protocol === 'https:' &&
      u.hostname === 'api.github.com' &&
      /\/repos\/[^/]+\/[^/]+\/releases/.test(u.pathname)
    )
  } catch {
    return false
  }
}

function isRetiredFilebinFeed(url) {
  const s = String(url || '').toLowerCase()
  if (!s.includes('filebin.net')) return false
  return RETIRED_FILEBIN_BINS.some((bin) => s.includes(bin)) || true
}

function isGitHubDownloadHost(hostname) {
  const h = String(hostname || '').toLowerCase()
  return (
    h === 'github.com' ||
    h === 'api.github.com' ||
    h.endsWith('.githubusercontent.com')
  )
}

function versionParts(version) {
  const core = String(version).trim().replace(/^v/i, '').split(/[-+]/)[0]
  const parts = core.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length === 0 || parts.some((part) => !Number.isInteger(part) || part < 0)) {
    throw new Error(`Not a version: ${version}`)
  }
  while (parts.length < 3) parts.push(0)
  return parts.slice(0, 3)
}

function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

function isMacInstallerAsset(asset) {
  const name = asset?.name ?? ''
  return MAC_NAME.test(name) && MAC_INSTALLER.test(name)
}

function isWinInstallerAsset(asset) {
  const name = asset?.name ?? ''
  return WIN_NAME.test(name) && WIN_INSTALLER.test(name)
}

function selectMacAsset(assets = []) {
  const installers = assets.filter(isMacInstallerAsset)
  const rank = (name) => {
    if (/universal/i.test(name)) return 0
    if (/arm64|aarch64|apple.?silicon/i.test(name)) return 1
    if (/x64|x86_64|intel/i.test(name)) return 2
    return 3
  }
  installers.sort(
    (a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name),
  )
  const zip = installers.find((asset) => asset.name.toLowerCase().endsWith('.zip'))
  return zip ?? installers[0] ?? null
}

function selectWinAsset(assets = []) {
  const installers = assets.filter(isWinInstallerAsset)
  const zip = installers.find((asset) => asset.name.toLowerCase().endsWith('.zip'))
  return zip ?? installers[0] ?? null
}

function githubAuthHeaders(token) {
  const t = String(token || '').trim()
  if (!t) return {}
  return {
    Authorization: `Bearer ${t}`,
  }
}

function assetDownloadUrl(asset, owner = GITHUB_OWNER, repo = GITHUB_REPO) {
  if (!asset) return ''
  // API asset URL works for private repos with a token + octet-stream Accept.
  if (asset.id) {
    return `https://api.github.com/repos/${owner}/${repo}/releases/assets/${asset.id}`
  }
  return asset.browser_download_url || ''
}

function githubLatestReleaseApiUrl(owner = GITHUB_OWNER, repo = GITHUB_REPO) {
  return `https://api.github.com/repos/${owner}/${repo}/releases/latest`
}

function githubRequestInit(token) {
  return {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'hmc-harvest-manager',
      'X-GitHub-Api-Version': '2022-11-28',
      ...githubAuthHeaders(token),
    },
  }
}

function releaseHttpError(response) {
  if (response.status === 404) {
    return new Error(
      'GitHub Releases returned HTTP 404. If the repo is private, add a GitHub token (Help → Updates / github-token.txt) with repo read access, then try again.',
    )
  }
  if (response.status === 401 || response.status === 403) {
    return new Error(
      `GitHub Releases returned HTTP ${response.status}. Check that your GitHub token is valid and can read skraft05/hmc-harvest-manager.`,
    )
  }
  return new Error(`GitHub Releases returned HTTP ${response.status}`)
}

async function fetchReleaseJson(fetchImpl, url, token) {
  const response = await fetchImpl(url, githubRequestInit(token))
  if (!response.ok) throw releaseHttpError(response)
  return response.json()
}

function toPublishedCandidate(release) {
  if (!release || release.draft || release.prerelease) return null
  const assets = Array.isArray(release.assets) ? release.assets : []
  let version = null
  try {
    version = release.tag_name ? versionParts(release.tag_name).join('.') : null
  } catch {
    version = null
  }
  if (version === null) return null
  return {
    version,
    notes: typeof release.body === 'string' ? release.body : '',
    htmlUrl: release.html_url || null,
    publishedAt: release.published_at || null,
    macAsset: selectMacAsset(assets),
    winAsset: selectWinAsset(assets),
  }
}

/**
 * Fetch GitHub Releases and return the same shape the Filebin feed used:
 * { version, url, notes, urls: { darwin, win32 }, publishedAt, releaseUrl }
 *
 * The list endpoint can lag behind a fresh publish for several minutes while
 * /releases/latest and /releases/tags/<tag> are already correct, so both are
 * read and merged. Either one may fail as long as the other succeeds.
 */
async function fetchLatestReleaseFeed({
  owner = GITHUB_OWNER,
  repo = GITHUB_REPO,
  fetchImpl,
  token = '',
  arch = process.arch,
} = {}) {
  const feedUrl = githubReleasesApiUrl(owner, repo)
  const latestUrl = githubLatestReleaseApiUrl(owner, repo)
  const [listResult, latestResult] = await Promise.allSettled([
    fetchReleaseJson(fetchImpl, feedUrl, token),
    fetchReleaseJson(fetchImpl, latestUrl, token),
  ])
  if (listResult.status === 'rejected' && latestResult.status === 'rejected') {
    throw listResult.reason
  }

  const listed = listResult.status === 'fulfilled' && Array.isArray(listResult.value)
    ? listResult.value
    : []
  const latestRelease = latestResult.status === 'fulfilled' ? latestResult.value : null
  const byVersion = new Map()
  const consider = (release) => {
    const candidate = toPublishedCandidate(release)
    if (!candidate) return
    const existing = byVersion.get(candidate.version)
    const hasInstaller = (c) => Boolean(c.macAsset || c.winAsset)
    if (!existing || (!hasInstaller(existing) && hasInstaller(candidate))) {
      byVersion.set(candidate.version, candidate)
    }
  }
  consider(latestRelease)
  listed.forEach(consider)
  const published = [...byVersion.values()]

  if (published.length === 0) {
    throw new Error(
      'No GitHub Release is published yet. Mac updates come from GitHub Releases, not Filebin.',
    )
  }

  published.sort((a, b) => compareVersions(b.version, a.version))
  const withInstaller = published.find((r) => r.macAsset || r.winAsset)
  const latest = withInstaller || published[0]

  void arch

  const darwinUrl = assetDownloadUrl(latest.macAsset, owner, repo)
  const win32Url = assetDownloadUrl(latest.winAsset, owner, repo)
  const primary =
    process.platform === 'win32' ? win32Url || darwinUrl : darwinUrl || win32Url

  if (!primary) {
    throw new Error(
      `GitHub Release ${latest.version} has no Mac/Windows installer asset yet.`,
    )
  }

  return {
    version: latest.version,
    url: primary,
    notes: latest.notes || '',
    publishedAt: latest.publishedAt || '',
    releaseUrl: latest.htmlUrl || '',
    urls: {
      darwin: darwinUrl || undefined,
      win32: win32Url || undefined,
    },
    feed: 'github-releases',
    feedUrl,
    privateRepo: Boolean(String(token || '').trim()),
  }
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  RETIRED_FILEBIN_BINS,
  githubReleasesApiUrl,
  githubLatestReleaseApiUrl,
  isGitHubReleasesFeed,
  isRetiredFilebinFeed,
  isGitHubDownloadHost,
  githubAuthHeaders,
  versionParts,
  compareVersions,
  selectMacAsset,
  selectWinAsset,
  assetDownloadUrl,
  fetchLatestReleaseFeed,
}
