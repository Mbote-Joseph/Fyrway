import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { PLATFORM } from '../../core/platform/platform';

const PLATFORM_LABELS = { web: 'Web browser', electron: 'macOS desktop', ios: 'iPhone and iPad', android: 'Android' } as const;

/** Open-source components shipped in the client (from client/package.json). */
const DEPENDENCIES: { name: string; version: string; license: string }[] = [
  { name: 'Angular', version: '20.3', license: 'MIT' },
  { name: 'RxJS', version: '7.8', license: 'Apache-2.0' },
  { name: 'Luxon', version: '3.7', license: 'MIT' },
  { name: 'sql.js (SQLite)', version: '1.16', license: 'MIT (SQLite: public domain)' },
  { name: 'jsPDF', version: '4.2', license: 'MIT' },
  { name: 'PDF.js (pdfjs-dist)', version: '6.5', license: 'Apache-2.0' },
  { name: 'Mammoth', version: '1.13', license: 'BSD-2-Clause' },
  { name: 'Capacitor core and plugins', version: '8', license: 'MIT' },
  { name: '@capacitor-community/sqlite', version: '8.1', license: 'MIT' },
  { name: 'tslib', version: '2.8', license: '0BSD' },
];

/** Settings → About: version, platform, licenses. */
@Component({
  selector: 'fy-about-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stack-lg">
      <section class="card stack">
        <h2>Fyrway</h2>
        <dl class="grid-2" style="margin:0">
          <div><dt class="label">Version</dt><dd class="mono" style="margin:0">{{ version }}</dd></div>
          <div><dt class="label">Platform</dt><dd style="margin:0">{{ platformLabel }}</dd></div>
        </dl>
        <p class="muted">Local-first project manager. Your data lives on this device; sync is optional.</p>
      </section>
      <section class="card stack">
        <h2>Fonts</h2>
        <ul class="list">
          <li style="padding:8px 0"><strong>Open Sans</strong> — SIL Open Font License 1.1 (OFL). Copyright The Open Sans Project Authors.</li>
          <li style="padding:8px 0"><strong>DejaVu fonts</strong> (PDF export) — Bitstream Vera license with DejaVu changes in the public domain; free to use, modify and redistribute.</li>
        </ul>
      </section>
      <section class="card stack">
        <h2>Open-source components</h2>
        <div class="table-wrap">
          <table class="table">
            <caption class="sr-only">Open-source dependencies</caption>
            <thead><tr><th scope="col">Component</th><th scope="col">Version</th><th scope="col">License</th></tr></thead>
            <tbody>
              @for (d of deps; track d.name) {
                <tr><td>{{ d.name }}</td><td class="mono">{{ d.version }}</td><td>{{ d.license }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    </div>`,
})
export class AboutSettingsPage {
  private readonly platform = inject(PLATFORM);
  protected readonly version = this.platform.appVersion();
  protected readonly platformLabel = PLATFORM_LABELS[this.platform.kind];
  protected readonly deps = DEPENDENCIES;
}
