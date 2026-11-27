/**
 * macOS in-place update: checks that the running .app can be replaced, and
 * builds the detached shell script that swaps the bundle and reopens the app.
 *
 * The script runs after the app has quit, so nothing can show its errors:
 * it writes everything to a log, never deletes the old bundle before the new
 * one is in place, and always reopens whichever bundle ends up installed.
 */
'use strict'

const fs = require('fs')
const path = require('path')

const UPDATE_FAILED_ARG = '--hmc-update-failed'

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`
}

/**
 * Throws (before the app quits) when macOS will not let this process replace
 * the bundle: App Translocation, a folder it cannot write, or App Management.
 */
function assertAppReplaceable(currentApp) {
  if (currentApp.includes('/AppTranslocation/')) {
    throw new Error(
      'macOS is running this copy of Simple Harvest from a temporary read-only location, so it cannot update itself. ' +
        'Quit it, drag Simple Harvest into Applications with Finder, open it from there, and try the update again.',
    )
  }
  const probes = [
    path.join(path.dirname(currentApp), `.hmc-update-probe-${process.pid}`),
    path.join(currentApp, 'Contents', `.hmc-update-probe-${process.pid}`),
  ]
  for (const probe of probes) {
    try {
      fs.writeFileSync(probe, '')
      fs.unlinkSync(probe)
    } catch (e) {
      const code = e && e.code ? e.code : e instanceof Error ? e.message : 'error'
      throw new Error(
        `macOS will not let Simple Harvest replace ${currentApp} (${code}). ` +
          'Open System Settings → Privacy & Security → App Management and turn on Simple Harvest, then try again. ' +
          'Or install the new version by hand from the release zip.',
      )
    }
  }
}

/**
 * @param {{ appDst: string, appSrc: string, pid: number, logFile: string, tmpRoot: string }} o
 *
 * The script strips the download quarantine flag and does not sign the bundle.
 * Electron 37 on macOS 26 and later aborts at ElectronMain with SIGTRAP
 * (brk 0) before the window opens when the app was ad-hoc sealed with
 * codesign --force --deep. That seal is what made the signed build quit on launch.
 */
function buildInstallScript({ appDst, appSrc, pid, logFile, tmpRoot }) {
  return `#!/bin/bash
APP_DST=${shellQuote(appDst)}
APP_SRC=${shellQuote(appSrc)}
OLD_PID=${Number.isInteger(pid) && pid > 1 ? pid : ''}
LOG=${shellQuote(logFile)}
TMP_ROOT=${shellQuote(tmpRoot)}
mkdir -p "$(dirname "$LOG")"
exec >>"$LOG" 2>&1
echo "[$(date)] update: $APP_SRC -> $APP_DST"

for _ in $(seq 1 60); do
  [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null || break
  sleep 0.5
done

NAME="$(basename "$APP_DST")"
WORK="$(dirname "$APP_DST")/.hmc-update-$$"
STAGE="$WORK/new/$NAME"
BACKUP="$WORK/old/$NAME"
OK=0
if mkdir -p "$WORK/new" "$WORK/old" && ditto "$APP_SRC" "$STAGE"; then
  xattr -cr "$STAGE" || true
  if mv "$APP_DST" "$BACKUP"; then
    if mv "$STAGE" "$APP_DST"; then
      OK=1
    else
      echo "could not move the new app into place; restoring the old one"
      mv "$BACKUP" "$APP_DST" || echo "RESTORE FAILED: old app is at $BACKUP"
    fi
  else
    echo "could not move the old app aside"
  fi
else
  echo "could not copy the new app next to $APP_DST"
fi

if [ "$OK" = 1 ]; then
  rm -rf "$WORK"
  echo "installed"
  open "$APP_DST"
else
  [ -d "$BACKUP" ] || rm -rf "$WORK"
  echo "update failed; reopening the current version"
  open "$APP_DST" --args ${UPDATE_FAILED_ARG}
fi
rm -rf "$TMP_ROOT"
`
}

module.exports = {
  UPDATE_FAILED_ARG,
  assertAppReplaceable,
  buildInstallScript,
}
