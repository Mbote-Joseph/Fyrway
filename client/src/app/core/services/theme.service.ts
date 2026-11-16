import { Injectable, signal } from '@angular/core';

export type ThemePref = 'system' | 'light' | 'dark';

/** Theme preference is a per-device convenience (localStorage), applied as html[data-theme]. */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly pref = signal<ThemePref>(this.load());

  constructor() {
    this.apply(this.pref());
  }

  set(p: ThemePref) {
    this.pref.set(p);
    try {
      localStorage.setItem('fyrway.theme', p);
    } catch {
      /* storage unavailable */
    }
    this.apply(p);
  }

  /** Effective theme right now. */
  effective(): 'light' | 'dark' {
    const p = this.pref();
    if (p !== 'system') return p;
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  private load(): ThemePref {
    try {
      const v = localStorage.getItem('fyrway.theme');
      if (v === 'light' || v === 'dark' || v === 'system') return v;
    } catch {
      /* ignore */
    }
    return 'system';
  }

  private apply(p: ThemePref) {
    if (typeof document !== 'undefined') document.documentElement.dataset['theme'] = p;
  }
}
