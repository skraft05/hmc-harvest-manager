# HMC Harvest Manager — Release checklist

Use this every time you ship a fix while the GitHub repo is **private**.

## Before you start
- [ ] App runs and the bug/feature is verified on this Mac
- [ ] Note the current version in the sidebar (e.g. `1.20.36`)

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
- [ ] Title: `HMC Harvest Manager X.Y.Z`
- [ ] Attach the Mac zip
- [ ] Publish release (not draft)

## 4. Install on this Mac / beta Macs
**Preferred while private:** install the zip (or run `scripts/install-mac.sh`).

`install-mac.sh` tags **Applications → HMC Harvest Manager** with Finder tag **Keep** (green).  
Downloads / Desktop copies stay untagged — trash those when cleaning up.

To retag after a manual install:
```bash
./scripts/mark-keep.sh
```

**Help → Updates** only works on a private repo if that Mac has a GitHub token set (see below).

## 5. Smoke check
- [ ] Open app → sidebar shows new version
- [ ] Finder shows **Keep** (green) on Applications → HMC Harvest Manager
- [ ] Help → Updates → Check for updates → “You’re on the latest…”
- [ ] Spot-check the thing you fixed
- [ ] Trash any other HMC zips/apps that do **not** have the Keep tag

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
3. Quit and reopen HMC Harvest Manager, then Help → Updates → Check.

Token file (do not share or commit):  
`~/Library/Application Support/hmc-harvest-manager/github-token.txt`

---

## When you go to market (later)
- [ ] Flip repo to **Public** (or publish a public distribution site)
- [ ] Customers won’t need a token for Help → Updates
- [ ] Keep using this same checklist; only the token step becomes optional
