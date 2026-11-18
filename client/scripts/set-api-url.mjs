#!/usr/bin/env node
/**
 * Point production builds at the hosted Fyrway API.
 *
 *   npm run set-api-url -- https://api.example.com
 *   FYRWAY_API_BASE_URL=https://api.example.com node scripts/set-api-url.mjs   (CI)
 *
 * Rewrites `apiBaseUrl` in client/src/environments/environment.prod.ts (web, iOS, Android) and in
 * desktop/config/app-config.json (Mac app: API URL and its CSP connect-src). With no URL it does
 * nothing, so builds stay local-only. The URL must be https (sign-in tokens travel over it).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raw = (process.argv[2] ?? process.env.FYRWAY_API_BASE_URL ?? '').trim();
if (!raw) {
  console.log('set-api-url: no URL given; production build stays local-only.');
  process.exit(0);
}

let url;
try {
  url = new URL(raw);
} catch {
  console.error(`set-api-url: not a URL: ${raw}`);
  process.exit(1);
}
if (url.protocol !== 'https:' || url.search || url.hash || url.username || url.password) {
  console.error('set-api-url: use a plain https:// origin (optionally with a path), e.g. https://api.example.com');
  process.exit(1);
}
const base = `${url.origin}${url.pathname}`.replace(/\/+$/, '');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, 'src', 'environments', 'environment.prod.ts');
const src = readFileSync(file, 'utf8');
const next = src.replace(/apiBaseUrl:\s*'[^']*'/, `apiBaseUrl: '${base}'`);
if (next === src && !src.includes(`apiBaseUrl: '${base}'`)) {
  console.error('set-api-url: could not find `apiBaseUrl` in environment.prod.ts');
  process.exit(1);
}
writeFileSync(file, next);

const desktopConfig = join(root, '..', 'desktop', 'config', 'app-config.json');
if (existsSync(desktopConfig)) {
  const cfg = JSON.parse(readFileSync(desktopConfig, 'utf8'));
  cfg.apiBaseUrl = base;
  writeFileSync(desktopConfig, JSON.stringify(cfg, null, 2) + '\n');
}
console.log(`set-api-url: production API is now ${base}`);
