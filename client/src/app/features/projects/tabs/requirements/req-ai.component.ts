import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { StoreService } from '../../../../core/data/store.service';
import { PLATFORM } from '../../../../core/platform/platform';
import { newId, nowIso } from '../../../../core/data/ids';
import {
  DiffEntry,
  ServerAiSuggestion,
  applyApprovedSuggestions,
  blockInvalidDependencies,
  buildSuggestionDiff,
  mapServerSuggestions,
  vetApprovedDependencies,
} from '../../../../core/domain/ai';
import { ToastService } from '../../../../shared/ui/toast.service';
import { ProjectContext } from '../../project-context';
import { AuthService, toApiError } from '../../../../core/services/auth.service';

export const AI_NOT_CONFIGURED = 'AI suggestions are not configured on this server.';
export const AI_CHECKING = 'Checking whether AI suggestions are available…';
export const AI_UNREACHABLE = 'Could not reach the sync server to check AI availability.';

type AiStatus = 'unknown' | 'checking' | 'available' | 'unavailable' | 'unreachable';

/**
 * Optional AI suggestions. Disabled unless sync is configured and `GET /api/ai/status` reports the
 * server has a provider; nothing is sent before the user approves an explicit list of what will be
 * transmitted. Results (requirements, tasks, estimates, dependencies) are a reviewable diff; only
 * approved entries are applied, approved requirements are never modified, and dependency
 * suggestions go through `validateDependency` (cycles are skipped and reported).
 */
