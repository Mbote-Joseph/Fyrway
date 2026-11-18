import {
  ChangeDetectionStrategy, Component, ElementRef, computed, effect, forwardRef, input, model, signal, untracked, viewChild,
} from '@angular/core';
import { type ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

export interface ComboOption {
  value: string;
  label: string;
  /** Second line (e.g. phone number, client type). */
  hint?: string;
  /** Extra text that matches the search but isn't shown (phone forms, emails, member names). */
  keywords?: string;
}

/** Case- and accent-insensitive text for matching ("Café" ≈ "cafe"). */
export function foldForSearch(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * Options matching a query: every word must appear in the label, hint or keywords.
 * Digit runs also match ignoring spaces/dashes ("0712 345" finds "+254 712 345 678").
 * Label prefix matches rank first.
 */
export function filterOptions(options: readonly ComboOption[], query: string): ComboOption[] {
  const q = foldForSearch(query.trim());
  if (!q) return [...options];
  const words = q.split(/\s+/).filter(Boolean);
  const qDigits = q.replace(/\D/g, '').replace(/^0+/, '');
  const scored: { o: ComboOption; score: number }[] = [];
  for (const o of options) {
    const label = foldForSearch(o.label);
    const hay = `${label} ${foldForSearch(o.hint ?? '')} ${foldForSearch(o.keywords ?? '')}`;
    const textHit = words.every((w) => hay.includes(w));
    const digitHit = qDigits.length >= 3 && hay.replace(/\D/g, '').includes(qDigits);
    if (!textHit && !digitHit) continue;
    scored.push({ o, score: label.startsWith(q) ? 0 : label.split(/\s+/).some((p) => p.startsWith(words[0])) ? 1 : 2 });
  }
  return scored.sort((a, b) => a.score - b.score).map((s) => s.o);
}

let seq = 0;

/**
 * Searchable single-select (WAI-ARIA combobox with a listbox popup). Type to filter,
 * ↑/↓ to move, Enter to choose, Esc to close. Works with `[(value)]` and with forms
 * (`formControlName` / `ngModel`). The first option can be an "empty" choice
 * (`emptyLabel`, value ''), e.g. "No default client" or "All clients".
 */
@Component({
  selector: 'fy-combobox',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ComboboxComponent), multi: true }],
  // Mouse handling lives on the host (options are reached by keyboard through the input's aria-activedescendant).
  host: { class: 'fy-combobox', '(focusout)': 'onFocusOut($event)', '(mousedown)': 'onHostMouseDown($event)', '(click)': 'onHostClick($event)', '(mousemove)': 'onHostMove($event)' },
  template: `
  <div class="cb" [class.open]="open()">
    <input #inp class="input cb-input" type="text" role="combobox" autocomplete="off" spellcheck="false"
           [id]="inputId()" [attr.aria-label]="ariaLabel()" [attr.aria-expanded]="open()" aria-autocomplete="list"
           [attr.aria-controls]="listId" [attr.aria-activedescendant]="open() && activeIndex() >= 0 ? optionId(activeIndex()) : null"
           [attr.aria-invalid]="invalid() ? 'true' : null" [attr.aria-describedby]="describedBy()" [attr.aria-required]="required() ? 'true' : null"
           [disabled]="disabled()" [placeholder]="placeholder()" [value]="text()"
           (focus)="onFocus()" (click)="openList()" (input)="onInput($any($event.target).value)" (keydown)="onKey($event)" />
    <button type="button" class="cb-toggle" tabindex="-1" aria-hidden="true" [disabled]="disabled()" (mousedown)="$event.preventDefault()" (click)="toggle()">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    @if (open()) {
      <ul class="cb-list" role="listbox" [id]="listId" [attr.aria-label]="ariaLabel() || label() || 'Options'">
        @for (o of shown(); track o.value; let i = $index) {
          <li role="option" class="cb-opt" [id]="optionId(i)" [attr.aria-selected]="o.value === value()" [class.active]="i === activeIndex()"
              [class.empty]="o.value === ''" [attr.data-i]="i">
            <span class="cb-label">{{ o.label }}</span>@if (o.hint) { <span class="cb-hint">{{ o.hint }}</span> }
          </li>
        } @empty {
          <li class="cb-none" role="presentation">No match for “{{ query() }}”</li>
        }
      </ul>
    }
  </div>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .cb { position: relative; }
    .cb-input { width: 100%; padding-right: 34px; text-overflow: ellipsis; }
    .cb-toggle { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); width: 28px; height: 28px; display: grid; place-items: center;
      border: 0; background: none; color: var(--fyr-text-muted); cursor: pointer; border-radius: 6px; }
    .cb.open .cb-toggle svg { transform: rotate(180deg); }
    .cb-list { position: absolute; z-index: 40; left: 0; right: 0; top: calc(100% + 4px); max-height: 280px; overflow-y: auto; margin: 0; padding: 4px;
      list-style: none; background: var(--fyr-surface); border: 1px solid var(--fyr-border); border-radius: 10px; box-shadow: var(--fyr-shadow); min-width: 220px; }
    .cb-opt { display: flex; flex-direction: column; gap: 1px; padding: 8px 10px; border-radius: 8px; cursor: pointer; min-height: 36px; justify-content: center; }
    .cb-opt.active { background: var(--fyr-active-bg); color: var(--fyr-active); }
    .cb-opt[aria-selected='true'] .cb-label { font-weight: 700; }
    .cb-opt.empty .cb-label { color: var(--fyr-text-muted); }
    .cb-hint { font-size: 0.8125rem; color: var(--fyr-text-muted); }
    .cb-opt.active .cb-hint { color: inherit; opacity: 0.85; }
    .cb-none { padding: 8px 10px; color: var(--fyr-text-muted); font-size: 0.875rem; }
  `],
})
export class ComboboxComponent implements ControlValueAccessor {
  readonly options = input<readonly ComboOption[]>([]);
  readonly inputId = input('cb-' + ++seq);
  /** Only when there is no visible <label for=inputId>. */
  readonly ariaLabel = input<string | null>(null);
  readonly label = input('');
  /** Label of the leading "empty" option (value ''); null = no empty option. */
  readonly emptyLabel = input<string | null>(null);
  readonly placeholder = input('Type to search');
  readonly required = input(false);
  readonly invalid = input(false);
  readonly describedBy = input<string | null>(null);
  readonly value = model<string>('');

