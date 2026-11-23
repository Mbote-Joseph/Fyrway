import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { formatPhone, telUrl, whatsappUrl } from '../../core/domain/phone';
import { PLATFORM } from '../../core/platform/platform';
import { chatOpening } from '../../core/domain/messages';
import { ContactsService } from '../../core/services/contacts.service';
import { IconComponent } from './icon.component';
import { ToastService } from './toast.service';
import { openOutside } from '../util/open-chat';

/** A phone number you can tap: WhatsApp chat, call (on phones) and copy. */
@Component({
  selector: 'fy-phone-actions',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  @if (display(); as d) {
    <span class="phone-actions">
      <button type="button" class="num-btn mono" (click)="whatsapp()" [attr.aria-label]="'WhatsApp ' + who() + ' on ' + d" title="Open in WhatsApp">{{ d }}</button>
      <button type="button" class="btn sm wa" (click)="whatsapp()" [attr.aria-label]="'Chat with ' + who() + ' on WhatsApp'"><fy-icon name="whatsapp" [size]="16" /> WhatsApp</button>
      @if (canCall && tel(); as t) { <a class="btn sm ghost" [href]="t" [attr.aria-label]="'Call ' + who()"><fy-icon name="phone" [size]="16" /> Call</a> }
      @if (name()) { <button type="button" class="btn sm ghost icon" (click)="save()" [attr.aria-label]="'Save ' + who() + ' to your contacts'" title="Save to contacts, so WhatsApp shows the name"><fy-icon name="contact" [size]="16" /></button> }
      <button type="button" class="btn sm ghost icon" (click)="copy()" [attr.aria-label]="'Copy ' + who() + '’s number'" title="Copy number"><fy-icon name="copy" [size]="16" /></button>
    </span>
  }
  `,
  styles: [`
    .phone-actions { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .num-btn { background: none; border: 0; padding: 0; color: var(--fyr-active); text-decoration: underline; cursor: pointer; font-size: inherit; min-height: 32px; }
    .wa { color: var(--fyr-complete); }
  `],
})
export class PhoneActionsComponent {
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  private readonly contacts = inject(ContactsService);
  readonly phone = input<string | null | undefined>(null);
  readonly name = input('');

  protected readonly canCall = this.platform.kind === 'ios' || this.platform.kind === 'android';
  protected readonly display = computed(() => formatPhone(this.phone()));
  protected readonly tel = computed(() => telUrl(this.phone()));
  protected readonly who = computed(() => this.name() || 'contact');

  protected whatsapp() {
    const url = whatsappUrl(this.phone());
    // The chat opens with the right greeting and the name saved in Fyrway; edit or delete it before sending.
    if (url) openOutside(this.platform, `${url}?text=${encodeURIComponent(chatOpening(this.name(), this.phone()))}`);
    else this.toast.error('This number can’t be opened in WhatsApp. Check it includes the country code.');
  }

  protected save() {
    void this.contacts.save([{ name: this.name(), phone: this.phone() ?? '' }]);
  }

  protected async copy() {
    try {
      await navigator.clipboard.writeText(this.display());
      this.toast.show('Number copied.');
    } catch {
      this.toast.error('Couldn’t copy. Select the number and copy it instead.');
    }
  }
}
