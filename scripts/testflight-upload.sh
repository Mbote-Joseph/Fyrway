#!/usr/bin/env bash
# Archive the iOS app and upload to App Store Connect / TestFlight.
# Requires: Apple Developer Program team with App Store distribution, an App Store Connect API key
# (APPLE_API_KEY_BASE64 = base64 of the .p8, APPLE_API_KEY_ID, APPLE_API_ISSUER) and APPLE_TEAM_ID.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for v in APPLE_API_KEY_BASE64 APPLE_API_KEY_ID APPLE_API_ISSUER APPLE_TEAM_ID; do
  [ -n "${!v:-}" ] || { echo "Missing $v — TestFlight upload is blocked (see docs/release.md)."; exit 1; }
done
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
KEY="$TMP/AuthKey_${APPLE_API_KEY_ID}.p8"; echo "$APPLE_API_KEY_BASE64" | base64 --decode > "$KEY"
AUTH=(-allowProvisioningUpdates -authenticationKeyPath "$KEY" -authenticationKeyID "$APPLE_API_KEY_ID" -authenticationKeyIssuerID "$APPLE_API_ISSUER")
cd "$ROOT/client/ios/App"
PROJ=(-project App.xcodeproj); [ -d App.xcworkspace ] && PROJ=(-workspace App.xcworkspace)
xcodebuild "${PROJ[@]}" -scheme App -configuration Release -destination 'generic/platform=iOS' \
  -archivePath "$TMP/Fyrway.xcarchive" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic "${AUTH[@]}" archive
cat > "$TMP/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>${APPLE_TEAM_ID}</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$TMP/Fyrway.xcarchive" -exportOptionsPlist "$TMP/ExportOptions.plist" -exportPath "$TMP/export" "${AUTH[@]}"
echo "Uploaded. Add testers in App Store Connect → TestFlight, then paste the verified invitation link into README.md."
