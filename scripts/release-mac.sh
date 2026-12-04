#!/bin/bash
# Simple Harvest: build the Mac app and publish the GitHub release in one go.
#
# Run it on the Mac (Terminal). It:
#   1. checks git, node/npm and gh, and says what to install if one is missing
#   2. gets a clean copy of the repo (clone or pull main)
#   3. reads the version from app-work/package.json
#   4. runs npm install
#   5. gets the bundled Python (same one the last release shipped)
#   6. builds the Apple Silicon app and zips it as HMC-Harvest-Manager-<version>-mac.zip
#   7. checks the version inside the built app and zip
#   8. publishes GitHub release v<version> with the zip (or opens the browser to do it by hand)
#   9. only after a successful publish: removes older unzipped HMC_Harvest_Manager_Desktop
#      folders (Downloads and release-*/) and replaces an older app in /Applications with this
#      build (skipped if that app is running). Older zips and everything else are never touched.
#
# Options:
#   --dry-run     print every step without doing anything (cleanup lists what it would remove)
#   --no-publish  build and check the zip, but do not publish (and so do not clean up)
#   --no-cleanup  publish as usual but leave all older copies alone
#   --test-version=X.Y.Z-test
#                 local test build only: stamps that version into the build (package.json and
#                 the sidebar), builds HMC-Harvest-Manager-X.Y.Z-test-mac.zip, and stops. It never
#                 creates a tag, a release or an upload, never cleans up, and never touches
#                 /Applications. The stamp is reverted in the release copy afterwards.
#   --help        show this text
#
# Nothing here prints or changes the saved GitHub token, or touches your HMC data.
# The zip layout matches what Help -> Updates installs:
#   HMC_Harvest_Manager_Desktop/Simple Harvest.app

REPO_SLUG="skraft05/hmc-harvest-manager"
REPO_URL="https://github.com/${REPO_SLUG}.git"
TOKEN_FILE="$HOME/Library/Application Support/hmc-harvest-manager/github-token.txt"
INSTALLED_APP="/Applications/Simple Harvest.app"
# An older copy may still be installed under the previous file name. The Python
# step can reuse that copy. This script does not rename it.
PREVIOUS_APP="/Applications/HMC Harvest Manager.app"
# APP_NAME is what electron-packager builds. It is the .app file name, the
# executable name, CFBundleName, and the Helper app name. Those four stay the
# same string so Electron can find "Simple Harvest Helper". The bundle id is
# passed separately and stays com.electron.hmc-harvest-manager.
# DISPLAY_NAME is written into InfoPlist.strings after the build. See the build step.
APP_NAME="Simple Harvest"
DISPLAY_NAME="Simple Harvest"
PY_TAG="20261013"
PY_VERSION="3.12.15"
PY_ASSET="cpython-${PY_VERSION}+${PY_TAG}-aarch64-apple-darwin-install_only_stripped.tar.gz"
PY_URL="https://github.com/astral-sh/python-build-standalone/releases/download/${PY_TAG}/${PY_ASSET}"

DRY=0
PUBLISH=1
CLEANUP=1
TEST_VERSION=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --no-publish) PUBLISH=0 ;;
    --no-cleanup) CLEANUP=0 ;;
    --test-version=*)
      TEST_VERSION="${arg#--test-version=}"
      if ! printf '%s' "$TEST_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+-test[0-9]*$'; then
        echo "--test-version must look like 1.20.83-test (numbers, then -test): got '$TEST_VERSION'"
        exit 2
      fi
      PUBLISH=0
      CLEANUP=0
      ;;
    -h | --help)
      sed -n '2,31p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (try --help)"
      exit 2
      ;;
  esac
done

