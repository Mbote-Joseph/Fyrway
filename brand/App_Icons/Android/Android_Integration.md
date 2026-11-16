# Fyrway Android brand assets

## Use in Android Studio or Capacitor

1. Merge this folder’s `res/` into `android/app/src/main/res/` for a Capacitor app, or `app/src/main/res/` for a standard Android project. Leave unrelated resources in place.
2. In the existing `<application>` element of the main Android manifest, set `android:icon="@mipmap/fyrway_launcher"` and `android:roundIcon="@mipmap/fyrway_launcher_round"`. Keep the app’s existing application ID and settings.
3. Use `@drawable/fyrway_notification` for the status-bar small icon. With Capacitor Local Notifications, use the drawable name `fyrway_notification` in the applicable plugin configuration or per-notification option. Check the plugin API for the version you use.
4. Build and verify the release variant with a compile SDK that supports the Android 13 monochrome resource (API 33 or newer). The default density folders provide legacy fallback images. The v26 adaptive resources use separate foreground and background layers, and the v33 versions add the monochrome layer for launchers that support themed icons.
5. Check the launcher in a round and rounded-square mask, test a themed icon on a supported launcher, and confirm the notification small icon at device scale. The themed preview uses an example color pair. Android applies the actual user and launcher colors.

## Publishing artwork

Google_Play contains the full-square 512 × 512 sRGB listing icon and a 1024 × 500 feature graphic, with editable SVG masters. The feature graphic is promotional artwork. Use actual release builds when capturing listing screenshots. For direct installs, pair the README badge with the verified signed APK on the GitHub release.

- [Android adaptive icon guidelines](https://developer.android.com/develop/ui/compose/system/icon_design_adaptive)
- [Google Play icon specifications](https://developer.android.com/distribute/google-play/resources/icon-design-specifications)
- [Play Console preview asset requirements](https://support.google.com/googleplay/android-developer/answer/9866151)
