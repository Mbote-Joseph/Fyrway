#!/usr/bin/env bash
# Regenerates Fyrway splash screens (Ink #211725 + stacked "Dark" logo) for Android and iOS.
set -euo pipefail
CLIENT="$(cd "$(dirname "$0")/.." && pwd)"
LOGO="$CLIENT/../brand/Logos/Fyrway_Stacked_Dark.png"
BG="#211725"
BIN="$(mktemp -d)/make-splash"
xcrun swiftc -O "$CLIENT/scripts/make-splash.swift" -o "$BIN"
RES="$CLIENT/android/app/src/main/res"
gen() { "$BIN" "$1" "$2" "$3" "$BG" "$LOGO" 0.42; }
# Android legacy splash (portrait/landscape per density) — same sizes as the Capacitor template
gen "$RES/drawable/splash.png" 480 320
for d in mdpi:320:480 hdpi:480:800 xhdpi:720:1280 xxhdpi:960:1600 xxxhdpi:1280:1920; do
  IFS=: read -r name pw ph <<<"$d"
  gen "$RES/drawable-port-$name/splash.png" "$pw" "$ph"
  gen "$RES/drawable-land-$name/splash.png" "$ph" "$pw"
done
# iOS storyboard splash image (2732² universal, 1x/2x/3x share one file in the Capacitor template)
IOS="$CLIENT/ios/App/App/Assets.xcassets/Splash.imageset"
if [ -d "$IOS" ]; then
  for f in "$IOS"/*.png; do gen "$f" 2732 2732; done
fi
echo "splash screens regenerated"
