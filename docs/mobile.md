# Fyrway on iPhone and Android (Capacitor 8)

The Angular client in `client/` is packaged with Capacitor 8.6.2. The native projects are committed in
`client/ios` (Xcode, Swift Package Manager) and `client/android` (Gradle).

| | iOS | Android |
| --- | --- | --- |
| App id | `app.fyrway.mobile` | `app.fyrway.mobile` |
| Display name | Fyrway | Fyrway |
| Version | 1.0.0 (build 1) | versionName 1.0.0, versionCode 1 |
| Minimum OS | **iOS 15.0** (the Capacitor 8 minimum; iPhone 14 Pro Max ships with iOS 16+) | **Android 7.0, API 24** (the Capacitor 8 minimum) |
| Target / compile | iOS 26 SDK (Xcode 26.6) | target 36, compile 36 |
| Tested on | Simulators: iPhone 16 Plus with iOS 18.1 and iOS 26.5 (same 430×932 pt viewport as iPhone 14 Pro Max) | Emulators: Medium Phone API 35 (Android 15) and Pixel 6 API 30 (Android 11) |
| URL scheme | `fyrway://` | `fyrway://` (VIEW/BROWSABLE intent filter) |

The WebView loads only the bundled build. `capacitor.config.ts` has no `server.url`, `allowNavigation` is
empty, Android cleartext traffic is disabled, and mixed content is not allowed.

## Build

Run these from `client/`. The commands assume Node 22, Xcode 26.x, CocoaPods/Ruby (for the `xcodeproj` gem),
the Android SDK, and JDK 21.

```bash
# Web bundle → native projects
npx ng build --configuration production
npx cap sync                       # FYRWAY_WEB_DIR=<dir> npx cap sync  syncs a snapshot build instead

# Android: signed universal APK + AAB → ../release-artifacts/
bash scripts/build-android-release.sh
#   (JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"; keystore: docs/signing.md)

# iOS simulator: build, install, launch, screenshot
SIM_ID=<udid> bash scripts/build-ios-sim.sh
#   or: open ios/App/App.xcodeproj   (scheme "App")

# Re-apply Xcode project settings / in-app plugins after `npx cap add ios`
ruby scripts/ios-configure.rb
# Regenerate splash screens (Ink #211725 + stacked logo) for both platforms
bash scripts/make-splash.sh
```

## Native pieces

| Concern | iOS | Android |
| --- | --- | --- |
| SQLite (`fyrway` db) | `@capacitor-community/sqlite` 8.1.1 (SPM package; works with Capacitor 8 SPM, no CocoaPods needed) | same plugin |
| Local notifications | `@capacitor/local-notifications` 8.3.1 | same, with channels |
| Alarm mode | **`FyrwayAlarmPlugin.swift`** (App target): AlarmKit on iOS 26+, behind `#available(iOS 26.0, *)` and `canImport(AlarmKit)`. AlarmKit, ActivityKit and AppIntents are weak-linked so iOS 15–25 still launch (checked: the app runs on the iOS 18.1 simulator; `otool -L` shows `weak`). | Exact alarms through the "alarms" channel |
| Secure storage | **`FyrwaySecureStoragePlugin.swift`**: Keychain generic password, `AfterFirstUnlockThisDeviceOnly` | **`FyrwaySecureStoragePlugin.java`**: a non-exportable AES-256-GCM key in AndroidKeyStore; ciphertext stored in private SharedPreferences |
| Plugin registration | `FyrwayBridgeViewController` (`capacitorDidLoad` → `registerPluginInstance`) | `MainActivity.registerPlugin(...)` |
| Files | `@capacitor/filesystem` (writes to Cache) + `@capacitor/share` (share sheet) | same |
| Deep links | `@capacitor/app` `appUrlOpen` + `getLaunchUrl` | same |
| Icons | Brand `AppIcon.appiconset` (light/dark/tinted 1024 px) | Brand adaptive icon (`fyrway_launcher`, `fyrway_launcher_round`, v33 monochrome), notification icon `fyrway_notification` |
| Splash | `Splash.imageset` regenerated in brand colors | Legacy `splash.png` per density + Android 12 SplashScreen (Ink background, adaptive foreground) |

`client/src/app/core/platform/capacitor-platform.ts` provides `createCapacitorPlatform()`:

- **Storage**: `SQLiteConnection` → `createConnection('fyrway', false, 'no-encryption', 1, false)`, with WAL and
  `foreign_keys = ON`. Calls run one at a time. `batch()` = `executeSet(set, true)`, one native transaction.
  Blobs cross the bridge as number arrays and come back as `Uint8Array`.
