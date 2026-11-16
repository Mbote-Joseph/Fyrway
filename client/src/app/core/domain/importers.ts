/**
 * Document import for the requirements register.
 *
 * Supported formats (see docs/build-brief.md §4):
 *  - TXT       UTF-8 (BOM stripped) or UTF-16 LE/BE with BOM
 *  - Markdown  .md/.markdown: headings/emphasis/links/code fences stripped, list markers kept
 *  - DOCX      raw text via mammoth (paragraphs become lines)
 *  - PDF       text-layer PDFs via pdfjs-dist; pages without text are reported as
 *              unreadable ("Page N has no text layer (scanned?)") — Fyrway does not OCR.
 * Anything else throws {@link UnsupportedFormatError}. The original bytes are never modified.
 */

export type ImportFormat = 'txt' | 'md' | 'docx' | 'pdf';

export interface ImportedDocument {
  format: ImportFormat;
  text: string;
  pages?: { page: number; text: string }[];
  unreadablePages: number[];
  warnings: string[];
}

export class UnsupportedFormatError extends Error {
  constructor(name: string) {
    super(
      `"${name}" can't be imported. Fyrway reads TXT, Markdown (.md), Word (.docx) and PDF files with a text layer.`,
    );
    this.name = 'UnsupportedFormatError';
  }
}

export class DocumentReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentReadError';
  }
}

const DEFAULT_WORKER_URL = '/assets/pdfjs/pdf.worker.min.mjs';
let pdfWorkerUrl = DEFAULT_WORKER_URL;

/** Set the URL of the pdf.js worker used in the browser (default /assets/pdfjs/pdf.worker.min.mjs). */
export function configurePdfWorker(url: string): void {
  pdfWorkerUrl = url;
}

const isNode = (): boolean => typeof window === 'undefined';

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  return sig.every((b, i) => bytes[i] === b);
}

/** Detect the import format from the file extension, confirmed/overridden by magic bytes. */
export function detectFormat(name: string, bytes: Uint8Array): ImportFormat {
  const ext = (/\.([a-z0-9]+)$/i.exec(name.trim())?.[1] ?? '').toLowerCase();
  const isPdf = startsWith(bytes, [0x25, 0x50, 0x44, 0x46]); // %PDF
  const isZip = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]); // PK..
  if (ext === 'pdf' || (isPdf && ext === '')) return 'pdf';
  if (ext === 'docx' || (isZip && ext === '' )) {
    if (ext === 'docx' && !isZip) throw new DocumentReadError(`"${name}" is not a valid Word document.`);
    return 'docx';
  }
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'txt' || ext === 'text') return 'txt';
  if (ext === '' && !isPdf && !isZip && looksLikeText(bytes)) return 'txt';
  throw new UnsupportedFormatError(name);
}

function looksLikeText(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 1024);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return false;
  return true;
}

/** Decode text bytes honoring UTF-8 and UTF-16 byte-order marks. */
export function decodeText(bytes: Uint8Array): string {
  let enc = 'utf-8';
  let offset = 0;
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) offset = 3;
  else if (startsWith(bytes, [0xff, 0xfe])) {
    enc = 'utf-16le';
    offset = 2;
  } else if (startsWith(bytes, [0xfe, 0xff])) {
    enc = 'utf-16be';
    offset = 2;
  }
  const text = new TextDecoder(enc).decode(bytes.subarray(offset));
  return text.replace(/\r\n?/g, '\n');
}

/**
 * Plain text from Markdown: drops heading hashes, emphasis, inline code ticks, link/image
 * syntax, blockquote markers, code fences, horizontal rules and table separators. Keeps list
 * markers (`- `, `* `, `1. `) so the requirement extractor can see bullets.
 */
