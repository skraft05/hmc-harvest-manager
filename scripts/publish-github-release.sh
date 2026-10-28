#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ZIP="$ROOT/release-1.20.38/HMC-Harvest-Manager-1.20.38-mac.zip"
TAG=v1.20.38
GH="${ROOT}/bin/gh"
test -f "$ZIP"
echo "Publish this zip on GitHub:"
echo "  $ZIP"
echo "Open: https://github.com/skraft05/hmc-harvest-manager/releases/new?tag=$TAG"
echo "Title: HMC Harvest Manager 1.20.38"
echo "Attach the zip, then Publish release."
if [ -x "$GH" ] && "$GH" auth status >/dev/null 2>&1; then
  "$GH" release create "$TAG" "$ZIP" \
    --repo skraft05/hmc-harvest-manager \
    --title "HMC Harvest Manager 1.20.38" \
    --notes "Payment calendar invites (10 days before payout due). Settlements → Create payment calendar invites / Save .ics folder. Company & Access → Payment office emails."
else
  open "https://github.com/skraft05/hmc-harvest-manager/releases/new?tag=$TAG" 2>/dev/null || true
  open -R "$ZIP" 2>/dev/null || true
fi
