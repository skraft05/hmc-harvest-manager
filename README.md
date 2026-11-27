# Simple Harvest

Full desktop app. Current Mac release line: **1.20.36**.

## Help → Updates

GitHub Releases: `https://api.github.com/repos/skraft05/hmc-harvest-manager/releases`

Filebin feeds (`hmc-kfd-updates`, `hmc-kraft-kfd`) are retired.

## Mac build

`release-1.20.36/HMC-Harvest-Manager-1.20.36-mac.zip`

```bash
./scripts/install-mac.sh
./scripts/publish-github-release.sh
```

## Names

The app is shown as **Simple Harvest**. Some internal names stay as they were so existing installs and
their saved data keep working: the GitHub repo (`hmc-harvest-manager`), the saved-data folder
(`hmc-harvest-manager`), the bundle id, the update feed, and the `.app` and folder names inside the
Mac update zip.
