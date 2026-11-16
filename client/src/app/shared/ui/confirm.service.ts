import { Injectable, signal } from '@angular/core';

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  /** When set, the dialog shows a text field and resolves with its value. */
  prompt?: { label: string; value: string; required: boolean };
  resolve: (v: string | boolean | null) => void;
}

/** Accessible confirm/prompt dialogs rendered by the shell (native <dialog>). */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly current = signal<ConfirmRequest | null>(null);

  confirm(title: string, message = '', opts: { confirmLabel?: string; danger?: boolean } = {}): Promise<boolean> {
    return new Promise((resolve) =>
      this.current.set({
        title,
        message,
        confirmLabel: opts.confirmLabel ?? 'Confirm',
        danger: opts.danger ?? false,
        resolve: (v) => resolve(v === true || typeof v === 'string'),
      }),
    );
  }

  prompt(title: string, label: string, opts: { value?: string; message?: string; confirmLabel?: string; required?: boolean } = {}): Promise<string | null> {
    return new Promise((resolve) =>
      this.current.set({
        title,
        message: opts.message ?? '',
        confirmLabel: opts.confirmLabel ?? 'Save',
        danger: false,
        prompt: { label, value: opts.value ?? '', required: opts.required ?? true },
        resolve: (v) => resolve(typeof v === 'string' ? v : null),
      }),
    );
  }

  close(value: string | boolean | null) {
    const c = this.current();
    this.current.set(null);
    c?.resolve(value);
  }
}
