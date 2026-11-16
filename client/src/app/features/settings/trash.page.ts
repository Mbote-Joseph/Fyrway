import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { ENTITY_TYPES, type BaseRecord, type EntityType } from '../../core/model/types';
import { relativeTime } from '../../shared/util/format';
import { entityLabel } from './data.page';

interface TrashRow {
  entity: EntityType;
  id: string;
  title: string;
  deletedAt: string;
}

/** Trash never lists activity events (they are an audit log, not user items). */
const TRASH_ENTITIES = ENTITY_TYPES.filter((e) => e !== 'event' && e !== 'workspace');

export function trashTitle(r: BaseRecord): string {
  const x = r as unknown as { title?: string; name?: string; number?: string | null; ref?: string; text?: string; description?: string; filename?: string };
  return x.title || x.name || x.number || x.ref || x.text || x.filename || x.description || 'Untitled';
}

/** Settings → Trash: restore or permanently delete soft-deleted records. */
@Component({
  selector: 'fy-trash',
  imports: [EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack">
      <div class="row between">
        <h2 style="margin:0">Trash</h2>
        <button class="btn danger" (click)="emptyTrash()" [disabled]="rows().length === 0">Empty trash</button>
      </div>
      <p class="muted">Deleted items stay here until you delete them permanently. In a synced workspace deletions also reach your other devices.</p>
      @if (rows().length === 0) {
        <fy-empty icon="trash" title="Trash is empty" message="Items you delete appear here so you can restore them." />
      } @else {
        <ul class="list card" aria-label="Deleted items">
          @for (r of rows(); track r.entity + r.id) {
            <li class="list-item">
              <div class="grow">
                <div class="title truncate">{{ r.title }}</div>
                <div class="meta">{{ label(r.entity) }} · deleted {{ ago(r.deletedAt) }}</div>
              </div>
              <button class="btn sm" (click)="restore(r)" [attr.aria-label]="'Restore ' + r.title">Restore</button>
              <button class="btn sm danger" (click)="purge(r)" [attr.aria-label]="'Delete permanently ' + r.title">Delete permanently</button>
            </li>
          }
        </ul>
      }
    </section>`,
})
export class TrashPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly lists = TRASH_ENTITIES.map((e) => ({ e, s: this.store.trash(e) }));

  protected readonly rows = computed<TrashRow[]>(() =>
    this.lists
      .flatMap(({ e, s }) =>
        s()
          .filter((r) => !(e === 'project_template' && (r as unknown as { builtIn?: boolean }).builtIn))
          .map((r) => ({ entity: e, id: r.id, title: trashTitle(r), deletedAt: r.deletedAt ?? r.updatedAt })),
      )
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)),
  );

  protected label(e: EntityType) {
    return entityLabel(e);
  }
  protected ago(iso: string) {
    return relativeTime(iso);
  }

  protected restore(r: TrashRow) {
    this.store.restore(r.entity, r.id);
    this.toast.success(`Restored “${r.title}”.`);
  }

  protected async purge(r: TrashRow) {
    if (!(await this.confirm.confirm('Delete permanently?', `“${r.title}” will be removed from this device. This cannot be undone.`, { danger: true, confirmLabel: 'Delete permanently' })))
      return;
    this.store.purge(r.entity, r.id);
    this.toast.success(`Deleted “${r.title}” permanently.`);
  }

  protected async emptyTrash() {
    const rows = this.rows();
    if (!(await this.confirm.confirm('Empty trash?', `${rows.length} items will be permanently removed from this device. This cannot be undone.`, { danger: true, confirmLabel: 'Empty trash' })))
      return;
    this.store.transaction(() => rows.forEach((r) => this.store.purge(r.entity, r.id)));
    this.toast.success('Trash emptied.');
  }
}
