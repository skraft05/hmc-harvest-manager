# HMC Harvest Manager

Kraft Family Dairies office app. Mac updates are published as GitHub Releases.

## Help → Updates

The Mac menu is **Help → Updates**. It reads the GitHub Releases API for this repository:

`https://api.github.com/repos/skraft05/hmc-harvest-manager/releases`

The previous feed, `https://filebin.net/hmc-kfd-updates`, is expired (HTTP 404). The app refuses that host. Filebin bins are temporary, so they are not the update feed.

A Mac update is a non-draft, non-prerelease release whose tag is a version (`v0.2.0`) and whose assets include a Mac `.zip` or `.dmg`. `electron-builder.yml` publishes those assets, including `latest-mac.yml`, to GitHub Releases.

The one-time Mac install is the 0.1.0 reboot package:

https://github.com/skraft05/hmc-harvest-manager/releases/download/v0.1.0/HMC-Harvest-Manager-0.1.0-mac.zip

Unzip it, move `HMC Harvest Manager.app` to Applications, then clear the download quarantine once:

```bash
xattr -dr com.apple.quarantine "/Applications/HMC Harvest Manager.app"
```

Open the app. It checks this repository’s GitHub Releases and shows the confirmed TSP743II sample-label settings. Node for Apple silicon and Intel is inside the app. A newer release with a higher version tag and a Mac `.zip` or `.dmg` shows a Download update button.

```bash
npm test
npm run check-updates
npm run package:mac
```

## Star TSP743II sample label

Confirmed settings live in `src/printer/tsp743iiSampleLabel.js` and are checked with `npm run confirm-printer`.

| Setting | Confirmed value |
| --- | --- |
| Model | TSP743II (TSP700II series) |
| Emulation | Star Line, DIP 1-1 ON |
| Resolution | 203 dpi (8 dots/mm) |
| Sensor adjust DIP 1-4 | ON (normal). OFF is only the temporary calibration mode |
| Backing | 79.5 ± 0.5 mm |
| Print width | 72 mm |
| Black mark | On the back, PCS ≥ 0.90, 5 ± 1 mm in the feed direction, ≥ 15 mm wide |
| Black mark detect | Memory switch 1-8 Valid. Self-test: `<1> 8 = Black Mark Detect : Valid` |
| Pitch | 100 mm (tack-label range is 35–300 mm) |
| Label length | 76.2 mm (3 in), inside the 30–295 mm tack-label range |
| Top margin | 14 mm minimum |
| Bottom margin | 6 mm (3 mm + pitch × 3%) |
| Feed print area | 80 mm |
| Cut | Command `d`, n = 2 or 3, at the center of the black mark. Nudge with MSW2 |
| Print start | Memory switch 9 left at default |
| Near-end | Horizontal, memory switch A-9 OFF (countertop) |
| Paper | 0.065–0.15 mm thick, roll diameter ≤ 100 mm |

Sources: TSP700II Hardware Manual sections 10–11, Star FAQ 3005 / 3008 / 3011, and the TSP743II spec sheet print widths.
