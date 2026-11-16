import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { newId } from '../../core/data/ids';
import type { ChecklistItem } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';

/** Add / check / remove / reorder checklist items (buttons, no drag needed). */
@Component({
  selector: 'fy-checklist-editor',
  imports: [FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  @if (items().length) {
    <p class="small muted" style="margin:0 0 4px">{{ doneCount() }} of {{ items().length }} done</p>
  }
  <ul class="list" [attr.aria-label]="label()">
    @for (it of items(); track it.id; let i = $index; let first = $first; let last = $last) {
      <li class="row item">
        <label class="checkbox grow">
          <input type="checkbox" [checked]="it.done" (change)="toggle(it)" />
          <span [class.done]="it.done">{{ it.text }}</span>
        </label>
        <button type="button" class="btn ghost icon sm" [disabled]="first" (click)="move(i, -1)" [attr.aria-label]="'Move ' + it.text + ' up'"><fy-icon name="arrowUp" [size]="14" /></button>
        <button type="button" class="btn ghost icon sm" [disabled]="last" (click)="move(i, 1)" [attr.aria-label]="'Move ' + it.text + ' down'"><fy-icon name="arrowDown" [size]="14" /></button>
        <button type="button" class="btn ghost icon sm" (click)="remove(it)" [attr.aria-label]="'Remove ' + it.text"><fy-icon name="close" [size]="14" /></button>
      </li>
    }
  </ul>
  <form class="row add" (submit)="$event.preventDefault(); add()">
    <label class="sr-only" [for]="inputId()">{{ addLabel() }}</label>
    <input class="input grow" [id]="inputId()" name="t" [(ngModel)]="text" [placeholder]="placeholder()" autocomplete="off" />
    <button type="submit" class="btn sm" [disabled]="!text.trim()">Add</button>
  </form>`,
  styles: [`
    .item { flex-wrap: nowrap; padding: 4px 0; }
    .grow { flex: 1; min-width: 0; }
    .done { text-decoration: line-through; color: var(--fyr-text-muted); }
    .add { flex-wrap: nowrap; margin-top: 6px; }
  `],
})
export class ChecklistEditorComponent {
  readonly items = input.required<ChecklistItem[]>();
  readonly label = input('Checklist');
  readonly addLabel = input('Add checklist item');
  readonly placeholder = input('Add an item');
  readonly inputId = input('cl-' + Math.random().toString(36).slice(2, 8));
  readonly changed = output<ChecklistItem[]>();
  protected text = '';
  protected readonly doneCount = computed(() => this.items().filter((i) => i.done).length);

  protected add() {
    const t = this.text.trim();
    if (!t) return;
    this.changed.emit([...this.items(), { id: newId(), text: t, done: false }]);
    this.text = '';
  }
  protected toggle(it: ChecklistItem) {
    this.changed.emit(this.items().map((x) => (x.id === it.id ? { ...x, done: !x.done } : x)));
  }
  protected remove(it: ChecklistItem) {
    this.changed.emit(this.items().filter((x) => x.id !== it.id));
  }
  protected move(i: number, d: -1 | 1) {
    const l = [...this.items()];
    const j = i + d;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j] as ChecklistItem, l[i] as ChecklistItem];
    this.changed.emit(l);
  }
}
