import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { whatsappUrl } from '../../core/domain/phone';
import { PLATFORM } from '../../core/platform/platform';
import { AiDraftService } from '../../core/services/ai-draft.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { addDaysISO, localToday } from '../../shared/util/format';
import { openOutside } from '../../shared/util/open-chat';

/** "Draft a progress update": what was finished, what's next, what waits on the client, as an editable message. */
@Component({
  selector: 'fy-client-update',
  imports: [FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`dialog { width: min(640px, 96vw); } .ctx { max-height: 200px; overflow: auto; white-space: pre-wrap; font-size: .85rem; background: var(--fyr-surface-2); padding: 10px; border-radius: 8px; margin: 0; }`],
  template: `
    <button type="button" class="btn" (click)="open()"><fy-icon name="lightbulb" /> Progress update</button>
    <dialog #dlg class="dialog" aria-labelledby="cu-h" (close)="busy.set(false)">
      <h2 id="cu-h">Progress update for {{ clientName() }}</h2>
      @if (!message()) {
        <p class="small">From the last 14 days of work. Check what will be used:</p>
        <pre class="ctx">{{ context() }}</pre>
        @if (ai.possible()) {
          <p class="muted small">Draft with AI sends the text above to your Fyrway server and its AI provider (Claude). Or start from a plain list and write it yourself.</p>
        } @else {
          <p class="muted small">AI drafts need sync. You can still start from the plain list.</p>
        }
        <div class="row">
          @if (ai.possible()) { <button type="button" class="btn primary" (click)="draft()" [disabled]="busy()">{{ busy() ? 'Drafting…' : 'Draft with AI' }}</button> }
          <button type="button" class="btn" (click)="plain()">Use the plain list</button>
          <button type="button" class="btn ghost" (click)="dlg.close()">Cancel</button>
        </div>
      } @else {
        <label for="cu-msg" class="small">Edit before sending</label>
        <textarea id="cu-msg" class="textarea" rows="10" [ngModel]="message()" (ngModelChange)="message.set($event)"></textarea>
        <div class="row" style="margin-top: 12px">
          @if (waUrl()) { <button type="button" class="btn primary" (click)="sendWhatsApp()"><fy-icon name="whatsapp" /> Open in WhatsApp</button> }
          <button type="button" class="btn" (click)="copy()"><fy-icon name="copy" /> Copy</button>
          <button type="button" class="btn ghost" (click)="message.set('')">Start over</button>
          <button type="button" class="btn ghost" (click)="dlg.close()">Close</button>
        </div>
      }
    </dialog>
  `,
})
export class ClientUpdateDialogComponent {
  readonly clientId = input.required<string>();
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly platform = inject(PLATFORM);
  protected readonly ai = inject(AiDraftService);
  protected readonly dlg = viewChild<ElementRef<HTMLDialogElement>>('dlg');
  protected readonly busy = signal(false);
  protected readonly message = signal('');

  protected readonly client = computed(() => this.store.get('client', this.clientId()));
  protected readonly clientName = computed(() => this.client()?.name ?? 'client');
  protected readonly waUrl = computed(() => whatsappUrl(this.client()?.phone));

  /** Plain-text facts: finished (14 days), in progress, waiting on the client, due in the next 14 days. */
  protected readonly context = computed(() => {
    const id = this.clientId();
    const today = localToday();
    const since = addDaysISO(today, -14);
    const soon = addDaysISO(today, 14);
    const tasks = this.store.list('task')().filter((t) => t.clientId === id);
    const pname = (pid: string) => this.store.get('project', pid)?.name ?? '';
    const label = (t: { title: string; projectId: string }) => `${t.title}${pname(t.projectId) ? ` (${pname(t.projectId)})` : ''}`;
    const done = tasks.filter((t) => t.status === 'done' && (t.completedAt ?? t.updatedAt).slice(0, 10) >= since);
    const doing = tasks.filter((t) => t.status === 'in_progress' || t.status === 'in_review');
    const waiting = tasks.filter((t) => t.blocked && t.status !== 'done' && t.status !== 'cancelled');
    const next = tasks.filter((t) => t.dueDate && t.dueDate >= today && t.dueDate <= soon && t.status !== 'done' && t.status !== 'cancelled' && !doing.includes(t));
    const out = [`Client: ${this.clientName()}`, `Today: ${today}`, '', 'Finished in the last 14 days:'];
    out.push(...(done.length ? done.map((t) => `- ${label(t)}`) : ['- (none)']));
    out.push('', 'In progress:', ...(doing.length ? doing.map((t) => `- ${label(t)}`) : ['- (none)']));
    out.push('', 'Waiting:', ...(waiting.length ? waiting.map((t) => `- ${label(t)}${t.blockedReason ? `: ${t.blockedReason}` : ''}`) : ['- (none)']));
    out.push('', 'Coming up (due in the next 14 days):', ...(next.length ? next.map((t) => `- ${label(t)}, due ${t.dueDate}`) : ['- (none)']));
    return out.join('\n');
  });

  protected open() {
    this.message.set('');
    this.dlg()?.nativeElement.showModal();
  }

  protected async draft() {
    this.busy.set(true);
    try {
      const d = await this.ai.draft('client_update', this.context());
      this.message.set(d.message || this.plainText());
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected plain() {
    this.message.set(this.plainText());
  }
  private plainText() {
    const body = this.context().split('\n').slice(3).join('\n');
    return `Hello ${this.clientName()},\n\nA quick update on your work:\n\n${body}\n\nThank you.`;
  }

  protected async copy() {
    try {
      await navigator.clipboard.writeText(this.message());
      this.toast.success('Copied.');
    } catch {
      this.toast.error('Could not copy. Select the text and copy it.');
    }
  }

  protected sendWhatsApp() {
    const url = this.waUrl();
    if (url) openOutside(this.platform, `${url}?text=${encodeURIComponent(this.message())}`);
  }
}