REPO_DIR="${HMC_REPO_DIR:-$HOME/hmc-harvest-manager-release}"
SCRIPT_DIR=""
case "${BASH_SOURCE[0]:-}" in
  */*) SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)" ;;
esac

if [ -t 1 ]; then
  BOLD=$'\033[1m'
  RED=$'\033[31m'
  YELLOW=$'\033[33m'
  GREEN=$'\033[32m'
  RESET=$'\033[0m'
else
  BOLD=""
  RED=""
  YELLOW=""
  GREEN=""
  RESET=""
fi

STEP=0
TOTAL_STEPS=9
step() {
  STEP=$((STEP + 1))
  echo ""
  echo "${BOLD}Step ${STEP} of ${TOTAL_STEPS}: $*${RESET}"
}
say() { echo "  $*"; }
ok() { echo "  ${GREEN}OK${RESET} $*"; }
warn() { echo "  ${YELLOW}Note:${RESET} $*"; }
fail() {
  echo ""
  echo "${RED}Stopped:${RESET} $*"
  exit 1
}
plan() { echo "  [dry-run] $*"; }

# Run a command, or only print it in --dry-run mode.
run() {
  if [ "$DRY" = 1 ]; then
    plan "$*"
    return 0
  fi
  "$@"
}

PROBLEMS=""
problem() { PROBLEMS="${PROBLEMS}  - $*"$'\n'; }

TOKEN=""
GH_MODE="none"
CAN_PUBLISH=0

# gh with the right login: its own login, or the saved token file. Never prints the token.
ghx() {
  if [ "$GH_MODE" = token ]; then
    GH_TOKEN="$TOKEN" gh "$@"
  else
    gh "$@"
  fi
}

# git with the token (when we have one) so a private repo can be cloned and fetched.
gitx() {
  if [ -n "$TOKEN" ]; then
    local b64
    b64="$(printf 'x-access-token:%s' "$TOKEN" | base64 | tr -d '\n')"
    GIT_CONFIG_COUNT=1 \
      GIT_CONFIG_KEY_0="http.https://github.com/.extraheader" \
      GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${b64}" \
      GIT_TERMINAL_PROMPT=0 \
      git "$@"
  else
    git "$@"
  fi
}

read_token_file() {
  [ -f "$TOKEN_FILE" ] || return 1
  tr -d '[:space:]' <"$TOKEN_FILE"
}

version_of() {
  node -p 'require(process.argv[1] + "/app-work/package.json").version' "$1" 2>/dev/null
}

if [ -n "$TEST_VERSION" ]; then
  echo "${BOLD}Simple Harvest: Mac TEST build ${TEST_VERSION}${RESET} (local only: no tag, no release, no upload)"
else
  echo "${BOLD}Simple Harvest: Mac release${RESET}"
fi
[ "$DRY" = 1 ] && echo "(dry run: nothing will be changed)"

# ---------------------------------------------------------------- 1. checks
step "Checking this Mac has what it needs"

if [ "$(uname -s)" != "Darwin" ]; then
  if [ "${HMC_ALLOW_NON_MAC:-}" = 1 ] || [ "$DRY" = 1 ]; then
    warn "This is not a Mac. The real build and publish must be run on the Mac."
  else
    fail "This has to be run on the Mac, in the Terminal app."
  fi
fi

if ! git --version >/dev/null 2>&1; then
  problem "git is missing. In Terminal run: xcode-select --install   (then run this again)"
fi
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  problem "Node.js (with npm) is missing. Install the LTS version from https://nodejs.org   (or: brew install node), then run this again"
else
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
  if [ -n "$NODE_MAJOR" ] && [ "$NODE_MAJOR" -lt 18 ] 2>/dev/null; then
    problem "Node.js is too old ($(node -v)). Install the LTS version from https://nodejs.org, then run this again"
  fi
fi
if [ "$(uname -s)" = "Darwin" ] && ! command -v ditto >/dev/null 2>&1; then
  problem "ditto is missing (it ships with macOS), so this does not look like a normal Mac install"
fi

if [ -n "$PROBLEMS" ]; then
  echo ""
  echo "${RED}Please fix these first:${RESET}"
  printf '%s' "$PROBLEMS"
  if [ "$DRY" = 1 ]; then
    echo "  (dry run: continuing anyway to show the steps)"
  else
    exit 1
  fi
fi

if ! command -v gh >/dev/null 2>&1; then
  warn "GitHub's gh tool is not installed. I will build the zip, then open GitHub in your browser so you can attach it by hand."
  say "To let me publish for you next time: brew install gh   (or https://cli.github.com), then: gh auth login"
elif gh auth status >/dev/null 2>&1; then
  GH_MODE="login"
  TOKEN="$(gh auth token 2>/dev/null)"
else
  SAVED="$(read_token_file)"
  if [ -n "$SAVED" ]; then
    GH_MODE="token"
    TOKEN="$SAVED"
  fi
fi

if [ "$GH_MODE" != none ]; then
  PUSH="$(ghx api "repos/${REPO_SLUG}" --jq .permissions.push 2>/dev/null)"
  if [ "$PUSH" = true ]; then
    CAN_PUBLISH=1
    if [ "$GH_MODE" = token ]; then
      ok "gh is not logged in, but the saved GitHub token works and can publish"
    else
      ok "gh is logged in and can publish"
    fi
  else
    if [ "$GH_MODE" = login ] && SAVED="$(read_token_file)" && [ -n "$SAVED" ]; then
      GH_MODE="token"
      TOKEN="$SAVED"
      PUSH="$(ghx api "repos/${REPO_SLUG}" --jq .permissions.push 2>/dev/null)"
      [ "$PUSH" = true ] && CAN_PUBLISH=1
    fi
    if [ "$CAN_PUBLISH" = 1 ]; then
      ok "the saved GitHub token can publish"
    else
      warn "I can read the repo but this GitHub login cannot publish releases. Run: gh auth login   (use the skraft05 account). I will open GitHub in your browser at the end instead."
      GH_MODE="read"
    fi
  fi
fi
[ "$PUBLISH" = 0 ] && say "(--no-publish: the release will not be published)"

# ---------------------------------------------------------------- 2. repo
step "Getting the latest main"

if [ "${HMC_SKIP_GIT:-}" = 1 ]; then
  warn "HMC_SKIP_GIT=1: using $REPO_DIR as it is"
elif [ -d "$REPO_DIR/.git" ]; then
  say "Using the clean release copy: $REPO_DIR (your other copies of the repo are not touched)"
  case "$(git -C "$REPO_DIR" remote get-url origin 2>/dev/null)" in
    *"$REPO_SLUG"*) ;;
    *)
      if [ "$DRY" = 1 ]; then
        plan "stop: $REPO_DIR is not a copy of ${REPO_SLUG}"
      else
        fail "$REPO_DIR is a git folder, but not a copy of ${REPO_SLUG}. Rename or delete that folder and run this again."
      fi
      ;;
  esac
  run gitx -C "$REPO_DIR" fetch --tags --prune origin main || fail "Could not reach GitHub. Check the internet connection and that this Mac can read ${REPO_SLUG} (run: gh auth login)."
  run git -C "$REPO_DIR" checkout -q -B main origin/main
  run git -C "$REPO_DIR" reset -q --hard origin/main
elif [ -e "$REPO_DIR" ]; then
  if [ "$DRY" = 1 ]; then
    plan "stop: $REPO_DIR exists and is not a git folder"
  else
    fail "$REPO_DIR already exists and is not a git folder. Rename or delete it and run this again."
  fi
else
  say "No release copy yet, cloning ${REPO_SLUG} into $REPO_DIR"
  run gitx clone --branch main "$REPO_URL" "$REPO_DIR" || fail "Could not download the repo. It is private: run   gh auth login   (once, with the skraft05 account) or save a token with scripts/set-github-token.sh, then run this again."
fi

if [ "$DRY" = 1 ] && [ ! -f "$REPO_DIR/app-work/package.json" ]; then
  if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/../app-work/package.json" ]; then
    PEEK_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
  else
    PEEK_DIR=""
  fi
else
  PEEK_DIR="$REPO_DIR"
fi

if [ "$DRY" = 0 ]; then
  ok "main is at: $(git -C "$REPO_DIR" log -1 --format='%h %s' 2>/dev/null)"
fi

# ---------------------------------------------------------------- 3. version
step "Reading the version"

TAG_ON_REMOTE=0
TAG_SHA=""
RELEASE_STATE="unknown"
REL_ID=""

VERSION=""
if [ -n "$PEEK_DIR" ]; then
  VERSION="$(version_of "$PEEK_DIR")"
fi
if [ -z "$VERSION" ]; then
  if [ "$DRY" = 1 ]; then
    VERSION="X.Y.Z"
    plan "would read the version from $REPO_DIR/app-work/package.json"
  else
    fail "Could not read the version from $REPO_DIR/app-work/package.json"
  fi
fi
VERSION="$(printf '%s' "$VERSION" | tr -d '[:space:]')"
VERSION="${VERSION#v}"
if [ "$VERSION" != "X.Y.Z" ] && ! printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  fail "The version in package.json looks wrong: '$VERSION' (expected something like 1.20.65)"
fi
TAG="v${VERSION}"
if [ "$VERSION" != "X.Y.Z" ] && ! printf '%s' "$TAG" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
  fail "The release tag looks wrong: '$TAG' (expected something like v1.20.65)"
fi
BASE_VERSION="$VERSION"
if [ -n "$TEST_VERSION" ]; then
  VERSION="$TEST_VERSION"
  TAG="v${VERSION}"
fi
ZIP_NAME="HMC-Harvest-Manager-${VERSION}-mac.zip"
OUT_DIR="$REPO_DIR/release-${VERSION}"
ZIP="$OUT_DIR/$ZIP_NAME"
TITLE="${DISPLAY_NAME} ${VERSION}"
if [ -n "$TEST_VERSION" ]; then
  say "Version: ${BOLD}${VERSION}${RESET} (test build of main, which is ${BASE_VERSION})   zip: ${ZIP_NAME}   (no tag, no release, no upload)"
else
  say "Version: ${BOLD}${VERSION}${RESET}   tag: ${TAG}   zip: ${ZIP_NAME}"
fi

# Test builds: put the test version in the two places the app reads it from
# (package.json and the sidebar string). Reverted after the build, so the release copy
# stays equal to main.
stamp_version() {
  node -e '
    const fs = require("fs")
    const [file, from, to] = process.argv.slice(1)
    const text = fs.readFileSync(file, "utf8")
    if (text.split(from).length !== 2) { console.error("expected exactly one " + from + " in " + file); process.exit(3) }
    fs.writeFileSync(file, text.replace(from, () => to))
  ' "$@"
}

if [ "$DRY" = 0 ]; then
  APP_DIR="$REPO_DIR/app-work"
  INDEX_BUNDLE="$(grep -o 'assets/main-[A-Za-z0-9_-]*\.js' "$APP_DIR/dist/index.html" 2>/dev/null | head -1)"
  if [ -n "$TEST_VERSION" ]; then
    [ -n "$INDEX_BUNDLE" ] && [ -f "$APP_DIR/dist/$INDEX_BUNDLE" ] || fail "Could not find the app's main screen file, so the test version cannot be put in the sidebar. Nothing was built."
    stamp_version "$APP_DIR/package.json" "\"version\": \"${BASE_VERSION}\"" "\"version\": \"${VERSION}\"" || fail "Could not put the test version into package.json. Nothing was built."
    stamp_version "$APP_DIR/dist/$INDEX_BUNDLE" "\`${BASE_VERSION}\`" "\`${VERSION}\`" || fail "Could not put the test version into the sidebar. Nothing was built."
    ok "test version ${VERSION} stamped into package.json and the sidebar (undone after the build)"
  fi
  if [ -n "$INDEX_BUNDLE" ] && [ -f "$APP_DIR/dist/$INDEX_BUNDLE" ]; then
    if grep -qF "\`${VERSION}\`" "$APP_DIR/dist/$INDEX_BUNDLE"; then
      ok "the version shown in the app's sidebar ($VERSION) matches package.json"
    else
      fail "The version shown in the app's sidebar (inside dist/$INDEX_BUNDLE) is not $VERSION, so a release would show the wrong number. Nothing was built. Ask whoever maintains the repo to fix the version, then run this again."
    fi
  else
    warn "Could not find the app's main screen file to check the sidebar version; will check inside the built app instead."
  fi

  LOCAL_HEAD="$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null)"
  REMOTE_MAIN="$(gitx -C "$REPO_DIR" ls-remote origin refs/heads/main 2>/dev/null | cut -f1)"
  if [ -z "$REMOTE_MAIN" ]; then
    fail "Could not ask GitHub what main looks like. Check the internet connection and the GitHub login (gh auth login), then run this again."
  fi
  if [ "$LOCAL_HEAD" != "$REMOTE_MAIN" ]; then
    fail "The copy of main on this Mac (${LOCAL_HEAD:0:7}) is not what GitHub has (${REMOTE_MAIN:0:7}). Run this again; if it keeps happening, delete the folder $REPO_DIR first."
  fi

  TAG_LINES=""
  [ -z "$TEST_VERSION" ] && TAG_LINES="$(gitx -C "$REPO_DIR" ls-remote --tags origin "refs/tags/${TAG}" "refs/tags/${TAG}^{}" 2>/dev/null)"
  TAG_SHA="$(printf '%s\n' "$TAG_LINES" | awk '$2 ~ /\^\{\}$/ {print $1}' | head -1)"
  [ -z "$TAG_SHA" ] && TAG_SHA="$(printf '%s\n' "$TAG_LINES" | awk 'NF {print $1}' | head -1)"
  if [ -n "$TAG_SHA" ]; then
    TAG_ON_REMOTE=1
    if [ "$TAG_SHA" = "$LOCAL_HEAD" ]; then
      say "GitHub already has the tag $TAG, at the current main commit (${TAG_SHA:0:7}). I will reuse it."
    else
      say "GitHub already has the tag $TAG (at ${TAG_SHA:0:7}; main is at ${LOCAL_HEAD:0:7}). I will reuse it if the app code is identical."
    fi
    if git -C "$REPO_DIR" cat-file -e "${TAG_SHA}^{commit}" 2>/dev/null && ! git -C "$REPO_DIR" diff --quiet "$TAG_SHA" HEAD -- app-work electron; then
      fail "The tag $TAG on GitHub points at different app code than main has now, so it cannot be reused. Nothing was built. Raise the version in app-work/package.json (and the sidebar version) first."
    fi
  fi

  if [ "$GH_MODE" != none ] && [ -z "$TEST_VERSION" ]; then
    if REL_ROW="$(ghx api "repos/${REPO_SLUG}/releases?per_page=100" --jq ".[] | select(.tag_name==\"${TAG}\") | [.id,.draft]|@tsv" 2>/dev/null)"; then
      REL_ROW="$(printf '%s\n' "$REL_ROW" | head -1)"
      if [ -n "$REL_ROW" ]; then
        REL_ID="$(printf '%s' "$REL_ROW" | cut -f1)"
        if [ "$(printf '%s' "$REL_ROW" | cut -f2)" = true ]; then RELEASE_STATE="draft"; else RELEASE_STATE="published"; fi
        REL_ASSETS="$(ghx api "repos/${REPO_SLUG}/releases/${REL_ID}" --jq '.assets[].name' 2>/dev/null)"
        if printf '%s\n' "$REL_ASSETS" | grep -qx "$ZIP_NAME"; then
          echo ""
          echo "${GREEN}${BOLD}Nothing to do:${RESET} GitHub release $TAG ($RELEASE_STATE) already has $ZIP_NAME attached."
          echo "  https://github.com/${REPO_SLUG}/releases/tag/${TAG}"
          exit 0
        fi
        say "GitHub already has a $RELEASE_STATE release $TAG, but without $ZIP_NAME. I will build the zip and attach it to that release."
      else
        RELEASE_STATE="none"
      fi
    fi
  fi
else
  [ -n "$TEST_VERSION" ] && plan "put $VERSION into app-work/package.json and the sidebar string for this build only (undone after the build)"
  plan "check the sidebar version inside dist/assets/main-*.js equals $VERSION"
  plan "check main on this Mac equals main on GitHub"
  [ -z "$TEST_VERSION" ] && plan "check whether GitHub already has the tag $TAG or a release (published or draft) for it; if it has the release without the zip, attach the zip to it instead of stopping"
fi

# ---------------------------------------------------------------- 4. npm
step "Installing the app's parts (npm install; takes a minute or two)"
if [ "$DRY" = 1 ]; then
  plan "cd $REPO_DIR/app-work && npm install --no-audit --no-fund"
else
  (cd "$REPO_DIR/app-work" && npm install --no-audit --no-fund </dev/null) || fail "npm install failed. Scroll up for the red error. Check the internet connection and try again."
  PACKAGER="$REPO_DIR/app-work/node_modules/.bin/electron-packager"
  [ -x "$PACKAGER" ] || fail "npm install finished but the Mac packager (electron-packager) is not there. Delete $REPO_DIR/app-work/node_modules and run this again."
  ok "installed"
fi

# ---------------------------------------------------------------- 5. python
step "Getting the bundled Python (used by the scale / serial bridge)"
EXTRAS_DIR="$OUT_DIR/extras"
PY_STAGE="$EXTRAS_DIR/hmc-python"
HAVE_PY=0
if [ "$DRY" = 1 ]; then
  plan "reuse $INSTALLED_APP/Contents/Resources/hmc-python if it is there (or $PREVIOUS_APP, same Python as the last release)"
  plan "otherwise download $PY_ASSET and add pyserial"
else
  rm -rf "$OUT_DIR"
  mkdir -p "$EXTRAS_DIR"
  SRC_PY="$INSTALLED_APP/Contents/Resources/hmc-python"
  if [ ! -x "$SRC_PY/bin/python3" ]; then
    SRC_PY="$PREVIOUS_APP/Contents/Resources/hmc-python"
  fi
  if [ -x "$SRC_PY/bin/python3" ] && file "$SRC_PY/bin/python3.12" 2>/dev/null | grep -q arm64; then
    cp -R "$SRC_PY" "$PY_STAGE" && HAVE_PY=1
    [ "$HAVE_PY" = 1 ] && ok "copied the Python from the app you have installed"
  fi
  if [ "$HAVE_PY" = 0 ]; then
    say "Downloading Python ${PY_VERSION} (about 20 MB)"
    PY_TMP="$(mktemp -d "${TMPDIR:-/tmp}/hmc-python.XXXXXX")"
    if curl -fL --retry 2 -o "$PY_TMP/py.tar.gz" "$PY_URL" </dev/null && tar -xzf "$PY_TMP/py.tar.gz" -C "$PY_TMP" && [ -x "$PY_TMP/python/bin/python3" ]; then
      mv "$PY_TMP/python" "$PY_STAGE"
      if "$PY_STAGE/bin/python3" -m pip install pyserial -q </dev/null >/dev/null 2>&1; then
        ok "added pyserial"
      else
        warn "could not add pyserial here; the app will install it itself the first time it needs it"
      fi
      printf '{\n  "target": "darwin-arm64",\n  "tag": "%s",\n  "pythonVersion": "%s",\n  "asset": "%s",\n  "readyAt": "%s"\n}\n' \
        "$PY_TAG" "$PY_VERSION" "$PY_ASSET" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" >"$PY_STAGE/hmc-python-info.json"
      printf '%s:%s' "$PY_TAG" "$PY_VERSION" >"$PY_STAGE/.hmc-python-ready"
      HAVE_PY=1
      ok "downloaded Python ${PY_VERSION}"
    else
      warn "could not get the bundled Python. The app will still build; it will use the Python on the Mac or download one itself."
    fi
    rm -rf "$PY_TMP"
  fi
fi

# ---------------------------------------------------------------- 6. build
step "Building the Apple Silicon app and the zip (takes a few minutes)"
PACK_DIR="$OUT_DIR/pack"
DESK_DIR="$OUT_DIR/HMC_Harvest_Manager_Desktop"
APP_BUNDLE="${APP_NAME}.app"
if [ "$DRY" = 1 ]; then
  plan "cd $REPO_DIR/app-work && node_modules/.bin/electron-packager . \"$APP_NAME\" --platform=darwin --arch=arm64 --app-bundle-id=com.electron.hmc-harvest-manager --icon=build/icon.icns --out=$PACK_DIR --overwrite [--extra-resource=hmc-python]"
  plan "arrange $DESK_DIR/$APP_BUNDLE + READ ME + Start command"
  plan "Dock and app menu: InfoPlist.strings CFBundleDisplayName/CFBundleName = $DISPLAY_NAME; Info.plist CFBundleDisplayName stays the .app file name; CFBundleName and the executable stay $APP_NAME"
  plan "ditto -c -k --keepParent $DESK_DIR $ZIP"
else
  PACK_ARGS=(. "$APP_NAME" --platform=darwin --arch=arm64 "--app-bundle-id=com.electron.hmc-harvest-manager" "--icon=$REPO_DIR/app-work/build/icon.icns" "--out=$PACK_DIR" --overwrite
    "--ignore=^/vendor($|/)" "--ignore=^/release")
  [ "$HAVE_PY" = 1 ] && PACK_ARGS+=("--extra-resource=$PY_STAGE")
  (cd "$REPO_DIR/app-work" && "$PACKAGER" "${PACK_ARGS[@]}" </dev/null) || fail "The app build failed. Scroll up for the red error. Check the internet connection (it downloads Electron) and try again."

  BUILT_APP="$PACK_DIR/${APP_NAME}-darwin-arm64/${APP_NAME}.app"
  [ -d "$BUILT_APP" ] || fail "The build finished but the app is not where expected: $BUILT_APP"

  mkdir -p "$DESK_DIR"
  mv "$BUILT_APP" "$DESK_DIR/$APP_BUNDLE"
  PLIST_BUDDY=/usr/libexec/PlistBuddy
  PLIST="$DESK_DIR/$APP_BUNDLE/Contents/Info.plist"
  # The Dock name is the localized CFBundleDisplayName in
  # Contents/Resources/<lang>.lproj/InfoPlist.strings. The app menu uses the
  # localized CFBundleName in that same file. Finder uses those strings only
  # when Info.plist CFBundleDisplayName equals the .app file name. The file
  # is Simple Harvest.app, so that plist name is Simple Harvest too.
  #
  # Do not change Info.plist CFBundleName or CFBundleExecutable. Electron 37
  # reads CFBundleName from the unlocalized infoDictionary (not
  # InfoPlist.strings) and looks for Contents/Frameworks/<that name> Helper.app.
  # The packager names that helper from APP_NAME ("Simple Harvest Helper").
  # Setting CFBundleName to a different string makes ElectronMain LOG(FATAL)
  # ("Unable to find helper app") and the process dies (brk 0) before any
  # window. Do not codesign, strip, or change the linker flags. The linker
  # ad-hoc signature on the main executable (flags 0x20002) stays.
  if [ -x "$PLIST_BUDDY" ]; then
    BUNDLE_FILE_NAME="${APP_BUNDLE%.app}"
    "$PLIST_BUDDY" -c "Set :CFBundleDisplayName $BUNDLE_FILE_NAME" "$PLIST" || fail "Could not keep CFBundleDisplayName equal to the .app file name."
    if "$PLIST_BUDDY" -c "Print :LSHasLocalizedDisplayName" "$PLIST" >/dev/null 2>&1; then
      "$PLIST_BUDDY" -c "Set :LSHasLocalizedDisplayName true" "$PLIST" || fail "Could not mark the display name as localized."
    else
      "$PLIST_BUDDY" -c "Add :LSHasLocalizedDisplayName bool true" "$PLIST" || fail "Could not mark the display name as localized."
    fi
    GOT_NAME="$("$PLIST_BUDDY" -c "Print :CFBundleName" "$PLIST" 2>/dev/null || true)"
    GOT_EXEC="$("$PLIST_BUDDY" -c "Print :CFBundleExecutable" "$PLIST" 2>/dev/null || true)"
    GOT_ID="$("$PLIST_BUDDY" -c "Print :CFBundleIdentifier" "$PLIST" 2>/dev/null || true)"
    [ "$GOT_NAME" = "$APP_NAME" ] || fail "CFBundleName must stay '$APP_NAME' so Electron can find its Helper apps (it is '$GOT_NAME')."
    [ "$GOT_EXEC" = "$APP_NAME" ] || fail "CFBundleExecutable must stay '$APP_NAME' (it is '$GOT_EXEC')."
    [ "$GOT_ID" = "com.electron.hmc-harvest-manager" ] || fail "The bundle id must stay com.electron.hmc-harvest-manager (it is '$GOT_ID')."
    [ -x "$DESK_DIR/$APP_BUNDLE/Contents/MacOS/$APP_NAME" ] || fail "The Mac executable must stay named '$APP_NAME'."
    RES_DIR="$DESK_DIR/$APP_BUNDLE/Contents/Resources"
    mkdir -p "$RES_DIR/en.lproj" "$RES_DIR/Base.lproj"
    # Replace every localization. Electron ships en.lproj/InfoPlist.strings
    # with CFBundleName "Electron". Once the file name matches, Finder would
    # show that unless we overwrite it.
    STRINGS_TEXT=$(printf '%s\n' \
      "CFBundleDisplayName = \"${DISPLAY_NAME}\";" \
      "CFBundleName = \"${DISPLAY_NAME}\";")
    STRINGS_WRITTEN=0
    for lproj in "$RES_DIR"/*.lproj; do
      [ -d "$lproj" ] || continue
      printf '%s\n' "$STRINGS_TEXT" | iconv -f UTF-8 -t UTF-16 >"$lproj/InfoPlist.strings" \
        || fail "Could not write the Dock name into $lproj/InfoPlist.strings"
      STRINGS_WRITTEN=1
    done
    [ "$STRINGS_WRITTEN" = 1 ] || fail "No localization folder for the Dock name."
  else
    fail "PlistBuddy is missing, so the Dock name cannot be set."
  fi
  # Leave the bundle unsigned. electron-packager does not sign it.
  # Quarantine is stripped when the app is installed.
  printf '%s %s (Apple Silicon desktop).\n' "$DISPLAY_NAME" "$VERSION" >"$DESK_DIR/READ ME — Desktop App.txt"
  cat >"$DESK_DIR/Start Simple Harvest.command" <<EOF
#!/bin/bash
set -u
HERE="\$(cd "\$(dirname "\$0")" && pwd)"
open "\$HERE/${APP_BUNDLE}"
EOF
  chmod +x "$DESK_DIR/Start Simple Harvest.command"

  rm -f "$ZIP"
  if command -v ditto >/dev/null 2>&1; then
    ditto -c -k --keepParent "$DESK_DIR" "$ZIP" || fail "Could not make the zip."
  else
    (cd "$OUT_DIR" && zip -qry "$ZIP_NAME" HMC_Harvest_Manager_Desktop) || fail "Could not make the zip."
  fi
  [ -s "$ZIP" ] || fail "The zip is empty or missing: $ZIP"
  ok "built $ZIP ($(du -h "$ZIP" | cut -f1))"
  if [ -n "$TEST_VERSION" ]; then
    git -C "$REPO_DIR" checkout -q -- app-work/package.json "app-work/dist/$INDEX_BUNDLE" || warn "could not undo the test version in $REPO_DIR; the next run resets it anyway"
  fi
fi

# ---------------------------------------------------------------- 7. verify
step "Checking the zip and the version inside the built app"
if [ "$DRY" = 1 ]; then
  plan "unzip the zip to a temp folder and read CFBundleShortVersionString, Resources/app/package.json and the sidebar version; all must equal $VERSION"
  plan "check the zip has HMC_Harvest_Manager_Desktop/$APP_BUNDLE and the bundled Python"
  plan "check CFBundleName and CFBundleExecutable and Contents/MacOS stay $APP_NAME, Info.plist CFBundleDisplayName equals the .app file name, and en.lproj/InfoPlist.strings names the Dock and menu $DISPLAY_NAME"
else
  VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/hmc-verify.XXXXXX")"
  remove_verify_dir() { [ -n "${VERIFY_DIR:-}" ] && rm -rf "$VERIFY_DIR"; return 0; }
  trap remove_verify_dir EXIT
  if command -v ditto >/dev/null 2>&1; then
    ditto -x -k "$ZIP" "$VERIFY_DIR"
  else
    unzip -q "$ZIP" -d "$VERIFY_DIR"
  fi
  V_APP="$VERIFY_DIR/HMC_Harvest_Manager_Desktop/$APP_BUNDLE"
  [ -d "$V_APP" ] || fail "The zip does not contain HMC_Harvest_Manager_Desktop/$APP_BUNDLE, so Help -> Updates would not accept it."

  PLIST="$V_APP/Contents/Info.plist"
  if [ -x /usr/libexec/PlistBuddy ]; then
    PLIST_VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$PLIST" 2>/dev/null)"
  else
    PLIST_VERSION="$(grep -A1 CFBundleShortVersionString "$PLIST" | tail -1 | sed 's/.*<string>\(.*\)<\/string>.*/\1/')"
  fi
  [ "$PLIST_VERSION" = "$VERSION" ] || fail "The built app says it is version '$PLIST_VERSION', not $VERSION. Not publishing."
  ok "the app's own version is $PLIST_VERSION"

  if [ -x /usr/libexec/PlistBuddy ]; then
    V_DISPLAY="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleDisplayName' "$PLIST" 2>/dev/null)"
    V_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleName' "$PLIST" 2>/dev/null)"
    V_EXEC="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$PLIST" 2>/dev/null)"
  else
    V_DISPLAY="$(grep -A1 '<key>CFBundleDisplayName</key>' "$PLIST" | tail -1 | sed -n 's/.*<string>\(.*\)<\/string>.*/\1/p')"
    V_NAME="$(grep -A1 '<key>CFBundleName</key>' "$PLIST" | tail -1 | sed -n 's/.*<string>\(.*\)<\/string>.*/\1/p')"
    V_EXEC="$(grep -A1 '<key>CFBundleExecutable</key>' "$PLIST" | tail -1 | sed -n 's/.*<string>\(.*\)<\/string>.*/\1/p')"
  fi
  if [ -x /usr/libexec/PlistBuddy ]; then
    V_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$PLIST" 2>/dev/null)"
  else
    V_ID="$(grep -A1 '<key>CFBundleIdentifier</key>' "$PLIST" | tail -1 | sed -n 's/.*<string>\(.*\)<\/string>.*/\1/p')"
  fi
  [ "$V_NAME" = "$APP_NAME" ] || fail "CFBundleName is '$V_NAME', not '$APP_NAME'. Not publishing."
  [ "$V_EXEC" = "$APP_NAME" ] || fail "CFBundleExecutable is '$V_EXEC', not '$APP_NAME'. Not publishing."
  [ "$V_ID" = "com.electron.hmc-harvest-manager" ] || fail "The bundle id is '$V_ID', not com.electron.hmc-harvest-manager. Not publishing."
  [ "$V_DISPLAY" = "${APP_BUNDLE%.app}" ] || fail "CFBundleDisplayName is '$V_DISPLAY', not the .app file name, so the Dock would show the file name. Not publishing."
  [ -x "$V_APP/Contents/MacOS/$APP_NAME" ] || fail "The Mac executable is not named '$APP_NAME'. Not publishing."
  V_STRINGS="$V_APP/Contents/Resources/en.lproj/InfoPlist.strings"
  [ -f "$V_STRINGS" ] || fail "Missing en.lproj/InfoPlist.strings, so the Dock would show the file name. Not publishing."
  V_STRINGS_TEXT="$(iconv -f UTF-16 -t UTF-8 "$V_STRINGS" 2>/dev/null || iconv -f UTF-16LE -t UTF-8 "$V_STRINGS")"
  printf '%s\n' "$V_STRINGS_TEXT" | grep -q "CFBundleDisplayName = \"${DISPLAY_NAME}\";" \
    || fail "The localized Dock name is not ${DISPLAY_NAME}. Not publishing."
  printf '%s\n' "$V_STRINGS_TEXT" | grep -q "CFBundleName = \"${DISPLAY_NAME}\";" \
    || fail "The localized menu name is not ${DISPLAY_NAME}. Not publishing."
  ok "Dock and app menu name is ${DISPLAY_NAME}; the .app file and executable stay ${APP_NAME}"

  PKG_VERSION="$(node -p 'require(process.argv[1] + "/Contents/Resources/app/package.json").version' "$V_APP" 2>/dev/null)"
  [ "$PKG_VERSION" = "$VERSION" ] || fail "The package.json inside the built app says '$PKG_VERSION', not $VERSION. Not publishing."

  BUILT_BUNDLE="$V_APP/Contents/Resources/app/dist/$INDEX_BUNDLE"
  if [ -n "$INDEX_BUNDLE" ] && [ -f "$BUILT_BUNDLE" ]; then
    grep -qF "\`${VERSION}\`" "$BUILT_BUNDLE" || fail "The sidebar in the built app does not show $VERSION. Not publishing."
    ok "the sidebar in the built app shows $VERSION"
  else
    warn "could not find the sidebar file inside the built app to check the number"
  fi

  if [ -x "$V_APP/Contents/Resources/hmc-python/bin/python3" ]; then
    ok "bundled Python is inside the app"
  else
    warn "the app has no bundled Python (it will use the Python on the Mac or download one)"
  fi
  if command -v codesign >/dev/null 2>&1 && ! codesign --verify --deep "$V_APP" >/dev/null 2>&1; then
    warn "macOS says the app signature is not valid. An unsigned local build usually still opens (right-click, Open the first time)."
  fi
  rm -rf "$PACK_DIR" "$EXTRAS_DIR" "$DESK_DIR"
