/**
 * Rich text for typed notes: the formatting palette, and pure conversions of the
 * editor's JSON document (TipTap/ProseMirror shape) to plain text, Markdown and
 * styled PDF blocks. Framework- and DOM-free so it is unit-tested in Node.
 *
 * Storage: `Note.bodyHtml` holds the formatted HTML (only ever rendered by the
 * editor, which re-parses it through its schema after `sanitizeRichHtml`), and
 * `Note.body` keeps a plain-text copy for search, excerpts and older clients.
 *
 * Colours are stored as theme tokens (`var(--fyr-note-red)`), never raw values,
 * so formatted text stays readable in light and dark themes.
 */

/** Minimal structural type of an editor JSON node (TipTap `JSONContent`). */
export interface RichNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: RichNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
}

export interface FontOption {
  key: 'default' | 'serif' | 'mono' | 'handwriting';
  label: string;
  /** CSS font-family value stored in the document ('' = default). */
  css: string;
}

export const RICH_FONTS: readonly FontOption[] = [
  { key: 'default', label: 'Default', css: '' },
  { key: 'serif', label: 'Serif', css: 'Georgia, "Times New Roman", serif' },
  { key: 'mono', label: 'Monospace', css: 'ui-monospace, Menlo, Consolas, monospace' },
  { key: 'handwriting', label: 'Handwriting', css: '"Bradley Hand", "Segoe Print", "Comic Sans MS", cursive' },
];

/** Font sizes in px; 16 is the default body size. */
export const RICH_SIZES: readonly number[] = [12, 14, 16, 18, 20, 24, 30, 36];
export const RICH_DEFAULT_SIZE = 16;

export interface ColorOption {
  key: string;
  label: string;
  /** Stored CSS value. */
  css: string;
  /** Print colour for PDF export (light theme). */
  rgb: [number, number, number];
}

export const RICH_TEXT_COLORS: readonly ColorOption[] = [
  { key: 'red', label: 'Red', css: 'var(--fyr-note-red)', rgb: [180, 35, 24] },
  { key: 'orange', label: 'Orange', css: 'var(--fyr-note-orange)', rgb: [181, 71, 8] },
  { key: 'green', label: 'Green', css: 'var(--fyr-note-green)', rgb: [6, 118, 71] },
  { key: 'blue', label: 'Blue', css: 'var(--fyr-note-blue)', rgb: [29, 78, 216] },
  { key: 'purple', label: 'Purple', css: 'var(--fyr-note-purple)', rgb: [105, 65, 198] },
  { key: 'grey', label: 'Grey', css: 'var(--fyr-note-grey)', rgb: [93, 82, 97] },
];

export const RICH_HIGHLIGHTS: readonly ColorOption[] = [
  { key: 'yellow', label: 'Yellow', css: 'var(--fyr-note-hl-yellow)', rgb: [255, 229, 138] },
  { key: 'green', label: 'Green', css: 'var(--fyr-note-hl-green)', rgb: [205, 239, 217] },
  { key: 'blue', label: 'Blue', css: 'var(--fyr-note-hl-blue)', rgb: [214, 228, 255] },
  { key: 'pink', label: 'Pink', css: 'var(--fyr-note-hl-pink)', rgb: [252, 221, 236] },
  { key: 'orange', label: 'Orange', css: 'var(--fyr-note-hl-orange)', rgb: [255, 220, 194] },
];