@Component({
  selector: 'fy-req-ai',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="ai-wrap">
      <button class="btn" type="button" (click)="start()" [disabled]="!!disabledReason()" [attr.aria-describedby]="disabledReason() ? 'ai-why' : null">Suggest with AI</button>
      @if (disabledReason()) { <span id="ai-why" class="muted small">{{ disabledReason() }}</span> }
    </span>

    <dialog class="fy-dialog wide" #consentDlg aria-labelledby="ai-consent-title">
      <div class="dialog-body stack">
        <h2 id="ai-consent-title">Send project text for AI suggestions?</h2>
        <p>Nothing has been sent. If you approve, Fyrway sends the following to <span class="mono">{{ endpoint() }}</span>. The server proxies the AI provider; no API key is stored in the app.</p>
        <ul>
          <li>Project name and objective, scope and out-of-scope text</li>
          <li>{{ ctx.requirements().length }} requirement titles, descriptions and acceptance criteria</li>
          <li>{{ ctx.tasks().length }} task titles and estimates</li>
          <li>{{ payload().length }} characters in total</li>
        </ul>
        <details><summary>Show exactly what will be sent</summary><pre class="payload" tabindex="0">{{ payload() }}</pre></details>
        <p class="muted small">Suggestions come back as a diff marked “AI suggestion”. Nothing changes until you approve individual items.</p>
      </div>
      <div class="dialog-actions">
        <button class="btn" type="button" (click)="consentDlg.close()">Don't send</button>
        <button class="btn primary" type="button" (click)="send()">Approve and send</button>
      </div>
    </dialog>

    <dialog class="fy-dialog wide" #diffDlg aria-labelledby="ai-diff-title">
      <div class="dialog-body stack">
        <h2 id="ai-diff-title">AI suggestions</h2>
        @if (busy()) { <p role="status">Waiting for suggestions…</p> }
        @if (error()) { <p class="banner danger" role="alert">{{ error() }}</p> }
        @if (!busy() && !error() && diff().length === 0) { <p>No new suggestions.</p> }
        @for (d of diff(); track d.diffId) {
          <article class="card stack ai-item">
            <div class="row">
              <label class="checkbox"><input type="checkbox" [disabled]="!!d.blocked" [checked]="approved().has(d.diffId)" (change)="toggle(d.diffId)" /> {{ d.op === 'add' ? 'Add' : 'Change' }} {{ d.kind === 'estimate' ? 'estimate' : d.entity }}: <strong>{{ d.title }}</strong></label>
              <span class="chip warning">AI suggestion</span>
              @if (d.blocked) { <span class="chip blocked">Not applied: {{ d.blocked }}</span> }
            </div>
            <table class="table small" [attr.aria-label]="'Changes for ' + d.title">
              <thead><tr><th>Field</th><th>Now</th><th>Suggested</th></tr></thead>
              <tbody>@for (f of d.fields; track f.field) { <tr><td>{{ f.field }}</td><td class="muted">{{ show(f.before) }}</td><td>{{ show(f.after) }}</td></tr> }</tbody>
            </table>
            @if (d.rationale) { <p class="small">Why: {{ d.rationale }}</p> }
            @if (d.assumptions.length) { <p class="small muted">Assumptions: {{ d.assumptions.join('; ') }}</p> }
          </article>
        }
      </div>
      <div class="dialog-actions">
        <button class="btn" type="button" (click)="diffDlg.close()">Close</button>
        <button class="btn primary" type="button" (click)="apply()" [disabled]="approved().size === 0">Apply {{ approved().size }} approved</button>
      </div>
    </dialog>`,
  styles: [
    `.ai-wrap { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; } dialog.wide { width: min(760px, calc(100vw - 32px)); }
     .payload { white-space: pre-wrap; max-height: 40vh; overflow: auto; background: var(--fyr-surface-2); padding: 8px; border-radius: 8px; font-size: 0.75rem; }`,
  ],
})
export class RequirementAiComponent {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  protected readonly ctx = inject(ProjectContext);
  private readonly auth = inject(AuthService);
  private readonly consentDlg = viewChild<ElementRef<HTMLDialogElement>>('consentDlg');
  private readonly diffDlg = viewChild<ElementRef<HTMLDialogElement>>('diffDlg');

  protected readonly status = signal<AiStatus>('unknown');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly diff = signal<DiffEntry[]>([]);
  protected readonly approved = signal<Set<string>>(new Set());

  protected readonly endpoint = computed(() => `${this.platform.apiBaseUrl()}/api/ai/suggest`);
  protected readonly disabledReason = computed(() => {
    if (!this.synced()) return 'Available when sync is set up. The offline generator works without it.';
    const st = this.status();
    if (st === 'unavailable') return AI_NOT_CONFIGURED;
    if (st === 'unreachable') return AI_UNREACHABLE;
    if (st !== 'available') return AI_CHECKING;
    return null;
  });

  private readonly synced = computed(() => this.store.workspace()?.mode === 'synced' && !!this.platform.apiBaseUrl());

  constructor() {
    // Ask the server up front whether AI is configured (no project data is sent).
    effect(() => {
      if (this.synced()) untracked(() => void this.checkStatus());
    });
  }

  private async checkStatus() {
    this.status.set('checking');
    try {
      const auth = await this.auth.authHeaders().catch(() => ({}) as Record<string, string>);
      const res = await fetch(`${this.platform.apiBaseUrl()}/api/ai/status`, { headers: { Accept: 'application/json', ...auth } });
      if (res.status === 404) return this.status.set('unavailable');
      if (!res.ok) return this.status.set('unreachable');
      const body = (await res.json()) as { available?: boolean };
      this.status.set(body.available ? 'available' : 'unavailable');
    } catch {
      this.status.set('unreachable');
    }
  }

  protected readonly payload = computed(() => {
    const p = this.ctx.project();
    const lines = [`Project: ${p?.name ?? ''}`, `Objective: ${p?.objective ?? ''}`, `Scope: ${p?.scope ?? ''}`, `Out of scope: ${p?.outOfScope ?? ''}`, '', 'Requirements:'];
    for (const r of this.ctx.requirements()) {
      lines.push(`- ${r.ref} [${r.priority}] [${r.reviewStatus}] ${r.title}${r.description ? ` — ${r.description}` : ''}`);
      for (const c of r.acceptanceCriteria) lines.push(`  - Acceptance: ${c}`);
    }
    lines.push('', 'Tasks:');
    for (const t of this.ctx.tasks().filter((x) => !x.deletedAt)) {
      lines.push(`- ${t.title}${t.estimateMinutes ? ` (estimate ${t.estimateMinutes} min)` : ''}`);
    }
    return lines.join('\n').slice(0, 20000);
  });

  protected start() {
    if (this.disabledReason()) return;
    this.consentDlg()?.nativeElement.showModal();
  }

  protected async send() {
    this.consentDlg()?.nativeElement.close();
    this.busy.set(true);
    this.error.set(null);
    this.diff.set([]);
    this.approved.set(new Set());
    this.diffDlg()?.nativeElement.showModal();
    try {
      const auth = await this.auth.authHeaders().catch(() => ({}) as Record<string, string>);
      const res = await fetch(this.endpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...auth },
        body: JSON.stringify({ workspaceId: this.store.activeWorkspaceId(), kind: 'plan', context: this.payload(), limit: 15 }),
      });
      if (res.status === 501 || res.status === 404) {
        this.status.set('unavailable');
        throw new Error(AI_NOT_CONFIGURED);
      }
      if (res.status === 502) throw new Error((await toApiError(res)).message);
      if (!res.ok) throw new Error(`The server could not make suggestions (HTTP ${res.status}).`);
      const body = (await res.json()) as { suggestions?: ServerAiSuggestion[] };
      const current = { requirements: this.ctx.requirements(), tasks: this.ctx.tasks(), dependencies: this.ctx.deps() };
      const suggestions = mapServerSuggestions(body.suggestions, current);
      this.diff.set(blockInvalidDependencies(buildSuggestionDiff(current, suggestions), current.tasks, current.dependencies));
    } catch (e) {
      this.error.set(e instanceof TypeError ? 'Could not reach the sync server. Check your connection.' : e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected toggle(id: string) {
    this.approved.update((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  protected show(v: unknown) {
    if (v == null || v === '') return '—';
    return Array.isArray(v) ? v.join('; ') : String(v);
  }

  protected apply() {
    // Dependencies are re-validated together so approved suggestions cannot combine into a cycle.
    const vetted = vetApprovedDependencies(this.diff(), [...this.approved()], this.ctx.tasks(), this.ctx.deps());
    const res = applyApprovedSuggestions(this.diff(), vetted.approvedIds, {
      projectId: this.ctx.id(),
      workspaceId: this.store.activeWorkspaceId(),
      now: nowIso(),
      newId: () => newId(),
      requirements: this.store.list('requirement')().filter((r) => r.projectId === this.ctx.id()),
      tasks: this.ctx.tasks(),
    });
    res.skipped.push(...vetted.skipped);
    this.store.transaction(() => {
      for (const c of res.creates) this.store.create(c.entity, c.record as never);
      for (const u of res.updates) this.store.update(u.entity, u.id, u.patch as never);
    });
    this.diffDlg()?.nativeElement.close();
    const reasons = [...new Set(res.skipped.map((s) => s.reason.replace(/\.$/, '')))].join('; ');
    this.toast.success(`Applied ${res.creates.length + res.updates.length} suggestions${res.skipped.length ? `, skipped ${res.skipped.length} (${reasons})` : ''}.`);
  }
}
