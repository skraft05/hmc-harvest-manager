# Simple Harvest — Release checklist

## Easiest way: one paste in Terminal (Mac)

`scripts/release-mac.sh` does steps 1 to 3 below for you: it gets the latest `main`, runs `npm install`,
builds the Apple Silicon app, zips it as `HMC-Harvest-Manager-X.Y.Z-mac.zip`, checks the version inside the
built app, and publishes GitHub release `vX.Y.Z`. (Raise the version in `app-work/package.json` and the
sidebar version first, and merge that to `main`.)

Open **Terminal** and paste this one line, then press Return:

```bash
f=$(mktemp) && { gh api -H 'Accept: application/vnd.github.raw' 'repos/skraft05/hmc-harvest-manager/contents/scripts/release-mac.sh?ref=main' 2>/dev/null || curl -fsSL -H "Authorization: Bearer $(tr -d '[:space:]' < "$HOME/Library/Application Support/hmc-harvest-manager/github-token.txt")" -H 'Accept: application/vnd.github.raw' 'https://api.github.com/repos/skraft05/hmc-harvest-manager/contents/scripts/release-mac.sh?ref=main'; } > "$f" && bash "$f"
```

Add `--dry-run` (print the steps only), `--no-publish` (build, do not publish) or `--no-cleanup` (see below) by
changing the last part to `bash "$f" --dry-run`. If `gh` is missing or not logged in, the script builds the zip, then opens GitHub's new-release
page and shows the zip in Finder with the exact tag and title to use. The manual steps below still work.

Use this every time you ship a fix while the GitHub repo is **private**.

### Automatic cleanup of older copies

After the release is published (and only then, so a failed run never deletes your last working copy), the script
keeps just the current build on this Mac:

- Removes unzipped `HMC_Harvest_Manager_Desktop` folders from **earlier** builds, in `~/Downloads` and in
  `~/hmc-harvest-manager-release/release-*/`. A folder that contains `.xlsx` files is kept.
- In `/Applications`, any `Simple Harvest*.app` older than the new build (version read from its Info.plist, not
  its name) is replaced by the new build under the same name; extra older copies are removed. If the app is running,
  nothing in `/Applications` is changed and the script says so: quit the app and run the script again.
- Keeps the newest release zip in `~/hmc-harvest-manager-release` as a backup. Zips, `.xlsx` files,
  `~/Library/Application Support` (your HMC data and token) and everything else are never touched.
- Each removal is printed. With `--no-publish`, `--no-cleanup`, or a publish that finished by hand, nothing is removed.

| Flag | What it does |
| --- | --- |
| `--dry-run` | Print every step, including what the cleanup *would* remove, and change nothing |
| `--no-cleanup` | Publish as usual, but leave all older copies alone |
| `--no-publish` | Build and check the zip only; no publish and no cleanup |

Tip: run `bash "$f" --dry-run` first to preview the removals. (The one-paste line runs the script from GitHub
`main`, so this only applies once the change is merged.)

## Before you start
- [ ] App runs and the bug/feature is verified on this Mac
- [ ] Note the current version in the sidebar (e.g. `1.20.36`)

## Report token (every build that should be able to send Math Check reports)
The app posts a Math Check report to the Simple Harvest site, and the site emails it. The app never knows the
mailbox address; the site holds it. The site accepts a report only from a request that carries the site's
`REPORT_ADDRESS_TOKEN` secret.
No screen sends Math Check reports right now, so a build without the token loses nothing today.
- [ ] Before building, create `app-work/electron/reportToken.cjs` (git-ignored, never commit it) containing
  `module.exports = '<the same value as the site secret REPORT_ADDRESS_TOKEN>'`.
  The value must be at least 32 characters. A build without that file, or with a shorter value, still works,
  but Send report says "Reports are not set up in this build" (Save report file and Copy report still work).
- [ ] The site accepts at most 2 reports per source and 6 site-wide per hour, so an app that sends
  reports in a loop is refused with a 429 and a `Retry-After` of 3600. The app does not retry on a 429 and
  tells the person to wait about an hour.
- [ ] The site emails each new question to the address in the site secret `QUESTION_ALERT_ADDRESS`
  (set it on cursor.com, never in code). With it unset or not a valid address the alert is skipped,
  the question still saves, and the log says the alert address is not set. It uses the same `SMTP_*` and
  `MAIL_FROM` secrets as the reports.
- [ ] The site secret `VISITOR_TAG_SECRET` must be at least 32 characters (for example `openssl rand -hex 32`).
  A shorter value makes every post answer 503 until it is replaced.
- [ ] Rotate the report address token whenever a build's token may have leaked (anyone who unpacks
  the app can read it; that is inherent to a desktop app):
  1. Make a new random value of at least 32 characters, for example `openssl rand -hex 32`.
  2. Change the site secret `REPORT_ADDRESS_TOKEN` to the new value. The site reads it on every
     request, so the old token stops working as soon as the site has the new value (republish the
     site if it does not pick it up on its own).
  3. Put the same value in `app-work/electron/reportToken.cjs`, raise the version, and ship a new build.
     Builds with the old token get "This build is not allowed to send reports" until they update. Nothing else changes.

## Local test build (no tag, no release, no upload)
To bench-test current `main` before a release, build with a test version. The script stamps it into the build only,
never tags, publishes or uploads, never cleans up older copies and never touches `/Applications`:

