#!/usr/bin/env bash
# Builds desktop/build/icon.icns from the brand macOS appiconset PNGs (brand/App_Icons/macOS).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$HERE/../brand/App_Icons/macOS/Assets.xcassets/AppIcon.appiconset"
OUT="$HERE/build/icon.icns"
TMP="$(mktemp -d)/Fyrway.iconset"
mkdir -p "$TMP" "$HERE/build"
for s in 16 32 128 256 512; do
  cp "$SRC/Fyrway-mac-${s}@1x.png" "$TMP/icon_${s}x${s}.png"
  cp "$SRC/Fyrway-mac-${s}@2x.png" "$TMP/icon_${s}x${s}@2x.png"
done
iconutil -c icns "$TMP" -o "$OUT"
rm -rf "$(dirname "$TMP")"
echo "wrote $OUT"
