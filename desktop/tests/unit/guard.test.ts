import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  assertAppSender,
  isAppUrl,
  isSafeExternalUrl,
  osNotification,
  parseDeepLink,
  validateBatch,
  validateParams,
  validateSql,
} from '../../src/ipc/guard';
import { resolveInside, rewriteIndexHtml, serveAppRequest } from '../../src/protocol';
import { ALLOWED_PERMISSIONS, secureWebPreferences } from '../../src/webprefs';

test('webPreferences satisfy the Electron security checklist', () => {
  const p = secureWebPreferences('/x/preload.js', false);
  assert.equal(p.sandbox, true);
  assert.equal(p.contextIsolation, true);
  assert.equal(p.nodeIntegration, false);
  assert.equal(p.nodeIntegrationInWorker, false);
  assert.equal(p.nodeIntegrationInSubFrames, false);
  assert.equal(p.webSecurity, true);
  assert.equal(p.allowRunningInsecureContent, false);
  assert.equal(p.webviewTag, false);
  assert.equal(p.experimentalFeatures, false);
  assert.ok(Object.isFrozen(p));
  assert.deepEqual([...ALLOWED_PERMISSIONS].sort(), ['clipboard-sanitized-write', 'notifications']);
});

test('IPC guard accepts only app://fyrway/ senders', () => {
  assert.doesNotThrow(() => assertAppSender({ senderFrame: { url: 'app://fyrway/today' } }));
  for (const url of [
    'https://evil.example/',
    'app://evil/',
    'app://fyrway.evil.com/',
    'app://fyrwayx/',
    'file:///Applications/Fyrway.app/index.html',
    'data:text/html,hi',
    'about:blank',
    'devtools://devtools/bundled/x.html',
    '',
  ]) {
    assert.throws(() => assertAppSender({ senderFrame: { url } }), /untrusted sender/, url);
  }
  assert.throws(() => assertAppSender({ senderFrame: null }), /untrusted sender/);
  assert.throws(() => assertAppSender({}), /untrusted sender/);
  assert.equal(isAppUrl('app://user:pw@fyrway/'), false);
});

test('SQL validator blocks escapes from the app database', () => {
  assert.equal(validateSql('SELECT * FROM records WHERE id = ?'), 'SELECT * FROM records WHERE id = ?');
  assert.doesNotThrow(() => validateSql("INSERT INTO kv(key, value) VALUES ('attach', 'x; y')"));
  assert.doesNotThrow(() => validateSql('PRAGMA user_version = 3'));
  assert.doesNotThrow(() => validateSql('SELECT data FROM records WHERE entity = ? -- attachment'));
  for (const bad of [
    "ATTACH DATABASE '/tmp/x' AS x",
    'detach x',
    "SELECT load_extension('/tmp/evil')",
    "VACUUM INTO '/tmp/copy.db'",
    'PRAGMA writable_schema = 1',
    'BEGIN',
    'SELECT 1; DROP TABLE records',
    '',
  ]) {
    assert.throws(() => validateSql(bad), /IPC rejected/, bad);
  }
  assert.throws(() => validateSql(42), /must be a string/);
  assert.throws(() => validateSql('x'.repeat(20_001)), /exceeds/);
});

test('SQL params and batch shapes are validated', () => {
  assert.deepEqual(validateParams([1, 'a', null, true, false, undefined]), [1, 'a', null, 1, 0, null]);
  assert.throws(() => validateParams([{}]), /unsupported type/);
  assert.throws(() => validateParams([NaN]), /finite/);
  assert.throws(() => validateParams('x'), /array/);
  assert.deepEqual(validateBatch([{ sql: 'DELETE FROM kv WHERE key = ?', params: ['k'] }]), [
    { sql: 'DELETE FROM kv WHERE key = ?', params: ['k'] },
  ]);
  assert.throws(() => validateBatch([{ sql: 'SELECT 1', extra: 1 }]), /not allowed/);
  assert.throws(() => validateBatch({}), /array/);
});

