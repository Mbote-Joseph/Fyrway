import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { formatPhone, isInternationalPhone, whatsappUrl } from '../../core/domain/phone';
import type { EntityType } from '../../core/model/types';
import { PLATFORM } from '../../core/platform/platform';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { openOutside } from '../../shared/util/open-chat';
import { ContactsService } from '../../core/services/contacts.service';

export interface WhatsAppRecipient {
  name: string;
  phone?: string | null;
  /** e.g. "Client", "Contact on invoice", "Finance". */
  role?: string;
}

export interface WhatsAppRequest {
  title: string;
  /** What is being sent, for the activity log ("Invoice FYR-0007", "Reminder for FYR-0007"). */
  what: string;
  recipients: WhatsAppRecipient[];
  /** Organisation saved with a contact card, when the recipient is one of its people. */
  clientName?: string;
  /** Text, or a function that writes it for the chosen person (their name and time of day). */
  message: string | ((to: WhatsAppRecipient | null) => string);
  /** Builds the PDF to send along (invoice, receipt, quote). */
  pdf?: () => { name: string; bytes: Uint8Array };
  log?: { entity: EntityType; id: string };
}

/**
 * Prepares a WhatsApp message for a client — always optional and never sent by itself.
 * Phones: the share sheet gets the PDF with the message as caption (choose WhatsApp, then
 * the chat). Mac/web: opens the chat with the message ready, and saves the PDF to attach.
 */