fi

# ---------------------------------------------------------------- 8. publish
step "Publishing GitHub release $TAG"
NOTES="${HMC_RELEASE_NOTES:-$TITLE for Apple Silicon Macs. In the app: Help → Updates → Check for updates.}"

manual_publish() {
  local url
  echo ""
  echo "  ${BOLD}Finish it by hand on GitHub.${RESET} The tag is exactly (small v, no spaces):  ${BOLD}${TAG}${RESET}"
  echo "  Zip to attach: $ZIP"
  echo "  (The zip is also shown in Finder, and GitHub's page opens in your browser.)"
  echo ""
  if [ "$RELEASE_STATE" = published ] || [ "$RELEASE_STATE" = draft ]; then
    url="https://github.com/${REPO_SLUG}/releases/tag/${TAG}"
    echo "  GitHub already has release ${TAG} (${RELEASE_STATE}), so you only need to add the zip to it:"
    echo "    1. On the page that opens, click the pencil button (Edit) at the top right."
    echo "    2. Drag ${ZIP_NAME} from Finder into the box that says 'Attach binaries by dropping them here'."
    echo "    3. Wait until the upload bar finishes."
    if [ "$RELEASE_STATE" = draft ]; then
      echo "    4. Click the green 'Publish release' button."
    else
      echo "    4. Click the green 'Update release' button."
    fi
  else
    url="https://github.com/${REPO_SLUG}/releases/new"
    echo "  On the page that opens ('New release'):"
    if [ "$TAG_ON_REMOTE" = 1 ]; then
      echo "    1. Click 'Choose a tag'. The tag ${TAG} already exists: click ${TAG} in the list."
    else
      echo "    1. Click 'Choose a tag', type   ${TAG}   then click the line 'Create new tag: ${TAG} on publish'."
    fi
    echo "    2. Leave the target as 'main'."
    echo "    3. In 'Release title' type:   ${TITLE}"
    echo "    4. Drag ${ZIP_NAME} from Finder into the box that says 'Attach binaries by dropping them here'. Wait until the upload bar finishes."
    echo "    5. Leave 'Set as a pre-release' and 'Create a discussion' unticked, then click the green 'Publish release' button."
    echo ""
    echo "  If GitHub says a release for ${TAG} already exists, open"
    echo "    https://github.com/${REPO_SLUG}/releases/tag/${TAG}"
    echo "  click the pencil (Edit), attach the zip, and click 'Update release' (or 'Publish release')."
  fi
  if [ "$DRY" = 1 ]; then
    plan "open \"$url\"   and   open -R \"$ZIP\""
  else
    open "$url" 2>/dev/null || echo "  Open: $url"
    open -R "$ZIP" 2>/dev/null || true
  fi
}

