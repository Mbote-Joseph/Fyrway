#!/usr/bin/env bash
# Signed universal release APK + AAB -> release-artifacts/. Key: see docs/signing.md.
set -euo pipefail
cd "$(dirname "$0")/../client" && bash scripts/build-android-release.sh
