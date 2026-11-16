import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { NoteEditorComponent } from './note-editor.component';
import { noteTitle } from './notes.service';

/** `/notes/:id` — full-page note editor. */
@Component({
  selector: 'fy-note-detail',
  imports: [RouterLink, IconComponent, NoteEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="page">
    <nav class="row small crumbs" aria-label="Breadcrumb">
      <a routerLink="/notes"><fy-icon name="chevronLeft" [size]="14" /> Notes</a>
      @if (project(); as p) { <span>/</span><a [routerLink]="['/projects', p.id]">{{ p.name }}</a> }
      @if (task(); as t) { <span>/</span><a [routerLink]="['/tasks', t.id]">{{ t.title }}</a> }
    </nav>
    @if (note(); as n) {
      <h1 class="ttl">{{ title() }}</h1>
      <div class="card"><fy-note-editor [noteId]="n.id" (deleted)="afterDelete()" /></div>
    } @else {
      <h1>Note not found</h1>
      <p class="muted">This note may have been moved to Trash or deleted on another device.</p>
      <a class="btn" routerLink="/notes">Back to notes</a>
    }
  </div>`,
  styles: [`.crumbs { margin-bottom: 8px; } .crumbs a { display: inline-flex; align-items: center; gap: 2px; } .ttl { margin: 0 0 16px; }`],
})
export class NoteDetailPage {
  private readonly store = inject(StoreService);
  private readonly router = inject(Router);
  readonly id = input.required<string>();
  protected readonly note = computed(() => this.store.get('note', this.id()));
  protected readonly title = computed(() => {
    const n = this.note();
    return n ? noteTitle(n) : '';
  });
  protected readonly project = computed(() => this.store.get('project', this.note()?.projectId));
  protected readonly task = computed(() => this.store.get('task', this.note()?.taskId));

  protected afterDelete() {
    const t = this.task();
    const p = this.project();
    void this.router.navigateByUrl(t ? `/tasks/${t.id}` : p ? `/projects/${p.id}` : '/notes');
  }
}
