import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { WipCheck } from '../../core/domain/flow';

/** Explains the WIP policy and lets the user keep the task in Ready or override with a reason. */
@Component({
  selector: 'fy-wip-dialog',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <dialog #dlg class="fy-dialog" aria-labelledby="wip-title" aria-describedby="wip-msg" (cancel)="$event.preventDefault(); done.emit(null)">
    <form (submit)="$event.preventDefault(); override()">
      <div class="dialog-body stack">
        <h2 id="wip-title" style="margin:0">WIP limit reached</h2>
        <p id="wip-msg">{{ check().message }}</p>
        <p class="muted small">Limiting work in progress keeps work moving: finishing something frees capacity faster than starting more.
          “{{ taskTitle() }}” can stay in Ready until a slot opens, or you can start it now and record why.</p>
        <div class="field">
          <label for="wip-reason">Reason for overriding</label>
          <textarea id="wip-reason" class="textarea" name="reason" [(ngModel)]="reason" rows="3"
                    placeholder="e.g. Client deadline moved to tomorrow"></textarea>
          @if (tried() && !reason.trim()) { <span class="error" role="alert">Give a reason to override the WIP limit.</span> }
        </div>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn" (click)="done.emit(null)">Keep in Ready</button>
        <button type="submit" class="btn primary">Override and start</button>
      </div>
    </form>
  </dialog>`,
})
export class WipDialogComponent {
  readonly check = input.required<WipCheck>();
  readonly taskTitle = input('');
  readonly done = output<string | null>();
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');
  protected reason = '';
  protected readonly tried = signal(false);

  constructor() {
    afterNextRender(() => {
      this.dlg().nativeElement.showModal();
      setTimeout(() => this.dlg().nativeElement.querySelector<HTMLTextAreaElement>('textarea')?.focus());
    });
  }

  protected override() {
    this.tried.set(true);
    if (!this.reason.trim()) return;
    this.done.emit(this.reason.trim());
  }
}
