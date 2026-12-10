#!/bin/bash
# macOS release: build, sign (Developer ID, from tauri.conf.json), notarize, staple, then make the
# .dmg and the updater archive from the stapled app. Usage: scripts/release-mac.sh [out-dir]
# Needs: keychain profile "exo-notary" (notarytool) and the updater key in ~/.tauri.
set -euo pipefail
cd "$(dirname "$0")/.."
V=$(node -p "require('./package.json').version")
OUT=${1:-$HOME/Downloads/ExoIPtools-$V}
APP=src-tauri/target/release/bundle/macos/ExoIPtools.app
ID="Developer ID Application: Yan Hordashevskyy (RU5B5M38AJ)"
export TAURI_SIGNING_PRIVATE_KEY=$HOME/.tauri/exotools-updater.key TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
unset VITE_SHOTS
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"

notarize() {
  xcrun notarytool submit "$1" --keychain-profile exo-notary --wait | tee "$TMP/notary.log" | tail -3
  grep -q "status: Accepted" "$TMP/notary.log"
}

npx tauri build --bundles app
codesign --verify --deep --strict "$APP"
ditto -c -k --keepParent "$APP" "$TMP/app.zip"
notarize "$TMP/app.zip"
xcrun stapler staple "$APP"

# The updater archive Tauri made has the app without the notarization ticket: make it again.
TAR="$OUT/ExoIPtools_${V}_aarch64.app.tar.gz"
COPYFILE_DISABLE=1 tar -czf "$TAR" -C "$(dirname "$APP")" ExoIPtools.app
env -u TAURI_SIGNING_PRIVATE_KEY npx tauri signer sign -f "$TAURI_SIGNING_PRIVATE_KEY" "$TAR" >/dev/null

mkdir "$TMP/dmg"; ditto "$APP" "$TMP/dmg/ExoIPtools.app"; ln -s /Applications "$TMP/dmg/Applications"
DMG="$OUT/ExoIPtools_${V}_aarch64.dmg"
hdiutil create -quiet -volname ExoIPtools -srcfolder "$TMP/dmg" -format UDZO -ov "$DMG"
codesign --force --timestamp --sign "$ID" "$DMG"
notarize "$DMG"
xcrun stapler staple "$DMG"
spctl -a -vv "$APP"
spctl -a -vv -t open --context context:primary-signature "$DMG"
ls -la "$OUT"
