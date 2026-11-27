# Archived: Grower Portal (live loads for growers)

The Grower Portal is switched off and taken out of the app for now. Everything
it needs is kept here so it can be brought back.

- **Git tag:** `grower-portal-last-wired` is the last `main` commit with the
  portal wired in: `d2d8af5`, the merge of PR #54 (the hardened portal with
  passwords, the encrypted v3 feed and the locked-down LAN server).
- **Only the old plain-text PINs are wiped.** At start-up the app empties
  `portalPinVault` in the saved app data and removes it from season archives
  (`app-work/electron/legacyPins.cjs`). Saved portal settings, access codes,
  `portalKeyVault`, `grower-portal-feed.json` and everything else are left
  exactly as they are. The app just stops using them.

## What was removed, and where it lived

| Piece | Where it was | Now |
| --- | --- | --- |
| LAN portal server (HTTP on port 8787, sign-in API, lockout, security headers) | `app-work/electron/portalServer.cjs` | `app-work/electron/portalServer.cjs` here |
| Portal CSP and security headers | `PORTAL_CSP`, `PORTAL_SECURITY_HEADERS` and `portalHeaders` in `app-work/electron/security.cjs` | cut out; see `source-edits.json` |
| IPC handlers `hmc:write-portal-feed`, `hmc:portal-server`, `hmc:portal-status`, `hmc:publish-portal-feed` | `app-work/electron/main.cjs` | cut out; see `source-edits.json` |
| Start-up clean-up (scrub PINs from old season archives, delete an old-format feed file) | `app-work/electron/main.cjs`, after `applySessionHardening()` | cut out, so start-up changes no files; `scrubArchiveSecrets()` itself is still in `seasonArchive.cjs` |
| Preload bridge `writePortalFeed`, `publishPortalFeed`, `ensurePortalServer`, `portalStatus` | `app-work/electron/preload.cjs` | cut out; see `source-edits.json` |
| `localhost:8787` in the desktop CSP | `app-work/electron/security.cjs` and `app-work/dist/index.html` | cut out |
| Grower page (sign-in card, loads, progress, settlement, charts) | `app-work/dist/grower.html`, `grower-manifest.webmanifest`, `assets/grower-BSyuETLP.js`, `assets/grower-PdZJJJhg.css` (and the older unused `assets/grower-B7cpW-NL.js`) | `app-work/dist/` here |
| Portal passwords, key derivation, feed encryption, browser sign-in | `app-work/src/portal/portalSecurity.cjs` | `app-work/src/portal/` here |
| Bundle patch that wired all of the above into the minified app | `app-work/scripts/patch-main-portal-security.mjs` | `app-work/scripts/` here |
| Portal tests | `app-work/electron/portalSecurity.test.cjs` | `app-work/electron/` here (not run by `npm test`) |
| LAN security notes | `docs/grower-portal-security.md` | `docs/` here |
| In the main app bundle (`app-work/dist/assets/main-BHgHi8zt.js`), taken out by `app-work/scripts/patch-main-remove-grower-portal.mjs` (exact edits in `remove-grower-portal-edits.json` next to it) | Growers screen portal fields (on/off, access code, password, Suggest strong password, Save password, Email new password, "needs a new password" banner); Company & access "Grower Portal" panel (auto-update, LAN server switch, LAN status, Publish, Copy LAN link); background auto-publish; the one-time "short PIN" migration prompt; portal store actions; portal self-check finding; Help topics "Set up the Grower Portal" and "Reset a forgotten Grower Portal PIN"; portal wording in the tour and the security help | still in the bundle history; put back by the restore script |

There was no sidebar entry for the portal; it lived inside Growers and
Company & access, and in Help.

### Kept in the app on purpose

- **Existing grower records** keep their `portalEnabled`, `portalAccessCode`,
  `portalPinSet` (and `portalPinSalt`) fields. Nothing reads them now.
  **New growers no longer get these fields**, so a grower without them counts
  as portal off with no access code. The portal code reads them that way
  (`!!portalEnabled`, `portalAccessCode || ''`), so restoring needs no
  clean-up of the records.
- **Saved portal data** (`portalKeyVault`, `portalFeedUrl`,
  `portalAutoPublish`, `portalLanEnabled`, `lastPortalPublishedAt`) is still
  loaded and saved unchanged. The old plain-text `portalPinVault` is emptied,
  so after a restore any grower who only had an old PIN shows "needs a new
  password" and must be given one.
- **The shared chunk** `app-work/dist/assets/jsx-runtime-BRFzGyzZ.js` is
  unchanged. It still holds the grower snapshot builder, which
  `electron/audit.test.cjs` uses to check settlement and progress-sheet math,
  and the portal crypto functions. Nothing in the app calls the portal parts.
- **Season archives** made from now on still leave out portal PINs and keys
  (`stripSecrets` in `src/season/seasonCore.cjs`). Clearing a season still
  deletes an old feed file, as it did before the portal work.
- **Desktop security fixes from PR #54** (update download checks, token file,
  PowerShell quoting, temp-file types, clipboard permission and so on) stay.
  Their tests moved to `app-work/electron/desktopSecurity.test.cjs`.

## How to bring it back

Run these from the repository root.

1. **Start a branch** from the latest `main`:
   `git checkout -b restore-grower-portal origin/main`
2. **Dry run:** `node archive/grower-portal/restore-grower-portal.mjs`
   It lists every step and writes nothing. If it stops with "not in … any
   more", that spot changed since the removal: restore that piece by hand
   from the tag (step 6).
3. **Restore:** `node archive/grower-portal/restore-grower-portal.mjs --apply`
   This does three things:
   - undoes every bundle edit and source edit, last step first. That includes
     giving the Add grower function (and the self-check sample grower) their
     `portalEnabled: false`, `portalAccessCode: ''`, `portalPinSet: false`
     fields back. Growers added while the portal was off stay without the
     fields, which is fine: switching a grower on in Growers → Grower Portal
     sets them;
   - copies the files under `archive/grower-portal/app-work/` and `docs/` back
     to the same paths at the repository root;
   - deletes `app-work/scripts/patch-main-remove-grower-portal.mjs` and its
     edit list, so they don't take the portal out again.
4. **Check it**, in `app-work`:
   - `node scripts/patch-main-portal-security.mjs` should print only
     "already applied" lines.
   - Then run `npm test` and `npm run lint`.
   - Start the app and check Growers → Grower Portal and Company & access →
     Grower Portal. Publish, then open the LAN link on a phone on the same
     Wi-Fi.
5. **Tidy up:** delete `archive/grower-portal/`, or keep it, and remove
   `desktopSecurity.test.cjs`'s "not wired into the app" and archive tests.
   Then commit.
6. **By hand, if a step can't be undone:**
   - Compare with the tag: `git diff grower-portal-last-wired -- <path>`.
   - Copy a file as it was: `git show grower-portal-last-wired:<path> > <path>`.
   - `git checkout grower-portal-last-wired -- <path>` also works, but it
     drops later changes to that file.

Before turning it on again, read `docs/grower-portal-security.md`. The LAN
link is plain HTTP, and the hosted-portal plan is the long-term replacement.
