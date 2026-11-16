import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import type { EntityType } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';

/** Comment next to the work: logs a `comment` activity event on the entity (shows in the activity feed). */
@Component({
  selector: 'fy-comment-box',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack comment-form" (submit)="$event.preventDefault(); post()" [attr.aria-label]="'Add a comment'">
      <label [for]="uid">Comment</label>
      <textarea [id]="uid" class="textarea" rows="2" name="comment" [ngModel]="text()" (ngModelChange)="text.set($event)"
        placeholder="Share an update, a decision or a question" (keydown.control.enter)="post()" (keydown.meta.enter)="post()"></textarea>
      <div class="row" style="justify-content: flex-end">
        <button type="submit" class="btn sm primary" [disabled]="!text().trim()">Post comment</button>
      </div>
    </form>`,
  styles: [`.comment-form { margin-bottom: 12px; }`],
})
export class CommentBoxComponent {
  readonly entityType = input.required<EntityType>();
  readonly entityId = input.required<string>();

  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected readonly uid = 'cmt-' + Math.random().toString(36).slice(2, 8);
  protected readonly text = signal('');

  protected post() {
    const message = this.text().trim();
    if (!message) return;
    this.store.logEvent(this.entityType(), this.entityId(), 'comment', { message: message.slice(0, 4000) });
    this.text.set('');
    this.toast.success('Comment posted.');
  }
}
