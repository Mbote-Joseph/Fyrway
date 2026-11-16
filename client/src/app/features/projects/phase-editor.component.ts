import { ChangeDetectionStrategy, Component, model } from '@angular/core';
import type { TemplatePhase, WbsKind } from '../../core/model/types';
import { addPhase, movePhase, removePhase, updatePhase } from '../../core/domain/templates';
import { IconComponent } from '../../shared/ui/icon.component';

/** Edit template phases: add, remove, reorder (buttons), titles, deliverables and tasks. */
@Component({
  selector: 'fy-phase-editor',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol class="phases" aria-label="Phases">
      @for (ph of phases(); track ph.key; let i = $index, first = $first, last = $last) {
        <li class="card phase" [attr.aria-label]="'Phase ' + (i + 1) + ': ' + ph.title">
          <div class="row phase-head">
            <span class="mono muted">{{ i + 1 }}</span>
            <label class="sr-only" [attr.for]="'ph-title-' + ph.key">Phase {{ i + 1 }} title</label>
            <input class="input grow" [id]="'ph-title-' + ph.key" [value]="ph.title" (change)="set(i, { title: val($event) || 'Untitled phase' })" (keydown.enter)="$event.preventDefault(); $any($event.target).blur()" />
            <label class="sr-only" [attr.for]="'ph-kind-' + ph.key">Phase {{ i + 1 }} type</label>
            <select class="select kind" [id]="'ph-kind-' + ph.key" [value]="ph.kind" (change)="set(i, { kind: $any(val($event)) })">
              <option value="phase">Phase</option><option value="deliverable">Deliverable</option>
            </select>
            <label class="checkbox"><input type="checkbox" [checked]="ph.milestone" (change)="set(i, { milestone: $any($event.target).checked })" /> Milestone</label>
            <button class="btn ghost icon sm" type="button" (click)="move(i, 'up')" [disabled]="first" [attr.aria-label]="'Move ' + ph.title + ' up'"><fy-icon name="arrowUp" [size]="16" /></button>
            <button class="btn ghost icon sm" type="button" (click)="move(i, 'down')" [disabled]="last" [attr.aria-label]="'Move ' + ph.title + ' down'"><fy-icon name="arrowDown" [size]="16" /></button>
            <button class="btn ghost sm" type="button" (click)="remove(i)" [attr.aria-label]="'Remove phase ' + ph.title">Remove</button>
          </div>
          <div class="grid-2">
            <div class="field"><label [attr.for]="'ph-del-' + ph.key">Deliverables (one per line)</label>
              <textarea class="textarea" [id]="'ph-del-' + ph.key" [value]="ph.deliverables.join('\\n')" (change)="set(i, { deliverables: lines($event) })"></textarea></div>
            <div class="field"><label [attr.for]="'ph-tasks-' + ph.key">Tasks (one per line)</label>
              <textarea class="textarea" [id]="'ph-tasks-' + ph.key" [value]="ph.tasks.join('\\n')" (change)="set(i, { tasks: lines($event) })"></textarea></div>
          </div>
        </li>
      }
    </ol>
    <div class="row">
      <label class="sr-only" for="ph-new">New phase title</label>
      <input #newTitle id="ph-new" class="input" placeholder="New phase title" (keydown.enter)="$event.preventDefault(); add(newTitle.value); newTitle.value = ''" />
      <button class="btn" type="button" (click)="add(newTitle.value); newTitle.value = ''"><fy-icon name="plus" [size]="16" /> Add phase</button>
    </div>`,
  styles: [
    `.phases { list-style: none; margin: 0 0 12px; padding: 0; display: flex; flex-direction: column; gap: 12px; }
     .phase { padding: 12px; } .phase-head { margin-bottom: 8px; flex-wrap: wrap; } .phase-head .grow { flex: 1; min-width: 160px; }
     .kind { width: auto; } .textarea { min-height: 72px; }`,
  ],
})
export class PhaseEditorComponent {
  readonly phases = model.required<TemplatePhase[]>();

  protected val(e: Event) {
    return (e.target as HTMLInputElement).value.trim();
  }
  protected lines(e: Event) {
    return (e.target as HTMLTextAreaElement).value.split('\n').map((s) => s.trim()).filter(Boolean);
  }
  protected set(i: number, patch: Partial<Omit<TemplatePhase, 'key'>> & { kind?: WbsKind }) {
    this.phases.set(updatePhase(this.phases(), i, patch));
  }
  protected move(i: number, dir: 'up' | 'down') {
    this.phases.set(movePhase(this.phases(), i, dir));
  }
  protected remove(i: number) {
    this.phases.set(removePhase(this.phases(), i));
  }
  protected add(title: string) {
    const t = title.trim();
    if (!t) return;
    this.phases.set(addPhase(this.phases(), { title: t }));
  }
}
