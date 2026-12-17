import { RingingBarComponent } from './features/reminders/ringing-bar.component';
import { ChangeDetectionStrategy, Component, ElementRef, HostListener, computed, effect, inject, signal, viewChild } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { filter } from 'rxjs';
import { StoreService } from './core/data/store.service';
import { CommandsService } from './core/services/commands.service';
import { ThemeService } from './core/services/theme.service';
import { WorkFactsService } from './core/services/work-facts.service';
import { AuthService } from './core/services/auth.service';
import { PLATFORM } from './core/platform/platform';
import { QuickAddComponent } from './core/shell/quick-add.component';
import { DialogHostComponent } from './core/shell/dialog-host.component';
import { LockScreenComponent } from './shared/ui/lock-screen.component';
import { AppLockService } from './core/services/app-lock.service';
import { IconComponent } from './shared/ui/icon.component';

interface NavItem {
  path: string;
  label: string;
  icon: string;
  shortcut?: string;
}

const NAV: NavItem[] = [
  { path: '/today', label: 'Today', icon: 'today', shortcut: '⌘1' },
  { path: '/inbox', label: 'Inbox', icon: 'inbox', shortcut: '⌘2' },
  { path: '/projects', label: 'Projects', icon: 'projects', shortcut: '⌘3' },
  { path: '/calendar', label: 'Calendar', icon: 'calendar', shortcut: '⌘4' },
  { path: '/notes', label: 'Notes', icon: 'notes', shortcut: '⌘5' },
  { path: '/files', label: 'Files', icon: 'files' },
  { path: '/clients', label: 'Clients', icon: 'clients', shortcut: '⌘6' },
  { path: '/invoices', label: 'Invoices', icon: 'invoices', shortcut: '⌘7' },
  { path: '/reports', label: 'Reports', icon: 'reports', shortcut: '⌘8' },
  { path: '/learning', label: 'Learning', icon: 'lightbulb' },
  { path: '/settings', label: 'Settings', icon: 'settings', shortcut: '⌘9' },
];

/** Mobile tab bar: the four daily destinations + More. */
const TABS = ['/today', '/inbox', '/projects', '/calendar'];

@Component({
  selector: 'fy-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, FormsModule, IconComponent, QuickAddComponent, DialogHostComponent, RingingBarComponent, LockScreenComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly store = inject(StoreService);
  protected readonly commands = inject(CommandsService);
  protected readonly theme = inject(ThemeService);
  protected readonly lock = inject(AppLockService);
  protected readonly auth = inject(AuthService);
  private readonly platform = inject(PLATFORM);
  private readonly router = inject(Router);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');

  protected readonly nav = NAV;
  protected readonly tabs = NAV.filter((n) => TABS.includes(n.path));
  protected readonly moreItems = NAV.filter((n) => !TABS.includes(n.path));
  protected readonly moreOpen = signal(false);
  /** Full-screen account pages render without the app chrome. */
  protected readonly bare = signal(isBareUrl(globalThis.location?.hash?.replace(/^#/, '') ?? ''));
  protected readonly initials = computed(() => {
    const u = this.auth.user();
    const n = (u?.name || u?.username || u?.email || '').trim();
    const parts = n.split(/[\s@._]+/).filter(Boolean);
    return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[1][0] : '')).toUpperCase() || '?';
  });
  protected readonly isMac = /Mac/.test(globalThis.navigator?.platform ?? '');
  protected query = '';

  /** Finished work waiting to be invoiced (badge on Invoices). */
  protected readonly uninvoiced = inject(WorkFactsService).uninvoicedCount;
  protected readonly openInbox = computed(() => this.store.list('inbox_item')().filter((i) => i.state === 'open').length);
  protected readonly syncLabel = computed(() => {
    const ws = this.store.workspace();
    if (!ws || ws.mode === 'local') return { icon: 'cloudOff', text: 'Local only', cls: '' };
    const n = this.store.pendingOps();
    return n ? { icon: 'sync', text: `${n} unsynced`, cls: 'warn' } : { icon: 'sync', text: 'Synced', cls: 'ok' };
  });

  constructor() {
    effect(() => {
      if (this.commands.focusSearch() > 0) {
        const el = this.searchInput()?.nativeElement;
        if (el) {
          el.focus();
          el.select();
        } else void this.router.navigateByUrl('/search');
      }
    });
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe((e) => {
      this.moreOpen.set(false);
      this.bare.set(isBareUrl((e as NavigationEnd).urlAfterRedirects));
    });
    // Deep links from notifications / fyrway:// URLs.
    this.platform.onDeepLink((path) => void this.router.navigateByUrl(path));
    // macOS menu commands (Electron preload).
    const bridge = (globalThis as { fyrway?: { onMenuCommand?: (cb: (c: string) => void) => void } }).fyrway;
    bridge?.onMenuCommand?.((cmd) => this.commands.run(cmd));
  }

  @HostListener('document:keydown', ['$event'])
  protected onKey(e: KeyboardEvent) {
    this.commands.handleKey(e);
  }

  protected search() {
    const q = this.query.trim();
    void this.router.navigate(['/search'], { queryParams: q ? { q } : {} });
  }

  protected toggleTheme() {
    this.theme.set(this.theme.effective() === 'dark' ? 'light' : 'dark');
  }
}

function isBareUrl(url: string): boolean {
  return /^\/(welcome|auth\/)/.test(url);
}
