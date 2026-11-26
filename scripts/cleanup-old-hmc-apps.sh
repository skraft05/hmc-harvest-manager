#!/bin/bash
# Keep ONLY HMC Harvest Manager 1.20.37 as the real app.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEEP="$ROOT/release-1.20.37/HMC_Harvest_Manager_Desktop/HMC Harvest Manager (Apple Silicon).app"
DEST="/Applications/HMC Harvest Manager.app"

if [ ! -d "$KEEP" ]; then
  echo "Missing keep build: $KEEP"
  exit 1
fi

echo "Removing old copies…"
rm -rf \
  "/Applications/HMC Harvest Manager.app" \
  "/Applications/HMC Harvest Manager (Apple Silicon).app" \
  "/Applications/HMC Harvest Manager (Intel).app" \
  "/Applications/HMC-Harvest-Manager-0-5" \
  "$HOME/Desktop/HMC-Harvest-Manager-0-5" \
  "$HOME/Desktop/HMC Harvest Manager.app" \
  "$HOME/Downloads/HMC_Harvest_Manager_Desktop" \
  "$HOME/Downloads/HMC_Harvest_Manager_Desktop-6" \
  "$HOME/Downloads/HMC-Harvest-Manager-0" \
  "$HOME/Downloads/HMC-Harvest-Manager-0-2" \
  "$HOME/Downloads/HMC-Harvest-Manager-0-3" \
  "$HOME/Downloads/HMC-Harvest-Manager-0-4" \
  "$HOME/Downloads/HMC-Harvest-Manager-0-5" \
  "$HOME/Downloads/HMC-Harvest-Manager-0-6" \
  "$HOME/Downloads/HMC-Harvest-Manager-1.16.0-mac.zip" \
  "$ROOT/release" \
  "$ROOT/release-1.20.36"

echo "Installing the real app → $DEST"
cp -a "$KEEP" "$DEST"
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true

# Keep your grower/load data. Only reset the update feed URL.
mkdir -p "$HOME/Library/Application Support/hmc-harvest-manager"
printf '%s\n' 'https://api.github.com/repos/skraft05/hmc-harvest-manager/releases' \
  > "$HOME/Library/Application Support/hmc-harvest-manager/update-feed-url.txt"

# Green "Keep" Finder tag on the live app only
"$ROOT/scripts/mark-keep.sh" "$DEST"

echo ""
echo "Done. Open ONLY the green / Keep-tagged app:"
echo "  $DEST"
open "$DEST"
echo "Sidebar should show 1.20.37"
echo ""
echo "Still kept for building:"
echo "  $ROOT/release-1.20.37/"
echo "  $ROOT/RELEASE_CHECKLIST.md"
echo "  $ROOT/scripts/"
echo "Your data folder was NOT deleted."
echo "Rule: trash any HMC download without the Keep (green) tag."
