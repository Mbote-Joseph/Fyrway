import { describe, expect, it } from 'vitest';
import {
  allowedFont, allowedHref, allowedSize, allowedTextColor, normalizeLinkInput, plainToRichHtml,
  richToBlocks, richToMarkdown, richToText, type RichNode,
} from './rich-text';
import { noteMarkdown, notePdf } from './export';

const t = (text: string, ...marks: (string | { type: string; attrs?: Record<string, unknown> })[]): RichNode => ({
  type: 'text',
  text,
  marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)),
});
const p = (...content: RichNode[]): RichNode => ({ type: 'paragraph', content });
const doc = (...content: RichNode[]): RichNode => ({ type: 'doc', content });

const sample = doc(
  { type: 'heading', attrs: { level: 1 }, content: [t('Meeting notes')] },
  p(t('Plain, '), t('bold', 'bold'), t(' and '), t('italic', 'italic'), t(' and '), t('struck', 'strike'), t(' and '), t('code()', 'code')),
  p(t('Visit '), t('the site', { type: 'link', attrs: { href: 'https://example.com/a' } }), t(' '), t('now', 'underline')),
  {
    type: 'bulletList',
    content: [
      { type: 'listItem', content: [p(t('First')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('Nested'))] }] }] },
      { type: 'listItem', content: [p(t('Second'))] },
    ],
  },
  { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(t('Third'))] }] },
  {
    type: 'taskList',
    content: [
      { type: 'taskItem', attrs: { checked: true }, content: [p(t('Done thing'))] },
      { type: 'taskItem', attrs: { checked: false }, content: [p(t('Open thing'))] },
    ],
  },
  { type: 'blockquote', content: [p(t('Quoted'))] },
  { type: 'codeBlock', content: [t('let x = 1;\nx++;')] },
  { type: 'horizontalRule' },
  p(t('# not a heading * or _emphasis_')),
);

