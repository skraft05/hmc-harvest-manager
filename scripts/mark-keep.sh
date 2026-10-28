#!/bin/bash
# Mark the live app in Applications so cleanup is obvious:
#   - Finder tag "Keep"
#   - Green color label
#   - Get Info comment
# Downloads / Desktop copies stay untagged → safe to trash.
set -euo pipefail

DEST="${1:-/Applications/HMC Harvest Manager.app}"

if [ ! -e "$DEST" ]; then
  echo "App not found: $DEST"
  echo "Install first (scripts/install-mac.sh), then run this again."
  exit 1
fi

# Prefer Finder "tag names" (modern macOS). Fall back to label + comment.
mark_with_finder() {
  osascript <<EOF
tell application "Finder"
  set f to (POSIX file "$DEST" as alias)
  try
    set tag names of f to {"Keep"}
  end try
  try
    set label index of f to 6 -- Green
  end try
  try
    set comment of f to "KEEP — current HMC Harvest Manager (open this one only)"
  end try
end tell
EOF
}

# Strip Keep from Desktop/Downloads leftovers (best-effort)
clear_keep_elsewhere() {
  osascript <<'EOF' >/dev/null 2>&1 || true
tell application "Finder"
  set huntFolders to {}
  try
    set end of huntFolders to folder (path to desktop folder)
  end try
  try
    set end of huntFolders to folder (path to downloads folder)
  end try
  repeat with folderRef in huntFolders
    try
      set candidates to (every item of folderRef whose name contains "Harvest" or name contains "HMC")
      repeat with c in candidates
        try
          set oldTags to tag names of c
          set newTags to {}
          repeat with t in oldTags
            if (t as text) is not "Keep" then set end of newTags to (t as text)
          end repeat
          set tag names of c to newTags
        end try
      end repeat
    end try
  end repeat
end tell
EOF
}

clear_keep_elsewhere || true

if mark_with_finder; then
  echo "Marked Keep (green) → $DEST"
else
  echo "Finder tagging failed from this environment."
  echo "Do this once in Finder (takes 5 seconds):"
  echo "  1. Open Applications"
  echo "  2. Select “HMC Harvest Manager”"
  echo "  3. Right-click → Tags → add “Keep” (pick green)"
  echo "  4. File → Get Info → add comment: KEEP — current app"
  exit 1
fi

echo ""
echo "How to clean up later:"
echo "  • KEEP = Applications → HMC Harvest Manager (green / Keep tag)"
echo "  • TRASH = any other HMC zip/app without that tag (Desktop/Downloads)"
