import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { StoreService } from '../data/store.service';
import { defaultTaskClientId, taskDefaults } from '../data/defaults';
import { ClientSelectComponent } from '../../shared/ui/client-select.component';
import { CommandsService } from '../services/commands.service';
import { ToastService } from '../../shared/ui/toast.service';
import type { InboxItem, Priority, WorkType } from '../model/types';

/** Fast add: capture to Inbox (task/idea/note) or create a task directly in a project. */
@Component({
  selector: 'fy-quick-add',
  imports: [FormsModule, ClientSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <dialog #dlg class="fy-dialog" aria-labelledby="qa-title" (close)="onClose()" (cancel)="onClose()">
    @if (isOpen()) {
    <form method="dialog" (submit)="$event.preventDefault(); save()">
      <div class="dialog-body stack">
        <div class="row between">
          <h2 id="qa-title" style="margin:0">{{ mode() === 'task' ? 'New task' : 'Quick capture' }}</h2>
          <div class="tabs" role="tablist" style="margin:0;border:0">
            <button type="button" role="tab" [attr.aria-selected]="mode()==='capture'" (click)="mode.set('capture')">Inbox</button>
            <button type="button" role="tab" [attr.aria-selected]="mode()==='task'" (click)="mode.set('task')">Task</button>
          </div>
        </div>
        <div class="field">
          <label for="qa-text">{{ mode() === 'task' ? 'Task title' : 'What needs attention?' }}</label>
          <input id="qa-text" #text class="input" name="text" [(ngModel)]="textValue" autocomplete="off" required
                 [placeholder]="mode()==='task' ? 'e.g. Send proposal draft' : 'Capture a task, idea or note'" />
        </div>
        @if (mode() === 'capture') {
          <div class="row">
            <div class="field" style="flex:1">
              <label for="qa-kind">Type</label>
              <select id="qa-kind" class="select" name="kind" [(ngModel)]="kind">
                <option value="task">Task</option><option value="idea">Idea</option><option value="note">Note</option>
              </select>
            </div>
            <div class="field" style="flex:1">
              <label for="qa-wt">Work type</label>
              <select id="qa-wt" class="select" name="wt" [(ngModel)]="workType">
                <option value="unplanned">Unplanned (incoming request)</option><option value="planned">Planned</option>
              </select>
            </div>
          </div>
        } @else {
          <div class="field">
            <label for="qa-project">Project</label>
            <select id="qa-project" class="select" name="project" [ngModel]="projectId" (ngModelChange)="setProject($event)" required>
              @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
            </select>
            @if (projects().length === 0) { <span class="hint">Create a project first, or capture to the Inbox.</span> }
          </div>
          <fy-client-select inputId="qa-client" [(value)]="clientId" />
          <div class="row">
            <div class="field" style="flex:1">
              <label for="qa-due">Due date</label>
              <input id="qa-due" type="date" class="input" name="due" [(ngModel)]="due" />
            </div>
            <div class="field" style="flex:1">
              <label for="qa-pri">Priority</label>
              <select id="qa-pri" class="select" name="pri" [(ngModel)]="priority">
                <option value="urgent">Urgent</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
              </select>
            </div>
          </div>
        }
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn" (click)="close()">Cancel</button>
        <button type="submit" class="btn primary" [disabled]="!textValue.trim() || (mode()==='task' && (!projectId || !clientId()))">
          {{ mode() === 'task' ? 'Add task' : 'Add to Inbox' }}
        </button>
      </div>
    </form>
    }
  </dialog>`,
})
export class QuickAddComponent {
  private readonly store = inject(StoreService);
  private readonly commands = inject(CommandsService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');
  private readonly textEl = viewChild<ElementRef<HTMLInputElement>>('text');
  /** Contents render only while open, so hidden labels never collide with page labels. */
  protected readonly isOpen = signal(false);

  protected readonly mode = signal<'task' | 'capture'>('capture');
  protected readonly projects = computed(() =>
    this.store.list('project')().filter((p) => p.status !== 'archived' && p.status !== 'completed').sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected textValue = '';
  protected kind: InboxItem['kind'] = 'task';
  protected workType: WorkType = 'unplanned';
  protected projectId = '';
  protected readonly clientId = signal('');
  protected due = '';
  protected priority: Priority = 'medium';

  constructor() {
    effect(() => {
      const m = this.commands.quickAdd();
      const d = this.dlg().nativeElement;
      if (m && !d.open) {
        this.mode.set(m);
        this.textValue = '';
        this.due = '';
        this.setProject(this.projectId || this.projects()[0]?.id || '');
        this.isOpen.set(true);
        d.showModal();
        setTimeout(() => this.textEl()?.nativeElement.focus());
      } else if (!m && d.open) {
        d.close();
        this.isOpen.set(false);
      }
    });
  }

  protected save() {
    const text = this.textValue.trim();
    if (!text) return;
    if (this.mode() === 'capture') {
      this.store.create('inbox_item', { text, kind: this.kind, workType: this.workType, capturedAt: new Date().toISOString(), state: 'open' });
      this.toast.success('Captured to Inbox.');
    } else {
      if (!this.projectId || !this.clientId()) return;
      const t = this.store.create('task', {
        ...taskDefaults(this.projectId, this.clientId()), title: text, dueDate: this.due || null, priority: this.priority, status: 'ready',
      });
      this.toast.success('Task added.', { label: 'Open', run: () => void this.router.navigate(['/tasks', t.id]) });
    }
    this.close();
  }

  /** Changing the project resets the client to the project's default (else "Me" for own-work projects, else none). */
  protected setProject(id: string) {
    this.projectId = id;
    this.clientId.set(defaultTaskClientId(this.store.get('project', id), this.store.activeWorkspaceId()) ?? '');
  }

  protected close() {
    this.commands.quickAdd.set(null);
  }

  protected onClose() {
    // The close event is async: ignore it if the dialog was re-opened meanwhile (fast ⌘N after save).
    if (this.dlg().nativeElement.open) return;
    this.isOpen.set(false);
    if (this.commands.quickAdd()) this.commands.quickAdd.set(null);
  }
}