- **Notifications**: permission check/request. Android exact alarms use `checkExactNotificationSetting`, and
  `changeExactNotificationSetting` (via `requestExactAlarm()`). Notifications are scheduled with
  `schedule.at`, `allowWhileIdle: true` and `extra: {reminderId, key, deepLink}`. Channels: `reminders`
  (importance high), `alarms` (max, with sound) and `quiet` (low, for `sound: false`). The action type
  `fyrway-reminder` has Snooze 10 min and Dismiss. `localNotificationActionPerformed` maps to `onAction`
  (tap → `open`, snooze → reschedules the same id +10 min and emits `snooze`, dismiss → `dismiss`).
  `isExactNotification` is set only when exact alarms are already allowed, so the plugin never opens the
  settings screen on its own.
- **iOS alarm mode**: when AlarmKit is available and authorized, alarm-mode reminders go to
  `FyrwayAlarm.schedule`. Otherwise they become `interruptionLevel: 'timeSensitive'` local notifications. The
  difference is shown in `capabilities().notes`.
- **Files**: `save` and `share` write to `Cache/exports/` and open the share sheet. `pick` uses a hidden
  `<input type=file>`. `print(html)` shares the HTML file because mobile WebViews have no print dialog; the
  user prints from the share sheet. For invoices, sharing the generated PDF is better.
- **Deep links**: `fyrway://open?path=/tasks/<id>` or `fyrway://tasks/<id>` → `onDeepLink('/tasks/<id>')`.
  Unsafe paths are dropped. Links that arrive before the UI subscribes are buffered.
- **Android back button**: goes back in history, or minimizes the app at the root.

## Verification log (2026-11-16)

