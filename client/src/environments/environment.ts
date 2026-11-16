/** Development configuration. Sync API runs locally via `make dev` in server/. */
export const environment = {
  production: false,
  appVersion: '1.0.0',
  /** Base URL of the Fyrway sync API (no trailing slash). */
  apiBaseUrl: 'http://localhost:8000',
};
