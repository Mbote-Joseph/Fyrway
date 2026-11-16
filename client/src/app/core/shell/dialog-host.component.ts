import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { ToastService } from '../../shared/ui/toast.service';

/** Renders confirm/prompt dialogs and toasts (aria-live). */
@Component({
  selector: 'fy-dialog-host',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <dialog #dlg class="fy-dialog" aria-labelledby="cf-title" (cancel)="$event.preventDefault(); confirm.close(null)">
    @if (confirm.current(); as c) {
      <form (submit)="$event.preventDefault(); ok()">
        <div class="dialog-body stack">
          <h2 id="cf-title" style="margin:0">{{ c.title }}</h2>
          @if (c.message) { <p class="muted" style="white-space:pre-line">{{ c.message }}</p> }
          @if (c.prompt) {
            <div class="field">
              <label for="cf-input">{{ c.prompt.label }}</label>
              <input id="cf-input" class="input" name="v" [(ngModel)]="value" autocomplete="off" />
            </div>
          }
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn" (click)="confirm.close(null)">Cancel</button>
          <button type="submit" class="btn" [class.primary]="!c.danger" [class.danger]="c.danger"
                  [disabled]="c.prompt?.required && !value.trim()">{{ c.confirmLabel }}</button>
        </div>
      </form>
    }
  </dialog>
  <div class="toasts" role="status" aria-live="polite">
    @for (t of toast.toasts(); track t.id) {
      <div class="toast" [class]="'toast ' + t.kind">
        <span>{{ t.message }}</span>
        @if (t.action) { <button class="btn sm ghost" (click)="t.action.run(); toast.dismiss(t.id)">{{ t.action.label }}</button> }
        <button class="btn sm ghost icon" aria-label="Dismiss" (click)="toast.dismiss(t.id)">×</button>
      </div>
    }
  </div>`,
  styles: [`
    .toasts { position: fixed; z-index: 1000; left: 50%; transform: translateX(-50%); bottom: calc(24px + var(--safe-bottom));
      display: flex; flex-direction: column; gap: 8px; width: min(480px, calc(100vw - 32px)); pointer-events: none; }
    @media (max-width: 900px) { .toasts { bottom: calc(var(--fyr-tabbar-height) + var(--safe-bottom) + 12px); } }
    .toast { pointer-events: auto; display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 16px; border-radius: 12px;
      background: #211725; color: #FFF7EF; box-shadow: var(--fyr-shadow); }
    .toast span { flex: 1; }
    .toast .btn { color: #FFC475; }
    .toast.error { background: #9D3037; color: #fff; }
    .toast.error .btn { color: #fff; }
  `],
})
export class DialogHostComponent {
  protected readonly confirm = inject(ConfirmService);
  protected readonly toast = inject(ToastService);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');
  protected value = '';

  constructor() {
    effect(() => {
      const c = this.confirm.current();
      const d = this.dlg().nativeElement;
      if (c && !d.open) {
        this.value = c.prompt?.value ?? '';
        d.showModal();
      } else if (!c && d.open) d.close();
    });
  }

  protected ok() {
    const c = this.confirm.current();
    if (!c) return;
    this.confirm.close(c.prompt ? this.value.trim() : true);
  }
}