publish_with_gh() {
  local commit tag_ok=0 rc
  commit="$(git -C "$REPO_DIR" rev-parse HEAD)"
  if [ "$TAG_ON_REMOTE" = 1 ]; then
    tag_ok=1
  elif ghx api -X POST "repos/${REPO_SLUG}/git/refs" -f "ref=refs/tags/${TAG}" -f "sha=${commit}" >/dev/null 2>&1; then
    ok "created the tag ${TAG} on GitHub at ${commit:0:7}"
    TAG_ON_REMOTE=1
    tag_ok=1
  else
    warn "could not create the tag myself; GitHub will create it from main when the release is made"
  fi

  if [ "$RELEASE_STATE" = published ] || [ "$RELEASE_STATE" = draft ]; then
    ghx release upload "$TAG" "$ZIP" --repo "$REPO_SLUG" --clobber </dev/null
    rc=$?
    if [ "$rc" = 0 ] && [ "$RELEASE_STATE" = draft ]; then
      ghx release edit "$TAG" --repo "$REPO_SLUG" --draft=false </dev/null
      rc=$?
    fi
  elif [ "$tag_ok" = 1 ]; then
    ghx release create "$TAG" "$ZIP" --repo "$REPO_SLUG" --verify-tag --title "$TITLE" --notes "$NOTES" </dev/null
    rc=$?
  else
    ghx release create "$TAG" "$ZIP" --repo "$REPO_SLUG" --target main --title "$TITLE" --notes "$NOTES" </dev/null
    rc=$?
  fi

  if [ "$rc" != 0 ]; then
    warn "gh could not finish the release (the message above says why)."
    manual_publish
    return
  fi
  RELEASE_URL="$(ghx release view "$TAG" --repo "$REPO_SLUG" --json url --jq .url 2>/dev/null)"
  ASSET_NAMES="$(ghx release view "$TAG" --repo "$REPO_SLUG" --json assets --jq '.assets[].name' 2>/dev/null)"
  if printf '%s\n' "$ASSET_NAMES" | grep -qx "$ZIP_NAME"; then
    echo ""
    echo "${GREEN}${BOLD}Published ${TAG} with ${ZIP_NAME}.${RESET}  ${RELEASE_URL}"
    PUBLISHED_OK=1
  else
    warn "I could not see $ZIP_NAME attached to the release. Check: ${RELEASE_URL:-https://github.com/${REPO_SLUG}/releases}"
  fi
}

