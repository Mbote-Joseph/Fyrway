import { ChangeDetectionStrategy, Component, computed, forwardRef, inject, input, signal } from '@angular/core';
import { type AbstractControl, type ControlValueAccessor, NG_VALIDATORS, NG_VALUE_ACCESSOR, type ValidationErrors, type Validator } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { CALLING_CODES, defaultCallingCode, normalizePhone, splitCallingCode } from '../../core/domain/phone';

/**
 * Phone number with a country calling code. The form value is the international form
 * ("+254712345678"), or the raw text while it isn't a valid number (then the `phone`
 * validator error is set). The visible label belongs to the parent (`for` = `inputId`).
 */
@Component({
  selector: 'fy-phone-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PhoneInputComponent), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => PhoneInputComponent), multi: true },
  ],
  template: `
  <div class="phone" [class.invalid]="invalid()">
    <select class="select cc" [attr.aria-label]="'Country code for ' + (label() || 'phone')" [disabled]="disabled()" (change)="setCode($any($event.target).value)" (blur)="touched()">
      @for (c of codes; track c.code + c.country) { <option [value]="c.code" [selected]="c.code === code()">+{{ c.code }} {{ c.country }}</option> }
    </select>
    <input class="input num" type="tel" inputmode="tel" autocomplete="tel-national" [id]="inputId()" [value]="national()" [disabled]="disabled()"
           [attr.aria-invalid]="invalid()" [attr.aria-required]="required()" [attr.aria-describedby]="invalid() ? inputId() + '-err' : null"
           [placeholder]="placeholder()" (input)="setNational($any($event.target).value)" (blur)="blur()" />
  </div>
  @if (invalid()) { <span class="error small" [id]="inputId() + '-err'" role="alert">Enter a phone number, e.g. 0712 345 678 or +254 712 345 678.</span> }
  `,
  styles: [`
    :host { display: block; }
    .phone { display: flex; gap: 6px; min-width: 0; }
    .cc { width: 7.5em; flex: none; }
    .num { flex: 1; min-width: 0; }
    .error { color: var(--fyr-blocked); display: block; margin-top: 4px; }
  `],
})
export class PhoneInputComponent implements ControlValueAccessor, Validator {
  private readonly store = inject(StoreService);
  readonly inputId = input('phone-' + Math.random().toString(36).slice(2, 8));
  readonly label = input('');
  readonly required = input(false);
  readonly placeholder = input('0712 345 678');

  protected readonly codes = CALLING_CODES;
  protected readonly code = signal(
    defaultCallingCode(this.store.workspace()?.issuer.defaultCurrency, { lastUsed: readLastCode(), locale: typeof navigator !== 'undefined' ? navigator.language : null }),
  );
  protected readonly national = signal('');
  protected readonly disabled = signal(false);
  private readonly wasTouched = signal(false);
  protected readonly value = computed(() => (this.national().trim() ? (normalizePhone(this.national(), this.code()) ?? this.national()) : ''));
  protected readonly invalid = computed(() => this.wasTouched() && !!this.national().trim() && !this.value().startsWith('+'));

  private onChange: (v: string) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  writeValue(v: string | null | undefined): void {
    const s = (v ?? '').trim();
    if (s.startsWith('+')) {
      const parts = splitCallingCode(s);
      if (parts && CALLING_CODES.some((c) => c.code === parts.code)) {
        this.code.set(parts.code);
        this.national.set(groupNational(parts.national));
        return;
      }
    }
    this.national.set(s);
  }
  registerOnChange(fn: (v: string) => void): void {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }
  setDisabledState(d: boolean): void {
    this.disabled.set(d);
  }
  validate(c: AbstractControl): ValidationErrors | null {
    const v = (c.value ?? '') as string;
    if (!v.trim()) return this.required() ? { required: true } : null;
    return v.startsWith('+') ? null : { phone: true };
  }

  protected setCode(code: string) {
    this.code.set(code);
    rememberCode(code);
    this.onChange(this.value());
  }
  protected setNational(text: string) {
    // Typing an international number moves its code into the picker.
    this.national.set(text);
    this.onChange(this.value());
  }
  protected blur() {
    const v = this.value();
    if (v.startsWith('+')) {
      this.writeValue(v);
      rememberCode(this.code());
    }
    this.touched();
  }
  protected touched() {
    this.wasTouched.set(true);
    this.onTouched();
  }
}

const LAST_CODE_KEY = 'fyrway.phone.callingCode';
function readLastCode(): string | null {
  try {
    return localStorage.getItem(LAST_CODE_KEY);
  } catch {
    return null;
  }
}
function rememberCode(code: string) {
  try {
    localStorage.setItem(LAST_CODE_KEY, code);
  } catch {
    /* storage unavailable: fine */
  }
}

function groupNational(n: string): string {
  const groups: string[] = [];
  let i = 0;
  while (n.length - i > 4) {
    groups.push(n.slice(i, i + 3));
    i += 3;
  }
  groups.push(n.slice(i));
  return groups.filter(Boolean).join(' ');
}
