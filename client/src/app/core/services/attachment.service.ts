import { Injectable, inject } from '@angular/core';
import { StoreService } from '../data/store.service';
import { nowIso } from '../data/ids';
import type { Attachment } from '../model/types';
import { PLATFORM } from '../platform/platform';
import { AuthService } from './auth.service';

export class AttachmentUnavailableError extends Error {}

/** File name from another device: no folders, control or reserved characters. */
export function saveName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim();
  return (cleaned || 'file').slice(0, 120);
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Attachment bytes on any device.
 * 1. Local blob (the device that attached it, or a previous download).
 * 2. Otherwise, for an uploaded attachment in a synced workspace: request a
 *    10-minute signed link (`GET /api/attachments/:id/link`, membership checked),
 *    download it, verify the SHA-256 recorded at attach time, and cache it locally.
 */
@Injectable({ providedIn: 'root' })
export class AttachmentService {
  private readonly store = inject(StoreService);
  private readonly auth = inject(AuthService);
  private readonly platform = inject(PLATFORM);
  /** Overridable for tests. */
  fetchFn: typeof fetch = (...a) => fetch(...a);

  localKeyFor(a: Attachment): string {
    return a.localKey || `att:${a.id}`;
  }

  async hasLocal(a: Attachment): Promise<boolean> {
    const rows = await this.store.sql<{ n: number }>('SELECT COUNT(*) AS n FROM blobs WHERE key = ?', [this.localKeyFor(a)]);
    return Number(rows[0]?.n ?? 0) > 0;
  }

  async bytes(a: Attachment): Promise<{ data: Uint8Array; mime: string }> {
    const key = this.localKeyFor(a);
    const rows = await this.store.sql<{ data: Uint8Array | ArrayBuffer; mime: string }>('SELECT data, mime FROM blobs WHERE key = ?', [key]);
    const row = rows[0];
    if (row) return { data: row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data), mime: row.mime || a.mime };

    if (a.uploadState !== 'uploaded' && !a.remoteKey) {
      throw new AttachmentUnavailableError(`“${a.filename}” has not been uploaded from the device it was attached on yet. Sync that device first.`);
    }
    const ws = this.store.get('workspace', a.workspaceId);
    if (ws?.mode !== 'synced') throw new AttachmentUnavailableError(`“${a.filename}” is not on this device.`);
    if (!this.auth.isSignedIn()) throw new AttachmentUnavailableError(`Sign in (Settings → Sync & account) to download “${a.filename}”.`);

    const link = await this.auth.request<{ url: string; expiresAt: string }>('GET', `/api/attachments/${a.remoteKey || a.id}/link`);
    const res = await this.fetchFn(link.url);
    if (!res.ok) throw new AttachmentUnavailableError(`Could not download “${a.filename}” (HTTP ${res.status}).`);
    const data = new Uint8Array(await res.arrayBuffer());
    if (a.sha256 && (await sha256Hex(data)) !== a.sha256.toLowerCase()) {
      throw new AttachmentUnavailableError(`“${a.filename}” failed its integrity check and was not saved.`);
    }
    const mime = res.headers.get('content-type')?.split(';')[0] || a.mime;
    await this.store.persist([
      { sql: 'INSERT OR REPLACE INTO blobs (key, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?)', params: [key, mime, data.byteLength, data, nowIso()] },
    ]);
    if (a.localKey !== key) this.store.update('attachment', a.id, { localKey: key });
    return { data, mime };
  }

  /** Save/open the file through the platform (download, save dialog or share sheet). */
  async open(a: Attachment): Promise<void> {
    const { data, mime } = await this.bytes(a);
    await this.platform.files.save(saveName(a.filename), mime || a.mime, data);
  }

  /**
   * Open for the UI: downloads it first when it is only on the server.
   * Returns null on success, else a message to show (never throws).
   */
  async openForUser(a: Attachment, notify?: (message: string) => void): Promise<string | null> {
    try {
      if (notify && !(await this.hasLocal(a))) notify(`Downloading “${a.filename}”…`);
      await this.open(a);
      return null;
    } catch (e) {
      if (e instanceof AttachmentUnavailableError) return e.message;
      return `Could not open “${a.filename}”. Check your connection and try again.`;
    }
  }
}
