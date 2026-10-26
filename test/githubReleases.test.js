import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  RETIRED_FILEBIN_FEED,
  assertLiveFeedUrl,
  checkForUpdates,
  compareVersions,
  githubReleasesApiUrl,
  selectMacAsset,
} from "../src/updates/githubReleases.js";

const MAC_ZIP = {
  name: "HMC-Harvest-Manager-0.2.0-mac.zip",
  browser_download_url:
    "https://github.com/skraft05/hmc-harvest-manager/releases/download/v0.2.0/HMC-Harvest-Manager-0.2.0-mac.zip",
};
const MAC_YML = {
  name: "latest-mac.yml",
  browser_download_url:
    "https://github.com/skraft05/hmc-harvest-manager/releases/download/v0.2.0/latest-mac.yml",
};

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe("GitHub Releases feed", () => {
  it("does not use the retired Filebin bin", () => {
    assert.equal(RETIRED_FILEBIN_FEED, "https://filebin.net/hmc-kfd-updates");
    assert.throws(() => assertLiveFeedUrl(RETIRED_FILEBIN_FEED), /Filebin/);
    assert.throws(
      () => assertLiveFeedUrl("https://filebin.net/hmc-kfd-updates/latest-mac.yml"),
      /Filebin/,
    );
    const live = githubReleasesApiUrl();
    assert.equal(assertLiveFeedUrl(live), live);
    assert.match(live, /^https:\/\/api\.github\.com\/repos\/skraft05\/hmc-harvest-manager\/releases/);
  });

  it("compares release tags", () => {
    assert.equal(compareVersions("0.1.0", "v0.1.0"), 0);
    assert.equal(compareVersions("0.1.0", "0.2.0"), -1);
    assert.equal(compareVersions("1.0.0", "0.9.9"), 1);
  });

  it("prefers a universal Mac zip over an intel dmg", () => {
    const chosen = selectMacAsset([
      { name: "HMC-Harvest-Manager-0.2.0-intel.dmg" },
      { name: "HMC-Harvest-Manager-0.2.0-universal-mac.zip" },
      { name: "HMC-Harvest-Manager-0.2.0-win.exe" },
    ]);
    assert.equal(chosen.name, "HMC-Harvest-Manager-0.2.0-universal-mac.zip");
  });

  it("reports an available Mac update from a GitHub release", async () => {
    const seen = [];
    const result = await checkForUpdates({
      currentVersion: "0.1.0",
      fetchImpl: async (url) => {
        seen.push(url);
        return jsonResponse([
          {
            tag_name: "v0.2.0",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/skraft05/hmc-harvest-manager/releases/tag/v0.2.0",
            body: "Mac build.",
            assets: [MAC_ZIP, MAC_YML, { name: "notes.txt", browser_download_url: "https://example.invalid/n" }],
          },
          {
            tag_name: "v0.1.5",
            draft: false,
            prerelease: false,
            assets: [],
          },
        ]);
      },
    });

    assert.equal(seen.length, 1);
    assert.equal(seen[0].includes("filebin.net"), false);
    assert.equal(result.status, "update-available");
    assert.equal(result.updateAvailable, true);
    assert.equal(result.latestVersion, "0.2.0");
    assert.equal(result.downloadName, MAC_ZIP.name);
    assert.equal(result.metadataUrl, MAC_YML.browser_download_url);
    assert.equal(result.feed, "github-releases");
    assert.match(result.message, /0\.2\.0/);
  });

  it("treats the current release as up to date", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.2.0",
      fetchImpl: async () =>
        jsonResponse([
          {
            tag_name: "v0.2.0",
            draft: false,
            prerelease: false,
            assets: [MAC_ZIP],
          },
        ]),
    });
    assert.equal(result.status, "up-to-date");
    assert.equal(result.updateAvailable, false);
  });

  it("ignores drafts and prereleases and reports an empty feed without calling Filebin", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.1.0",
      fetchImpl: async () =>
        jsonResponse([
          { tag_name: "v9.0.0", draft: true, prerelease: false, assets: [MAC_ZIP] },
          { tag_name: "v8.0.0", draft: false, prerelease: true, assets: [MAC_ZIP] },
        ]),
    });
    assert.equal(result.status, "no-releases");
    assert.equal(result.updateAvailable, false);
    assert.match(result.message, /not Filebin/);
  });

  it("does not offer a release that has no Mac installer", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.1.0",
      fetchImpl: async () =>
        jsonResponse([
          {
            tag_name: "v0.3.0",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/skraft05/hmc-harvest-manager/releases/tag/v0.3.0",
            assets: [{ name: "HMC-Harvest-Manager-Setup.exe", browser_download_url: "https://example.invalid/e" }],
          },
        ]),
    });
    assert.equal(result.status, "no-mac-installer");
    assert.equal(result.updateAvailable, false);
    assert.equal(result.latestVersion, "0.3.0");
  });
});
