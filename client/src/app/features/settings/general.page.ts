import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ThemeService, type ThemePref } from '../../core/services/theme.service';
import { PLATFORM } from '../../core/platform/platform';

/** Settings → General: theme, text size, keyboard shortcuts. */
@Component({
  selector: 'fy-general-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stack-lg">
      <section class="card">
        <h2>Appearance</h2>
        <fieldset class="stack" style="border:0;padding:0;margin:0">
          <legend class="label">Theme</legend>
          @for (o of themes; track o.value) {
            <label class="checkbox">
              <input type="radio" name="theme" [value]="o.value" [checked]="theme.pref() === o.value" (change)="theme.set(o.value)" />
              {{ o.label }}
            </label>
          }
        </fieldset>
        <p class="muted" style="margin-top:12px">Theme is saved on this device only.</p>
      </section>
      <section class="card">
        <h2>Text size</h2>
        <p class="muted">Fyrway follows your system text size. Use {{ mod }} + and {{ mod }} − (browser zoom) or your operating system's
          display settings to make text larger; layouts stay usable at 200% zoom.</p>
      </section>
      <section class="card">
        <h2>Keyboard shortcuts</h2>
        <div class="table-wrap">
          <table class="table">
            <caption class="sr-only">Keyboard shortcuts</caption>
            <thead><tr><th scope="col">Action</th><th scope="col">Shortcut</th></tr></thead>
            <tbody>
              @for (s of shortcuts; track s.action) {
                <tr><td>{{ s.action }}</td><td><kbd class="kbd mono">{{ s.keys }}</kbd></td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    </div>`,
})
export class GeneralSettingsPage {
  protected readonly theme = inject(ThemeService);
  private readonly platform = inject(PLATFORM);
  protected readonly mod =
    this.platform.kind === 'electron' || /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl';
  protected readonly themes: { value: ThemePref; label: string }[] = [
    { value: 'system', label: 'Match system' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ];
  protected readonly shortcuts = [
    ['New task', 'N'],
    ['New project', 'Shift N'],
    ['Quick capture to Inbox', 'I'],
    ['Search', 'K'],
    ['Today', '1'],
    ['Inbox', '2'],
    ['Projects', '3'],
    ['Calendar', '4'],
    ['Notes', '5'],
    ['Clients', '6'],
    ['Invoices', '7'],
    ['Reports', '8'],
    ['Settings', '9 or ,'],
  ].map(([action, k]) => ({ action: action!, keys: `${this.mod} ${k}` }));
}
