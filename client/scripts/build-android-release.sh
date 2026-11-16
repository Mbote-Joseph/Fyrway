#!/usr/bin/env bash
# Builds the signed universal release APK (+ AAB) and copies them to release-artifacts/.
#   FYRWAY_KEYSTORE_PROPERTIES  path to keystore.properties (default ~/.fyrway-signing/keystore.properties)
#   FYRWAY_WEB_DIR              use an existing web build instead of running `ng build`
set -euo pipefail
CLIENT="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$CLIENT/.."
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BT="$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)"
cd "$CLIENT"
if [ -z "${FYRWAY_WEB_DIR:-}" ]; then npx ng build --configuration production; fi
npx cap sync android
(cd android && ./gradlew --no-daemon assembleRelease bundleRelease)
mkdir -p "$ROOT/release-artifacts"
cp android/app/build/outputs/apk/release/app-release.apk "$ROOT/release-artifacts/Fyrway-Android.apk"
cp android/app/build/outputs/bundle/release/app-release.aab "$ROOT/release-artifacts/Fyrway-Android.aab"
"$BT/apksigner" verify --print-certs -v "$ROOT/release-artifacts/Fyrway-Android.apk" | grep -E "Verified using v[23] scheme|certificate SHA-256"
"$BT/aapt2" dump badging "$ROOT/release-artifacts/Fyrway-Android.apk" | grep -E "^package|sdkVersion"
(cd "$ROOT/release-artifacts" && shasum -a 256 Fyrway-Android.apk Fyrway-Android.aab)