PUBLISHED_OK=0
if [ -n "$TEST_VERSION" ]; then
  say "Skipped: this is a local test build. No tag, no release, no upload."
  [ "$DRY" = 0 ] && say "The zip is here: $ZIP"
elif [ "$PUBLISH" = 0 ]; then
  say "Skipped (--no-publish)."
  [ "$DRY" = 0 ] && say "The zip is here: $ZIP"
elif [ "$DRY" = 1 ]; then
  plan "make sure the tag $TAG exists on GitHub (create it at the main commit if not)"
  plan "gh release create $TAG $ZIP --repo $REPO_SLUG --verify-tag --title \"$TITLE\" --notes ...   (or, if the release already exists without the zip: gh release upload $TAG $ZIP --clobber, and publish it if it is a draft)"
  plan "if gh is missing or cannot publish: open the GitHub release page and reveal the zip in Finder, with step-by-step clicks"
elif [ "$CAN_PUBLISH" = 1 ]; then
  publish_with_gh
else
  manual_publish
fi

# ---------------------------------------------------------------- 9. clean up
# BEGIN cleanup functions (kept together so they can be tested on their own)
APPS_DIR="${HMC_APPLICATIONS_DIR:-/Applications}"
DOWNLOADS_DIR="${HMC_DOWNLOADS_DIR:-$HOME/Downloads}"
DESKTOP_FOLDER_NAME="HMC_Harvest_Manager_Desktop"
CLEANUP_REMOVED=0

