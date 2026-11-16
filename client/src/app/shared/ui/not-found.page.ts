import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'fy-not-found',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><h1>Page not found</h1><p class="muted">This item may have been moved to Trash.</p><a class="btn primary" routerLink="/today">Go to Today</a></div>`,
})
export class NotFoundPage {}
