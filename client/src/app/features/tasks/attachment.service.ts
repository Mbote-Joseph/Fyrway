import { Injectable, inject } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { PLATFORM } from '../../core/platform/platform';
import type { Attachment } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { AttachmentService as FileAccess } from '../../core/services/attachment.service';
import { SyncService } from '../../core/services/sync.service';
import { MAX_ATTACHMENT_BYTES, mimeForName, safeFilename } from './task-util';

export interface PickedFile {
  name: string;
  mime: string;
  data: Uint8Array;
}

/**
 * Local attachments: metadata in an `attachment` record, bytes in the `blobs` table
 * (25 MB limit). In a synced workspace they upload and everyone in it can open them.
 */
@Injectable({ providedIn: 'root' })
export class AttachmentService {
  private readonly store = inject(StoreService);
  private readonly files = inject(FileAccess);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  private readonly sync = inject(SyncService);

  /** Pick a file and attach it. Resolves the new record, or null when cancelled/rejected. */
  async pickAndAttach(ownerType: Attachment['ownerType'], ownerId: string, accept: string[] = []): Promise<Attachment | null> {
    const f = await this.platform.files.pick(accept);
    if (!f) return null;
    const a = await this.attach(ownerType, ownerId, f);
    if (a) this.toast.success(`Attached ${a.filename}.`);
    return a;
  }

  /** Store bytes + attachment record. Returns null (with an error toast) when the file is too large. */
  async attach(ownerType: Attachment['ownerType'], ownerId: string, f: PickedFile): Promise<Attachment | null> {
    if (f.data.byteLength > MAX_ATTACHMENT_BYTES) {
      this.toast.error(`“${f.name}” is larger than 25 MB.`);
      return null;
    }
    const filename = safeFilename(f.name);
    const key = newId();
    let sha = '';
    try {
      const buf = await crypto.subtle.digest('SHA-256', f.data.slice().buffer as ArrayBuffer);
      sha = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      /* digest unavailable */
    }
    const mime = f.mime && f.mime !== 'application/octet-stream' ? f.mime : mimeForName(filename);
    await this.store.persist([
      { sql: 'INSERT OR REPLACE INTO blobs (key, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?)', params: [key, mime, f.data.byteLength, f.data, nowIso()] },
    ]);
    return this.store.create('attachment', {
      ownerType, ownerId, filename, mime, size: f.data.byteLength, sha256: sha, localKey: key, remoteKey: null, uploadState: 'local',
    });
  }

  /** Attach several picked or dropped files. Resolves how many were added. */
  async attachMany(ownerType: Attachment['ownerType'], ownerId: string, list: readonly File[]): Promise<number> {
    const added: Attachment[] = [];
    for (const f of list) {
      // Checked before reading, so a huge file never fills memory.
      if (f.size > MAX_ATTACHMENT_BYTES) {
        this.toast.error(`“${f.name}” is larger than 25 MB.`);
        continue;
      }
      if (f.size === 0) {
        this.toast.error(`“${f.name}” is empty.`);
        continue;
      }
      try {
        const a = await this.attach(ownerType, ownerId, { name: f.name, mime: f.type || mimeForName(f.name), data: new Uint8Array(await f.arrayBuffer()) });
        if (a) added.push(a);
      } catch {
        this.toast.error(`“${f.name}” couldn’t be read. Folders can’t be attached.`);
      }
    }
    if (added.length) {
      this.toast.success(added.length === 1 ? `Attached ${added[0].filename}.` : `Attached ${added.length} files.`);
      if (this.sync.isSynced()) void this.sync.syncNow();
    }
    return added.length;
  }

  /** Try a failed upload again. */
  retry(a: Attachment): void {
    this.store.update('attachment', a.id, { uploadState: 'pending' });
    void this.sync.syncNow();
  }

  /** Share sheet (phones): WhatsApp, email, Drive… */
  async share(a: Attachment): Promise<void> {
    if (!this.platform.files.share) return;
    try {
      const { data, mime } = await this.files.bytes(a);
      await this.platform.files.share(a.filename, mime || a.mime, data);
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }

  /** Save (download/open) the file through the platform. */
  async download(a: Attachment): Promise<void> {
    const err = await this.files.openForUser(a, (m) => this.toast.show(m));
    if (err) this.toast.error(err);
  }

  /** Move to Trash with Undo. */
  remove(a: Attachment): void {
    this.store.remove('attachment', a.id);
    this.toast.success(`Removed ${a.filename}.`, { label: 'Undo', run: () => this.store.restore('attachment', a.id) });
  }

  size(n: number): string {
    return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  }
}
