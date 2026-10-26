#!/bin/bash
# Double-click launcher for the HMC Harvest Manager reboot build.
# macOS runs this as the app executable. Paths are based on this file, not the working directory.
set -u

MACOS_DIR="$(cd "$(dirname "$0")" && pwd)"
RESOURCES="$(cd "$MACOS_DIR/../Resources" && pwd)"
APP_DIR="$RESOURCES/app"
LOG_DIR="$HOME/Library/Logs/HMC Harvest Manager"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/reboot.log"

arch_name="$(uname -m)"
case "$arch_name" in
  arm64) BUNDLED="$RESOURCES/node/darwin-arm64/bin/node" ;;
  x86_64) BUNDLED="$RESOURCES/node/darwin-x64/bin/node" ;;
  *) BUNDLED="" ;;
esac

if [[ -n "$BUNDLED" && -x "$BUNDLED" ]]; then
  NODE="$BUNDLED"
elif command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
else
  osascript -e 'display alert "HMC Harvest Manager" message "This Mac needs the bundled Node runtime or Node.js 20 or newer installed from nodejs.org."' >/dev/null 2>&1 || true
  exit 1
fi

# Pass the message through a file so quotes and line breaks stay intact.
dialog() {
  local message="$1"
  local button_list="$2"
  local message_file
  message_file="$(mktemp)"
  printf '%s' "$message" > "$message_file"
  osascript - "$message_file" "$button_list" <<'APPLESCRIPT'
on run argv
  set messageFile to item 1 of argv
  set buttonList to item 2 of argv
  set msg to read POSIX file messageFile
  set AppleScript's text item delimiters to ","
  set buttons to text items of buttonList
  set AppleScript's text item delimiters to ""
  try
    set picked to display dialog msg buttons buttons default button 1 with title "HMC Harvest Manager"
    return button returned of picked
  on error number -128
    return "Quit"
  end try
end run
APPLESCRIPT
  local status=$?
  rm -f "$message_file"
  return $status
}

while true; do
  JSON="$("$NODE" "$APP_DIR/scripts/reboot-status.js" 2>>"$LOG_FILE")" || {
    osascript -e 'display alert "HMC Harvest Manager" message "The update check failed. See ~/Library/Logs/HMC Harvest Manager/reboot.log."' >/dev/null 2>&1 || true
    printf '%s\n' "$JSON" >> "$LOG_FILE"
    exit 1
  }
  printf '%s\n' "$JSON" >> "$LOG_FILE"
  SUMMARY="$(printf '%s' "$JSON" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const j=JSON.parse(s); process.stdout.write(j.summary)})')"
  UPDATE="$(printf '%s' "$JSON" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const j=JSON.parse(s); process.stdout.write(j.updateAvailable ? "yes" : "no")})')"
  DOWNLOAD="$(printf '%s' "$JSON" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const j=JSON.parse(s); process.stdout.write(j.downloadUrl || "")})')"

  if [[ "$UPDATE" == "yes" && -n "$DOWNLOAD" ]]; then
    BUTTONS="Download update,Check again,Quit"
  else
    BUTTONS="Check again,Quit"
  fi

  CHOICE="$(dialog "$SUMMARY" "$BUTTONS" 2>>"$LOG_FILE" || true)"
  case "$CHOICE" in
    "Download update")
      open "$DOWNLOAD"
      ;;
    "Check again")
      ;;
    *)
      exit 0
      ;;
  esac
done
