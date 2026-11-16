# Releasing Fyrway

Releases are tag-triggered (`vMAJOR.MINOR.PATCH`, optional `-beta.N`/`-rc.N` for prereleases) by
`.github/workflows/release.yml`. Signing and publication happen only in **protected GitHub environments**
whose secrets a maintainer configures. Workflow permissions default to `contents: read`; only the
`publish` job gets `contents: write`, and it requires approval of the `release` environment.

## Version alignment

| Place | Field | 1.0.0 |
| --- | --- | --- |
| `client/package.json`, `client/src/environments/*` | version / appVersion | 1.0.0 |
| `desktop/package.json` | version (also CFBundleShortVersionString) | 1.0.0 |
| `client/android/app/build.gradle` | versionName / versionCode | 1.0.0 / 1 |
| `client/ios/App/App.xcodeproj` | MARKETING_VERSION / CURRENT_PROJECT_VERSION | 1.0.0 / 1 |

Bump all of them together; Android `versionCode` and iOS build number must increase on every upload.

## Identifiers (stable — never change after the first public release)

| Platform | Identifier |
| --- | --- |
| iOS + Android (Capacitor) | `app.fyrway.mobile` |
| macOS (Electron) | `app.fyrway.desktop` (helper: `app.fyrway.desktop.reminders`) |

## Required secrets and what they unlock

| Environment | Secret | Needed for | Effect if missing |
| --- | --- | --- | --- |
| `android-signing` | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Signed `Fyrway-Android.apk` (+ optional `.aab`) | Android job fails; no APK is published |
| `apple-signing` | `MAC_DEVELOPER_ID_P12_BASE64`, `MAC_DEVELOPER_ID_P12_PASSWORD` (Developer ID Application cert) | Signed DMG | DMG cannot pass Gatekeeper; job fails because `FYRWAY_REQUIRE_NOTARIZATION=1` |
| `apple-signing` | `APPLE_API_KEY_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `APPLE_TEAM_ID` | Notarization + stapling; TestFlight upload | No notarized DMG; no TestFlight build |
| repo variable | `FYRWAY_API_BASE_URL` | Production sync endpoint baked into the client | App ships local-only; sync shows "not configured" |

The Android key must be the **same key** for every release meant to update an existing install
(see `docs/signing.md` for how the local key was generated and must be backed up).

## Steps

1. Update `CHANGELOG.md` and add `docs/release-notes/vX.Y.Z.md`.
2. Bump versions (table above). Run `make test e2e` locally.
3. `git tag vX.Y.Z && git push origin vX.Y.Z`.
4. Approve the `android-signing`, `apple-signing` and finally `release` environments in GitHub Actions.
5. The `verify` job downloads `releases/latest/download/Fyrway-Android.apk` and `Fyrway-macOS-arm64.dmg`,
   compares them against `SHA256SUMS.txt` and resolves every release link in the README.
6. Install the delivered artifacts on target devices (Android device/emulator, Apple Silicon Mac) and record
   the result in the release notes. Only then replace **Pending release** entries in `README.md` with links.
7. iPhone: after the TestFlight build is processed, create a public TestFlight link in App Store Connect and
   put the verified invitation link in the README (never an IPA download).

## Local artifacts (no publication)

`make android mac` builds `release-artifacts/Fyrway-Android.apk` (signed with the local key) and
`release-artifacts/Fyrway-macOS-arm64.dmg` (ad-hoc signed unless a Developer ID is present).
`make release-local` also writes `release-artifacts/SHA256SUMS.txt`. These are for testing and are not
public downloads.