test('notification payloads are schema-checked', () => {
  const ok = {
    osId: 12345,
    reminderId: 'r1',
    key: 'r1@2026-11-16T10:00:00.000Z',
    title: 'Pay invoice',
    body: 'Due today',
    at: '2026-11-16T10:00:00.000Z',
    sound: true,
    mode: 'notification',
    deepLink: '/tasks/abc',
  };
  assert.deepEqual(osNotification(ok, 'n'), ok);
  assert.throws(() => osNotification({ ...ok, osId: 0 }, 'n'), /out of range/);
  assert.throws(() => osNotification({ ...ok, deepLink: 'https://evil' }, 'n'), /invalid format/);
  assert.throws(() => osNotification({ ...ok, at: 'tomorrow' }, 'n'), /invalid format/);
  assert.throws(() => osNotification({ ...ok, mode: 'siren' }, 'n'), /one of/);
  assert.throws(() => osNotification({ ...ok, extra: 1 }, 'n'), /not allowed/);
});

test('external links and deep links', () => {
  assert.equal(isSafeExternalUrl('https://fyrway.app/help'), true);
  assert.equal(isSafeExternalUrl('mailto:a@b.c'), true);
  for (const u of ['http://x.com', 'file:///etc/passwd', 'javascript:alert(1)', 'app://fyrway/', 'https://u:p@x.com']) {
    assert.equal(isSafeExternalUrl(u), false, u);
  }
  assert.deepEqual(parseDeepLink('fyrway://open?path=/tasks/abc-123'), { path: '/tasks/abc-123' });
  assert.deepEqual(parseDeepLink('fyrway://open?path=/tasks/t1&reminderId=r1&key=r1@x'), {
    path: '/tasks/t1',
    reminderId: 'r1',
    key: 'r1@x',
  });
  assert.deepEqual(parseDeepLink('fyrway://projects/p1'), { path: '/projects/p1' });
  assert.deepEqual(parseDeepLink('fyrway://auth/callback?code=Ab-_9&state=s1&evil=x'), {
    path: '/auth/callback?code=Ab-_9&state=s1',
  });
  assert.deepEqual(parseDeepLink('fyrway://auth/callback?code=a%2F..%2Fb'), { path: '/auth/callback?' });
  assert.equal(parseDeepLink('fyrway://open?path=//evil.com'), null);
  assert.equal(parseDeepLink('fyrway://open?path=/a/../../x'), null);
  assert.equal(parseDeepLink('fyrway://open?path=javascript:alert(1)'), null);
  assert.equal(parseDeepLink('https://fyrway.app/x'), null);
});

test('app:// protocol: traversal-safe, MIME, SPA fallback, CSP', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fyrway-proto-'));
  mkdirSync(path.join(root, 'assets'));
  writeFileSync(
    path.join(root, 'index.html'),
    `<html><head><base href="./"><script>var a=1;</script><link rel="stylesheet" href="s.css" media="print" onload="this.media='all'"><noscript><link rel="stylesheet" href="s.css"></noscript></head><body></body></html>`,
  );
  writeFileSync(path.join(root, 'assets', 'x.wasm'), Buffer.from([0, 97, 115, 109]));
  writeFileSync(path.join(root, 'w.mjs'), 'export {}');
  writeFileSync(path.join(path.dirname(root), 'secret.txt'), 'top secret');

  assert.equal(resolveInside(root, '/../secret.txt'), path.join(root, 'secret.txt'));
  assert.equal(resolveInside(root, '/%2e%2e/%2e%2e/etc/passwd'), path.join(root, 'etc/passwd'));
  assert.equal(resolveInside(root, '/%00'), null);

  const origins = ['https://api.fyrway.app'];
  const wasm = await serveAppRequest(root, 'app://fyrway/assets/x.wasm', origins);
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  const mjs = await serveAppRequest(root, 'app://fyrway/w.mjs', origins);
  assert.match(mjs.headers.get('content-type') ?? '', /text\/javascript/);
  const route = await serveAppRequest(root, 'app://fyrway/tasks/123', origins);
  assert.equal(route.status, 200);
  const html = await route.text();
  assert.match(html, /<base href="\/">/);
  assert.doesNotMatch(html, /onload=/);
  const csp = route.headers.get('content-security-policy') ?? '';
  assert.match(csp, /connect-src 'self' https:\/\/api\.fyrway\.app/);
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(rewriteIndexHtml('<script>x</script>').scriptHashes.length, 1);
  assert.equal((await serveAppRequest(root, 'app://fyrway/missing.js', origins)).status, 404);
  assert.equal((await serveAppRequest(root, 'app://other/index.html', origins)).status, 404);
  const trav = await serveAppRequest(root, 'app://fyrway/..%2fsecret.txt', origins);
  assert.notEqual(await trav.text(), 'top secret');
});
