import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { readAppVersion } from "../src/mac/helpMenu.js";

describe("Mac reboot package", () => {
  it("packs the feed, the Help → Updates app, and the confirmed printer settings", () => {
    const out = mkdtempSync(join(tmpdir(), "hmc-reboot-"));
    const built = spawnSync(
      process.execPath,
      ["scripts/build-reboot-package.js", "--skip-node", "--out", out],
      { encoding: "utf8" },
    );
    assert.equal(built.status, 0, built.stderr || built.stdout);

    const version = readAppVersion();
    const zipName = `HMC-Harvest-Manager-${version}-mac.zip`;
    const info = JSON.parse(built.stdout);
    assert.equal(info.zipName, zipName);
    assert.match(info.zipName, /mac.*\.zip$/);

    const listing = spawnSync("unzip", ["-Z", "-1", info.zipPath], { encoding: "utf8" });
    assert.equal(listing.status, 0, listing.stderr);
    const names = listing.stdout.split("\n");
    assert.ok(names.includes("HMC Harvest Manager.app/Contents/Info.plist"));
    assert.ok(names.includes("HMC Harvest Manager.app/Contents/MacOS/hmc-harvest-manager"));
    assert.ok(names.includes("HMC Harvest Manager.app/Contents/Resources/feed.json"));
    assert.ok(names.includes("HMC Harvest Manager.app/Contents/Resources/tsp743ii-sample-label.json"));
    assert.ok(names.includes("README-REBOOT.txt"));

    const mode = spawnSync("unzip", ["-Z", info.zipPath], { encoding: "utf8" });
    const launcherLine = mode.stdout
      .split("\n")
      .find((line) => line.includes("Contents/MacOS/hmc-harvest-manager"));
    assert.match(launcherLine, /-rwx/);

    const plist = unzipText(info.zipPath, "HMC Harvest Manager.app/Contents/Info.plist");
    assert.match(plist, new RegExp(`<string>${version}</string>`));
    assert.match(plist, /com\.kraftfamilydairies\.hmcharvestmanager/);
    assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>hmc-harvest-manager<\/string>/);

    const feed = JSON.parse(unzipText(info.zipPath, "HMC Harvest Manager.app/Contents/Resources/feed.json"));
    assert.equal(feed.feed, "github-releases");
    assert.equal(feed.api, "https://api.github.com/repos/skraft05/hmc-harvest-manager/releases");
    assert.equal(feed.retiredFilebinFeed, "https://filebin.net/hmc-kfd-updates");
    assert.equal(feed.version, version);

    const printer = JSON.parse(
      unzipText(info.zipPath, "HMC Harvest Manager.app/Contents/Resources/tsp743ii-sample-label.json"),
    );
    assert.equal(printer.confirmation.ok, true);
    assert.equal(printer.settings.model, "TSP743II");
    assert.equal(printer.settings.blackMark.detect, "Valid");

    const yml = readFileSync(info.ymlPath, "utf8");
    assert.match(yml, new RegExp(`^version: ${version}`, "m"));
    assert.match(yml, new RegExp(`path: ${zipName}`));
    assert.equal(statSync(info.zipPath).size > 1000, true);
  });
});

function unzipText(zipPath, name) {
  const result = spawnSync("unzip", ["-p", zipPath, name], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
