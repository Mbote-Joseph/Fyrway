import '@angular/compiler';
import { Injector } from '@angular/core';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { PLATFORM, type PlatformBridge } from '../../core/platform/platform';
import { MemoryImageStore, SqlJsAdapter } from '../../core/data/sqljs-adapter';
import { StoreService } from '../../core/data/store.service';
import { projectDefaults } from '../../core/data/defaults';
import { FakeSyncServer } from '../../core/domain/sync.fake-server';
import { firstNameOf, pkceChallenge } from '../../core/services/auth.service';
import { SyncEngine, SyncService } from '../../core/services/sync.service';
import { authCallbackRoute, deepLinkPath } from '../../core/platform/capacitor-platform';
import { greetingFor } from '../today/today.page';
import { normalizePhone, passwordScore, PHONE_PATTERN, USERNAME_PATTERN } from './auth-ui';

describe('greeting', () => {
  const at = (h: number, m = 0) => new Date(2026, 10, 16, h, m);
  it('follows the time of day', () => {
    expect(greetingFor(at(5))).toBe('Good morning');
    expect(greetingFor(at(11, 59))).toBe('Good morning');
    expect(greetingFor(at(12))).toBe('Good afternoon');
    expect(greetingFor(at(16, 59))).toBe('Good afternoon');
    expect(greetingFor(at(17))).toBe('Good evening');
    expect(greetingFor(at(2))).toBe('Good evening');
  });
  it('uses the first name, then name, then username', () => {
    expect(firstNameOf({ id: '1', email: 'a@x', firstName: 'Ada', name: 'Ada Lovelace' })).toBe('Ada');
    expect(firstNameOf({ id: '1', email: 'a@x', name: 'Grace Hopper' })).toBe('Grace');
    expect(firstNameOf({ id: '1', email: 'a@x', username: 'alan' })).toBe('alan');
    expect(firstNameOf(null)).toBe('');
  });
});

describe('sign-up helpers', () => {
  it('normalizes and validates phone numbers like the server', () => {
    expect(normalizePhone('+254 712-345 678')).toBe('+254712345678');
    expect(normalizePhone('0044 (20) 7946 0958')).toBe('+442079460958');
    expect(PHONE_PATTERN.test(normalizePhone('+254 712 345 678'))).toBe(true);
    expect(PHONE_PATTERN.test(normalizePhone('12'))).toBe(false);
  });
  it('validates usernames', () => {
    expect(USERNAME_PATTERN.test('ada.l')).toBe(true);
    expect(USERNAME_PATTERN.test('_ada')).toBe(false);
    expect(USERNAME_PATTERN.test('ab')).toBe(false);
    expect(USERNAME_PATTERN.test('Ada')).toBe(false);
  });
  it('scores passwords', () => {
    expect(passwordScore('')).toBe(0);
    expect(passwordScore('short')).toBeLessThanOrEqual(1);
    expect(passwordScore('correct-horse-Battery-9')).toBe(4);
  });
  it('builds the S256 PKCE challenge the server checks (base64url(sha256(verifier)), no padding)', async () => {
    // Expected value computed independently with Python hashlib, the server's algorithm.
    expect(await pkceChallenge('dBjftJeZ4CVP-mJ92K9F2LoKgGzS4X3P6kjsjy9WrWk')).toBe('yTzFVGkP-ZgtdnFs2fRiFfTP8rQRQAaUMK8SOB-BqB0');
  });
});

describe('Google callback deep link', () => {
  it('keeps only known, URL-safe params', () => {
    expect(deepLinkPath('fyrway://auth/callback?code=Ab-_9&state=s1&x=1')).toBe('/auth/callback?code=Ab-_9&state=s1');
    expect(deepLinkPath('fyrway://auth/callback?error=cancelled&state=s')).toBe('/auth/callback?state=s&error=cancelled');
    expect(authCallbackRoute(new URL('fyrway://auth/callback?code=a%2F..'))).toBe('/auth/callback?');
    expect(deepLinkPath('fyrway://tasks/t1')).toBe('/tasks/t1');
  });
});