const norm = (s: string) => s.toLowerCase().replace(/["'\s]/g, '');

/** Allowed font-family value (normalised match against the palette), else null. */
export function allowedFont(v: string | null | undefined): string | null {
  if (!v) return null;
  const f = RICH_FONTS.find((o) => o.css && norm(o.css) === norm(v));
  return f ? f.css : null;
}
export function allowedSize(v: string | null | undefined): string | null {
  const m = /^(\d{1,2})px$/.exec((v ?? '').trim());
  return m && RICH_SIZES.includes(Number(m[1])) ? `${Number(m[1])}px` : null;
}
export function allowedTextColor(v: string | null | undefined): string | null {
  return RICH_TEXT_COLORS.find((c) => norm(c.css) === norm(v ?? ''))?.css ?? null;
}
export function allowedHighlight(v: string | null | undefined): string | null {
  return RICH_HIGHLIGHTS.find((c) => norm(c.css) === norm(v ?? ''))?.css ?? null;
}
export function allowedAlign(v: string | null | undefined): string | null {
  return v === 'left' || v === 'center' || v === 'right' || v === 'justify' ? v : null;
}
/** Links may only point to the web or e-mail. */
export function allowedHref(v: string | null | undefined): string | null {
  const s = (v ?? '').trim();
  if (!s) return null;
  if (/^mailto:[^\s]+$/i.test(s)) return s;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}
/** Normalise what the user typed in the link box: "example.com" → "https://example.com/". */
export function normalizeLinkInput(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return allowedHref(s);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return `mailto:${s}`;
  return allowedHref(`https://${s}`);
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Convert an older plain-text note (the previous editor's conventions: "# " heading,
 * "- "/"* " bullets, "1. " numbers, "[ ] "/"[x] " checkboxes) to editor HTML.
 */
export function plainToRichHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let list: 'ul' | 'ol' | 'task' | null = null;
  let para: string[] = [];
  const closeList = () => {
    if (list) out.push(list === 'ol' ? '</ol>' : '</ul>');
    list = null;
  };
  const closePara = () => {
    if (para.length) out.push(`<p>${para.map(escapeHtml).join('<br>')}</p>`);
    para = [];
  };
  const openList = (kind: 'ul' | 'ol' | 'task') => {
    if (list === kind) return;
    closeList();
    out.push(kind === 'ol' ? '<ol>' : kind === 'task' ? '<ul data-type="taskList">' : '<ul>');
    list = kind;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m: RegExpExecArray | null;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      closePara();
      closeList();
      out.push(`<h${m[1].length}>${escapeHtml(m[2])}</h${m[1].length}>`);
    } else if ((m = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line)) || (m = /^\s*\[( |x|X)\]\s+(.*)$/.exec(line))) {
      closePara();
      openList('task');
      const checked = m[1].toLowerCase() === 'x';
      out.push(`<li data-type="taskItem" data-checked="${checked}"><p>${escapeHtml(m[2])}</p></li>`);
    } else if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) {
      closePara();
      openList('ul');
      out.push(`<li><p>${escapeHtml(m[1])}</p></li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      closePara();
      openList('ol');
      out.push(`<li><p>${escapeHtml(m[1])}</p></li>`);
    } else if (line.trim() === '') {
      closePara();
      closeList();
    } else {
      closeList();
      para.push(line);
    }
  }
  closePara();
  closeList();
  return out.join('') || '<p></p>';
}

// ------------------------------------------------------------------ plain text


function inlineText(n: RichNode): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  return (n.content ?? []).map(inlineText).join('');
}

/** Plain text of a document: one line per block, list items prefixed like the old editor. */
export function richToText(doc: RichNode | null | undefined): string {
  const lines: string[] = [];
  const walk = (n: RichNode, depth: number) => {
    switch (n.type) {
      case 'doc':
      case 'blockquote':
        (n.content ?? []).forEach((c) => walk(c, depth));
        return;
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        let i = Number(n.attrs?.['start'] ?? 1);
        for (const item of n.content ?? []) {
          const marker =
            n.type === 'orderedList' ? `${i++}. ` : n.type === 'taskList' ? (item.attrs?.['checked'] ? '[x] ' : '[ ] ') : '- ';
          const [first, ...rest] = item.content ?? [];
          lines.push('  '.repeat(depth) + marker + (first ? inlineText(first) : ''));
          rest.forEach((c) => walk(c, depth + 1));
        }
        return;
      }
      case 'horizontalRule':
        lines.push('---');
        return;
      case 'paragraph':
      case 'heading':
      case 'codeBlock':
        lines.push('  '.repeat(depth) + inlineText(n));
        return;
      default:
        (n.content ?? []).forEach((c) => walk(c, depth));
    }
  };
  if (doc) walk(doc, 0);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join('\n');
}

// ------------------------------------------------------------------ Markdown

function mdEscape(s: string): string {
  return s.replace(/([\\`*_[\]])/g, '\\$1');
}

