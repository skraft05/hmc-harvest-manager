/**
 * Mac update feed.
 *
 * The old feed was a Filebin bin, https://filebin.net/hmc-kfd-updates, which
 * Filebin has expired (HTTP 404, "This bin is no longer available."). Filebin
 * bins are temporary, so the Mac app must not request that host.
 *
 * Help → Updates reads GitHub Releases for skraft05/hmc-harvest-manager.
 * Publish a Mac .zip or .dmg (and, when packaging with electron-builder, the
 * latest-mac.yml asset) on a non-draft, non-prerelease release.
 */

export const RETIRED_FILEBIN_BIN = "hmc-kfd-updates";
export const RETIRED_FILEBIN_FEED = "https://filebin.net/hmc-kfd-updates";

export const GITHUB_OWNER = "skraft05";
export const GITHUB_REPO = "hmc-harvest-manager";

const MAC_NAME = /mac|darwin|osx/i;
const MAC_INSTALLER = /\.(dmg|zip)$/i;

export function githubReleasesApiUrl(
  owner = GITHUB_OWNER,
  repo = GITHUB_REPO,
) {
  return `https://api.github.com/repos/${owner}/${repo}/releases?per_page=30`;
}

export function assertLiveFeedUrl(url) {
  const parsed = new URL(url);
  const retired =
    parsed.hostname === "filebin.net" ||
    parsed.hostname.endsWith(".filebin.net") ||
    parsed.pathname.includes(RETIRED_FILEBIN_BIN);
  if (retired) {
    throw new Error(
      `Refusing retired Filebin feed ${RETIRED_FILEBIN_FEED}. Updates come from GitHub Releases.`,
    );
  }
  if (parsed.hostname !== "api.github.com" || !parsed.pathname.includes("/releases")) {
    throw new Error(`Update feed must be the GitHub Releases API, got ${url}`);
  }
  return url;
}

export function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

export function versionParts(version) {
  const core = String(version).trim().replace(/^v/i, "").split(/[-+]/)[0];
  const parts = core.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length === 0 || parts.some((part) => !Number.isInteger(part) || part < 0)) {
    throw new Error(`Not a version: ${version}`);
  }
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

export function isMacInstallerAsset(asset) {
  const name = asset?.name ?? "";
  return MAC_NAME.test(name) && MAC_INSTALLER.test(name);
}

export function selectMacAsset(assets = []) {
  const installers = assets.filter(isMacInstallerAsset);
  const rank = (name) => {
    if (/universal/i.test(name)) return 0;
    if (/arm64|aarch64/i.test(name)) return 1;
    if (/x64|x86_64|intel/i.test(name)) return 2;
    return 3;
  };
  installers.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
  const zip = installers.find((asset) => asset.name.toLowerCase().endsWith(".zip"));
  return zip ?? installers[0] ?? null;
}

export function metadataAsset(assets = []) {
  return assets.find((asset) => asset?.name === "latest-mac.yml") ?? null;
}

/**
 * @param {object} options
 * @param {string} options.currentVersion
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.owner]
 * @param {string} [options.repo]
 */
export async function checkForUpdates({
  currentVersion,
  fetchImpl = globalThis.fetch,
  owner = GITHUB_OWNER,
  repo = GITHUB_REPO,
} = {}) {
  if (!currentVersion) throw new Error("currentVersion is required");
  versionParts(currentVersion);

  const feedUrl = assertLiveFeedUrl(githubReleasesApiUrl(owner, repo));
  let response;
  try {
    response = await fetchImpl(feedUrl, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "hmc-harvest-manager",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
  } catch (error) {
    return {
      status: "unreachable",
      updateAvailable: false,
      currentVersion,
      feed: "github-releases",
      feedUrl,
      message: `Could not reach GitHub Releases (${error.message}).`,
    };
  }

  if (!response.ok) {
    return {
      status: "feed-error",
      updateAvailable: false,
      currentVersion,
      feed: "github-releases",
      feedUrl,
      httpStatus: response.status,
      message: `GitHub Releases returned HTTP ${response.status}.`,
    };
  }

  const releases = await response.json();
  const published = (Array.isArray(releases) ? releases : [])
    .filter((release) => release && !release.draft && !release.prerelease)
    .map((release) => decorateRelease(release))
    .filter((release) => release.version !== null);

  if (published.length === 0) {
    return {
      status: "no-releases",
      updateAvailable: false,
      currentVersion,
      feed: "github-releases",
      feedUrl,
      message:
        "No GitHub Release is published yet. Mac updates come from GitHub Releases, not Filebin.",
    };
  }

  published.sort((a, b) => compareVersions(b.version, a.version));
  const withMac = published.find((release) => release.macAsset || release.metadataUrl);
  const latest = withMac ?? published[0];

  if (!latest.macAsset && !latest.metadataUrl) {
    return {
      status: "no-mac-installer",
      updateAvailable: false,
      currentVersion,
      latestVersion: latest.version,
      feed: "github-releases",
      feedUrl,
      releaseUrl: latest.htmlUrl,
      message: `GitHub Release ${latest.version} has no Mac installer yet.`,
    };
  }

  const updateAvailable = compareVersions(latest.version, currentVersion) > 0;
  return {
    status: updateAvailable ? "update-available" : "up-to-date",
    updateAvailable,
    currentVersion,
    latestVersion: latest.version,
    feed: "github-releases",
    feedUrl,
    releaseUrl: latest.htmlUrl,
    notes: latest.notes,
    downloadUrl: latest.macAsset?.browser_download_url ?? null,
    downloadName: latest.macAsset?.name ?? null,
    metadataUrl: latest.metadataUrl,
    message: updateAvailable
      ? `Version ${latest.version} is available.`
      : `Version ${currentVersion} is the latest Mac release.`
  };
}

function decorateRelease(release) {
  const assets = Array.isArray(release.assets) ? release.assets : [];
  let version = null;
  try {
    version = release.tag_name ? versionParts(release.tag_name).join(".") : null;
  } catch {
    version = null;
  }
  const metadata = metadataAsset(assets);
  return {
    version,
    notes: typeof release.body === "string" ? release.body : "",
    htmlUrl: release.html_url ?? null,
    macAsset: selectMacAsset(assets),
    metadataUrl: metadata?.browser_download_url ?? null,
  };
}
