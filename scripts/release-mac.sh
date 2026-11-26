#!/bin/bash
# HMC Harvest Manager: build the Mac app and publish the GitHub release in one go.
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
#
# Options:
#   --dry-run     print every step without doing anything
#   --no-publish  build and check the zip, but do not publish
#   --help        show this text
#
# Nothing here prints or changes the saved GitHub token, or touches your HMC data.
# The zip layout matches what Help -> Updates installs:
#   HMC_Harvest_Manager_Desktop/HMC Harvest Manager (Apple Silicon).app

REPO_SLUG="skraft05/hmc-harvest-manager"
REPO_URL="https://github.com/${REPO_SLUG}.git"
TOKEN_FILE="$HOME/Library/Application Support/hmc-harvest-manager/github-token.txt"
INSTALLED_APP="/Applications/HMC Harvest Manager.app"
APP_NAME="HMC Harvest Manager"
PY_TAG="20261013"
PY_VERSION="3.12.15"
PY_ASSET="cpython-${PY_VERSION}+${PY_TAG}-aarch64-apple-darwin-install_only_stripped.tar.gz"
PY_URL="https://github.com/astral-sh/python-build-standalone/releases/download/${PY_TAG}/${PY_ASSET}"

DRY=0
PUBLISH=1
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --no-publish) PUBLISH=0 ;;
    -h | --help)
      sed -n '2,22p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'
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
TOTAL_STEPS=8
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
  node -p "require('$1/app-work/package.json').version" 2>/dev/null
}

echo "${BOLD}HMC Harvest Manager: Mac release${RESET}"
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
if [ "$VERSION" != "X.Y.Z" ] && ! printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  fail "The version in package.json looks wrong: '$VERSION' (expected something like 1.20.65)"
fi
TAG="v${VERSION}"
ZIP_NAME="HMC-Harvest-Manager-${VERSION}-mac.zip"
OUT_DIR="$REPO_DIR/release-${VERSION}"
ZIP="$OUT_DIR/$ZIP_NAME"
TITLE="HMC Harvest Manager ${VERSION}"
say "Version: ${BOLD}${VERSION}${RESET}   tag: ${TAG}   zip: ${ZIP_NAME}"

if [ "$DRY" = 0 ]; then
  APP_DIR="$REPO_DIR/app-work"
  INDEX_BUNDLE="$(grep -o 'assets/main-[A-Za-z0-9_-]*\.js' "$APP_DIR/dist/index.html" 2>/dev/null | head -1)"
  if [ -n "$INDEX_BUNDLE" ] && [ -f "$APP_DIR/dist/$INDEX_BUNDLE" ]; then
    if grep -qF "\`${VERSION}\`" "$APP_DIR/dist/$INDEX_BUNDLE"; then
      ok "the version shown in the app's sidebar ($VERSION) matches package.json"
    else
      fail "The version shown in the app's sidebar (inside dist/$INDEX_BUNDLE) is not $VERSION, so a release would show the wrong number. Nothing was built. Ask whoever maintains the repo to fix the version, then run this again."
    fi
  else
    warn "Could not find the app's main screen file to check the sidebar version; will check inside the built app instead."
  fi

  if [ "$CAN_PUBLISH" = 1 ] || [ "$GH_MODE" = read ]; then
    if ghx release view "$TAG" --repo "$REPO_SLUG" >/dev/null 2>&1; then
      fail "GitHub already has a release $TAG. A version can never be reused. Nothing was built. To ship new changes, raise the version in app-work/package.json (and the sidebar version) first."
    fi
  fi
else
  plan "check the sidebar version inside dist/assets/main-*.js equals $VERSION"
  plan "check GitHub has no release $TAG yet"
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
  plan "reuse $INSTALLED_APP/Contents/Resources/hmc-python if it is there (same Python as the last release)"
  plan "otherwise download $PY_ASSET and add pyserial"
else
  rm -rf "$OUT_DIR"
  mkdir -p "$EXTRAS_DIR"
  SRC_PY="$INSTALLED_APP/Contents/Resources/hmc-python"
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
APP_BUNDLE="${APP_NAME} (Apple Silicon).app"
if [ "$DRY" = 1 ]; then
  plan "cd $REPO_DIR/app-work && node_modules/.bin/electron-packager . \"$APP_NAME\" --platform=darwin --arch=arm64 --out=$PACK_DIR --overwrite [--extra-resource=hmc-python]"
  plan "arrange $DESK_DIR/$APP_BUNDLE + READ ME + Start command"
  plan "ditto -c -k --keepParent $DESK_DIR $ZIP"