| Check | Result |
| --- | --- |
| `./gradlew assembleRelease bundleRelease` | OK. `release-artifacts/Fyrway-Android.apk` (universal: arm64-v8a, armeabi-v7a, x86, x86_64; sha256 `ff4110e6c39a1ca8d60b2ea3163385653ea0c5674c63db91a1854b309433b8a2`) and `Fyrway-Android.aab` (sha256 `fe2edd86451903398b48845a1d95a939407ac21c9c80ab9f34b82817a0952069`) |
| `apksigner verify --print-certs -v` | `Verified using v2 scheme: true`, `v3 scheme: true`, 1 signer, `CN=Fyrway, O=Fyrway, C=US`, SHA-256 `92fa59dc…01e985` |
| `aapt2 dump badging` | `package: name='app.fyrway.mobile' versionCode='1' versionName='1.0.0'`, `targetSdkVersion:'36'`, label `Fyrway`. Permissions: INTERNET, POST_NOTIFICATIONS, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, VIBRATE, WAKE_LOCK (biometric permissions from the SQLite plugin are removed) |
| Install + launch, API 35 emulator | `adb install` Success, `am start -W` Status ok, TotalTime ≈3 s. Screenshot: `docs/screenshots/android-launch.png` |
| Update in place | `adb install -r` again → Success; `firstInstallTime` unchanged (15:59:39), `lastUpdateTime` 16:00:09, so data is kept |
| Channels | `dumpsys notification`: `reminders` importance 4, `alarms` 5, `quiet` 2 |
| Exact alarm default | New install on Android 15: `exact_alarm: denied`. Scheduled alarms are inexact (`window=+52s`, `+11m`) |
| Delivery | The inexact reminder was posted on channel `reminders` with 2 actions, color `#FF755F` and `vis=PRIVATE` (`docs/screenshots/android-notification.png`) |
| Exact granted | `appops set … SCHEDULE_EXACT_ALARM allow` → `exact_alarm: granted`. New alarm `window=0 exactAllowReason=permission` |
| Reboot | Before `adb reboot`: two pending Fyrway alarms. After boot, without opening the app: both alarms are back in `dumpsys alarm` (inexact 16:16:27 and exact `window=0` 16:21:36), restored by `LocalNotificationRestoreReceiver` |
| Secure storage (Android) | set/get/remove round-trip OK; invalid key rejected (`invalid key`) |
| Deep link (Android) | `am start -a VIEW -d "fyrway://open?path=/projects"` → MainActivity; Capacitor log `appUrlOpen {"url":"fyrway://open?path=/projects"}` |
| Android 11 (API 30) | Install + launch OK; app shell renders |
| Launcher masks | Circle (API 35 Pixel launcher): `android-launcher-circle.png`. Rounded square (API 30, `com.android.theme.icon.roundedrect` overlay): `android-launcher-rounded-square.png`. Themed icons on (API 35, Wallpaper & style): `android-launcher-themed.png` shows the monochrome layer. The emulator settings were restored afterwards. |
| iOS simulator build | `xcodebuild … -sdk iphonesimulator` → `** BUILD SUCCEEDED **` (SPM resolves the SQLite plugin's Package.swift) |
| iOS 18.1 iPhone 16 Plus | Installed and launched (pid alive after 8 s). The Capacitor console shows CapacitorSQLite `createConnection`/`open`/`executeSet` with no errors, so migrations ran. Screenshot: `docs/screenshots/ios-launch.png`. AlarmKit is weak-linked, so the app launches on 18.x. |
| iOS 26.5 iPhone 16 Plus | Installed and launched; same clean SQLite log. `simctl openurl fyrway://open?path=/projects` shows the system "Open in “Fyrway”?" prompt, so the scheme is registered. The tap was not automated. |
| iOS Release settings | `-showBuildSettings -configuration Release -sdk iphoneos`: bundle id `app.fyrway.mobile`, `MARKETING_VERSION 1.0.0`, `CURRENT_PROJECT_VERSION 1`, `IPHONEOS_DEPLOYMENT_TARGET 15.0`, automatic signing, **`DEVELOPMENT_TEAM` empty** (needed for an archive) |

How the Android reminder tests were driven: the reminders feature UI was still under construction, so the
tests called the same plugin options from inside the **debug** build's WebView over the DevTools protocol
(`node scripts/android-webview-eval.mjs '<js>'`). The release APK was reinstalled afterwards.

Not verified here (needs hardware, an account, or a human):
- **Physical devices.** Still to check on hardware: iPhone 14 Pro Max (notification delivery while locked, Focus,
  silent switch, AlarmKit authorization prompt and ringing on iOS 26), plus one Pixel and one aggressive-OEM
  device (Samsung/Xiaomi) for Doze and battery-saver behavior.
- **AlarmKit end to end**: the authorization prompt and the alarm actually ringing were not exercised in the simulator.
- **Notification tap → route navigation**: depends on the app shell subscribing to `onAction`/`onDeepLink`.

## Reminder behavior and caveats (also shown in Settings → Reminders via `capabilities().notes`)

**Android**
- Reminders are AlarmManager alarms and fire while the app is closed. With "Alarms & reminders" allowed they
  are exact (`setExactAndAllowWhileIdle`). When it is denied (the default for new installs on Android 14+),
  they are inexact (`setAndAllowWhileIdle`) and can be several minutes late. The UI says so and offers
  `requestExactAlarm()`. Fyrway does not request `USE_EXACT_ALARM`, which Google Play policy reserves for
  alarm-clock and calendar apps.
- After a reboot, reminders are restored by `LocalNotificationRestoreReceiver` (BOOT_COMPLETED / LOCKED_BOOT_COMPLETED).
  The app also reconciles on every launch.
- **Force stop** (Settings → Apps → Fyrway → Force stop) cancels all alarms, and Android does not restore them
  until the user opens Fyrway again. Some OEM battery managers (Xiaomi, Huawei, some Samsung modes) behave the
  same way. Ask users on those devices to exempt Fyrway from battery optimization.
- Do Not Disturb can silence even the `alarms` channel unless the user lets Fyrway override DND.
- Channel sound and importance are owned by the user after the channel is created, so later code changes do
  not override user choices.

**iOS**
- Local notifications are delivered by iOS while the app is closed. iOS keeps at most **64** pending
  notifications per app; Fyrway schedules the soonest 64 and tops up on each launch.
- Alarm mode on iOS 26+ uses AlarmKit after the user allows alarms (`NSAlarmKitUsageDescription`). On iOS 15–25,
  or when alarms are denied, it falls back to a **time-sensitive** notification. Without the Time Sensitive
  entitlement, iOS treats that as a normal notification.
- **Focus and the silent switch** can silence or hide notifications. Delivery through Focus is not guaranteed.
  The AlarmKit alarm is the only mode designed to ring through silent mode.

## TestFlight (maintainers; needs Apple Developer Program distribution access, which is not available here)

1. Open `client/ios/App/App.xcodeproj`. Under App target → Signing & Capabilities, choose the team. Optionally
   add the Time Sensitive Notifications capability.
2. Build the web bundle and sync: `npx ng build --configuration production && npx cap sync ios && ruby scripts/ios-configure.rb`.
3. Archive: `xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' -archivePath build/Fyrway.xcarchive -allowProvisioningUpdates archive`
4. Export and upload: `xcodebuild -exportArchive -archivePath build/Fyrway.xcarchive -exportOptionsPlist ExportOptions.plist -exportPath build/ipa -allowProvisioningUpdates`
   (ExportOptions: `method` = `app-store-connect`, `destination` = `upload`), or use Xcode Organizer → Distribute App.
5. In App Store Connect: fill in export compliance (`ITSAppUsesNonExemptEncryption` = NO is already set), add
   testers, and send the TestFlight invitation. The README download entry for iPhone stays **Pending release**
   until that invite or App Store link exists.
