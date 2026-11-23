import { Injectable, inject } from '@angular/core';
import { contactName, vcards, type ContactCard } from '../domain/vcard';
import { PLATFORM } from '../platform/platform';
import { ToastService } from '../../shared/ui/toast.service';

/**
 * Saves Fyrway's people to the phone's contacts. WhatsApp takes the name it shows from there:
 * no app can rename a chat, so this is how the name in Fyrway appears in WhatsApp.
 */
@Injectable({ providedIn: 'root' })
export class ContactsService {
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);

  async save(cards: readonly ContactCard[], fileBase?: string): Promise<void> {
    const text = vcards(cards);
    if (!text) {
      this.toast.error('No phone number with a country code to save.');
      return;
    }
    const one = cards.length === 1 ? cards[0] : null;
    try {
      if (one && this.platform.saveContact) {
        await this.platform.saveContact({ ...one, name: contactName(one.name) });
        return;
      }
      const base = (fileBase ?? (one ? contactName(one.name) : 'fyrway-contacts')).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'contact';
      await this.platform.files.save(`${base}.vcf`, 'text/vcard', text);
      this.toast.show(
        this.platform.kind === 'ios' || this.platform.kind === 'android'
          ? 'Choose Contacts (or save the file and open it) to add it to your phone.'
          : 'Contact file saved. Open it to add it to Contacts; WhatsApp then shows the name.',
        { timeoutMs: 8000 },
      );
    } catch (e) {
      this.toast.error(`Couldn’t save the contact: ${(e as Error).message}`);
    }
  }
}