  private readonly inp = viewChild.required<ElementRef<HTMLInputElement>>('inp');
  protected readonly listId = `cb-list-${++seq}`;
  protected readonly open = signal(false);
  protected readonly query = signal('');
  protected readonly typing = signal(false);
  protected readonly activeIndex = signal(-1);
  protected readonly disabled = signal(false);

  private readonly all = computed<ComboOption[]>(() => {
    const e = this.emptyLabel();
    return e === null ? [...this.options()] : [{ value: '', label: e }, ...this.options()];
  });
  protected readonly shown = computed(() => (this.typing() ? filterOptions(this.options(), this.query()) : this.all()));
  private readonly selected = computed(() => this.all().find((o) => o.value === this.value()) ?? null);
  /** Input text: what you're typing while searching, else the chosen option's label. */
  protected readonly text = computed(() => (this.typing() ? this.query() : this.value() ? (this.selected()?.label ?? '') : ''));

  private onChange: (v: string) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  constructor() {
    // Keep the highlighted option valid as the list changes.
    effect(() => {
      const n = this.shown().length;
      untracked(() => {
        if (this.activeIndex() >= n) this.activeIndex.set(n ? 0 : -1);
      });
    });
  }

  protected optionId(i: number) {
    return `${this.listId}-o${i}`;
  }

  writeValue(v: string | null): void {
    this.value.set(v ?? '');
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

  protected onFocus() {
    // Select the current text so typing replaces it.
    queueMicrotask(() => this.inp().nativeElement.select());
  }
  protected openList() {
    if (this.disabled()) return;
    this.open.set(true);
    const i = this.shown().findIndex((o) => o.value === this.value());
    this.activeIndex.set(i >= 0 ? i : 0);
    this.scrollActive();
  }
  protected toggle() {
    if (this.open()) this.close();
    else {
      this.inp().nativeElement.focus();
      this.openList();
    }
  }
  protected onInput(text: string) {
    this.typing.set(true);
    this.query.set(text);
    this.open.set(true);
    this.activeIndex.set(this.shown().length ? 0 : -1);
  }
  protected onKey(e: KeyboardEvent) {
    const n = this.shown().length;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!this.open()) return this.openList();
        this.activeIndex.set(n ? (this.activeIndex() + 1) % n : -1);
        this.scrollActive();
        return;
      case 'ArrowUp':
        e.preventDefault();
        if (!this.open()) return this.openList();
        this.activeIndex.set(n ? (this.activeIndex() - 1 + n) % n : -1);
        this.scrollActive();
        return;
      case 'Home':
      case 'End':
        if (!this.open() || !n) return;
        e.preventDefault();
        this.activeIndex.set(e.key === 'Home' ? 0 : n - 1);
        this.scrollActive();
        return;
      case 'Enter': {
        if (!this.open()) return;
        e.preventDefault();
        const o = this.shown()[this.activeIndex()];
        if (o) this.choose(o);
        return;
      }
      case 'Escape':
        if (this.open() || this.typing()) {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
        return;
      case 'Tab':
        // Typed text that clearly picks one option is taken on Tab, like a native select.
        if (this.open() && this.typing() && this.query().trim() && this.shown().length === 1) this.choose(this.shown()[0], false);
        else this.close();
        return;
    }
  }
  protected choose(o: ComboOption, keepFocus = true) {
    if (o.value !== this.value()) {
      this.value.set(o.value);
      this.onChange(o.value);
    }
    this.close();
    if (keepFocus) this.inp().nativeElement.focus();
  }
  private close() {
    this.open.set(false);
    this.typing.set(false);
    this.query.set('');
    this.onTouched();
  }
  private optionIndex(e: Event): number {
    const li = (e.target as HTMLElement | null)?.closest?.('[role="option"]') as HTMLElement | null;
    return li ? Number(li.dataset['i']) : -1;
  }
  protected onHostMouseDown(e: MouseEvent) {
    // Keep focus in the input while clicking the list.
    if ((e.target as HTMLElement).closest('.cb-list')) e.preventDefault();
  }
  protected onHostClick(e: MouseEvent) {
    const i = this.optionIndex(e);
    const o = i >= 0 ? this.shown()[i] : undefined;
    if (o) this.choose(o);
  }
  protected onHostMove(e: MouseEvent) {
    const i = this.optionIndex(e);
    if (i >= 0 && i !== this.activeIndex()) this.activeIndex.set(i);
  }
  protected onFocusOut(e: FocusEvent) {
    const next = e.relatedTarget as Node | null;
    if (next && (e.currentTarget as HTMLElement).contains(next)) return;
    if (this.open() || this.typing()) this.close();
  }
  private scrollActive() {
    setTimeout(() => document.getElementById(this.optionId(this.activeIndex()))?.scrollIntoView({ block: 'nearest' }));
  }
}
