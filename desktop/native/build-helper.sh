#!/usr/bin/env bash
# Builds desktop/build-out/FyrwayReminders.app (arm64) from native/FyrwayReminders.
# Signing: FYRWAY_HELPER_IDENTITY (or CSC_NAME) if set, otherwise ad-hoc ("-").
# electron-builder re-signs it with the app identity when packaging a signed build.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$HERE/native/FyrwayReminders"
OUT="$HERE/build-out/FyrwayReminders.app"
IDENTITY="${FYRWAY_HELPER_IDENTITY:-${CSC_NAME:-${FYRWAY_MAC_IDENTITY:--}}}"
[ -f "$HERE/build/icon.icns" ] || bash "$HERE/scripts/make-icns.sh"
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"
xcrun swiftc -O -swift-version 5 \
  -target arm64-apple-macos13.0 \
  -framework AppKit -framework UserNotifications \
  "$SRC/main.swift" -o "$OUT/Contents/MacOS/FyrwayReminders"
cp "$SRC/Info.plist" "$OUT/Contents/Info.plist"
cp "$HERE/build/icon.icns" "$OUT/Contents/Resources/AppIcon.icns"
cp "$HERE/../client/public/sounds/fyrway_reminder.wav" "$OUT/Contents/Resources/fyrway_reminder.wav"
printf 'APPL????' > "$OUT/Contents/PkgInfo"
codesign --force --timestamp=none --options runtime \
  --entitlements "$SRC/FyrwayReminders.entitlements" \
  --identifier app.fyrway.desktop.reminders \
  --sign "$IDENTITY" "$OUT"
codesign --verify --strict --verbose=2 "$OUT"
lipo -archs "$OUT/Contents/MacOS/FyrwayReminders"
echo "built $OUT (identity: $IDENTITY)"