- Mac: `bash scripts/release-mac.sh --test-version=1.20.84-test` makes `HMC-Harvest-Manager-1.20.84-test-mac.zip` in `~/hmc-harvest-manager-release/release-1.20.84-test/`.
- Windows: `cd app-work && npm run desktop:pack -- --test-version=1.20.84-test` makes `HMC-Harvest-Manager-1.20.84-test-windows.zip` in `release-windows/`.
- The sidebar shows `1.20.84-test`. The updater treats it as 1.20.84, so it does not offer the shipped release.
- The test app shares its data folder with the installed app unless it is opened with `--user-data-dir` (use a copy of the data).

## 1. Bump the version
- [ ] Raise `package.json` version (and Info.plist) by one step  
  Example: `1.20.36` → `1.20.37`
- [ ] Never reuse a version you already published

## 2. Build the Mac zip
- [ ] Produce `HMC-Harvest-Manager-X.Y.Z-mac.zip`  
  (name **must** include `mac`)
- [ ] Unzip once locally and open the app — confirm sidebar shows the new version

## 3. Publish on GitHub (private is fine)
- [ ] Open https://github.com/skraft05/hmc-harvest-manager/releases/new
- [ ] Tag: `vX.Y.Z` (same as version, with a `v`)
- [ ] Title: `Simple Harvest X.Y.Z`
- [ ] Attach the Mac zip
- [ ] Publish release (not draft)

## 3b. Windows zip (same release, same code)
The Windows zip must carry every change the Mac app has, in the same release, so build it from the same
clean copy the Mac script just built from (`~/hmc-harvest-manager-release`). Nothing extra is needed:
`npm run desktop:pack` packs `dist`, `electron`, `src` and `node_modules` the same way the Mac script does
(the only exclusions are `vendor` and `release`).
- [ ] Add `app-work/electron/reportToken.cjs` to that copy first (same as the Mac build), or Windows says "Reports are not set up in this build"
- [ ] `cd ~/hmc-harvest-manager-release/app-work && npm run desktop:pack`
- [ ] Output: `~/hmc-harvest-manager-release/release-windows/HMC-Harvest-Manager-X.Y.Z-windows.zip` (name **must** include `windows`)
- [ ] Attach it to the same release: `gh release upload vX.Y.Z <that zip> --clobber`
- [ ] Check the release lists both the `-mac.zip` and the `-windows.zip`

## 4. Install on this Mac / beta Macs
**Preferred while private:** install the zip (or run `scripts/install-mac.sh`).

`install-mac.sh` tags **Applications → Simple Harvest** with Finder tag **Keep** (green).  
Downloads / Desktop copies stay untagged — trash those when cleaning up.

To retag after a manual install:
```bash
./scripts/mark-keep.sh
```

**Help → Updates** only works on a private repo if that Mac has a GitHub token set (see below).

## 5. Smoke check
- [ ] Open app → sidebar shows new version
- [ ] Finder shows **Keep** (green) on Applications → Simple Harvest
- [ ] Help → Updates → Check for updates → “You’re on the latest…”
- [ ] Spot-check the thing you fixed
- [ ] Trash any other HMC zips/apps that do **not** have the Keep tag
- [ ] Simple Track: do the checks in section 6 (labels, QR scan, manifest) on the Star printer and the real Windows label printer

## 6. Simple Track checks (real hardware, every release that touches Simple Track)
Simple Track is the tab right after CASS. The code is the same on Mac and Windows; only the print path differs
(Mac uses `lp` to the Star printer, Windows uses the system print call, no `lp`/CUPS). These need the real
printers and scanner, so they cannot be done by the automated tests.

On the Mac (Star printer):
- [ ] Print one calibration label and one test label (confirm 1 page sent, nothing cut off, Date and Time print when enabled, and per-commodity setup/preview steppers apply).
- [ ] Save one sample, then **Print label** for it. The label has the company name, Sample ID, Grower, Commodity, Moisture, BU test wt, Temp and the QR, and only the rows that have a value.
- [ ] Start a shipment with that sample in a box, then **Print box label**. The QR reads `BX-YYMMDD-NN-NN`.
- [ ] Scan the printed sample QR with the real scanner: it reads only the Sample ID. Scan the box QR: it reads only the box ID.
- [ ] **Print manifest** for the shipment (and **Print this box manifest** for one box). Check that every sample and box listed is the one you packed.

On the real Windows label printer (open the Windows zip on the Windows PC):
- [ ] Print one calibration label, one sample label, and one box label. Same rows, 1 page each, and a readable QR.
- [ ] Scan a printed QR with the real scanner.
- [ ] Print one manifest.

If a Windows print fails, note the exact message and the printer name, and do not publish a fix by hand: raise a new version.

---

## Private repo: GitHub token (one-time per Mac)

Private Releases return **HTTP 404** without a token. On each beta Mac:

1. Create a fine-grained PAT at https://github.com/settings/tokens  
   - Resource: `skraft05/hmc-harvest-manager`  
   - Permission: **Contents: Read** (enough for Releases)
2. Run:
   ```bash
   ./scripts/set-github-token.sh
   ```
   Paste the token when asked.
3. Quit and reopen Simple Harvest, then Help → Updates → Check.

Token file (do not share or commit):  
`~/Library/Application Support/hmc-harvest-manager/github-token.txt`

---

## When you go to market (later)
- [ ] Flip repo to **Public** (or publish a public distribution site)
- [ ] Customers won’t need a token for Help → Updates
- [ ] Keep using this same checklist; only the token step becomes optional