describe('rich text conversions', () => {
  it('produces Markdown with marks, links, nested and task lists, quotes and code', () => {
    const md = richToMarkdown(sample);
    expect(md).toContain('# Meeting notes');
    expect(md).toContain('Plain, **bold** and _italic_ and ~~struck~~ and `code()`');
    expect(md).toContain('Visit [the site](https://example.com/a) <u>now</u>');
    expect(md).toContain('- First\n  - Nested\n- Second');
    expect(md).toContain('3. Third');
    expect(md).toContain('- [x] Done thing\n- [ ] Open thing');
    expect(md).toContain('> Quoted');
    expect(md).toContain('```\nlet x = 1;\nx++;\n```');
    expect(md).toContain('---');
    // Literal markers in text are escaped, so they don't become formatting.
    expect(md).toContain('\\# not a heading \\* or \\_emphasis\\_');
  });

  it('never emits an unsafe link target in Markdown', () => {
    const md = richToMarkdown(doc(p(t('click', { type: 'link', attrs: { href: 'javascript:alert(1)' } }))));
    expect(md).toBe('click');
  });

  it('keeps spaces outside emphasis markers', () => {
    expect(richToMarkdown(doc(p(t('a'), t(' bold ', 'bold'), t('b'))))).toBe('a **bold** b');
  });

  it('extracts plain text with list markers for search and excerpts', () => {
    const text = richToText(sample);
    expect(text.split('\n').slice(0, 4)).toEqual(['Meeting notes', 'Plain, bold and italic and struck and code()', 'Visit the site now', '- First']);
    expect(text).toContain('  - Nested');
    expect(text).toContain('3. Third');
    expect(text).toContain('[x] Done thing');
    expect(text).toContain('[ ] Open thing');
  });

  it('converts older plain-text notes to formatted HTML, escaping markup', () => {
    const html = plainToRichHtml('# Plan\nIntro line\nsecond line\n\n- one\n- two\n1. first\n[x] done\n- [ ] todo\n<script>alert(1)</script>');
    expect(html).toContain('<h1>Plan</h1>');
    expect(html).toContain('<p>Intro line<br>second line</p>');
    expect(html).toContain('<ul><li><p>one</p></li><li><p>two</p></li></ul>');
    expect(html).toContain('<ol><li><p>first</p></li></ol>');
    expect(html).toContain('<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>done</p></li><li data-type="taskItem" data-checked="false"><p>todo</p></li></ul>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(plainToRichHtml('')).toBe('<p></p>');
  });

  it('allows only palette fonts, sizes and colours and web or e-mail links', () => {
    expect(allowedFont("Georgia, 'Times New Roman', serif")).toBe('Georgia, "Times New Roman", serif');
    expect(allowedFont('Papyrus')).toBeNull();
    expect(allowedSize('24px')).toBe('24px');
    expect(allowedSize('13px')).toBeNull();
    expect(allowedSize('expression(alert(1))')).toBeNull();
    expect(allowedTextColor('var(--fyr-note-red)')).toBe('var(--fyr-note-red)');
    expect(allowedTextColor('#000000')).toBeNull();
    expect(allowedHref('https://example.com')).toBe('https://example.com/');
    expect(allowedHref('mailto:a@b.co')).toBe('mailto:a@b.co');
    expect(allowedHref('javascript:alert(1)')).toBeNull();
    expect(allowedHref('data:text/html,hi')).toBeNull();
    expect(normalizeLinkInput('example.com/docs')).toBe('https://example.com/docs');
    expect(normalizeLinkInput('ana@example.com')).toBe('mailto:ana@example.com');
    expect(normalizeLinkInput('javascript:alert(1)')).toBeNull();
  });

  it('flattens to styled PDF blocks', () => {
    const blocks = richToBlocks(
      doc(
        p(
          t('Big red serif', {
            type: 'textStyle',
            attrs: { fontFamily: 'Georgia, "Times New Roman", serif', fontSize: '24px', color: 'var(--fyr-note-red)' },
          }),
        ),
        { type: 'paragraph', attrs: { textAlign: 'center' }, content: [t('Centered', 'bold', { type: 'highlight', attrs: { color: 'var(--fyr-note-hl-yellow)' } })] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p(t('Done'))] }] },
      ),
    );
    expect(blocks[0].runs[0]).toMatchObject({ family: 'serif', size: 24, color: [180, 35, 24] });
    expect(blocks[1]).toMatchObject({ align: 'center', runs: [{ bold: true, highlight: [255, 229, 138] }] });
    expect(blocks[2]).toMatchObject({ indent: 1, marker: '[x]' });
  });

  it('exports formatted notes to Markdown and a styled PDF', () => {
    const md = noteMarkdown({ title: 'Meeting', body: 'plain', kind: 'text', richMarkdown: richToMarkdown(sample) });
    expect(md.startsWith('# Meeting\n\n# Meeting notes')).toBe(true);
    const pdf = notePdf({ title: 'Meeting', body: 'plain', kind: 'text', richBlocks: richToBlocks(sample) }, { compress: false });
    const text = new TextDecoder('latin1').decode(pdf);
    expect(text.startsWith('%PDF')).toBe(true);
    for (const word of ['(Meeting)', '(notes)', '(bold)', '(Nested)', '(Quoted)', '(x++;)']) expect(text).toContain(word);
    expect(text).toContain('/Helvetica-Bold');
    expect(text).toContain('/Courier');
    expect(text).toContain('/URI (https://example.com/a)');
  });

  it('wraps very long formatted paragraphs across pages', () => {
    const long = doc(...Array.from({ length: 120 }, (_, i) => p(t(`Paragraph ${i} `.repeat(12), i % 2 ? 'bold' : 'italic'))));
    const pdf = notePdf({ title: 'Long', body: '', kind: 'text', richBlocks: richToBlocks(long) }, { compress: false });
    const pages = new TextDecoder('latin1').decode(pdf).match(/\/Type \/Page\b/g)?.length ?? 0;
    expect(pages).toBeGreaterThan(3);
  });
});
