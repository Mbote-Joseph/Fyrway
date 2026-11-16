import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

export type AppCommand =
  | 'new-task'
  | 'new-project'
  | 'quick-capture'
  | 'search'
  | 'go-today'
  | 'go-inbox'
  | 'go-projects'
  | 'go-calendar'
  | 'go-notes'
  | 'go-clients'
  | 'go-invoices'
  | 'go-reports'
  | 'go-settings';

const ROUTES: Partial<Record<AppCommand, string>> = {
  'go-today': '/today',
  'go-inbox': '/inbox',
  'go-projects': '/projects',
  'go-calendar': '/calendar',
  'go-notes': '/notes',
  'go-clients': '/clients',
  'go-invoices': '/invoices',
  'go-reports': '/reports',
  'go-settings': '/settings',
  'new-project': '/projects/new',
};

/** macOS menu command names sent by the Electron main process (`menu:command`). */
const MENU_ALIASES: Record<string, AppCommand> = {
  'task.new': 'new-task',
  'project.new': 'new-project',
  'inbox.capture': 'quick-capture',
  search: 'search',
  'nav.today': 'go-today',
  'nav.inbox': 'go-inbox',
  'nav.projects': 'go-projects',
  'nav.calendar': 'go-calendar',
  'nav.notes': 'go-notes',
  'nav.clients': 'go-clients',
  'nav.invoices': 'go-invoices',
  'nav.reports': 'go-reports',
  'nav.settings': 'go-settings',
};

/**
 * App-wide commands from keyboard shortcuts (web), the macOS menu (Electron
 * `window.fyrway.onMenuCommand`) and the quick-add button.
 */
@Injectable({ providedIn: 'root' })
export class CommandsService {
  private readonly router = inject(Router);
  /** Quick add dialog mode; null = closed. */
  readonly quickAdd = signal<null | 'task' | 'capture'>(null);
  readonly focusSearch = signal(0);

  run(input: AppCommand | string) {
    const cmd = MENU_ALIASES[input] ?? input;
    const route = ROUTES[cmd as AppCommand];
    if (route) {
      void this.router.navigateByUrl(route);
      return;
    }
    if (cmd === 'new-task') this.quickAdd.set('task');
    else if (cmd === 'quick-capture') this.quickAdd.set('capture');
    else if (cmd === 'search') this.focusSearch.update((n) => n + 1);
  }

  /** Global keyboard shortcuts (⌘/Ctrl). Returns true when handled. */
  handleKey(e: KeyboardEvent): boolean {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || e.altKey) return false;
    const k = e.key.toLowerCase();
    const nav: Record<string, AppCommand> = {
      '1': 'go-today', '2': 'go-inbox', '3': 'go-projects', '4': 'go-calendar', '5': 'go-notes',
      '6': 'go-clients', '7': 'go-invoices', '8': 'go-reports', '9': 'go-settings', ',': 'go-settings',
    };
    let cmd: AppCommand | undefined = nav[k];
    if (k === 'k') cmd = 'search';
    if (k === 'n') cmd = e.shiftKey ? 'new-project' : 'new-task';
    if (k === 'i' && !e.shiftKey) cmd = 'quick-capture';
    if (!cmd) return false;
    e.preventDefault();
    this.run(cmd);
    return true;
  }
}