else
  PACK_ARGS=(. "$APP_NAME" --platform=darwin --arch=arm64 "--out=$PACK_DIR" --overwrite
    "--ignore=^/vendor($|/)" "--ignore=^/release")
  [ "$HAVE_PY" = 1 ] && PACK_ARGS+=("--extra-resource=$PY_STAGE")
  (cd "$REPO_DIR/app-work" && "$PACKAGER" "${PACK_ARGS[@]}" </dev/null) || fail "The app build failed. Scroll up for the red error. Check the internet connection (it downloads Electron) and try again."

  BUILT_APP="$PACK_DIR/${APP_NAME}-darwin-arm64/${APP_NAME}.app"
  [ -d "$BUILT_APP" ] || fail "The build finished but the app is not where expected: $BUILT_APP"

  mkdir -p "$DESK_DIR"
  mv "$BUILT_APP" "$DESK_DIR/$APP_BUNDLE"
  printf '%s %s (Apple Silicon desktop).\n' "$APP_NAME" "$VERSION" >"$DESK_DIR/READ ME — Desktop App.txt"
  cat >"$DESK_DIR/Start HMC Harvest Manager.command" <<'EOF'
#!/bin/bash
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
open "$HERE/HMC Harvest Manager (Apple Silicon).app"
EOF
  chmod +x "$DESK_DIR/Start HMC Harvest Manager.command"

  rm -f "$ZIP"
  if command -v ditto >/dev/null 2>&1; then
    ditto -c -k --keepParent "$DESK_DIR" "$ZIP" || fail "Could not make the zip."
  else
    (cd "$OUT_DIR" && zip -qry "$ZIP_NAME" HMC_Harvest_Manager_Desktop) || fail "Could not make the zip."
  fi
  [ -s "$ZIP" ] || fail "The zip is empty or missing: $ZIP"
  ok "built $ZIP ($(du -h "$ZIP" | cut -f1))"
fi

# ---------------------------------------------------------------- 7. verify
step "Checking the zip and the version inside the built app"
if [ "$DRY" = 1 ]; then
  plan "unzip the zip to a temp folder and read CFBundleShortVersionString, Resources/app/package.json and the sidebar version; all must equal $VERSION"
  plan "check the zip has HMC_Harvest_Manager_Desktop/$APP_BUNDLE and the bundled Python"
else
  VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/hmc-verify.XXXXXX")"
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

  PKG_VERSION="$(node -p "require('$V_APP/Contents/Resources/app/package.json').version" 2>/dev/null)"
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
  rm -rf "$VERIFY_DIR" "$PACK_DIR" "$EXTRAS_DIR" "$DESK_DIR"
fi

# ---------------------------------------------------------------- 8. publish
step "Publishing GitHub release $TAG"
NOTES="${HMC_RELEASE_NOTES:-$TITLE for Apple Silicon Macs. In the app: Help → Updates → Check for updates.}"

manual_publish() {
  echo ""
  echo "  Finish it by hand on GitHub:"
  echo "    Tag:    $TAG"
  echo "    Title:  $TITLE"
  echo "    Attach: $ZIP"
  echo "    Then press Publish release (not draft)."
  local url title_enc
  title_enc="$(printf '%s' "$TITLE" | sed 's/ /%20/g')"
  url="https://github.com/${REPO_SLUG}/releases/new?tag=${TAG}&title=${title_enc}"
  if [ "$DRY" = 1 ]; then
    plan "open \"$url\"   and   open -R \"$ZIP\""
  else
    open "$url" 2>/dev/null || echo "  Open: $url"
    open -R "$ZIP" 2>/dev/null || true
  fi
}

if [ "$PUBLISH" = 0 ]; then
  say "Skipped (--no-publish)."
  [ "$DRY" = 0 ] && say "The zip is here: $ZIP"
elif [ "$DRY" = 1 ]; then
  plan "gh release create $TAG $ZIP --repo $REPO_SLUG --title \"$TITLE\" --target <main commit> --notes ..."
  plan "if gh is missing or not logged in: open the GitHub new-release page and reveal the zip in Finder"
elif [ "$CAN_PUBLISH" = 1 ]; then
  COMMIT="$(git -C "$REPO_DIR" rev-parse HEAD)"
  if ghx release create "$TAG" "$ZIP" --repo "$REPO_SLUG" --target "$COMMIT" --title "$TITLE" --notes "$NOTES" </dev/null; then
    RELEASE_URL="$(ghx release view "$TAG" --repo "$REPO_SLUG" --json url --jq .url 2>/dev/null)"
    ASSET_NAMES="$(ghx release view "$TAG" --repo "$REPO_SLUG" --json assets --jq '.assets[].name' 2>/dev/null)"
    if printf '%s\n' "$ASSET_NAMES" | grep -qx "$ZIP_NAME"; then
      echo ""
      echo "${GREEN}${BOLD}Published ${TAG}.${RESET}  ${RELEASE_URL}"
    else
      warn "the release was created but I could not see $ZIP_NAME attached. Check: ${RELEASE_URL:-https://github.com/${REPO_SLUG}/releases}"
    fi
  else
    warn "gh could not create the release."
    manual_publish
  fi
else
  manual_publish
fi

echo ""
echo "${BOLD}Done.${RESET}"
if [ "$DRY" = 1 ]; then
  echo "  (dry run: nothing was changed)"
elif [ "$PUBLISH" = 1 ] && [ "$CAN_PUBLISH" = 1 ]; then
  echo "  On the Mac: open HMC Harvest Manager, then Help → Updates → Check for updates, and accept ${VERSION}."
else
  echo "  Zip: $ZIP"
fi
