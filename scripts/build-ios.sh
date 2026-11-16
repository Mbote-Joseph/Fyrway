#!/usr/bin/env bash
# iOS simulator build validation. Device/TestFlight builds: scripts/testflight-upload.sh (needs Apple team credentials).
set -euo pipefail
cd "$(dirname "$0")/../client"
if [ -z "${SIM_ID:-}" ] && [ -n "${CI:-}" ]; then
  # CI: compile only, for any available simulator.
  xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    CODE_SIGNING_ALLOWED=NO build | tail -3
else
  bash scripts/build-ios-sim.sh
fi
