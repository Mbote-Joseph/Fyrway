# Signing and release credentials

Signing material never lives in the repository (`.gitignore` blocks `*.jks`, `*.keystore`, `*.p12`,
`*.mobileprovision`, `keystore.properties`, `signing/`, `.env*`). Everything below is supplied from
outside the repo, locally or as CI secrets in a protected GitHub environment.

## Android (`app.fyrway.mobile`)

| Item | Value |
| --- | --- |
| Keystore | `~/.fyrway-signing/fyrway-release.jks` (PKCS12, RSA 4096, validity 10000 days, alias `fyrway`) |
| Passwords | random, stored only in `~/.fyrway-signing/keystore.properties` (`chmod 600`, directory `chmod 700`) |
| Certificate | `CN=Fyrway, O=Fyrway, C=US` |
| Cert SHA-256 | `92:fa:59:dc:85:4f:14:7a:5d:b4:f6:76:d6:d8:fe:ff:31:8f:a5:b0:a9:4b:2a:17:09:c6:85:f9:ef:01:e9:85` |
| Schemes | APK Signature Scheme v2 + v3 (v1 is not needed because minSdk is 24) |

`client/android/app/build.gradle` reads the properties file from `FYRWAY_KEYSTORE_PROPERTIES`, falling back
to `~/.fyrway-signing/keystore.properties`:

```properties
storeFile=/absolute/path/fyrway-release.jks
storePassword=…
keyAlias=fyrway
keyPassword=…
```

When the file is missing, Gradle prints a warning and produces an **unsigned** release build. It does not
fall back to the debug key.

> **Back up this key now.** Android only installs an update over an existing installation when the new
> APK has the same application id **and** the same signing key. If `fyrway-release.jks` or its password is
> lost, existing users cannot update and must uninstall, which deletes their local data. Keep two offline
> copies, for example in a password manager and on an encrypted drive, and add it to CI.

### CI secrets (GitHub Actions, protected `release` environment)

| Secret | Content |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | `base64 -i ~/.fyrway-signing/fyrway-release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | `storePassword` value |
| `ANDROID_KEY_ALIAS` | `fyrway` |
| `ANDROID_KEY_PASSWORD` | `keyPassword` value (same as the store password for PKCS12) |

The workflow decodes the keystore into `$RUNNER_TEMP`, writes a `keystore.properties` file there, and exports
`FYRWAY_KEYSTORE_PROPERTIES=$RUNNER_TEMP/keystore.properties` before running `./gradlew assembleRelease bundleRelease`.

If you upload to Google Play with Play App Signing, the key above becomes the **upload key**. Keep using it
for direct-download APKs so sideloaded installations can still update.

## macOS (`app.fyrway.desktop`, helper `app.fyrway.desktop.reminders`)

Public distribution of `Fyrway-macOS-arm64.dmg` requires a **Developer ID Application** certificate, which
comes with the Apple Developer Program, plus notarization. This machine only has an
**Apple Development** identity. That identity can sign builds for local testing, but Gatekeeper rejects
them (`spctl: rejected`), so they are not distributable.

`desktop/electron-builder.config.js` picks the signing mode from environment variables:

| Env | Effect |
| --- | --- |
| `CSC_LINK` + `CSC_KEY_PASSWORD` | `.p12` Developer ID Application certificate (CI) |
| `CSC_NAME` or `FYRWAY_MAC_IDENTITY` | Keychain identity name, e.g. `Developer ID Application: Name (TEAMID)` |
| none | Ad-hoc signing (`-`). Uses `build/entitlements.adhoc.plist` (adds `disable-library-validation`). Local use only. |
| `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER` (recommended), or `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`, or `APPLE_KEYCHAIN` + `APPLE_KEYCHAIN_PROFILE` | Turns on notarization (electron-builder staples the ticket) |

Hardened runtime is always on. The release entitlements (`build/entitlements.mac.plist`) contain only
`com.apple.security.cs.allow-jit`. The FyrwayReminders helper is signed with no entitlements.

**Ad-hoc builds cannot show reminders while the app is quit.** In testing, `UNUserNotificationCenter`
rejected the ad-hoc-signed helper with "Notifications are not allowed for this application". Signing the
helper with a real identity (Apple Development locally, Developer ID for release) fixes this. Use
`FYRWAY_MAC_IDENTITY="Apple Development"` for local testing.

Missing inputs for a public Mac release:
1. A Developer ID Application certificate (`.p12` → `CSC_LINK` / `CSC_KEY_PASSWORD`).
2. Notarization credentials: an App Store Connect API key (`APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`)
   or an Apple ID with an app-specific password and team id.

After a signed build, verify it:

```bash
codesign --verify --deep --strict --verbose=2 release/mac-arm64/Fyrway.app
spctl --assess --type execute -vv release/mac-arm64/Fyrway.app        # expect: accepted, source=Notarized Developer ID
xcrun stapler validate release/Fyrway-macOS-arm64.dmg
```

## iOS (`app.fyrway.mobile`)

Not possible here: TestFlight and the App Store need an Apple Developer Program team with distribution
access. To set it up:

1. Set `DEVELOPMENT_TEAM` in Xcode (App target → Signing & Capabilities). Keep automatic signing.
2. Register the bundle id `app.fyrway.mobile` in the developer portal.
3. Optional: add the Time Sensitive Notifications capability
   (`com.apple.developer.usernotifications.time-sensitive`). Without it, iOS delivers alarm-mode fallback
   notifications as `active`.
4. CI: an App Store Connect API key (`APP_STORE_CONNECT_API_KEY_ID`, `…_ISSUER_ID`, `…_KEY` p8) and
   `xcodebuild -allowProvisioningUpdates archive/-exportArchive`. See docs/mobile.md.
