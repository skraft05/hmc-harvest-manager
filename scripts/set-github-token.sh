#!/bin/bash
# Save a GitHub token so Help → Updates works while the repo is private.
set -euo pipefail
TOKEN_FILE="$HOME/Library/Application Support/hmc-harvest-manager/github-token.txt"
mkdir -p "$(dirname "$TOKEN_FILE")"

echo "Create a fine-grained token at:"
echo "  https://github.com/settings/tokens?type=beta"
echo "Repository: skraft05/hmc-harvest-manager"
echo "Permission: Contents → Read-only"
echo ""
if [ -n "${1:-}" ]; then
  TOKEN="$1"
else
  read -r -s -p "Paste GitHub token (input hidden): " TOKEN
  echo ""
fi
TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
if [ -z "$TOKEN" ]; then
  echo "No token entered."
  exit 1
fi
printf '%s\n' "$TOKEN" > "$TOKEN_FILE"
chmod 600 "$TOKEN_FILE"
echo "Saved → $TOKEN_FILE"
echo "Quit and reopen HMC Harvest Manager, then Help → Updates → Check for updates."
