#!/usr/bin/env bash
# Post-publication verification: resolve download links, compare checksums, confirm exact asset names.
# Usage: scripts/verify-release.sh OWNER/REPO [TAG]
set -euo pipefail
REPO="$1"; TAG="${2:-}"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
BASE="https://github.com/$REPO/releases/latest/download"
[ -n "$TAG" ] && case "$TAG" in *-beta*|*-rc*|*-alpha*) BASE="https://github.com/$REPO/releases/download/$TAG";; esac
cd "$WORK"
for f in Fyrway-Android.apk Fyrway-macOS-arm64.dmg SHA256SUMS.txt; do
  code=$(curl -sSL -o "$f" -w '%{http_code}' "$BASE/$f")
  [ "$code" = 200 ] || { echo "FAIL: $BASE/$f -> HTTP $code"; exit 1; }
  echo "OK   $BASE/$f ($(wc -c < "$f") bytes)"
done
grep -E 'Fyrway-Android.apk|Fyrway-macOS-arm64.dmg' SHA256SUMS.txt > expected.txt
if command -v sha256sum >/dev/null; then sha256sum -c expected.txt; else shasum -a 256 -c expected.txt; fi
# Every release link in the README must resolve.
README="$(cd "$(dirname "$0")/.." && pwd)/README.md"
grep -oE "https://github.com/$REPO/releases[^) \"]*" "$README" | sort -u | while read -r url; do
  code=$(curl -sSL -o /dev/null -w '%{http_code}' "$url"); [ "$code" = 200 ] || { echo "FAIL README link $url -> $code"; exit 1; }
  echo "OK   README link $url"
done
echo "Release verification passed."
