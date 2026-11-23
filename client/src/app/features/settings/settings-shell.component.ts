import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

const SECTIONS = [
  { path: 'general', label: 'General' },
  { path: 'workspace', label: 'Workspace' },
  { path: 'invoicing', label: 'Invoicing' },
  { path: 'reminders', label: 'Reminders' },
  { path: 'account', label: 'Account' },
  { path: 'sync', label: 'Sync & account' },
  { path: 'people', label: 'People' },
  { path: 'data', label: 'Data' },
  { path: 'trash', label: 'Trash' },
  { path: 'about', label: 'About' },
];

/** Settings layout: heading + section navigation + routed section. */
@Component({
  selector: 'fy-settings-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-header"><div><p class="eyebrow">Preferences</p><h1>Settings</h1></div></header>
      <nav class="tabs" aria-label="Settings sections">
        @for (s of sections; track s.path) {
          <a [routerLink]="s.path" routerLinkActive="active" ariaCurrentWhenActive="page">{{ s.label }}</a>
        }
      </nav>
      <router-outlet />
    </div>`,
})
export class SettingsShellComponent {
  protected readonly sections = SECTIONS;
}
