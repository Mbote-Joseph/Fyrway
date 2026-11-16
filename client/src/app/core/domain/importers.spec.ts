import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import {
  DocumentReadError,
  UnsupportedFormatError,
  configurePdfWorker,
  decodeText,
  detectFormat,
  importDocument,
  stripMarkdown,
} from './importers';

const enc = (s: string) => new TextEncoder().encode(s);

async function makeDocx(paragraphs: string[]): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  );
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('');
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${body}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: 'uint8array' });
}

function makePdf(): Uint8Array {
  const doc = new jsPDF();
  doc.text('The system must export invoices as PDF.', 10, 20);
  doc.text('Acceptance: totals match the preview.', 10, 30);
  doc.addPage();
  doc.setFillColor(40, 40, 40);
  doc.rect(10, 10, 100, 100, 'F'); // "scanned" page: graphics only, no text layer
  doc.addPage();
  doc.text('Users should be able to search notes.', 10, 20);
  return new Uint8Array(doc.output('arraybuffer'));
}

describe('detectFormat', () => {
  it('uses extension and magic bytes', () => {
    expect(detectFormat('brief.txt', enc('hi'))).toBe('txt');
    expect(detectFormat('Brief.MD', enc('# hi'))).toBe('md');
    expect(detectFormat('notes.markdown', enc('x'))).toBe('md');
    expect(detectFormat('spec.docx', new Uint8Array([0x50, 0x4b, 3, 4]))).toBe('docx');
    expect(detectFormat('scan.pdf', enc('%PDF-1.7'))).toBe('pdf');
    expect(detectFormat('pasted', enc('%PDF-1.4'))).toBe('pdf');
    expect(detectFormat('README', enc('plain words'))).toBe('txt');
  });
  it('rejects unsupported files clearly', () => {
    expect(() => detectFormat('old.doc', enc('x'))).toThrow(UnsupportedFormatError);
    expect(() => detectFormat('photo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toThrow(/TXT, Markdown/);
    expect(() => detectFormat('fake.docx', enc('not a zip'))).toThrow(DocumentReadError);
  });
});

describe('text decoding', () => {
  it('strips UTF-8 BOM and normalizes newlines', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('a\r\nb')]))).toBe('a\nb');
  });
  it('decodes UTF-16 LE and BE with BOM', () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0]))).toBe('hi');
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0, 0x68, 0, 0x69]))).toBe('hi');
  });
  it('imports TXT', async () => {
    const r = await importDocument('brief.txt', new Uint8Array([0xef, 0xbb, 0xbf, ...enc('- Must log time\n')]));
    expect(r).toEqual({ format: 'txt', text: '- Must log time\n', unreadablePages: [], warnings: [] });
    expect((await importDocument('empty.txt', new Uint8Array())).warnings).toEqual(['This file is empty.']);
  });
});

describe('stripMarkdown', () => {
  it('removes markup but keeps list markers and identifiers', () => {
    const md = [
      '## Billing *requirements* ##',
      '',
      '> Quoted **context** with a [link](https://x.y) and ![logo](a.png)',
      '- The app **must** export `CSV`',
      '* Should support _snake_case_ ids like invoice_line_id',
      '1. Users __shall__ log in',
      '- [x] Done item',
      '```ts',
      'const keep = 1;',
      '```',
      '---',
      '| Col A | Col B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '~~gone~~ text',
    ].join('\n');
    expect(stripMarkdown(md).split('\n')).toEqual([
      'Billing requirements',
      '',
      'Quoted context with a link and logo',
      '- The app must export CSV',
      '* Should support snake_case ids like invoice_line_id',
      '1. Users shall log in',
      '- [x] Done item',
      'const keep = 1;',
      'Col A — Col B',
      '1 — 2',
      'gone text',
    ]);
  });
  it('imports Markdown files', async () => {
    const r = await importDocument('brief.md', enc('# Scope\n- **Must** sync offline'));
    expect(r.format).toBe('md');
    expect(r.text).toBe('Scope\n- Must sync offline');
  });
});

describe('DOCX import', () => {
  it('extracts paragraphs as lines', async () => {
    const bytes = await makeDocx(['Project brief', 'The client must approve each milestone.', 'Acceptance: approval is recorded.']);
    const r = await importDocument('brief.docx', bytes);
    expect(r.format).toBe('docx');
    expect(r.text).toBe('Project brief\n\nThe client must approve each milestone.\n\nAcceptance: approval is recorded.');
    expect(r.unreadablePages).toEqual([]);
  });
  it('reports corrupt documents', async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
    await expect(importDocument('broken.docx', bytes)).rejects.toThrow(DocumentReadError);
  });
});

describe('PDF import', () => {
  it('reads text-layer pages and reports pages without text', async () => {
    const r = await importDocument('brief.pdf', makePdf());
    expect(r.format).toBe('pdf');
    expect(r.pages?.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(r.pages?.[0]?.text).toBe('The system must export invoices as PDF.\nAcceptance: totals match the preview.');
    expect(r.pages?.[1]?.text).toBe('');
    expect(r.unreadablePages).toEqual([2]);
    expect(r.warnings).toEqual(['Page 2 has no text layer (scanned?)']);
    expect(r.text).toBe(
      'The system must export invoices as PDF.\nAcceptance: totals match the preview.\n\nUsers should be able to search notes.',
    );
  });
  it('flags fully scanned PDFs', async () => {
    const doc = new jsPDF();
    doc.rect(10, 10, 50, 50, 'F');
    const r = await importDocument('scan.pdf', new Uint8Array(doc.output('arraybuffer')));
    expect(r.unreadablePages).toEqual([1]);
    expect(r.text).toBe('');
    expect(r.warnings[1]).toMatch(/doesn't run OCR/);
  });
  it('throws a clear error for corrupt PDFs', async () => {
    await expect(importDocument('bad.pdf', enc('%PDF-1.4 garbage'))).rejects.toThrow(/This PDF couldn't be read/);
  });
  it('accepts a worker URL for browsers', () => {
    expect(() => configurePdfWorker('/assets/pdfjs/pdf.worker.min.mjs')).not.toThrow();
  });
});