function inlineMarkdown(nodes: readonly RichNode[] | undefined): string {
  let out = '';
  for (const n of nodes ?? []) {
    if (n.type === 'hardBreak') {
      out += '  \n';
      continue;
    }
    if (n.type !== 'text') continue;
    const marks = new Map((n.marks ?? []).map((m) => [m.type, m]));
    let t = marks.has('code') ? '`' + (n.text ?? '').replace(/`/g, 'ˋ') + '`' : mdEscape(n.text ?? '');
    // Keep surrounding spaces outside the markers so "**bold **" never happens.
    if (!t.trim()) {
      out += t;
      continue;
    }
    const lead = /^\s*/.exec(t)![0];
    const trail = /\s*$/.exec(t)![0];
    let core = t.slice(lead.length, t.length - trail.length);
    if (core) {
      if (marks.has('bold')) core = `**${core}**`;
      if (marks.has('italic')) core = `_${core}_`;
      if (marks.has('strike')) core = `~~${core}~~`;
      if (marks.has('underline')) core = `<u>${core}</u>`;
      if (marks.has('highlight')) core = `==${core}==`;
      const href = allowedHref(marks.get('link')?.attrs?.['href'] as string | undefined);
      if (href) core = `[${core}](${href.replace(/\)/g, '%29')})`;
    }
    t = lead + core + trail;
    out += t;
  }
  return out;
}

function mdLeadEscape(s: string): string {
  // A paragraph that starts with a block marker would turn into a list or heading.
  return s.replace(/^(\s*)([#>+-]|\d+[.)])(\s)/, '$1\\$2$3');
}

/** Markdown of a document (CommonMark + GFM task lists, ~~strike~~ and ==highlight==). */
export function richToMarkdown(doc: RichNode | null | undefined): string {
  const blocks: string[] = [];
  const render = (n: RichNode, indent: string): string[] => {
    switch (n.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(n.attrs?.['level'] ?? 1)));
        return [`${indent}${'#'.repeat(level)} ${inlineMarkdown(n.content)}`];
      }
      case 'paragraph':
        return [indent + mdLeadEscape(inlineMarkdown(n.content))];
      case 'codeBlock':
        return [indent + '```', ...inlineText(n).split('\n').map((l) => indent + l), indent + '```'];
      case 'horizontalRule':
        return [indent + '---'];
      case 'blockquote':
        return (n.content ?? []).flatMap((c, i) => [...(i ? [indent + '>'] : []), ...render(c, '').map((l) => `${indent}> ${l}`.trimEnd())]);
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        let i = Number(n.attrs?.['start'] ?? 1);
        const lines: string[] = [];
        for (const item of n.content ?? []) {
          const marker =
            n.type === 'orderedList' ? `${i++}. ` : n.type === 'taskList' ? (item.attrs?.['checked'] ? '- [x] ' : '- [ ] ') : '- ';
          const [first, ...rest] = item.content ?? [];
          const firstLines = first ? render(first, '') : [''];
          lines.push(indent + marker + (firstLines[0] ?? ''));
          const pad = indent + ' '.repeat(marker.length);
          firstLines.slice(1).forEach((l) => lines.push(pad + l));
          for (const c of rest) lines.push(...render(c, pad));
        }
        return lines;
      }
      default:
        return (n.content ?? []).flatMap((c) => render(c, indent));
    }
  };
  for (const n of doc?.content ?? []) blocks.push(render(n, '').join('\n'));
  while (blocks.length && !blocks[blocks.length - 1].trim()) blocks.pop();
  return blocks.join('\n\n');
}

// ------------------------------------------------------------------ PDF blocks

export interface RichRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  family?: 'sans' | 'serif' | 'mono';
  /** px */
  size?: number;
  color?: [number, number, number];
  highlight?: [number, number, number];
  href?: string;
}

