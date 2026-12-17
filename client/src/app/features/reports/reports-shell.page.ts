import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

/** Reports: flow, workload & capacity, estimate vs actual, billing. */
@Component({
  selector: 'fy-reports-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow">Reports</p>
          <h1>Reports</h1>
          <p class="muted">Use these numbers to improve how work flows. They describe the process, never a ranking of people.</p>
        </div>
      </header>
      <nav class="tabs" aria-label="Report sections">
        <a routerLink="flow" routerLinkActive="active" ariaCurrentWhenActive="page">Flow</a>
        <a routerLink="workload" routerLinkActive="active" ariaCurrentWhenActive="page">Workload &amp; capacity</a>
        <a routerLink="timesheet" routerLinkActive="active" ariaCurrentWhenActive="page">Timesheet</a>
        <a routerLink="estimates" routerLinkActive="active" ariaCurrentWhenActive="page">Estimate vs actual</a>
        <a routerLink="income" routerLinkActive="active" ariaCurrentWhenActive="page">Income</a>
        <a routerLink="tax" routerLinkActive="active" ariaCurrentWhenActive="page">Tax</a>
        <a routerLink="billing" routerLinkActive="active" ariaCurrentWhenActive="page">Billing</a>
      </nav>
      <router-outlet />
    </div>
  `,
})
export class ReportsShellPage {}
