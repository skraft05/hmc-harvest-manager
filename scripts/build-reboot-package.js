/**
 * Build the one-time Mac reboot zip.
 *
 *   node scripts/build-reboot-package.js
 *   node scripts/build-reboot-package.js --skip-node --out /tmp/hmc-reboot
 *
 * The zip name contains "mac" and ends in .zip so Help → Updates can see it
 * on a GitHub Release. Node darwin binaries are bundled unless --skip-node.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  createReadStream,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NODE_VERSION = "22.23.4";
const ARCHES = ["arm64", "x64"];

const args = process.argv.slice(2);
const skipNode = args.includes("--skip-node");
const outIndex = args.indexOf("--out");
const outDir = outIndex >= 0 ? args[outIndex + 1] : join(ROOT, "dist");

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const version = pkg.version;
const zipName = `HMC-Harvest-Manager-${version}-mac.zip`;
const stage = join(outDir, "stage");
const appName = "HMC Harvest Manager.app";
const appRoot = join(stage, appName);
const resources = join(appRoot, "Contents", "Resources");
const bundledApp = join(resources, "app");

rmSync(stage, { recursive: true, force: true });
mkdirSync(join(appRoot, "Contents", "MacOS"), { recursive: true });
mkdirSync(bundledApp, { recursive: true });

cpSync(join(ROOT, "package.json"), join(bundledApp, "package.json"));
cpSync(join(ROOT, "src"), join(bundledApp, "src"), { recursive: true });
mkdirSync(join(bundledApp, "scripts"), { recursive: true });
cpSync(join(ROOT, "scripts", "reboot-status.js"), join(bundledApp, "scripts", "reboot-status.js"));

const launcher = readFileSync(join(ROOT, "scripts", "mac-launcher.sh"));
const launcherPath = join(appRoot, "Contents", "MacOS", "hmc-harvest-manager");
writeFileSync(launcherPath, launcher);
chmodSync(launcherPath, 0o755);

writeFileSync(join(appRoot, "Contents", "Info.plist"), infoPlist(version));
writeFileSync(join(appRoot, "Contents", "PkgInfo"), "APPL????");
writeFileSync(join(resources, "feed.json"), `${JSON.stringify(feedJson(), null, 2)}\n`);
writePrinterJson();
writeFileSync(join(stage, "README-REBOOT.txt"), readme(version, !skipNode));
writeCommand(stage);

if (!skipNode) {
  await bundleNode();
}

mkdirSync(outDir, { recursive: true });
const zipPath = join(outDir, zipName);
rmSync(zipPath, { force: true });
const zipped = spawnSync("zip", ["-r", "-y", zipPath, "."], { cwd: stage, encoding: "utf8" });
if (zipped.status !== 0) {
  throw new Error(zipped.stderr || zipped.stdout || "zip failed");
}

const sha512 = await hashFile(zipPath, "sha512", "base64");
const sha256 = await hashFile(zipPath, "sha256", "hex");
const size = statSync(zipPath).size;
const ymlPath = join(outDir, "latest-mac.yml");
writeFileSync(ymlPath, latestMacYml({ version, zipName, sha512, size }));
writeFileSync(join(outDir, "SHA256SUMS"), `${sha256}  ${zipName}\n`);

console.log(
  JSON.stringify(
    {
      zipPath,
      zipName,
      version,
      bytes: size,
      sha256,
      sha512,
      ymlPath,
      bundledNode: !skipNode,
    },
    null,
    2,
  ),
);

function infoPlist(appVersion) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>HMC Harvest Manager</string>
  <key>CFBundleDisplayName</key>
  <string>HMC Harvest Manager</string>
  <key>CFBundleIdentifier</key>
  <string>com.kraftfamilydairies.hmcharvestmanager</string>
  <key>CFBundleVersion</key>
  <string>${appVersion}</string>
  <key>CFBundleShortVersionString</key>
  <string>${appVersion}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>hmc-harvest-manager</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.business</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

function feedJson() {
  return {
    feed: "github-releases",
    owner: "skraft05",
    repo: "hmc-harvest-manager",
    version,
    api: "https://api.github.com/repos/skraft05/hmc-harvest-manager/releases",
    retiredFilebinFeed: "https://filebin.net/hmc-kfd-updates",
  };
}

function writePrinterJson() {
  const printed = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { confirmSampleLabelSettings, TSP743II_SAMPLE_LABEL } from "./src/printer/tsp743iiSampleLabel.js";
       const confirmation = confirmSampleLabelSettings();
       if (!confirmation.ok) process.exit(1);
       console.log(JSON.stringify({ settings: TSP743II_SAMPLE_LABEL, confirmation }, null, 2));`,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (printed.status !== 0) {
    throw new Error(printed.stderr || "printer settings did not confirm");
  }
  writeFileSync(join(resources, "tsp743ii-sample-label.json"), `${printed.stdout.trim()}\n`);
}

function writeCommand(folder) {
  const command = `#!/bin/bash
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
open "$HERE/HMC Harvest Manager.app"
`;
  const path = join(folder, "Reboot HMC Harvest Manager.command");
  writeFileSync(path, command);
  chmodSync(path, 0o755);
}

function readme(appVersion, nodeBundled) {
  const runtime = nodeBundled
    ? "Node.js for Apple silicon and Intel is inside the app."
    : "Install Node.js 20 or newer from https://nodejs.org before opening the app.";
  return `HMC Harvest Manager ${appVersion} — reboot package

This is the one-time Mac install. Help → Updates reads GitHub Releases.
It does not use https://filebin.net/hmc-kfd-updates.

1. Unzip this file.
2. Move "HMC Harvest Manager.app" into Applications.
3. macOS will block an unsigned download the first time. In Terminal, run:

   xattr -dr com.apple.quarantine "/Applications/HMC Harvest Manager.app"

4. Open the app. The window is Help → Updates plus the Star TSP743II sample-label confirmation.
5. ${runtime}

The app version is ${appVersion}. A later release is published on GitHub with a higher tag
(v0.2.0) and a Mac .zip or .dmg whose name contains "mac". Open this app and choose
"Download update" when that release is newer.

Feed: https://github.com/skraft05/hmc-harvest-manager/releases
Bundle id: com.kraftfamilydairies.hmcharvestmanager
`;
}

async function bundleNode() {
  const sums = await fetchText(
    `https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`,
  );
  for (const arch of ARCHES) {
    const filename = `node-v${NODE_VERSION}-darwin-${arch}.tar.gz`;
    const expected = sums
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find((parts) => parts[1] === filename)?.[0];
    if (!expected) throw new Error(`No checksum for ${filename}`);
    const tarPath = join(outDir, filename);
    mkdirSync(outDir, { recursive: true });
    const downloaded = spawnSync(
      "curl",
      ["-fsSL", "-o", tarPath, `https://nodejs.org/dist/v${NODE_VERSION}/${filename}`],
      { encoding: "utf8" },
    );
    if (downloaded.status !== 0) {
      throw new Error(downloaded.stderr || `Could not download ${filename}`);
    }
    const actual = await hashFile(tarPath, "sha256", "hex");
    if (actual !== expected) {
      throw new Error(`Checksum mismatch for ${filename}`);
    }
    const dest = join(resources, "node", `darwin-${arch}`);
    mkdirSync(dest, { recursive: true });
    const extracted = spawnSync(
      "tar",
      ["-xzf", tarPath, "-C", dest, "--strip-components=1", `${filename.replace(/\.tar\.gz$/, "")}/bin/node`],
      { encoding: "utf8" },
    );
    if (extracted.status !== 0) {
      throw new Error(extracted.stderr || `Could not extract ${filename}`);
    }
    chmodSync(join(dest, "bin", "node"), 0o755);
  }
}

function latestMacYml({ version: appVersion, zipName: name, sha512, size }) {
  const releaseDate = new Date().toISOString();
  return `version: ${appVersion}
files:
  - url: ${name}
    sha512: ${sha512}
    size: ${size}
path: ${name}
sha512: ${sha512}
releaseDate: '${releaseDate}'
`;
}

function fetchText(url) {
  const result = spawnSync("curl", ["-fsSL", url], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `Could not fetch ${url}`);
  return Promise.resolve(result.stdout);
}

function hashFile(path, algorithm, encoding) {
  return new Promise((resolve, reject) => {
    const hash = createHash(algorithm);
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest(encoding)))
      .on("error", reject);
  });
}
