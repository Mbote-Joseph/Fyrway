import { Injectable, computed, inject } from '@angular/core';
import { StoreService } from '../data/store.service';
import { PLATFORM } from '../platform/platform';
import { AuthService, toApiError } from './auth.service';

export type DraftTask = 'client_update' | 'quote_lines';
export interface QuoteLineDraft {
  description: string;
  quantity: string;
  unitRate: string;
}

/**
 * AI drafts from the sync server (`POST /api/ai/draft`). Only text the user has seen and
 * approved is sent; the result is a draft the user edits. Nothing is saved or sent by the server.
 */
@Injectable({ providedIn: 'root' })
export class AiDraftService {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly auth = inject(AuthService);

  /** Drafting needs a synced workspace (the server holds the AI key). */
  readonly possible = computed(() => this.store.workspace()?.mode === 'synced' && !!this.platform.apiBaseUrl());

  draft(task: 'client_update', context: string): Promise<{ message: string }>;
  draft(task: 'quote_lines', context: string): Promise<{ lines: QuoteLineDraft[]; notes: string }>;
  async draft(task: DraftTask, context: string): Promise<unknown> {
    if (!this.possible()) throw new Error('AI drafts work when sync is set up (Settings → Sync & account).');
    let res: Response;
    try {
      const auth = await this.auth.authHeaders().catch(() => ({}) as Record<string, string>);
      res = await fetch(`${this.platform.apiBaseUrl()}/api/ai/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...auth },
        body: JSON.stringify({ workspaceId: this.store.activeWorkspaceId(), task, context: context.slice(0, 20000) }),
      });
    } catch {
      throw new Error('Could not reach the sync server. Check your connection.');
    }
    if (res.status === 501 || res.status === 404) throw new Error('AI is not set up on your server (it needs an AI key in the server settings).');
    if (res.status === 502 || res.status === 403 || res.status === 400) throw new Error((await toApiError(res)).message);
    if (!res.ok) throw new Error(`The server could not make a draft (HTTP ${res.status}).`);
    return res.json();
  }
}
