/**
 * Production configuration.
 * PRODUCTION SYNC ENDPOINT: set `apiBaseUrl` (or FYRWAY_API_BASE_URL at build time via
 * scripts/set-api-url.mjs) to the deployed HTTPS API before distributing a sync-enabled release.
 * While empty, sync is shown as "not configured" and the app works fully local-only.
 */
export const environment = {
  production: true,
  appVersion: '1.0.0',
  apiBaseUrl: '',
};