export function stripMarkdown(md: string): string {
  const out: string[] = [];
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    let line = raw;
    if (/^\s*(```|~~~)/.test(line)) continue; // fence lines; code content kept
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) continue; // hr
    if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)) continue; // table separator
    line = line.replace(/^(\s*)(>\s?)+/, '$1');
    line = line.replace(/^(\s*)#{1,6}\s+/, '$1').replace(/\s+#+\s*$/, '');
    const m = /^(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)(.*)$/.exec(line);
    const prefix = m ? (m[1] as string) : '';
    let body = m ? (m[2] as string) : line;
    body = body
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
      .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1$2')
      .replace(/(^|[^\w])_(?=\S)(.*?\S)_(?![\w])/g, '$1$2')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1');
    if (/\|/.test(body) && /^\s*\|/.test(body)) {
      body = body.replace(/^\s*\|\s*|\s*\|\s*$/g, '').replace(/\s*\|\s*/g, ' — ');
    }
    out.push(prefix + body);
  }
  return out.join('\n');
}

// ------------------------------------------------------------------ DOCX

interface MammothLike {
  extractRawText(input: unknown): Promise<{ value: string; messages: { type: string; message: string }[] }>;
}

async function readDocx(bytes: Uint8Array): Promise<ImportedDocument> {
  const mod = (await import('mammoth')) as unknown as { default?: MammothLike } & MammothLike;
  const mammoth: MammothLike = mod.default ?? mod;
  const input = isNode()
    ? { buffer: bytes }
    : { arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  let result: Awaited<ReturnType<MammothLike['extractRawText']>>;
  try {
    result = await mammoth.extractRawText(input);
  } catch (e) {
    throw new DocumentReadError(`This Word document couldn't be read (${errorText(e)}).`);
  }
  const text = result.value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const warnings = result.messages.filter((m) => m.type === 'warning' || m.type === 'error').map((m) => m.message);
  if (!text) warnings.push('No text found in this document.');
  return { format: 'docx', text, unreadablePages: [], warnings };
}

// ------------------------------------------------------------------ PDF

type PdfJs = typeof import('pdfjs-dist');

async function loadPdfJs(): Promise<PdfJs> {
  if (isNode()) {
    const legacy = 'pdfjs-dist/legacy/build/pdf.mjs';
    return (await import(/* @vite-ignore */ legacy)) as PdfJs;
  }
  const pdfjs = await import('pdfjs-dist');
  if (pdfjs.GlobalWorkerOptions.workerSrc !== pdfWorkerUrl) pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  return pdfjs;
}

interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
}

function pageText(items: TextItemLike[]): string {
  let out = '';
  let lastY: number | null = null;
  let atLineStart = true;
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    const y = it.transform?.[5] ?? null;
    if (!atLineStart && y !== null && lastY !== null && Math.abs(y - lastY) > 1) {
      out += '\n';
      atLineStart = true;
    }
    if (it.str) {
      out += it.str;
      atLineStart = false;
    }
    if (y !== null) lastY = y;
    if (it.hasEOL) {
      out += '\n';
      atLineStart = true;
    }
  }
  return out
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readPdf(bytes: Uint8Array): Promise<ImportedDocument> {
  const pdfjs = await loadPdfJs();
  // pdf.js may transfer/detach the buffer it is given: pass a copy.
  const data = new Uint8Array(bytes);
  const task = pdfjs.getDocument({ data, verbosity: 0 });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    const name = (e as { name?: string } | null)?.name ?? '';
    if (name === 'PasswordException') {
      throw new DocumentReadError('This PDF is password-protected. Remove the password and import it again.');
    }
    throw new DocumentReadError(`This PDF couldn't be read (${errorText(e)}).`);
  }
  const pages: { page: number; text: string }[] = [];
  const unreadablePages: number[] = [];
  const warnings: string[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = pageText(content.items as TextItemLike[]);
      pages.push({ page: n, text });
      if (!text.trim()) {
        unreadablePages.push(n);
        warnings.push(`Page ${n} has no text layer (scanned?)`);
      }
    }
  } finally {
    await task.destroy();
  }
  if (pages.length && unreadablePages.length === pages.length) {
    warnings.push("No readable text found. This PDF looks scanned; Fyrway doesn't run OCR, so paste the text instead.");
  }
  const text = pages
    .filter((p) => p.text)
    .map((p) => p.text)
    .join('\n\n');
  return { format: 'pdf', text, pages, unreadablePages, warnings };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ------------------------------------------------------------------ entry point

/** Read a document into plain text for requirement extraction. */
export async function importDocument(name: string, bytes: Uint8Array): Promise<ImportedDocument> {
  const format = detectFormat(name, bytes);
  switch (format) {
    case 'txt': {
      const text = decodeText(bytes);
      return { format, text, unreadablePages: [], warnings: text.trim() ? [] : ['This file is empty.'] };
    }
    case 'md': {
      const text = stripMarkdown(decodeText(bytes));
      return { format, text, unreadablePages: [], warnings: text.trim() ? [] : ['This file is empty.'] };
    }
    case 'docx':
      return readDocx(bytes);
    case 'pdf':
      return readPdf(bytes);
  }
}
