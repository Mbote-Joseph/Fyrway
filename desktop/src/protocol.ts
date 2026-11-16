import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * `app://fyrway/` — serves the bundled Angular build (client/dist/client/browser).
 * Pure request → response logic so it can be unit tested without Electron.
 */

export const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};

export function buildCsp(connectOrigins: string[], scriptHashes: string[] = []): string {
  const connect = ["'self'", ...new Set(connectOrigins.filter(Boolean))].join(' ');
  const hashes = scriptHashes.map((h) => ` 'sha256-${h}'`).join('');
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${hashes}`,
    // Angular injects component styles at runtime.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    `connect-src ${connect}`,
    "worker-src 'self' blob:",
    "frame-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Resolves a request path inside `root`; returns null when it would escape root. */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const rel = path.posix.normalize('/' + decoded.replace(/\\/g, '/')).replace(/^\/+/, '');
  const abs = path.resolve(root, rel);
  const rootAbs = path.resolve(root);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return abs;
}

/**
 * index.html adjustments for the app:// origin:
 *  - Angular critical-CSS inlining emits `onload="this.media='all'"` (an inline handler a strict
 *    CSP blocks) — un-defer those stylesheet links;
 *  - `<base href="./">` would break asset URLs on reload of a deep route — pin it to "/".
 * Returns the sha256 of every remaining inline <script> so the CSP can allow exactly those.
 */
export function rewriteIndexHtml(html: string): { html: string; scriptHashes: string[] } {
  const out = html
    .replace(/\s+media="print"\s+onload="this\.media='all'"/g, '')
    .replace(/<noscript>\s*<link[^>]*>\s*<\/noscript>/g, '')
    .replace(/<base href="\.\/?">/, '<base href="/">');
  const scriptHashes: string[] = [];
  for (const m of out.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    if (m[1]) scriptHashes.push(createHash('sha256').update(m[1], 'utf8').digest('base64'));
  }
  return { html: out, scriptHashes };
}

export async function serveAppRequest(root: string, requestUrl: string, connectOrigins: string[]): Promise<Response> {
  const baseCsp = buildCsp(connectOrigins);
  const headers = (type: string, csp = baseCsp): Record<string, string> => ({
    'Content-Type': type,
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-cache',
  });
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return new Response('Bad request', { status: 400, headers: headers('text/plain') });
  }
  if (url.protocol !== 'app:' || url.host !== 'fyrway') {
    return new Response('Not found', { status: 404, headers: headers('text/plain') });
  }
  const target = resolveInside(root, url.pathname);
  if (!target) return new Response('Forbidden', { status: 403, headers: headers('text/plain') });

  const ext = path.extname(target).toLowerCase();
  let file = target;
  let stat = await fs.stat(file).catch(() => null);
  if (stat?.isDirectory()) {
    file = path.join(file, 'index.html');
    stat = await fs.stat(file).catch(() => null);
  }
  if (!stat?.isFile()) {
    // SPA fallback for client routes (no extension); real missing assets are 404s.
    if (ext && ext !== '.html') return new Response('Not found', { status: 404, headers: headers('text/plain') });
    file = path.join(root, 'index.html');
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  try {
    const raw = await fs.readFile(file);
    if (path.basename(file) === 'index.html') {
      const { html, scriptHashes } = rewriteIndexHtml(raw.toString('utf8'));
      return new Response(html, { status: 200, headers: headers(type, buildCsp(connectOrigins, scriptHashes)) });
    }
    return new Response(raw as unknown as BodyInit, { status: 200, headers: headers(type) });
  } catch {
    return new Response('Not found', { status: 404, headers: headers('text/plain') });
  }
}
