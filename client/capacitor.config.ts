import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Fyrway iOS + Android shell. The WebView serves only the bundled Angular build
 * (webDir); there is no `server.url` and navigation to other origins is not allowed.
 * For live-reload during development use `npx cap run <platform> --live-reload --host <ip>`
 * (CLI-only, never committed).
 */
const config: CapacitorConfig = {
  appId: 'app.fyrway.mobile',
  appName: 'Fyrway',
  // FYRWAY_WEB_DIR lets release scripts sync a snapshot build (e.g. while client/dist is being rewritten).
  webDir: process.env['FYRWAY_WEB_DIR'] ?? 'dist/client/browser',
  loggingBehavior: 'debug',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    hostname: 'localhost',
    allowNavigation: [],
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
  },
  ios: {
    contentInset: 'never',
    limitsNavigationsToAppBoundDomains: false,
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'fyrway_notification',
      iconColor: '#FF755F',
    },
    SplashScreen: {
      launchShowDuration: 600,
      launchAutoHide: true,
      backgroundColor: '#211725',
      androidScaleType: 'CENTER_INSIDE',
      showSpinner: false,
      splashFullScreen: false,
      splashImmersive: false,
    },
    StatusBar: {
      backgroundColor: '#211725',
    },
    CapacitorSQLite: {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      iosIsEncryption: false,
      androidIsEncryption: false,
    },
  },
};

export default config;
