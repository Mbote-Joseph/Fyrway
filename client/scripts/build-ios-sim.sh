#!/usr/bin/env bash
# Builds Fyrway for the iOS Simulator, installs and launches it, and saves a screenshot.
#   SIM_ID  simulator UDID (default: first available "iPhone 16 Plus")
#   FYRWAY_WEB_DIR  use an existing web build instead of running `ng build`
set -euo pipefail
export LANG=en_US.UTF-8
CLIENT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$CLIENT"
if [ -z "${FYRWAY_WEB_DIR:-}" ]; then npx ng build --configuration production; fi
npx cap sync ios
ruby scripts/ios-configure.rb
SIM_ID="${SIM_ID:-$(xcrun simctl list devices available | grep -m1 'iPhone 16 Plus' | grep -oE '[0-9A-F-]{36}')}"
DD="${DERIVED_DATA:-$CLIENT/ios/build-sim}"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$SIM_ID" -derivedDataPath "$DD" build | grep -E "error:|BUILD (SUCCEEDED|FAILED)"
xcrun simctl boot "$SIM_ID" 2>/dev/null || true
xcrun simctl bootstatus "$SIM_ID" -b >/dev/null
xcrun simctl install "$SIM_ID" "$DD/Build/Products/Debug-iphonesimulator/App.app"
xcrun simctl launch "$SIM_ID" app.fyrway.mobile
sleep 8
mkdir -p "$CLIENT/../docs/screenshots"
xcrun simctl io "$SIM_ID" screenshot "$CLIENT/../docs/screenshots/ios-launch.png"
