import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import type { Attachment } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { AttachmentService } from '../tasks/attachment.service';
import { FileRowComponent } from './file-row.component';

/** Files of one task, project, client or the workspace: upload several at once, drop, open, share, remove. */
@Component({
  selector: 'fy-files',
  imports: [IconComponent, FileRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="drop" [class.over]="over()" (dragover)="drag($event, true)" (dragleave)="drag($event, false)" (drop)="dropped($event)">
    <ul class="list" [attr.aria-label]="listLabel()">
      @for (a of files(); track a.id) {
        <li><fy-file-row [file]="a" /></li>
      } @empty { <li class="muted small empty">{{ emptyText() }}</li> }
    </ul>
    <div class="row">
      <button type="button" class="btn sm" (click)="pick()" [disabled]="busy()"><fy-icon name="attach" [size]="16" /> {{ busy() ? 'Adding…' : buttonLabel() }}</button>
      <span class="muted small">{{ hint() }}</span>
    </div>
    <input #picker type="file" multiple hidden tabindex="-1" aria-hidden="true" (change)="picked($event)" />
  </div>`,
  styles: [`
    .drop { border-radius: 12px; }
    .drop.over { outline: 2px dashed var(--fyr-action); outline-offset: 4px; background: var(--fyr-surface-2); }
    .list { margin-bottom: 8px; }
    .empty { padding: 4px 0; }
  `],
})
export class FilesComponent {
  private readonly store = inject(StoreService);
  private readonly svc = inject(AttachmentService);
  private readonly picker = viewChild.required<ElementRef<HTMLInputElement>>('picker');

  readonly ownerType = input.required<Attachment['ownerType']>();
  readonly ownerId = input.required<string>();
  readonly buttonLabel = input('Attach file');
  readonly emptyText = input('No files yet.');
  readonly listLabel = input('Files');

  protected readonly over = signal(false);
  protected readonly busy = signal(false);
  protected readonly files = computed(() =>
    this.store
      .list('attachment')()
      .filter((a) => a.ownerType === this.ownerType() && a.ownerId === this.ownerId())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  );
  protected readonly hint = computed(() =>
    this.store.workspace()?.mode === 'synced' ? 'Up to 25 MB each. Shared with everyone in this workspace.' : 'Up to 25 MB each. Stays on this device until sync is on.',
  );

  protected pick() {
    const el = this.picker().nativeElement;
    el.value = '';
    el.click();
  }
  protected picked(ev: Event) {
    void this.add((ev.target as HTMLInputElement).files);
  }
  protected drag(ev: DragEvent, on: boolean) {
    if (!ev.dataTransfer?.types.includes('Files')) return;
    ev.preventDefault();
    this.over.set(on);
  }
  protected dropped(ev: DragEvent) {
    ev.preventDefault();
    this.over.set(false);
    void this.add(ev.dataTransfer?.files ?? null);
  }
  private async add(list: FileList | null) {
    if (!list?.length || this.busy()) return;
    this.busy.set(true);
    try {
      await this.svc.attachMany(this.ownerType(), this.ownerId(), [...list]);
    } finally {
      this.busy.set(false);
    }
  }
}
