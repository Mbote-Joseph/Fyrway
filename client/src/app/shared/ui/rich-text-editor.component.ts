import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild,
} from '@angular/core';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextStyleKit } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { PLATFORM } from '../../core/platform/platform';
import {
  RICH_DEFAULT_SIZE, RICH_FONTS, RICH_HIGHLIGHTS, RICH_SIZES, RICH_TEXT_COLORS, allowedAlign, allowedFont, allowedHighlight, allowedHref,
  allowedSize, allowedTextColor, normalizeLinkInput, type RichNode,
} from '../../core/domain/rich-text';
import { IconComponent } from './icon.component';

export interface RichTextChange {
  html: string;
  text: string;
}

const DROP_WITH_CONTENT = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'TEMPLATE', 'SVG', 'MATH', 'FORM', 'NOSCRIPT', 'TITLE', 'HEAD']);

/**
 * Whitelist sanitiser applied to stored HTML before it is loaded and to everything
 * pasted. Keeps structure, drops every attribute except the few the editor uses,
 * and keeps only palette fonts/sizes/colours, alignment and http(s)/mailto links.
 * The editor's schema then drops any element it does not know.
 */
export function sanitizeRichHtml(html: string): string {
  const docu = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const walk = (el: Element) => {
    for (const child of [...el.children]) {
      if (DROP_WITH_CONTENT.has(child.tagName.toUpperCase())) {
        child.remove();
        continue;
      }
      const keep: [string, string][] = [];
      const tag = child.tagName.toUpperCase();
      const style = (child as HTMLElement).style;
      const css: string[] = [];
      const font = allowedFont(style?.fontFamily);
      if (font) css.push(`font-family: ${font}`);
      const size = allowedSize(style?.fontSize);
      if (size) css.push(`font-size: ${size}`);
      const color = allowedTextColor(style?.color);
      if (color) css.push(`color: ${color}`);
      const bg = allowedHighlight(style?.backgroundColor) ?? allowedHighlight(child.getAttribute('data-color'));
      if (bg && tag === 'MARK') {
        css.push(`background-color: ${bg}`);
        keep.push(['data-color', bg]);
      }
      const align = allowedAlign(style?.textAlign);
      if (align) css.push(`text-align: ${align}`);
      if (css.length) keep.push(['style', css.join('; ')]);
      if (tag === 'A') {
        const href = allowedHref(child.getAttribute('href'));
        if (href) keep.push(['href', href]);
      }
      if (tag === 'OL' && /^\d{1,6}$/.test(child.getAttribute('start') ?? '')) keep.push(['start', child.getAttribute('start')!]);
      const dataType = child.getAttribute('data-type');
      if (dataType === 'taskList' || dataType === 'taskItem') keep.push(['data-type', dataType]);
      if (dataType === 'taskItem') keep.push(['data-checked', child.getAttribute('data-checked') === 'true' ? 'true' : 'false']);
      for (const a of [...child.attributes]) child.removeAttribute(a.name);
      for (const [k, v] of keep) child.setAttribute(k, v);
      walk(child);
    }
  };
  walk(docu.body);
  return docu.body.innerHTML;
}

type Popover = 'color' | 'highlight' | 'link' | null;

/**
 * Formatted text editor (TipTap): paragraph style, font, size, bold/italic/underline/
 * strike/code, text colour and highlight from a theme-aware palette, bullet, numbered
 * and check lists, alignment, quote, code block, divider, links, clear formatting,
 * undo/redo. Keyboard shortcuts (⌘/Ctrl+B, I, U, Shift+X, Z, Shift+Z, Shift+7/8/9)
 * come from the editor. The toolbar is one Tab stop; arrow keys move within it.
 */