@Component({
  selector: 'fy-whatsapp-dialog',
  imports: [FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <dialog #dlg class="fy-dialog" aria-labelledby="wa-title" (close)="req.set(null)">
    @if (req(); as r) {
      <div class="dialog-body stack">
        <h2 id="wa-title" style="margin:0"><fy-icon name="whatsapp" /> {{ r.title }}</h2>
        @if (withPhone().length === 0) {
          <p class="banner" role="status"><fy-icon name="warning" /> No WhatsApp number for this client yet. Add one on the client’s page, or share the message and choose the chat yourself.</p>
        } @else {
          <fieldset class="to">
            <legend class="label">Send to</legend>
            @for (p of withPhone(); track p.phone; let i = $index) {
              <label class="checkbox"><input type="radio" name="wa-to" [checked]="i === to()" (change)="choose(i)" />
                <span>{{ p.name }}@if (p.role) { <span class="muted"> · {{ p.role }}</span> } <span class="mono small">{{ fmt(p.phone) }}</span></span></label>
            }
          </fieldset>
          @if (current(); as p) { @if (p.role !== 'You') {
            <p class="save small muted"><span>If {{ p.name }} isn’t in your phone, WhatsApp shows only the number.</span>
              <button type="button" class="btn sm ghost" (click)="saveContact(p)"><fy-icon name="contact" [size]="16" /> Save contact</button></p>
          } }
        }
        <div class="field">
          <label for="wa-msg">Message</label>
          <textarea id="wa-msg" class="textarea" rows="9" [ngModel]="message()" (ngModelChange)="message.set($event); edited = true"></textarea>
          <span class="hint">Edit as you like. Templates are in Settings → Invoicing.</span>
        </div>
        @if (r.pdf && !mobileShare) {
          <p class="muted small" style="margin:0">WhatsApp on a computer can’t receive files from another app. Save the PDF, then drop it into the chat.</p>
        }
      </div>
      <div class="dialog-actions wrap">
        <button type="button" class="btn" (click)="close()">Cancel</button>
        <button type="button" class="btn ghost" (click)="copy()"><fy-icon name="copy" [size]="16" /> Copy message</button>
        @if (r.pdf && mobileShare) {
          @if (current(); as p) { <button type="button" class="btn" (click)="openChat()">Message only</button> }
          <button type="button" class="btn primary" (click)="sharePdf()"><fy-icon name="share" [size]="16" /> Share PDF + message</button>
        } @else {
          @if (r.pdf) { <button type="button" class="btn" (click)="savePdf()"><fy-icon name="download" [size]="16" /> Save PDF</button> }
          <button type="button" class="btn primary" (click)="openChat()" [disabled]="!current()"><fy-icon name="whatsapp" [size]="16" /> Open WhatsApp</button>
        }
      </div>
    }
  </dialog>
  `,
  styles: [`
    h2 { display: flex; align-items: center; gap: 8px; font-size: 1.125rem; }
    .to { border: 0; padding: 0; margin: 0; display: grid; gap: 6px; }
    .wrap { flex-wrap: wrap; }
    .save { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0; }
  `],
})
export class WhatsAppDialogComponent {
  private readonly platform = inject(PLATFORM);
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly contacts = inject(ContactsService);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  protected readonly req = signal<WhatsAppRequest | null>(null);
  protected readonly message = signal('');
  protected readonly to = signal(0);
  /** The text was changed by hand: choosing another person no longer rewrites it. */
  protected edited = false;
  /** Phones can hand the PDF and caption to WhatsApp through the share sheet. */
  protected readonly mobileShare = (this.platform.kind === 'ios' || this.platform.kind === 'android') && !!this.platform.files.share;
  protected readonly withPhone = computed(() => (this.req()?.recipients ?? []).filter((p) => isInternationalPhone(p.phone)));
  protected readonly current = computed(() => this.withPhone()[this.to()] ?? null);
  protected fmt = formatPhone;

  show(r: WhatsAppRequest) {
    // De-duplicate numbers, keep order (contact on the invoice first, then client, then members).
    const seen = new Set<string>();
    const recipients = r.recipients.filter((p) => !p.phone || (!seen.has(p.phone) && !!seen.add(p.phone)));
    this.req.set({ ...r, recipients });
    this.to.set(0);
    this.edited = false;
    this.compose();
    this.dlg().nativeElement.showModal();
  }

  private compose() {
    const m = this.req()?.message ?? '';
    this.message.set(typeof m === 'string' ? m : m(this.current()));
  }

  protected choose(i: number) {
    this.to.set(i);
    if (!this.edited) this.compose();
  }

  protected saveContact(p: WhatsAppRecipient) {
    const org = this.req()?.clientName;
    void this.contacts.save([{ name: p.name, phone: p.phone!, org: org && org !== p.name ? org : null }]);
  }

  protected close() {
    this.dlg().nativeElement.close();
    this.req.set(null);
  }

  private logSent(how: string) {
    const r = this.req();
    const p = this.current();
    if (r?.log) this.store.logEvent(r.log.entity, r.log.id, 'message_sent', { message: `${r.what} ${how}${p ? ' to ' + p.name : ''}` });
  }

  protected openChat() {
    const p = this.current();
    const url = whatsappUrl(p?.phone);
    if (!url) return;
    openOutside(this.platform, `${url}?text=${encodeURIComponent(this.message())}`);
    this.logSent('sent on WhatsApp');
    this.close();
  }

  protected async sharePdf() {
    const r = this.req();
    if (!r?.pdf || !this.platform.files.share) return;
    const { name, bytes } = r.pdf();
    try {
      await this.platform.files.share(name, 'application/pdf', bytes, { text: this.message() });
      this.logSent('shared with the PDF');
      this.close();
    } catch (e) {
      this.toast.error(`Couldn’t open sharing: ${(e as Error).message}`);
    }
  }

  protected async savePdf() {
    const r = this.req();
    if (!r?.pdf) return;
    const { name, bytes } = r.pdf();
    await this.platform.files.save(name, 'application/pdf', bytes);
    this.toast.show('PDF saved. Drop it into the WhatsApp chat.');
  }

  protected async copy() {
    try {
      await navigator.clipboard.writeText(this.message());
      this.toast.show('Message copied.');
    } catch {
      this.toast.error('Couldn’t copy. Select the text and copy it instead.');
    }
  }
}