is_version() { printf '%s' "$1" | grep -Eq '^[0-9]+(\.[0-9]+)*$'; }

# Succeeds when version $1 is older than version $2.
version_lt() {
  local IFS=. a b n i x y
  a=($1)
  b=($2)
  n=${#a[@]}
  [ "${#b[@]}" -gt "$n" ] && n=${#b[@]}
  i=0
  while [ "$i" -lt "$n" ]; do
    x=${a[$i]:-0}
    y=${b[$i]:-0}
    x=$((10#$x))
    y=$((10#$y))
    [ "$x" -lt "$y" ] && return 0
    [ "$x" -gt "$y" ] && return 1
    i=$((i + 1))
  done
  return 1
}

# Prints CFBundleShortVersionString of the app bundle $1; fails if it cannot be read.
bundle_version() {
  local plist="$1/Contents/Info.plist" v=""
  [ -f "$plist" ] || return 1
  if [ -x /usr/libexec/PlistBuddy ]; then
    v="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist" 2>/dev/null)"
  fi
  if [ -z "$v" ]; then
    v="$(grep -A1 '<key>CFBundleShortVersionString</key>' "$plist" 2>/dev/null | tail -1 | sed -n 's/.*<string>\(.*\)<\/string>.*/\1/p')"
  fi
  v="$(printf '%s' "$v" | tr -d '[:space:]')"
  [ -n "$v" ] || return 1
  printf '%s' "$v"
}

# Succeeds when any process was started from inside the app bundle $1. If the process list
# cannot be read, assume it is running (so nothing is replaced on a guess).
app_running() {
  local procs
  procs="$(ps -axo command= 2>/dev/null)" || return 0
  [ -n "$procs" ] || return 0
  printf '%s\n' "$procs" | grep -qF "$1/Contents/"
}

# Removes the folder $1 (never a symlink), or only prints it in --dry-run mode.
remove_path() {
  local p="$1" why="$2"
  [ -n "$p" ] && [ -d "$p" ] && [ ! -L "$p" ] || return 1
  if [ "$DRY" = 1 ]; then
    plan "would remove: $p ($why)"
  elif rm -rf "$p"; then
    echo "  ${GREEN}Removed:${RESET} $p ($why)"
  else
    warn "could not remove $p"
    return 1
  fi
  CLEANUP_REMOVED=$((CLEANUP_REMOVED + 1))
}

# Unzipped HMC_Harvest_Manager_Desktop folders from earlier builds, in Downloads and in
# the release-*/ folders. $1 = version of the new build.
clean_desktop_folders() {
  local new_ver="$1" d app v fallback rel running
  for d in "$DOWNLOADS_DIR/$DESKTOP_FOLDER_NAME" "$REPO_DIR"/release-*/"$DESKTOP_FOLDER_NAME"; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    [ "$(basename "$d")" = "$DESKTOP_FOLDER_NAME" ] || continue
    fallback=""
    case "$d" in
      "$REPO_DIR"/release-*/*)
        rel="${d#"$REPO_DIR"/release-}"
        fallback="${rel%%/*}"
        ;;
    esac
    v=""
    running=0
    for app in "$d"/*.app; do
      [ -d "$app" ] || continue
      [ -n "$v" ] || v="$(bundle_version "$app")"
      app_running "$app" && running=1
    done
    [ -n "$v" ] || v="$fallback"
    if ! is_version "$v"; then
      say "Kept: $d (could not tell which version it is)"
    elif ! version_lt "$v" "$new_ver"; then
      say "Kept: $d (version $v is not older than $new_ver)"
    elif [ "$running" = 1 ]; then
      warn "Kept: $d (version $v) because the app inside it is running. Quit it and run the cleanup again."
    elif [ -n "$(find "$d" -iname '*.xlsx' 2>/dev/null | head -1)" ]; then
      warn "Kept: $d (version $v) because it contains .xlsx files, which are never removed. Move them out and run the cleanup again."
    else
      remove_path "$d" "unzipped build $v, older than $new_ver"
    fi
  done
}

# Replaces the app bundle $1 with a copy of $2, keeping $1's name. The old copy is only
# deleted once the new one is in place.
replace_app() {
  local target="$1" src="$2" old_ver="$3" new_ver="$4" tmp bak tags
  if [ "$DRY" = 1 ]; then
    plan "would replace: $target (version $old_ver) with the new build $new_ver, same name"
    CLEANUP_REMOVED=$((CLEANUP_REMOVED + 1))
    return 0
  fi
  tmp="${target%.app}.hmc-new"
  bak="${target%.app}.hmc-old"
  rm -rf "$tmp" "$bak"
  if command -v ditto >/dev/null 2>&1; then
    ditto "$src" "$tmp" || { rm -rf "$tmp"; warn "could not copy the new app to $APPS_DIR. The old one was left as it is."; return 1; }
  else
    cp -R "$src" "$tmp" || { rm -rf "$tmp"; warn "could not copy the new app to $APPS_DIR. The old one was left as it is."; return 1; }
  fi
  mv "$target" "$bak" || { rm -rf "$tmp"; warn "could not move the old $target aside. The old one was left as it is."; return 1; }
  if ! mv "$tmp" "$target"; then
    mv "$bak" "$target"
    rm -rf "$tmp"
    warn "could not put the new app in place. The old one was restored."
    return 1
  fi
  if command -v xattr >/dev/null 2>&1; then
    tags="$(xattr -px com.apple.metadata:_kMDItemUserTags "$bak" 2>/dev/null | tr -d ' \n')"
    [ -z "$tags" ] || xattr -wx com.apple.metadata:_kMDItemUserTags "$tags" "$target" 2>/dev/null || true
  fi
  rm -rf "$bak"
  echo "  ${GREEN}Removed:${RESET} the old copy of $target (version $old_ver)"
  echo "  ${GREEN}Installed:${RESET} $target (version $new_ver)"
  CLEANUP_REMOVED=$((CLEANUP_REMOVED + 1))
}

# HMC app bundles in the Applications folder. $1 = freshly unzipped new app, $2 = its version.
clean_applications() {
  local new_src="$1" new_ver="$2" app v have_current=0 target="" i
  local old_apps=() old_vers=()
  for app in "$APPS_DIR"/"$APP_NAME"*.app; do
    [ -d "$app" ] && [ ! -L "$app" ] || continue
    if ! v="$(bundle_version "$app")" || ! is_version "$v"; then
      say "Kept: $app (could not read its version from Info.plist)"
    elif version_lt "$v" "$new_ver"; then
      old_apps[${#old_apps[@]}]="$app"
      old_vers[${#old_vers[@]}]="$v"
    else
      have_current=1
      say "Kept: $app (version $v is not older than $new_ver)"
    fi
  done
  [ "${#old_apps[@]}" -gt 0 ] || { say "Nothing older than $new_ver in $APPS_DIR."; return 0; }

  i=0
  while [ "$i" -lt "${#old_apps[@]}" ]; do
    if app_running "${old_apps[$i]}"; then
      warn "Skipped: ${old_apps[$i]} (version ${old_vers[$i]}) is running. Quit Simple Harvest, then run the cleanup again. Nothing in $APPS_DIR was changed."
      return 0
    fi
    i=$((i + 1))
  done

  if [ "$have_current" = 0 ]; then
    if [ "$DRY" = 0 ] && [ ! -d "$new_src" ]; then
      warn "The new app is not available to install, so the old app in $APPS_DIR was left as it is."
      return 0
    fi
    i=0
    while [ "$i" -lt "${#old_apps[@]}" ]; do
      [ -n "$target" ] || target="${old_apps[$i]}"
      [ "${old_apps[$i]}" = "$APPS_DIR/$APP_BUNDLE" ] && target="${old_apps[$i]}"
      i=$((i + 1))
    done
  fi

  i=0
  while [ "$i" -lt "${#old_apps[@]}" ]; do
    if [ "${old_apps[$i]}" = "$target" ]; then
      replace_app "${old_apps[$i]}" "$new_src" "${old_vers[$i]}" "$new_ver"
    else
      remove_path "${old_apps[$i]}" "version ${old_vers[$i]}, older than $new_ver"
    fi
    i=$((i + 1))
  done
}

# $1 = freshly unzipped new app (empty in a dry run), $2 = the new version.
cleanup_old_copies() {
  local new_src="$1" new_ver="$2" z
  if ! is_version "$new_ver"; then
    plan "the new version is not known in a dry run, so older copies cannot be told apart. What exists now:"
    for z in "$DOWNLOADS_DIR/$DESKTOP_FOLDER_NAME" "$REPO_DIR"/release-*/"$DESKTOP_FOLDER_NAME" "$APPS_DIR"/"$APP_NAME"*.app; do
      [ -d "$z" ] && [ ! -L "$z" ] && plan "would check (removed only if older than the new build): $z"
    done
    return 0
  fi
  clean_desktop_folders "$new_ver"
  clean_applications "$new_src" "$new_ver"
  say "Kept: $ZIP (the newest zip, as a backup). Zips and .xlsx files are never removed; ~/Library/Application Support is never touched."
  [ "$DRY" = 0 ] || say "(dry run: that zip is only built in a real run)"
  if [ "$CLEANUP_REMOVED" = 0 ]; then
    say "Nothing older found, nothing removed."
  elif [ "$DRY" = 0 ]; then
    ok "cleanup done: $CLEANUP_REMOVED older copy/copies removed or replaced"
  fi
}
# END cleanup functions

step "Cleaning up older copies"
if [ -n "$TEST_VERSION" ]; then
  say "Skipped: this is a test build. Older copies and /Applications were left alone."
elif [ "$CLEANUP" = 0 ]; then
  say "Skipped (--no-cleanup). Older copies were left alone."
elif [ "$PUBLISH" = 0 ]; then
  say "Skipped: --no-publish, so nothing was published. Older copies were left alone."
elif [ "$DRY" = 1 ]; then
  plan "after a successful publish only (never after a failed or manual one), this would clean up:"
  cleanup_old_copies "" "$VERSION"
elif [ "$PUBLISHED_OK" = 1 ]; then
  cleanup_old_copies "$V_APP" "$VERSION"
else
  say "Skipped: the release was not confirmed as published by this script, so older copies were left alone (your last working copy is safe). After you finish publishing by hand, you can tidy up by running this script again."
fi

echo ""
echo "${BOLD}Done.${RESET}"
if [ "$DRY" = 1 ]; then
  echo "  (dry run: nothing was changed)"
elif [ "$PUBLISHED_OK" = 1 ]; then
  echo "  On the Mac: open Simple Harvest, then Help → Updates → Check for updates, and accept ${VERSION}."
else
  echo "  Zip: $ZIP"
fi
