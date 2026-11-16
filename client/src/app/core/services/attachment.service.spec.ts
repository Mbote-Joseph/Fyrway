import '@angular/compiler';
import { Injector, signal } from '@angular/core';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { MemoryImageStore, SqlJsAdapter } from '../data/sqljs-adapter';
import { StoreService } from '../data/store.service';
import { PLATFORM, PlatformBridge } from '../platform/platform';
import { AttachmentService, AttachmentUnavailableError, saveName } from './attachment.service';
import { AuthService } from './auth.service';

const BYTES = new TextEncoder().encode('hello attachment');
async function sha(data: Uint8Array) {
  const d = await crypto.subtle.digest('SHA-256', data.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function setup(opts: { signedIn?: boolean; synced?: boolean } = {}) {
  const saved: { name: string; data: Uint8Array | string }[] = [];
  const requests: string[] = [];
  const auth = {
    isSignedIn: signal(opts.signedIn ?? true),
    request: async (_m: string, path: string) => {
      requests.push(path);
      return { url: 'https://api.example/api/attachments/x/download?sig=abc', expiresAt: '' };
    },
  };
  const platform = { files: { save: async (name: string, _m: string, data: Uint8Array | string) => void saved.push({ name, data }) } } as unknown as PlatformBridge;
  const injector = Injector.create({
    providers: [{ provide: PLATFORM, useValue: platform }, { provide: StoreService }, { provide: AuthService, useValue: auth }, { provide: AttachmentService }],
  });
  const store = injector.get(StoreService);
  await store.init(new SqlJsAdapter(() => initSqlJs(), new MemoryImageStore()));
  if (opts.synced ?? true) store.update('workspace', store.activeWorkspaceId(), { mode: 'synced' });
  const svc = injector.get(AttachmentService);
  let fetched = 0;
  svc.fetchFn = (async () => {
    fetched++;
    return new Response(BYTES.slice(), { status: 200, headers: { 'content-type': 'text/plain' } });
  }) as typeof fetch;
  return { store, svc, saved, requests, fetchedCount: () => fetched };
}

function attachment(store: StoreService, over: object = {}) {
  return store.create('attachment', {
    ownerType: 'task', ownerId: 't1', filename: 'notes.txt', mime: 'text/plain', size: BYTES.length,
    sha256: '', localKey: 'blob:device-a', remoteKey: null, uploadState: 'uploaded', ...over,
  });
}

describe('AttachmentService', () => {
  it('downloads an uploaded attachment on another device via a signed link, verifies it and caches it', async () => {
    const { store, svc, saved, requests, fetchedCount } = await setup();
    const a = attachment(store, { sha256: await sha(BYTES), remoteKey: 'r1' });
    await svc.open(a);
    expect(requests).toEqual(['/api/attachments/r1/link']);
    expect(new TextDecoder().decode(saved[0].data as Uint8Array)).toBe('hello attachment');
    // Second open is served from the local cache.
    await svc.open(store.get('attachment', a.id)!);
    expect(fetchedCount()).toBe(1);
  });

  it('rejects bytes that fail the SHA-256 check and caches nothing', async () => {
    const { store, svc } = await setup();
    const a = attachment(store, { sha256: 'deadbeef' });
    await expect(svc.bytes(a)).rejects.toBeInstanceOf(AttachmentUnavailableError);
    expect(await svc.hasLocal(a)).toBe(false);
  });

  it('explains why a file is unavailable (not uploaded / signed out / local workspace)', async () => {
    const s1 = await setup();
    await expect(s1.svc.bytes(attachment(s1.store, { uploadState: 'local' }))).rejects.toThrow(/has not been uploaded/);
    const s2 = await setup({ signedIn: false });
    await expect(s2.svc.bytes(attachment(s2.store))).rejects.toThrow(/Sign in/);
    const s3 = await setup({ synced: false });
    await expect(s3.svc.bytes(attachment(s3.store))).rejects.toThrow(/not on this device/);
  });

  it('openForUser says it is downloading, saves under a safe name and reports problems as messages', async () => {
    const { store, svc, saved } = await setup();
    const notes: string[] = [];
    const a = attachment(store, { filename: '../../etc/re:port?.txt', remoteKey: 'r2' });
    expect(await svc.openForUser(a, (m) => notes.push(m))).toBeNull();
    expect(notes).toEqual(['Downloading “../../etc/re:port?.txt”…']);
    expect(saved[0].name).toBe('re_port_.txt');
    // Cached now: no "downloading" message the second time.
    expect(await svc.openForUser(store.get('attachment', a.id)!, (m) => notes.push(m))).toBeNull();
    expect(notes).toHaveLength(1);
    const msg = await svc.openForUser(attachment(store, { uploadState: 'local', localKey: 'blob:other' }));
    expect(msg).toMatch(/has not been uploaded/);
  });

  it('cleans file names from other devices', () => {
    expect(saveName('a/b\\c.pdf')).toBe('c.pdf');
    expect(saveName('...hidden')).toBe('hidden');
    expect(saveName('')).toBe('file');
  });
});