// ------------------------------------------------------------------ connectAccount

/**
 * One device: a real store + SyncEngine against the shared fake server. `connectAccount` runs on a
 * stand-in `this` (SyncService's effects need a full Angular app), with the network edges stubbed.
 */
async function device(server: FakeSyncServer, remote: () => { id: string; name: string; role: string }[]) {
  const injector = Injector.create({ providers: [{ provide: PLATFORM, useValue: {} as PlatformBridge }, { provide: StoreService }] });
  const store = injector.get(StoreService);
  await store.init(new SqlJsAdapter(() => initSqlJs(), new MemoryImageStore()));
  const transport = {
    push: async (r: Parameters<FakeSyncServer['push']>[0]) => structuredClone(server.push(structuredClone(r))),
    pull: async (q: { workspaceId: string; cursor: number; limit?: number }) => server.pull(q),
  };
  const engine = new SyncEngine(store, transport, async () => 'dev');
  const created: string[] = [];
  const self = {
    store,
    engine,
    remoteWorkspaces: async () => remote(),
    syncNow: async () => {
      for (const w of store.workspaces().filter((x) => x.mode === 'synced')) {
        await engine.pushAll(w.id);
        await engine.pullAll(w.id);
      }
    },
    enableSync: async () => {
      const ws = store.workspace()!;
      created.push(ws.id);
      store.update('workspace', ws.id, { mode: 'synced' });
      await store.flush();
      const n = await engine.enqueueWorkspace(ws.id);
      await self.syncNow();
      return n;
    },
    hasContent: (SyncService.prototype as unknown as { hasContent: (id: string) => boolean }).hasContent,
  };
  const sync = { connectAccount: () => SyncService.prototype.connectAccount.call(self as unknown as SyncService) };
  return { store, sync, created };
}

describe('SyncService.connectAccount', () => {
  it('first device uploads; a second, empty device opens the account workspace', async () => {
    const server = new FakeSyncServer();
    const remote: { id: string; name: string; role: string }[] = [];
    const a = await device(server, () => remote);
    a.store.create('project', { ...projectDefaults('side'), name: 'Garden app' });
    await a.store.flush();
    expect((await a.sync.connectAccount()).action).toBe('uploaded');
    remote.push({ id: a.store.activeWorkspaceId(), name: 'Mine', role: 'owner' });

    const b = await device(server, () => remote);
    const bLocal = b.store.activeWorkspaceId();
    const r = await b.sync.connectAccount();
    expect(r.action).toBe('opened');
    expect(b.store.activeWorkspaceId()).toBe(a.store.activeWorkspaceId());
    expect(b.store.list('project')().map((p) => p.name)).toEqual(['Garden app']);
    expect(b.created).toEqual([]); // the empty local workspace was not uploaded
    expect(b.store.get('workspace', bLocal)).toBeTruthy(); // ...but it is kept
  });

  it('a device with its own work uploads it before switching, so nothing is hidden', async () => {
    const server = new FakeSyncServer();
    const remote: { id: string; name: string; role: string }[] = [];
    const a = await device(server, () => remote);
    a.store.create('project', { ...projectDefaults('side'), name: 'From A' });
    await a.sync.connectAccount();
    remote.push({ id: a.store.activeWorkspaceId(), name: 'A', role: 'owner' });

    const b = await device(server, () => remote);
    const bLocal = b.store.activeWorkspaceId();
    b.store.create('project', { ...projectDefaults('side'), name: 'From B' });
    await b.store.flush();
    expect((await b.sync.connectAccount()).action).toBe('opened');
    expect(b.created).toEqual([bLocal]);
    expect(b.store.get('workspace', bLocal)?.mode).toBe('synced');
  });

  it('signing in again on a device that already has the workspace just syncs', async () => {
    const server = new FakeSyncServer();
    const remote: { id: string; name: string; role: string }[] = [];
    const a = await device(server, () => remote);
    await a.sync.connectAccount();
    remote.push({ id: a.store.activeWorkspaceId(), name: 'A', role: 'owner' });
    expect((await a.sync.connectAccount()).action).toBe('synced');
  });
});
