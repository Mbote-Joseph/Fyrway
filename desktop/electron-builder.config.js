/**
 * electron-builder configuration for Fyrway (macOS Apple Silicon; Windows 10/11 x64).
 *
 * Signing (first match wins):
 *   CSC_LINK (+ CSC_KEY_PASSWORD)  .p12 Developer ID Application cert (CI)
 *   CSC_NAME / FYRWAY_MAC_IDENTITY  keychain identity name, e.g. "Developer ID Application: Name (TEAMID)"
 *                                   (a local "Apple Development" identity works for testing, not distribution)
 *   otherwise                        ad-hoc ("-") — local testing only, Gatekeeper rejects it.
 * Notarization runs only when one of these env sets is present:
 *   APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER   (recommended)
 *   APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID
 *   APPLE_KEYCHAIN + APPLE_KEYCHAIN_PROFILE
 */
const path = require('node:path');

const env = process.env;
const identityName = env.CSC_NAME || env.FYRWAY_MAC_IDENTITY || null;
const hasCert = !!env.CSC_LINK || !!identityName;
const adHoc = !hasCert;
const canNotarize =
  hasCert &&
  !!(
    (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER) ||
    (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) ||
    (env.APPLE_KEYCHAIN && env.APPLE_KEYCHAIN_PROFILE)
  );

const entitlements = adHoc ? 'build/entitlements.adhoc.plist' : 'build/entitlements.mac.plist';

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'app.fyrway.desktop',
  productName: 'Fyrway',
  copyright: 'Copyright © 2026 Fyrway',
  buildVersion: '1',
  directories: { output: 'release', buildResources: 'build' },
  asar: true,
  files: ['dist/**/*.js', 'package.json', '!**/*.map'],
  extraResources: [
    { from: 'build-out/client', to: 'client', filter: ['**/*'] },
    { from: 'config/app-config.json', to: 'app-config.json' },
    { from: '../client/public/sounds/fyrway_reminder.wav', to: 'fyrway_reminder.wav' },
  ],
  protocols: [{ name: 'Fyrway', schemes: ['fyrway'] }],
  mac: {
    // Contents/Helpers/FyrwayReminders.app — OS-scheduled reminders while Fyrway is quit.
    extraFiles: [{ from: 'build-out/FyrwayReminders.app', to: 'Helpers/FyrwayReminders.app' }],
    target: [{ target: 'dmg', arch: ['arm64'] }],
    category: 'public.app-category.productivity',
    icon: 'build/icon.icns',
    // Electron 45.3.3's own Info.plist declares LSMinimumSystemVersion 13.0 (Chromium dropped macOS 12).
    minimumSystemVersion: '13.0',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements,
    entitlementsInherit: entitlements,
    identity: adHoc ? '-' : identityName || undefined,
    notarize: canNotarize,
    darkModeSupport: true,
    extendInfo: {
      CFBundleDisplayName: 'Fyrway',
      LSApplicationCategoryType: 'public.app-category.productivity',
      NSUserNotificationAlertStyle: 'alert',
      NSHumanReadableCopyright: 'Fyrway. Keep work moving.',
    },
  },
  // Unsigned unless WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD are set (SmartScreen warns on unsigned installers).
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.png',
    extraResources: [{ from: 'build/tray.png', to: 'tray.png' }],
  },
  nsis: {
    artifactName: 'Fyrway-Windows-Setup.${ext}',
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Fyrway',
    // Uninstalling keeps your data.
    deleteAppDataOnUninstall: false,
  },
  dmg: {
    artifactName: 'Fyrway-macOS-arm64.${ext}',
    title: 'Fyrway ${version}',
    // DMG itself is signed only when a real identity is configured.
    sign: !adHoc,
  },
};
