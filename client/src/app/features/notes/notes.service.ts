import { Injectable, inject } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { PLATFORM } from '../../core/platform/platform';
import type { Attachment, Note, NoteKind, StickyColor } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { emptySketch, safeFilename } from './stroke-utils';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const STICKY_COLORS: { value: StickyColor; label: string }[] = [
  { value: 'glow', label: 'Glow (yellow)' },
  { value: 'ember', label: 'Ember (coral)' },
  { value: 'mint', label: 'Mint (green)' },
  { value: 'sky', label: 'Sky (blue)' },
  { value: 'lilac', label: 'Lilac (purple)' },
  { value: 'cream', label: 'Cream (neutral)' },
];

export const KIND_LABELS: Record<NoteKind, string> = { text: 'Note', sticky: 'Sticky note', sketch: 'Sketch' };

/** Note CRUD shared by the notebook, the notes list and the editor. */
@Injectable({ providedIn: 'root' })
export class NotesService {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly platform = inject(PLATFORM);

  create(kind: NoteKind, scope: { projectId?: string | null; taskId?: string | null }, existing: Note[] = []): Note {
    let projectId = scope.projectId ?? null;
    if (scope.taskId && !projectId) projectId = this.store.get('task', scope.taskId)?.projectId ?? null;
    const stickies = existing.filter((n) => n.kind === 'sticky');
    const i = stickies.length;
    return this.store.create('note', {
      projectId,
      taskId: scope.taskId ?? null,
      kind,
      title: kind === 'sketch' ? 'Untitled sketch' : '',
      body: '',
      color: STICKY_COLORS[i % STICKY_COLORS.length].value,
      tags: [],
      pinned: false,
      layout: kind === 'sticky' ? { x: 16 + (i % 4) * 224, y: 16 + Math.floor(i / 4) * 184, w: 200, h: 160 } : null,
      sketch: kind === 'sketch' ? emptySketch() : null,
      previewDataUrl: null,
      transcription: null,
      linkedTaskIds: scope.taskId ? [scope.taskId] : [],
      attachmentIds: [],
      rev: 1,
      conflictOf: null,
    });
  }

  /** Every edit increments `rev` (concurrent-edit detection). */
  save(id: string, patch: Partial<Note>): Note | undefined {
    const cur = this.store.get('note', id);
    if (!cur || cur.deletedAt) return undefined;
    return this.store.update('note', id, { ...patch, rev: (cur.rev ?? 0) + 1 });
  }

  remove(note: Note) {
    this.store.remove('note', note.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('note', note.id) });
  }

  attachmentsOf(noteId: string): Attachment[] {
    return this.store.list('attachment')().filter((a) => a.ownerType === 'note' && a.ownerId === noteId);
  }

  async attach(note: Note): Promise<void> {
    const f = await this.platform.files.pick(['*/*']);
    if (!f) return;
    if (f.data.byteLength > MAX_ATTACHMENT_BYTES) {
      this.toast.error(`“${f.name}” is larger than 25 MB. Attach a smaller file.`);
      return;
    }
    const filename = safeFilename(f.name, 'attachment');
    const key = `att:${newId()}`;
    const sha = await sha256(f.data);
    await this.store.persist([
      {
        sql: 'INSERT OR REPLACE INTO blobs (key, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?)',
        params: [key, f.mime, f.data.byteLength, f.data, nowIso()],
      },
    ]);
    const att = this.store.create('attachment', {
      ownerType: 'note',
      ownerId: note.id,
      filename,
      mime: f.mime || 'application/octet-stream',
      size: f.data.byteLength,
      sha256: sha,
      localKey: key,
      remoteKey: null,
      uploadState: 'local',
    });
    this.save(note.id, { attachmentIds: [...(this.store.get('note', note.id)?.attachmentIds ?? []), att.id] });
    this.toast.success(`Attached ${filename}.`);
  }

  async download(att: Attachment): Promise<void> {
    if (!att.localKey) {
      this.toast.error('This file is not on this device yet.');
      return;
    }
    const rows = await this.store.sql<{ data: Uint8Array | ArrayBuffer | number[]; mime: string }>(
      'SELECT data, mime FROM blobs WHERE key = ?',
      [att.localKey],
    );
    const row = rows[0];
    if (!row) {
      this.toast.error('File data is missing on this device.');
      return;
    }
    const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data as ArrayBuffer);
    await this.platform.files.save(safeFilename(att.filename, 'attachment'), row.mime || att.mime, bytes);
  }

  removeAttachment(note: Note, att: Attachment) {
    this.store.remove('attachment', att.id);
    this.save(note.id, { attachmentIds: note.attachmentIds.filter((x) => x !== att.id) });
    this.toast.success(`Removed ${att.filename}.`, {
      label: 'Undo',
      run: () => {
        this.store.restore('attachment', att.id);
        const cur = this.store.get('note', note.id);
        if (cur) this.save(note.id, { attachmentIds: [...cur.attachmentIds, att.id] });
      },
    });
  }
}

async function sha256(data: Uint8Array): Promise<string> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', data.slice().buffer as ArrayBuffer);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

/** Sort: pinned first, then most recently updated. */
export function sortNotes(a: Note, b: Note): number {
  return Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt);
}

export function noteTitle(n: Note): string {
  if (n.title.trim()) return n.title.trim();
  const first = n.body.trim().split('\n')[0];
  if (first) return first.length > 60 ? first.slice(0, 57) + '…' : first;
  return n.kind === 'sketch' ? 'Untitled sketch' : n.kind === 'sticky' ? 'Empty sticky note' : 'Untitled note';
}
