#!/usr/bin/env bash
# Apple Silicon DMG -> release-artifacts/Fyrway-macOS-arm64.dmg.
# Uses Developer ID + notarization when CSC_*/APPLE_* env vars are set (docs/release.md); otherwise a local test build.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/desktop" && npm run dist:mac
mkdir -p "$ROOT/release-artifacts" && cp release/Fyrway-macOS-arm64.dmg "$ROOT/release-artifacts/"
lipo -archs release/mac-arm64/Fyrway.app/Contents/MacOS/Fyrway 2>/dev/null || true
