/**
 * Production configuration.
 * PRODUCTION API: once the server is hosted, run `npm run set-api-url -- https://your-api-host`
 * (CI: repo variable FYRWAY_API_BASE_URL, applied by scripts/set-api-url.mjs before `ng build`).
 * While empty, sign-in is shown as "not connected yet" and the app works fully on the device.
 */
export const environment = {
  production: true,
  appVersion: '1.0.0',
  apiBaseUrl: 'https://fyrway.mbote.co.ke',
};
