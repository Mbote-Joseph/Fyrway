import { Injectable, signal } from '@angular/core';

export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'success' | 'error';
  action?: { label: string; run: () => void };
}

/** Polite live-region toasts with optional Undo action. */
@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly toasts = signal<Toast[]>([]);
  private seq = 0;

  show(message: string, opts: { kind?: Toast['kind']; action?: Toast['action']; timeoutMs?: number } = {}) {
    const t: Toast = { id: ++this.seq, message, kind: opts.kind ?? 'info', action: opts.action };
    // At most three on screen: older ones give way so toasts never cover the page.
    this.toasts.update((l) => [...l, t].slice(-3));
    setTimeout(() => this.dismiss(t.id), opts.timeoutMs ?? (opts.action ? 8000 : 4000));
    return t.id;
  }

  success(message: string, action?: Toast['action']) {
    return this.show(message, { kind: 'success', action });
  }

  error(message: string) {
    return this.show(message, { kind: 'error', timeoutMs: 8000 });
  }

  dismiss(id: number) {
    this.toasts.update((l) => l.filter((t) => t.id !== id));
  }
}