@Component({
  selector: 'fy-rich-text',
  // Toolbar keyboard handling lives on the host (the toolbar itself is not a focus target).
  host: { '(keydown.escape)': 'escape($event)', '(keydown)': 'toolbarKey($event)', '(focusin)': 'toolbarFocus($event)' },
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="rt" [class.focused]="focused()">
    <div class="toolbar" role="toolbar" [attr.aria-label]="'Formatting for ' + label()" aria-orientation="horizontal" #toolbar>
      <div class="grp">
        <select class="sel" aria-label="Paragraph style" (change)="setBlock($any($event.target).value)" (mousedown)="keepSelection()">
          <option value="p" [selected]="blockStyle() === 'p'">Normal text</option>
          <option value="h1" [selected]="blockStyle() === 'h1'">Heading 1</option>
          <option value="h2" [selected]="blockStyle() === 'h2'">Heading 2</option>
          <option value="h3" [selected]="blockStyle() === 'h3'">Heading 3</option>
        </select>
        <select class="sel" aria-label="Font" (change)="setFont($any($event.target).value)">
          @for (f of fonts; track f.key) { <option [value]="f.key" [selected]="f.key === fontKey()" [style.font-family]="f.css || null">{{ f.label }}</option> }
        </select>
        <select class="sel size" aria-label="Font size" (change)="setSize(+$any($event.target).value)">
          @for (s of sizes; track s) { <option [value]="s" [selected]="s === fontSize()">{{ s }}</option> }
        </select>
      </div>
      <div class="grp">
        @for (b of markButtons; track b.mark) {
          <button type="button" class="tb" [attr.aria-label]="b.label" [attr.title]="b.label + ' (' + mod + b.keys + ')'" [attr.aria-pressed]="isActive(b.mark)"
                  (mousedown)="$event.preventDefault()" (click)="toggleMark(b.mark)"><fy-icon [name]="b.icon" [size]="18" /></button>
        }
        <div class="pop-wrap">
          <button type="button" class="tb" aria-label="Text colour" title="Text colour" aria-haspopup="true" [attr.aria-expanded]="popover() === 'color'"
                  (mousedown)="$event.preventDefault()" (click)="toggle('color')">
            <fy-icon name="textColor" [size]="18" /><span class="swatch-bar" [style.background]="currentColor() || 'currentColor'"></span></button>
          @if (popover() === 'color') {
            <div class="pop" role="group" aria-label="Text colour">
              <button type="button" class="sw default" (mousedown)="$event.preventDefault()" (click)="setColor(null)" aria-label="Default colour" [attr.aria-pressed]="!currentColor()">A</button>
              @for (c of textColors; track c.key) {
                <button type="button" class="sw" [style.color]="c.css" (mousedown)="$event.preventDefault()" (click)="setColor(c.css)"
                        [attr.aria-label]="c.label" [attr.aria-pressed]="currentColor() === c.css">A</button>
              }
            </div>
          }
        </div>
        <div class="pop-wrap">
          <button type="button" class="tb" aria-label="Highlight" title="Highlight" aria-haspopup="true" [attr.aria-expanded]="popover() === 'highlight'"
                  (mousedown)="$event.preventDefault()" (click)="toggle('highlight')">
            <fy-icon name="highlighter" [size]="18" /><span class="swatch-bar" [style.background]="currentHighlight() || 'transparent'"></span></button>
          @if (popover() === 'highlight') {
            <div class="pop" role="group" aria-label="Highlight colour">
              <button type="button" class="sw default" (mousedown)="$event.preventDefault()" (click)="setHighlight(null)" aria-label="No highlight" [attr.aria-pressed]="!currentHighlight()">⌀</button>
              @for (c of highlights; track c.key) {
                <button type="button" class="sw" [style.background]="c.css" (mousedown)="$event.preventDefault()" (click)="setHighlight(c.css)"
                        [attr.aria-label]="c.label + ' highlight'" [attr.aria-pressed]="currentHighlight() === c.css"></button>
              }
            </div>
          }
        </div>
      </div>
      <div class="grp">
        @for (b of blockButtons; track b.key) {
          <button type="button" class="tb" [attr.aria-label]="b.label" [attr.title]="b.label + (b.keys ? ' (' + mod + b.keys + ')' : '')" [attr.aria-pressed]="blockActive(b.key)"
                  (mousedown)="$event.preventDefault()" (click)="toggleBlock(b.key)"><fy-icon [name]="b.icon" [size]="18" /></button>
        }
      </div>
      <div class="grp">
        @for (a of aligns; track a.key) {
          <button type="button" class="tb" [attr.aria-label]="a.label" [attr.title]="a.label" [attr.aria-pressed]="alignment() === a.key"
                  (mousedown)="$event.preventDefault()" (click)="setAlign(a.key)"><fy-icon [name]="a.icon" [size]="18" /></button>
        }
      </div>
      <div class="grp">
        <div class="pop-wrap">
          <button type="button" class="tb" aria-label="Link" title="Link ({{ mod }}K)" aria-haspopup="true" [attr.aria-expanded]="popover() === 'link'" [attr.aria-pressed]="isActive('link')"
                  (mousedown)="$event.preventDefault()" (click)="openLink()"><fy-icon name="link" [size]="18" /></button>
          @if (popover() === 'link') {
            <form class="pop link" (submit)="$event.preventDefault(); applyLink()" aria-label="Link">
              <label class="sr-only" [for]="uid + '-href'">Link address</label>
              <input #linkInput [id]="uid + '-href'" class="input" placeholder="https://… or name@example.com" [value]="linkDraft()" (input)="linkDraft.set($any($event.target).value)" />
              <button type="submit" class="btn sm primary">Apply</button>
              @if (isActive('link')) {
                <button type="button" class="btn sm" (click)="openCurrentLink()">Open</button>
                <button type="button" class="btn sm" (click)="removeLink()"><fy-icon name="unlink" [size]="16" /> Remove</button>
              }
              @if (linkError()) { <span class="error small" role="alert">{{ linkError() }}</span> }
            </form>
          }
        </div>
        <button type="button" class="tb" aria-label="Clear formatting" title="Clear formatting" (mousedown)="$event.preventDefault()" (click)="clearFormatting()"><fy-icon name="clearFormat" [size]="18" /></button>
        <button type="button" class="tb" aria-label="Undo" title="Undo ({{ mod }}Z)" [disabled]="!canUndo()" (mousedown)="$event.preventDefault()" (click)="undo()"><fy-icon name="undo" [size]="18" /></button>
        <button type="button" class="tb" aria-label="Redo" title="Redo ({{ mod }}⇧Z)" [disabled]="!canRedo()" (mousedown)="$event.preventDefault()" (click)="redo()"><fy-icon name="redo" [size]="18" /></button>
      </div>
    </div>
    <div class="host" #host></div>
  </div>
  `,
  styles: [`
    :host { display: block; }
    .rt { border: 1px solid var(--fyr-border); border-radius: var(--fyr-radius-12); background: var(--fyr-surface); }
    .rt.focused { outline: 2px solid var(--fyr-focus); outline-offset: 1px; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 4px 10px; padding: 6px; border-bottom: 1px solid var(--fyr-border); position: sticky; top: 0; z-index: 2;
      background: var(--fyr-surface); border-radius: var(--fyr-radius-12) var(--fyr-radius-12) 0 0; }
    .grp { display: flex; align-items: center; gap: 2px; }
    .grp + .grp { border-left: 1px solid var(--fyr-border); padding-left: 8px; }
    .sel { min-height: 36px; border: 1px solid var(--fyr-border); border-radius: 8px; background: var(--fyr-surface); color: var(--fyr-text); font: inherit; font-size: 0.875rem; padding: 0 6px; max-width: 140px; }
    .sel.size { width: 64px; }
    .tb { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border: 0; border-radius: 8px;
      background: transparent; color: var(--fyr-text); cursor: pointer; }
    .tb:hover:not(:disabled) { background: var(--fyr-surface-2); }
    .tb[aria-pressed='true'] { background: var(--fyr-active-bg); color: var(--fyr-active); }
    .tb:disabled { opacity: 0.4; cursor: default; }
    .tb:focus-visible, .sel:focus-visible, .sw:focus-visible { outline: 2px solid var(--fyr-focus); outline-offset: 1px; }
    .swatch-bar { position: absolute; left: 9px; right: 9px; bottom: 5px; height: 3px; border-radius: 2px; }
    .pop-wrap { position: relative; }
    .pop { position: absolute; top: 40px; left: 0; z-index: 5; display: flex; gap: 4px; padding: 8px; background: var(--fyr-surface); border: 1px solid var(--fyr-border);
      border-radius: 10px; box-shadow: var(--fyr-shadow); }
    .pop.link { flex-wrap: wrap; align-items: center; width: min(360px, 80vw); }
    .pop.link .input { flex: 1; min-width: 160px; }
    .sw { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--fyr-border); background: var(--fyr-surface); font-weight: 700; cursor: pointer; color: var(--fyr-text); }
    .sw[aria-pressed='true'] { outline: 2px solid var(--fyr-active); outline-offset: 1px; }
    .error { color: var(--fyr-blocked); width: 100%; }
    .host { padding: 12px 16px; min-height: 240px; cursor: text; }
    @media (max-width: 720px) { .grp + .grp { border-left: 0; padding-left: 0; } .toolbar { gap: 2px 4px; } }
  `],
})
export class RichTextEditorComponent {
  private readonly platform = inject(PLATFORM);
  /** Initial/stored HTML. Re-applied when it changes from outside (e.g. another note). */
  readonly html = input('');
  /** Visible label text (also names the editing area for assistive tech). */
  readonly label = input('Note');
  readonly labelId = input<string | null>(null);
  readonly placeholder = input('Start typing…');
  readonly changed = output<RichTextChange>();

  protected readonly uid = 'rt-' + Math.random().toString(36).slice(2, 8);
  protected readonly fonts = RICH_FONTS;
  protected readonly sizes = RICH_SIZES;
  protected readonly textColors = RICH_TEXT_COLORS;
  protected readonly highlights = RICH_HIGHLIGHTS;
  protected readonly mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl+';
  protected readonly markButtons = [
    { mark: 'bold', label: 'Bold', icon: 'bold', keys: 'B' },
    { mark: 'italic', label: 'Italic', icon: 'italic', keys: 'I' },
    { mark: 'underline', label: 'Underline', icon: 'underline', keys: 'U' },
    { mark: 'strike', label: 'Strikethrough', icon: 'strike', keys: '⇧S' },
    { mark: 'code', label: 'Inline code', icon: 'code', keys: 'E' },
  ] as const;
  protected readonly blockButtons = [
    { key: 'bulletList', label: 'Bulleted list', icon: 'listBullet', keys: '⇧8' },
    { key: 'orderedList', label: 'Numbered list', icon: 'listOrdered', keys: '⇧7' },
    { key: 'taskList', label: 'Checklist', icon: 'listCheck', keys: '⇧9' },
    { key: 'blockquote', label: 'Quote', icon: 'quote', keys: '⇧B' },
    { key: 'codeBlock', label: 'Code block', icon: 'codeBlock', keys: '⌥C' },
    { key: 'horizontalRule', label: 'Divider', icon: 'divider', keys: '' },
  ] as const;
  protected readonly aligns = [
    { key: 'left', label: 'Align left', icon: 'alignLeft' },
    { key: 'center', label: 'Align centre', icon: 'alignCenter' },
    { key: 'right', label: 'Align right', icon: 'alignRight' },
    { key: 'justify', label: 'Justify', icon: 'alignJustify' },
  ] as const;

  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private readonly toolbar = viewChild.required<ElementRef<HTMLDivElement>>('toolbar');
  private readonly linkInput = viewChild<ElementRef<HTMLInputElement>>('linkInput');
  private editor: Editor | null = null;
  /** Last HTML we emitted or loaded, to tell outside changes from our own echoes. */
  private lastHtml: string | null = null;
  private toolbarIndex = 0;

  /** Bumped on every editor transaction so toolbar state recomputes. */
  private readonly tick = signal(0);
  protected readonly focused = signal(false);
  protected readonly popover = signal<Popover>(null);
  protected readonly linkDraft = signal('');
  protected readonly linkError = signal('');

  protected readonly blockStyle = computed(() => {
    this.tick();
    const e = this.editor;
    for (const level of [1, 2, 3] as const) if (e?.isActive('heading', { level })) return `h${level}`;
    return 'p';
  });
  protected readonly fontKey = computed(() => {
    this.tick();
    const css = allowedFont(this.editor?.getAttributes('textStyle')['fontFamily'] as string);
    return RICH_FONTS.find((f) => f.css === css)?.key ?? 'default';
  });
  protected readonly fontSize = computed(() => {
    this.tick();
    const s = allowedSize(this.editor?.getAttributes('textStyle')['fontSize'] as string);
    return s ? parseInt(s, 10) : RICH_DEFAULT_SIZE;
  });
  protected readonly currentColor = computed(() => {
    this.tick();
    return allowedTextColor(this.editor?.getAttributes('textStyle')['color'] as string);
  });
  protected readonly currentHighlight = computed(() => {
    this.tick();
    if (!this.editor?.isActive('highlight')) return null;
    return allowedHighlight(this.editor.getAttributes('highlight')['color'] as string) ?? RICH_HIGHLIGHTS[0].css;
  });
  protected readonly alignment = computed(() => {
    this.tick();
    const e = this.editor;
    if (!e) return 'left';
    for (const a of ['center', 'right', 'justify'] as const) if (e.isActive({ textAlign: a })) return a;
    return 'left';
  });
  protected readonly canUndo = computed(() => {
    this.tick();
    return !!this.editor?.can().undo();
  });
  protected readonly canRedo = computed(() => {
    this.tick();
    return !!this.editor?.can().redo();
  });

  constructor() {
    afterNextRender(() => this.create());
    // Outside content changes (switching notes, a sync pull) replace the document.
    effect(() => {
      const html = this.html();
      untracked(() => {
        if (!this.editor || html === this.lastHtml) return;
        this.lastHtml = html;
        this.editor.commands.setContent(sanitizeRichHtml(html || '<p></p>'), { emitUpdate: false });
        this.tick.update((n) => n + 1);
      });
    });
    effect(() => {
      const ph = this.placeholder();
      untracked(() => {
        const ext = this.editor?.extensionManager.extensions.find((x) => x.name === 'placeholder');
        if (ext && this.editor) {
          ext.options['placeholder'] = ph;
          this.editor.view.dispatch(this.editor.state.tr);
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.editor?.destroy());
  }

  private create() {
    const html = this.html();
    this.lastHtml = html;
    this.editor = new Editor({
      element: this.host().nativeElement,
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
          link: {
            openOnClick: false,
            autolink: true,
            linkOnPaste: true,
            defaultProtocol: 'https',
            isAllowedUri: (url) => !!allowedHref(url),
            HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
          },
        }),
        TextStyleKit.configure({ backgroundColor: false, lineHeight: false }),
        Highlight.configure({ multicolor: true }),
        TextAlign.configure({ types: ['heading', 'paragraph'] }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Placeholder.configure({ placeholder: () => this.placeholder() }),
      ],
      content: sanitizeRichHtml(html || '<p></p>'),
      editorProps: {
        attributes: {
          class: 'rt-content',
          role: 'textbox',
          'aria-multiline': 'true',
          ...(this.labelId() ? { 'aria-labelledby': this.labelId()! } : { 'aria-label': this.label() }),
          spellcheck: 'true',
        },
        transformPastedHTML: (h) => sanitizeRichHtml(h),
        handleKeyDown: (_view, ev) => {
          if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'k') {
            ev.preventDefault();
            this.openLink();
            return true;
          }
          return false;
        },
      },
      onUpdate: ({ editor }) => {
        const out = editor.isEmpty ? '' : editor.getHTML();
        this.lastHtml = out;
        this.changed.emit({ html: out, text: editor.isEmpty ? '' : editor.getText({ blockSeparator: '\n' }) });
      },
      onTransaction: () => this.tick.update((n) => n + 1),
      onFocus: () => {
        this.focused.set(true);
        if (this.popover() !== 'link') this.popover.set(null);
      },
      onBlur: () => this.focused.set(false),
    });
    this.tick.update((n) => n + 1);
    this.initRoving();
  }

  /** Current document as JSON (for Markdown/PDF export). */
  json(): RichNode | null {
    return (this.editor?.getJSON() as RichNode) ?? null;
  }
  focus() {
    this.editor?.commands.focus();
  }

  protected run(fn: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) {
    if (!this.editor) return;
    fn(this.editor.chain().focus()).run();
  }
  protected undo() {
    this.run((c) => c.undo());
  }
  protected redo() {
    this.run((c) => c.redo());
  }
  protected keepSelection() {
    /* selects keep the editor selection; commands refocus it */
  }

  protected isActive(name: string): boolean {
    this.tick();
    return !!this.editor?.isActive(name);
  }
  protected blockActive(key: string): boolean {
    this.tick();
    return key !== 'horizontalRule' && !!this.editor?.isActive(key);
  }

  protected toggleMark(mark: 'bold' | 'italic' | 'underline' | 'strike' | 'code') {
    this.run((c) => {
      switch (mark) {
        case 'bold': return c.toggleBold();
        case 'italic': return c.toggleItalic();
        case 'underline': return c.toggleUnderline();
        case 'strike': return c.toggleStrike();
        case 'code': return c.toggleCode();
      }
    });
  }
  protected toggleBlock(key: string) {
    this.run((c) => {
      switch (key) {
        case 'bulletList': return c.toggleBulletList();
        case 'orderedList': return c.toggleOrderedList();
        case 'taskList': return c.toggleTaskList();
        case 'blockquote': return c.toggleBlockquote();
        case 'codeBlock': return c.toggleCodeBlock();
        default: return c.setHorizontalRule();
      }
    });
  }
  protected setBlock(v: string) {
    this.run((c) => (v === 'p' ? c.setParagraph() : c.setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 })));
  }
  protected setFont(key: string) {
    const f = RICH_FONTS.find((x) => x.key === key);
    this.run((c) => (f?.css ? c.setFontFamily(f.css) : c.unsetFontFamily()));
  }
  protected setSize(px: number) {
    this.run((c) => (px === RICH_DEFAULT_SIZE ? c.unsetFontSize() : c.setFontSize(`${px}px`)));
  }
  protected setColor(css: string | null) {
    this.run((c) => (css ? c.setColor(css) : c.unsetColor()));
    this.popover.set(null);
  }
  protected setHighlight(css: string | null) {
    this.run((c) => (css ? c.setHighlight({ color: css }) : c.unsetHighlight()));
    this.popover.set(null);
  }
  protected setAlign(a: string) {
    this.run((c) => (a === 'left' ? c.unsetTextAlign() : c.setTextAlign(a)));
  }
  protected clearFormatting() {
    this.run((c) => c.unsetAllMarks().clearNodes().unsetTextAlign());
  }

  protected toggle(p: Exclude<Popover, null>) {
    this.popover.set(this.popover() === p ? null : p);
  }
  /** Escape closes an open colour/link popover and returns to the text. */
  protected escape(ev: Event) {
    if (!this.popover()) return;
    ev.preventDefault();
    this.closePop(true);
  }
  protected closePop(refocus: boolean) {
    this.popover.set(null);
    if (refocus) this.editor?.commands.focus();
  }
  protected openLink() {
    this.linkDraft.set((this.editor?.getAttributes('link')['href'] as string) ?? '');
    this.linkError.set('');
    this.popover.set('link');
    setTimeout(() => this.linkInput()?.nativeElement.focus());
  }
  protected applyLink() {
    const raw = this.linkDraft();
    if (!raw.trim()) return this.removeLink();
    const href = normalizeLinkInput(raw);
    if (!href) {
      this.linkError.set('Use a web address (https://…) or an e-mail address.');
      return;
    }
    const e = this.editor;
    if (!e) return;
    const chain = e.chain().focus().extendMarkRange('link');
    if (e.state.selection.empty && !e.isActive('link')) chain.insertContent({ type: 'text', text: raw.trim(), marks: [{ type: 'link', attrs: { href } }] }).run();
    else chain.setLink({ href }).run();
    this.popover.set(null);
  }
  protected removeLink() {
    this.editor?.chain().focus().extendMarkRange('link').unsetLink().run();
    this.popover.set(null);
  }
  protected openCurrentLink() {
    const href = allowedHref(this.editor?.getAttributes('link')['href'] as string);
    if (href) void this.platform.openExternal(href);
  }

  // Toolbar keyboard: one Tab stop, arrows/Home/End move between controls.
  private controls(): HTMLElement[] {
    return [
      ...this.toolbar().nativeElement.querySelectorAll<HTMLElement>(
        ':scope > .grp > select, :scope > .grp > button:not(:disabled), :scope > .grp > .pop-wrap > button',
      ),
    ];
  }
  private initRoving() {
    const list = this.controls();
    this.toolbarIndex = Math.min(this.toolbarIndex, list.length - 1);
    this.toolbar()
      .nativeElement.querySelectorAll<HTMLElement>(':scope > .grp select, :scope > .grp button')
      .forEach((el) => (el.tabIndex = -1));
    list.forEach((el, i) => (el.tabIndex = i === this.toolbarIndex ? 0 : -1));
  }
  protected toolbarFocus(ev: FocusEvent) {
    const i = this.controls().indexOf(ev.target as HTMLElement);
    if (i < 0) return;
    this.toolbarIndex = i;
    this.initRoving();
  }
  protected toolbarKey(ev: KeyboardEvent) {
    const list = this.controls();
    const i = list.indexOf(ev.target as HTMLElement);
    if (i < 0) return;
    let next = -1;
    if (ev.key === 'ArrowRight') next = (i + 1) % list.length;
    else if (ev.key === 'ArrowLeft') next = (i - 1 + list.length) % list.length;
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = list.length - 1;
    if (next < 0 || (list[i].tagName === 'SELECT' && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown'))) return;
    ev.preventDefault();
    this.toolbarIndex = next;
    this.initRoving();
    list[next].focus();
  }
}