export interface RichBlock {
  kind: 'p' | 'h1' | 'h2' | 'h3' | 'code' | 'hr';
  runs: RichRun[];
  /** Nesting level (lists, quotes). */
  indent: number;
  /** List marker ("•", "3.", "☐", "☑"). */
  marker?: string;
  quote?: boolean;
  align?: 'left' | 'center' | 'right' | 'justify';
}

function familyOf(css: unknown): RichRun['family'] {
  const f = allowedFont(css as string);
  if (!f) return undefined;
  const key = RICH_FONTS.find((o) => o.css === f)?.key;
  return key === 'serif' ? 'serif' : key === 'mono' ? 'mono' : 'sans';
}

function runsOf(nodes: readonly RichNode[] | undefined): RichRun[] {
  const runs: RichRun[] = [];
  for (const n of nodes ?? []) {
    if (n.type === 'hardBreak') {
      runs.push({ text: '\n' });
      continue;
    }
    if (n.type !== 'text' || !n.text) continue;
    const r: RichRun = { text: n.text };
    for (const m of n.marks ?? []) {
      if (m.type === 'bold') r.bold = true;
      else if (m.type === 'italic') r.italic = true;
      else if (m.type === 'underline') r.underline = true;
      else if (m.type === 'strike') r.strike = true;
      else if (m.type === 'code') r.code = true;
      else if (m.type === 'link') r.href = allowedHref(m.attrs?.['href'] as string) ?? undefined;
      else if (m.type === 'highlight') r.highlight = RICH_HIGHLIGHTS.find((c) => c.css === allowedHighlight(m.attrs?.['color'] as string))?.rgb ?? RICH_HIGHLIGHTS[0].rgb;
      else if (m.type === 'textStyle') {
        const a = m.attrs ?? {};
        const fam = familyOf(a['fontFamily']);
        if (fam) r.family = fam;
        const size = allowedSize(a['fontSize'] as string);
        if (size) r.size = parseInt(size, 10);
        const col = RICH_TEXT_COLORS.find((c) => c.css === allowedTextColor(a['color'] as string));
        if (col) r.color = col.rgb;
      }
    }
    runs.push(r);
  }
  return runs;
}

/** Flatten a document into styled blocks for the PDF renderer. */
export function richToBlocks(doc: RichNode | null | undefined): RichBlock[] {
  const out: RichBlock[] = [];
  const walk = (n: RichNode, indent: number, quote: boolean, marker?: string) => {
    const align = (allowedAlign(n.attrs?.['textAlign'] as string) ?? undefined) as RichBlock['align'];
    switch (n.type) {
      case 'paragraph':
        out.push({ kind: 'p', runs: runsOf(n.content), indent, marker, quote, align });
        return;
      case 'heading': {
        const level = Math.min(3, Math.max(1, Number(n.attrs?.['level'] ?? 1)));
        out.push({ kind: `h${level}` as RichBlock['kind'], runs: runsOf(n.content), indent, marker, quote, align });
        return;
      }
      case 'codeBlock':
        out.push({ kind: 'code', runs: [{ text: inlineText(n), code: true }], indent, marker, quote });
        return;
      case 'horizontalRule':
        out.push({ kind: 'hr', runs: [], indent, quote });
        return;
      case 'blockquote':
        (n.content ?? []).forEach((c) => walk(c, indent, true));
        return;
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        let i = Number(n.attrs?.['start'] ?? 1);
        for (const item of n.content ?? []) {
          const m = n.type === 'orderedList' ? `${i++}.` : n.type === 'taskList' ? (item.attrs?.['checked'] ? '[x]' : '[ ]') : '•';
          (item.content ?? []).forEach((c, k) => walk(c, indent + 1, quote, k === 0 ? m : undefined));
        }
        return;
      }
      default:
        (n.content ?? []).forEach((c) => walk(c, indent, quote, marker));
    }
  };
  if (doc) walk(doc, 0, false);
  return out;
}
