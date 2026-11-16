import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IconComponent } from './icon.component';

@Component({
  selector: 'fy-empty',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="empty">
    <fy-icon [name]="icon()" [size]="32" />
    <h3>{{ title() }}</h3>
    @if (message()) { <p>{{ message() }}</p> }
    <ng-content />
  </div>`,
})
export class EmptyStateComponent {
  readonly icon = input('info');
  readonly title = input.required<string>();
  readonly message = input('');
}
