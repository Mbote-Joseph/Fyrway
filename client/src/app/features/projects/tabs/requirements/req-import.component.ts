import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../../../core/data/store.service';
import { PLATFORM } from '../../../../core/platform/platform';
import { nowIso } from '../../../../core/data/ids';
import type { Attachment, ImportSource, ReqPriority } from '../../../../core/model/types';
import { ExtractedRequirement, extractRequirements, nextRequirementRef } from '../../../../core/domain/requirements';
import { configurePdfWorker, importDocument } from '../../../../core/domain/importers';
import { ToastService } from '../../../../shared/ui/toast.service';
import { formatDateTime } from '../../../../shared/util/format';
import { ProjectContext } from '../../project-context';
import { AttachmentService } from '../../../tasks/attachment.service';
import { PRIORITY_LABEL } from './req-labels';

let workerConfigured = false;

interface PreviewItem extends ExtractedRequirement {
  include: boolean;
  acceptanceText: string;
}

/** Paste or pick a brief → preview extraction → save requirements + an import_source with the original text. */
@Component({
  selector: 'fy-req-import',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-label="Import requirements">
      <div class="card stack">
        <h3>1. Add the brief</h3>
        <div class="grid-2">
          <div class="field"><label for="imp-source">Source name</label>
            <input id="imp-source" class="input" [(ngModel)]="source" placeholder="Client brief" /></div>
          <div class="field"><span class="label">Or import a file</span>
            <div class="row"><button class="btn" type="button" (click)="pick()" [disabled]="busy()">Choose file…</button>
              <span class="muted small">TXT, Markdown, Word (.docx) or PDF with a text layer.</span></div></div>
        </div>
        @if (file(); as f) {
          <p class="banner info" role="status">Read <strong>{{ f.name }}</strong> ({{ f.format.toUpperCase() }}). Edit the text below if needed.</p>
        }
        @for (w of warnings(); track w) { <p class="banner" role="alert">{{ w }}</p> }
        @if (error()) { <p class="banner danger" role="alert">{{ error() }}</p> }
        <div class="field">
          <label for="imp-text">Brief text</label>
          <textarea id="imp-text" class="textarea tall" [ngModel]="text()" (ngModelChange)="text.set($event)" placeholder="Paste the brief, email or spec here. Bullets and sentences with must / should / could become requirements; 'Acceptance:' lines become criteria."></textarea>
        </div>
        <div class="row"><button class="btn primary" type="button" (click)="preview()" [disabled]="!text().trim()">Preview extraction</button></div>
      </div>

      @if (items().length || previewed()) {
        <div class="card stack" aria-label="Extraction preview">
          <h3>2. Review what was found</h3>
          @if (items().length === 0) {
            <p class="muted">No requirements found. Try bullets or sentences with must / should / could.</p>
          } @else {
            <p>{{ included() }} of {{ items().length }} selected. Edit anything before saving — nothing is saved yet.</p>
            <div class="table-wrap">
              <table class="table" aria-label="Extracted requirements">
                <thead><tr><th>Include</th><th>Ref</th><th>Title</th><th>Priority</th><th>Acceptance criteria (one per line)</th><th>Found at</th></tr></thead>
                <tbody>
                  @for (it of items(); track $index; let i = $index) {
                    <tr>
                      <td><input type="checkbox" [(ngModel)]="it.include" (ngModelChange)="touch()" [attr.aria-label]="'Include ' + it.title" /></td>
                      <td class="mono">{{ it.ref }}</td>
                      <td><input class="input" [(ngModel)]="it.title" [attr.aria-label]="'Title for extracted item ' + (i + 1)" /></td>
                      <td><select class="select" [(ngModel)]="it.priority" [attr.aria-label]="'Priority for extracted item ' + (i + 1)">
                        @for (p of priorities; track p) { <option [value]="p">{{ PRIORITY_LABEL[p] }}</option> }</select></td>
                      <td><textarea class="textarea short" [(ngModel)]="it.acceptanceText" [attr.aria-label]="'Acceptance criteria for extracted item ' + (i + 1)"></textarea></td>
                      <td class="muted small">{{ it.provenance }}@if (it.section) { · {{ it.section }} }</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="row"><button class="btn primary" type="button" (click)="save()" [disabled]="included() === 0">Save {{ included() }} requirements</button></div>
          }
        </div>
      }

      <div class="card stack" aria-label="Original inputs">
        <h3>Original input</h3>
        @if (ctx.imports().length === 0) { <p class="muted small">Imported briefs are kept here exactly as they were read.</p> }
        <ul class="list">
          @for (s of imports(); track s.id) {
            <li class="list-item">
              <div class="grow"><div class="title">{{ s.filename }}</div>
                <div class="meta"><span class="mono">{{ formatDateTime(s.importedAt) }}</span> · {{ s.format.toUpperCase() }} · {{ count(s.id) }} requirements
                  @if (s.unreadablePages.length) { · <span class="chip warning">Unreadable pages: {{ s.unreadablePages.join(', ') }}</span> }</div></div>
              <button class="btn sm" type="button" (click)="view(s)" [attr.aria-label]="'View original input ' + s.filename">View original</button>
            </li>
          }
        </ul>
      </div>
    </section>

    <dialog class="fy-dialog wide" #origDlg aria-labelledby="orig-title">
      <div class="dialog-body stack">
        <h2 id="orig-title">Original input: {{ viewing()?.filename }}</h2>
        @if (originalFile(); as a) {
          <p class="small">Original file: <span class="mono">{{ a.filename }}</span> ({{ files.size(a.size) }})</p>
        } @else if (viewing()?.attachmentId) {
          <p class="small muted">The original file is not on this device.</p>
        }
        <pre class="orig" tabindex="0">{{ viewing()?.originalText }}</pre>
      </div>
      <div class="dialog-actions">
        @if (originalFile(); as a) { <button class="btn" type="button" (click)="downloadOriginal(a)">Download original file</button> }
        <button class="btn" type="button" (click)="origDlg.close()">Close</button>
      </div>
    </dialog>`,
  styles: [
    `.tall { min-height: 220px; font-family: var(--fyr-font-numeric); font-size: 0.8125rem; } .short { min-height: 60px; min-width: 220px; }
     .orig { white-space: pre-wrap; max-height: 60vh; overflow: auto; background: var(--fyr-surface-2); padding: 12px; border-radius: 8px; font-size: 0.8125rem; }
     dialog.wide { width: min(760px, calc(100vw - 32px)); }`,
  ],
})
export class RequirementImportComponent {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  protected readonly files = inject(AttachmentService);
  protected readonly ctx = inject(ProjectContext);
  readonly saved = output<void>();
  protected readonly PRIORITY_LABEL = PRIORITY_LABEL;
  protected readonly priorities: ReqPriority[] = ['must', 'should', 'could', 'wont'];
  protected readonly formatDateTime = formatDateTime;

  protected source = 'Client brief';
  protected readonly text = signal('');
  protected readonly file = signal<{
    name: string; format: ImportSource['format']; pages?: { page: number; text: string }[]; unreadable: number[]; original: string;
    /** Picked bytes, kept so the original file is stored with the import. */
    bytes: Uint8Array; mime: string;
  } | null>(null);
  protected readonly warnings = signal<string[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly items = signal<PreviewItem[]>([]);
  protected readonly previewed = signal(false);
  private readonly rev = signal(0);
  protected readonly included = computed(() => (this.rev(), this.items().filter((i) => i.include).length));
  protected readonly viewing = signal<ImportSource | null>(null);
  private readonly origDlg = viewChild<ElementRef<HTMLDialogElement>>('origDlg');

  protected readonly imports = computed(() => this.ctx.imports().slice().sort((a, b) => b.importedAt.localeCompare(a.importedAt)));
  private readonly countByImport = computed(() => {
    const m = new Map<string, number>();
    for (const r of this.ctx.requirements()) if (r.importId) m.set(r.importId, (m.get(r.importId) ?? 0) + 1);
    return m;
  });
  protected count(id: string) {
    return this.countByImport().get(id) ?? 0;
  }
  protected touch() {
    this.rev.update((n) => n + 1);
  }

  protected async pick() {
    this.error.set(null);
    this.warnings.set([]);
    if (!workerConfigured) {
      configurePdfWorker('assets/pdfjs/pdf.worker.min.mjs');
      workerConfigured = true;
    }
    try {
      const f = await this.platform.files.pick(['.txt', '.md', '.docx', '.pdf']);
      if (!f) return;
      this.busy.set(true);
      const doc = await importDocument(f.name, f.data);
      const warnings = [...doc.warnings];
      if (doc.unreadablePages.length && !warnings.length) {
        warnings.push(`Pages ${doc.unreadablePages.join(', ')} have no text layer (scanned?). Fyrway does not read scanned pages.`);
      }
      this.warnings.set(warnings);
      this.file.set({ name: f.name, format: doc.format, pages: doc.pages, unreadable: doc.unreadablePages, original: doc.text, bytes: f.data, mime: f.mime });
      this.text.set(doc.text);
      if (this.source === 'Client brief') this.source = f.name;
      this.items.set([]);
      this.previewed.set(false);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  private startIndex(): number {
    const all = [...this.store.list('requirement')(), ...this.store.trash('requirement')()].filter((r) => r.projectId === this.ctx.id());
    return Number(nextRequirementRef(all).slice(4));
  }

  protected preview() {
    const f = this.file();
    // Use page-aware extraction only when the text is still exactly what was read from the file.
    const pages = f && f.pages && this.text() === f.original ? f.pages : undefined;
    const found = extractRequirements(this.text(), { source: this.source.trim() || 'Brief', startIndex: this.startIndex(), pages });
    this.items.set(found.map((r) => ({ ...r, include: r.priority !== 'wont', acceptanceText: r.acceptanceCriteria.join('\n') })));
    this.previewed.set(true);
  }

  protected async save() {
    const chosen = this.items().filter((i) => i.include && i.title.trim());
    if (!chosen.length || this.busy()) return;
    const f = this.file();
    const now = nowIso();
    const pasted = !f || this.text() !== f.original;
    // Keep the original file (even when its text was edited before extraction).
    let attachmentId: string | null = null;
    if (f) {
      this.busy.set(true);
      try {
        attachmentId = (await this.files.attach('project', this.ctx.id(), { name: f.name, mime: f.mime, data: f.bytes }))?.id ?? null;
      } finally {
        this.busy.set(false);
      }
    }
    let n = this.startIndex();
    this.store.transaction(() => {
      const src = this.store.create('import_source', {
        projectId: this.ctx.id(),
        filename: pasted ? this.source.trim() || 'Pasted brief' : f.name,
        format: pasted ? 'paste' : f.format,
        originalText: this.text(),
        unreadablePages: pasted ? [] : f.unreadable,
        importedAt: now,
        attachmentId,
      });
      for (const it of chosen) {
        this.store.create('requirement', {
          projectId: this.ctx.id(),
          ref: `REQ-${String(n++).padStart(3, '0')}`,
          title: it.title.trim(),
          description: it.description,
          source: it.source,
          priority: it.priority,
          acceptanceCriteria: it.acceptanceText.split('\n').map((s) => s.trim()).filter(Boolean),
          reviewStatus: 'draft',
          origin: 'import',
          importId: src.id,
          provenance: it.provenance,
        });
      }
    });
    this.toast.success(`Saved ${chosen.length} requirements. The original text is kept under Original input.`);
    this.items.set([]);
    this.previewed.set(false);
    this.text.set('');
    this.file.set(null);
    this.saved.emit();
  }

  protected readonly originalFile = computed(() => {
    const id = this.viewing()?.attachmentId;
    const a = id ? this.store.get('attachment', id) : undefined;
    return a && !a.deletedAt ? a : null;
  });
  protected downloadOriginal(a: Attachment) {
    void this.files.download(a);
  }

  protected view(s: ImportSource) {
    this.viewing.set(s);
    this.origDlg()?.nativeElement.showModal();
  }
}
