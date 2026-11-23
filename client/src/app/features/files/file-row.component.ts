import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import type { Attachment } from '../../core/model/types';
import { PLATFORM } from '../../core/platform/platform';
import { IconComponent } from '../../shared/ui/icon.component';
import { formatDateTime } from '../../shared/util/format';
import { AttachmentService } from '../tasks/attachment.service';
import { ownerOf } from './file-owner';

/** One file: open, share (phones), upload state, remove. */
@Component({
  selector: 'fy-file-row',
  imports: [RouterLink, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="file">
    <fy-icon name="attach" [size]="16" />
    <div class="grow">
      <button type="button" class="name" (click)="open()" [attr.aria-label]="'Download ' + file().filename">{{ file().filename }}</button>
      <div class="small muted meta"><span class="mono">{{ size() }}</span> · {{ added() }}
        @if (showOwner()) { @if (owner(); as o) { · <a [routerLink]="o.link">{{ o.label }}</a> } }
        @if (state(); as s) { · <span [class.warn]="s.warn">{{ s.text }}</span> }
        @if (file().uploadState === 'failed' && synced()) { <button type="button" class="retry" (click)="svc.retry(file())" [attr.aria-label]="'Try uploading ' + file().filename + ' again'">Try again</button> }
      </div>
    </div>
    @if (canShare) { <button type="button" class="btn ghost icon sm" (click)="share()" [attr.aria-label]="'Share ' + file().filename" title="Share"><fy-icon name="share" [size]="16" /></button> }
    <button type="button" class="btn ghost icon sm" (click)="svc.remove(file())" [attr.aria-label]="'Remove ' + file().filename" title="Remove"><fy-icon name="trash" [size]="14" /></button>
  </div>`,
  styles: [`
    .file { display: flex; align-items: flex-start; gap: 8px; padding: 8px 0; }
    .file > fy-icon { margin-top: 3px; color: var(--fyr-text-muted); }
    .grow { flex: 1; min-width: 0; }
    .name { background: none; border: 0; padding: 0; font: inherit; font-weight: 600; color: var(--fyr-text); text-align: left; cursor: pointer; overflow-wrap: anywhere; min-height: 24px; }
    .name:hover { text-decoration: underline; }
    .warn { color: var(--fyr-blocked); }
    .retry { background: none; border: 0; padding: 0 4px; font: inherit; color: var(--fyr-action); text-decoration: underline; cursor: pointer; min-height: 24px; }
  `],
})
export class FileRowComponent {
  private readonly store = inject(StoreService);
  protected readonly svc = inject(AttachmentService);
  protected readonly canShare = !!inject(PLATFORM).files.share;
  readonly file = input.required<Attachment>();
  readonly showOwner = input(false);

  protected readonly synced = computed(() => this.store.workspace()?.mode === 'synced');
  protected readonly owner = computed(() => ownerOf(this.file(), this.store));
  protected readonly state = computed<{ text: string; warn: boolean } | null>(() => {
    if (!this.synced()) return null;
    switch (this.file().uploadState) {
      case 'uploaded':
        return { text: 'Shared', warn: false };
      case 'failed':
        return { text: 'Couldn’t upload', warn: true };
      default:
        return { text: 'Waiting to upload', warn: false };
    }
  });
  protected size() {
    return this.svc.size(this.file().size);
  }
  protected added() {
    return formatDateTime(this.file().createdAt);
  }
  protected open() {
    void this.svc.download(this.file());
  }
  protected share() {
    void this.svc.share(this.file());
  }
}
