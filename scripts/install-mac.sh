#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DST="/Applications/HMC Harvest Manager.app"
FEED_FILE="$HOME/Library/Application Support/hmc-harvest-manager/update-feed-url.txt"
FEED_URL="https://api.github.com/repos/skraft05/hmc-harvest-manager/releases"

# Prefer newest mac zip under release-*
ZIP="$(ls -1 "$ROOT"/release-*/HMC-Harvest-Manager-*-mac.zip 2>/dev/null | sort -V | tail -1 || true)"
if [ -z "${ZIP}" ] || [ ! -f "$ZIP" ]; then
  echo "No HMC-Harvest-Manager-*-mac.zip found under $ROOT/release-*/"
  exit 1
fi

TMP="$(mktemp -d /tmp/hmc-install.XXXXXX)"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

echo "Installing from: $ZIP"
ditto -x -k "$ZIP" "$TMP"
APP_SRC="$(find "$TMP" -maxdepth 3 -name 'HMC Harvest Manager*.app' -type d | head -1 || true)"
if [ -z "${APP_SRC}" ] || [ ! -d "$APP_SRC" ]; then
  echo "Zip did not contain an .app"
  exit 1
fi

rm -rf "$APP_DST"
cp -a "$APP_SRC" "$APP_DST"
xattr -dr com.apple.quarantine "$APP_DST" 2>/dev/null || true
mkdir -p "$(dirname "$FEED_FILE")"
printf '%s\n' "$FEED_URL" > "$FEED_FILE"

"$ROOT/scripts/mark-keep.sh" "$APP_DST" || true
osascript -e 'tell application "Finder" to set label index of (POSIX file "/Applications/HMC Harvest Manager.app" as alias) to 6' >/dev/null 2>&1 || true

echo "Installed → $APP_DST (Finder green label)"
echo "If Help → Updates shows HTTP 404, run: $ROOT/scripts/set-github-token.sh"
open "$APP_DST"
