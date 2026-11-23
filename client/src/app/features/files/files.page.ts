import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import type { Attachment } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { FileRowComponent } from './file-row.component';
import { FilesComponent } from './files.component';
import { ownerOf } from './file-owner';

/** Files: everything uploaded in the workspace, shared with its people when sync is on. */
@Component({
  selector: 'fy-files-page',
  imports: [FormsModule, RouterLink, IconComponent, FilesComponent, FileRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="page">
    <header class="page-header"><div><p class="eyebrow">Workspace</p><h1>Files</h1></div>
      <a class="btn" routerLink="/settings/people"><fy-icon name="users" /> People</a></header>
    <div class="stack-lg">
      @if (!synced()) {
        <p class="banner info" role="note"><fy-icon name="info" /> <span>Files stay on this device. <a routerLink="/settings/sync">Turn on sync</a> to share them with other people and your other devices.</span></p>
      }
      <section class="card stack" aria-labelledby="fs-h">
        <h2 id="fs-h">Shared files</h2>
        <fy-files ownerType="workspace" [ownerId]="wsId()" buttonLabel="Upload files" emptyText="Drop files here, or press Upload files." listLabel="Shared files" />
      </section>
      <section class="card stack" aria-labelledby="fa-h">
        <div class="card-header"><h2 id="fa-h">On tasks, projects and clients</h2><span class="muted small" aria-live="polite">{{ rows().length }} of {{ linked().length }}</span></div>
        @if (linked().length) {
          <div class="row tools">
            <div class="field grow"><label for="ff-q">Search files</label>
              <input id="ff-q" class="input" type="search" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="File, task, project or client" /></div>
            <div class="field"><label for="ff-k">From</label>
              <select id="ff-k" class="select" [ngModel]="kind()" (ngModelChange)="kind.set($event)">
                <option value="">Anywhere</option>
                @for (k of kinds(); track k) { <option [value]="k">{{ k }}s</option> }
              </select></div>
          </div>
          <ul class="list" aria-label="Files on work">
            @for (r of rows(); track r.a.id) { <li><fy-file-row [file]="r.a" [showOwner]="true" /></li> }
            @empty { <li class="muted small">No files match.</li> }
          </ul>
        } @else {
          <p class="muted small" style="margin:0">Files you attach to a task, project, client or note show up here too.</p>
        }
      </section>
    </div>
  </div>`,
  styles: [`.tools { align-items: flex-end; } .tools .grow { flex: 1 1 220px; }`],
})
export class FilesPage {
  private readonly store = inject(StoreService);
  protected readonly wsId = this.store.activeWorkspaceId;
  protected readonly synced = computed(() => this.store.workspace()?.mode === 'synced');
  protected readonly q = signal('');
  protected readonly kind = signal('');
  protected readonly linked = computed(() =>
    this.store
      .list('attachment')()
      .filter((a) => a.ownerType !== 'workspace')
      .map((a: Attachment) => ({ a, o: ownerOf(a, this.store) }))
      .filter((r) => !!r.o)
      .sort((x, y) => y.a.createdAt.localeCompare(x.a.createdAt)),
  );
  protected readonly kinds = computed(() => [...new Set(this.linked().map((r) => r.o!.kind))].sort());
  protected readonly rows = computed(() => {
    const q = this.q().trim().toLowerCase();
    const k = this.kind();
    return this.linked().filter((r) => (!k || r.o!.kind === k) && (!q || `${r.a.filename} ${r.o!.label}`.toLowerCase().includes(q)));
  });
}
