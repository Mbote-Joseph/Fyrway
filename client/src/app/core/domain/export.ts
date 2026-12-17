/**
 * Printable exports (PDF via jsPDF, standalone HTML for native print/share).
 *
 * All generators are pure: they return bytes/strings and never touch the DOM
 * or file system. Fonts are the PDF core fonts (Helvetica) so output is small
 * and deterministic; text is transliterated to Latin-1 for those fonts.
 * Money always carries its ISO code ("USD 1,250.00"); there are no symbols.
 */
import { jsPDF } from 'jspdf';
import type { Invoice, InvoiceLine, InvoiceTotals, IssuerDetails, Client } from '../model/types';
import { formatMoney, lineAmount, parseDecimal } from './money';
import type { RichBlock, RichRun } from './rich-text';
import { formatPhone } from './phone';
import { qrMatrix, qrSvg, utf8Length } from './qr';

export interface PdfOptions {
  /** Deflate content streams (default true). Tests use false to search text. */
  compress?: boolean;
  /** Invoices and quotes: print the QR code with the document's details (default true). */
  qr?: boolean;
}

type RGB = [number, number, number];
const INK: RGB = [33, 23, 37];
const MUTED: RGB = [103, 86, 104];
const BORDER: RGB = [232, 217, 226];
const CREAM: RGB = [255, 247, 239];
const EMBER: RGB = [159, 52, 46];
const ACTIVE: RGB = [61, 80, 126];
const ACTIVE_BG: RGB = [233, 236, 252];
const BLOCKED: RGB = [157, 48, 55];
const BLOCKED_BG: RGB = [251, 232, 231];

export function hexToRgb(hex: string | undefined, fallback: RGB = EMBER): RGB {
  const m = hex ? /^#?([0-9a-f]{6})$/i.exec(hex.trim()) : null;
  if (!m?.[1]) return fallback;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const TRANSLIT: Record<string, string> = {
  '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...',
  '•': '*', ' ': ' ', '→': '->', '←': '<-', '≤': '<=', '≥': '>=', '−': '-',
};

/** Make text safe for the PDF core fonts (WinAnsi / Latin-1). */
export function pdfSafe(s: string | null | undefined): string {
  if (!s) return '';
  let out = '';
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    const t = TRANSLIT[ch];
    if (t !== undefined) out += t;
    else if (ch === '\n' || (ch >= ' ' && ch.charCodeAt(0) <= 0xff && !(ch.charCodeAt(0) >= 0x7f && ch.charCodeAt(0) < 0xa0))) out += ch;
    else {
      const folded = ch.normalize('NFKD').replace(/\p{M}+/gu, '');
      out += [...folded].every((c) => c.charCodeAt(0) <= 0xff && c >= ' ') ? folded : '?';
    }
  }
  return out;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-11-16" → "16 November 2026" (locale-independent). */
export function formatLongDate(d: string | null | undefined): string {
  const m = d ? /^(\d{4})-(\d{2})-(\d{2})/.exec(d) : null;
  if (!m) return '-';
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ''} ${m[1]}`;
}

function toBytes(doc: jsPDF): Uint8Array {
  return new Uint8Array(doc.output('arraybuffer'));
}

function newDoc(landscape: boolean, opts: PdfOptions): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: landscape ? 'landscape' : 'portrait', compress: opts.compress ?? true });
  doc.setFont('helvetica', 'normal');
  return doc;
}

function footer(doc: jsPDF, left: string, margin: number): void {
  const pages = doc.getNumberOfPages();
  const w = doc.internal.pageSize.getWidth();
  const h = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text(pdfSafe(left), margin, h - margin / 2);
    doc.text(`Page ${i} of ${pages}`, w - margin, h - margin / 2, { align: 'right' });
  }
}

function imageFormat(dataUrl: string): 'PNG' | 'JPEG' | null {
  if (/^data:image\/png;base64,/i.test(dataUrl)) return 'PNG';
  if (/^data:image\/jpe?g;base64,/i.test(dataUrl)) return 'JPEG';
  return null;
}

// ------------------------------------------------------------------ invoice

export interface InvoiceDocInput {
  invoice: Pick<Invoice, 'number' | 'currency' | 'issueDate' | 'dueDate' | 'discountPercent' | 'taxRate' | 'taxLabel' | 'notes' | 'paymentInstructions'> &
    Partial<Pick<Invoice, 'status' | 'paymentMethods' | 'attention'>>;
  lines: readonly Pick<InvoiceLine, 'description' | 'quantity' | 'unitRate' | 'discountPercent' | 'order'>[];
  totals: InvoiceTotals;
  issuer: IssuerDetails;
  client: Pick<Client, 'name'> & Partial<Pick<Client, 'email' | 'phone' | 'address' | 'taxId'>>;
  project?: { name: string } | null;
  statusLabel: string;
  /** Quotes reuse the invoice layout with their own wording and a deposit line. */
  kind?: { title: string; dueLabel: string; deposit?: { percent: string; amount: string } | null; noBalance?: boolean } | null;
}

export interface TotalsRow {
  label: string;
  value: string;
  strong?: boolean;
}

/** The totals rows shown on an invoice (shared by PDF and HTML). */
export function invoiceTotalsRows(input: InvoiceDocInput): TotalsRow[] {
  const c = input.invoice.currency;
  const t = input.totals;
  const rows: TotalsRow[] = [{ label: 'Subtotal', value: formatMoney(t.subtotal, c) }];
  if (parseDecimal(t.discount) !== 0n) rows.push({ label: `Discount (${input.invoice.discountPercent}%)`, value: formatMoney(`-${t.discount}`.replace('--', ''), c) });
  rows.push({ label: `${input.invoice.taxLabel || 'Tax'} (${input.invoice.taxRate || '0'}%)`, value: formatMoney(t.tax, c) });
  rows.push({ label: 'Total', value: formatMoney(t.total, c), strong: true });
  if (input.kind?.noBalance) {
    const d = input.kind.deposit;
    if (d && parseDecimal(d.amount) !== 0n) rows.push({ label: `Deposit to start (${d.percent}%)`, value: formatMoney(d.amount, c), strong: true });
    return rows;
  }
  if (parseDecimal(t.paid) !== 0n) rows.push({ label: 'Paid', value: formatMoney(t.paid, c) });
  rows.push({ label: 'Balance due', value: formatMoney(t.balance, c), strong: true });
  return rows;
}

function sortedLines(input: InvoiceDocInput) {
  return [...input.lines].sort((a, b) => a.order - b.order);
}

/** "Bill to": the client, then the contact person ("Attn: …") when one is chosen. Phones are shown grouped. */
function billToLines(input: InvoiceDocInput): string[] {
  const c = input.client;
  const out = partyLines({ name: c.name, address: c.address, email: c.email, phone: c.phone ? formatPhone(c.phone) : undefined, taxId: c.taxId });
  const a = input.invoice.attention;
  if (a?.name?.trim()) {
    out.push(`Attn: ${a.name.trim()}${a.role?.trim() ? ` (${a.role.trim()})` : ''}`);
    if (a.phone) out.push(formatPhone(a.phone));
    if (a.email) out.push(a.email);
  }
  return out;
}

function partyLines(p: { name?: string; contactName?: string; address?: string; email?: string; phone?: string; taxId?: string }): string[] {
  return [p.name, p.contactName, ...(p.address ? p.address.split(/\n/) : []), p.email, p.phone, p.taxId ? `Tax ID: ${p.taxId}` : undefined].filter(
    (x): x is string => !!x && x.trim() !== '',
  );
}

// ------------------------------------------------------------------ invoice QR

/** Above this many UTF-8 bytes the code gets too dense to scan from paper, so details are shortened. */
export const INVOICE_QR_BUDGET = 1000;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ', ').replace(/\s+/g, ' ').trim();

/**
 * Plain text inside an invoice's (or quote's) QR code: the document as it is,
 * meaning number, status, parties, dates, every line, the totals and how to pay.
 * A phone camera shows it as text, with no app or internet needed. Long invoices are
 * shortened in steps (item names, payment details, then later items are counted
 * instead of listed) so the code stays scannable from a printed page.
 */
export function invoiceQrText(input: InvoiceDocInput, budget = INVOICE_QR_BUDGET): string {
  const cur = input.invoice.currency;
  const title = input.kind?.title ?? 'Invoice';
  const amount = (v: string) => formatMoney(v, cur).slice(cur.length + 1);
  const lines = sortedLines(input);
  const methods = (input.invoice.paymentMethods ?? []).filter((m) => m.label.trim() || m.details.trim());
  const build = (descMax: number, payMax: number, itemCount: number): string => {
    const out: string[] = [`${title.toUpperCase()} ${input.invoice.number || 'DRAFT'}`, `Status: ${input.statusLabel}`];
    const from = [input.issuer.businessName, input.issuer.phone ? formatPhone(input.issuer.phone) : '', input.issuer.email ?? ''].filter((x) => x && x.trim());
    out.push(`From: ${from.join(' · ')}`);
    out.push(`Bill to: ${input.client.name}`);
    const a = input.invoice.attention;
    if (a?.name?.trim()) out.push(`Attn: ${a.name.trim()}`);
    if (input.project) out.push(`Project: ${input.project.name}`);
    if (input.invoice.issueDate) out.push(`${input.kind ? 'Date' : 'Issued'}: ${formatLongDate(input.invoice.issueDate)}`);
    if (input.invoice.dueDate) out.push(`${input.kind?.dueLabel ?? 'Payment due'}: ${formatLongDate(input.invoice.dueDate)}`);
    out.push('', `Items (${cur}):`);
    lines.slice(0, itemCount).forEach((l, i) => {
      const disc = l.discountPercent && parseDecimal(l.discountPercent, 4) !== 0n ? ` -${l.discountPercent}%` : '';
      out.push(`${i + 1}. ${clip(oneLine(l.description || '-'), descMax)}: ${l.quantity} x ${amount(l.unitRate)}${disc} = ${amount(lineAmount(l))}`);
    });
    if (itemCount < lines.length) out.push(`…and ${lines.length - itemCount} more item${lines.length - itemCount === 1 ? '' : 's'}`);
    out.push('');
    for (const r of invoiceTotalsRows(input)) out.push(`${r.label}: ${r.value}`);
    if (methods.length) {
      out.push('', 'How to pay:');
      for (const m of methods) out.push(`${oneLine(m.label)}: ${clip(oneLine(m.details), payMax)}`);
    }
    return out.join('\n');
  };
  const fits = (t: string) => utf8Length(t) <= budget;
  let text = build(200, 400, lines.length);
  if (fits(text)) return text;
  text = build(48, 400, lines.length);
  if (fits(text)) return text;
  text = build(48, 140, lines.length);
  if (fits(text)) return text;
  for (let k = lines.length - 1; k >= 0; k--) {
    text = build(40, 140, k);
    if (fits(text)) return text;
  }
  // Last resort (huge party names or many payment methods): keep the start, which holds the essentials.
  while (!fits(text)) text = text.slice(0, Math.floor(text.length * 0.9));
  return `${text.trimEnd()}…`;
}

/** Draws a QR code with its top-left corner at (x, y), `size` points wide, plus a quiet zone. */
function drawQr(doc: jsPDF, text: string, x: number, y: number, size: number): void {
  const m = qrMatrix(text);
  const n = m.length;
  const cell = size / (n + 8);
  doc.setFillColor(255, 255, 255);
  doc.rect(x, y, size, size, 'F');
  doc.setFillColor(0, 0, 0);
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!m[r]?.[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && m[r]?.[c]) c++;
      // Slight overlap avoids hairline gaps between cells in some PDF viewers.
      doc.rect(x + (start + 4) * cell, y + (r + 4) * cell, (c - start) * cell + 0.05, cell + 0.05, 'F');
    }
  }
}

/** Point size for a code with this text: big enough for ~0.45 mm modules, within 104–170 pt. */
function qrPdfSize(text: string): number {
  const n = qrMatrix(text).length + 8;
  return Math.min(170, Math.max(104, n * 1.3));
}

export function invoicePdf(input: InvoiceDocInput, opts: PdfOptions = {}): Uint8Array {
  const doc = newDoc(false, opts);
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 48;
  const accent = hexToRgb(input.issuer.accentColor, EMBER);
  const cur = input.invoice.currency;
  const number = input.invoice.number || 'DRAFT';
  let y = M;

  // Header: logo or business name, invoice number + status on the right.
  let logoDrawn = false;
  const logo = input.issuer.logoDataUrl;
  const fmt = logo ? imageFormat(logo) : null;
  if (logo && fmt) {
    try {
      const props = doc.getImageProperties(logo);
      const h = 40;
      const w = Math.min(160, (props.width / Math.max(1, props.height)) * h);
      doc.addImage(logo, fmt, M, y, w, h);
      logoDrawn = true;
    } catch {
      logoDrawn = false;
    }
  }
  if (!logoDrawn) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(...accent);
    doc.text(pdfSafe(input.issuer.businessName), M, y + 24);
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...MUTED);
  const title = input.kind?.title ?? 'Invoice';
  doc.text(pdfSafe(`${title} ${number}`), W - M, y + 14, { align: 'right' });
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...accent);
  doc.text(pdfSafe(input.statusLabel.toUpperCase()), W - M, y + 30, { align: 'right' });
  y += 76;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(30);
  doc.setTextColor(...INK);
  doc.text(pdfSafe(title), M, y);
  y += 28;

  // Meta row
  const meta: [string, string][] = [
    [input.kind ? 'Date' : 'Issued', formatLongDate(input.invoice.issueDate)],
    [input.kind?.dueLabel ?? 'Payment due', formatLongDate(input.invoice.dueDate)],
    ['Currency', cur],
    ['Status', input.statusLabel],
  ];
  const colW = (W - 2 * M) / meta.length;
  meta.forEach(([k, v], i) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text(k, M + i * colW, y);
    doc.setFontSize(11);
    doc.setTextColor(...INK);
    doc.text(pdfSafe(v), M + i * colW, y + 15);
  });
  y += 42;

  // Parties
  const parties: [string, string[]][] = [
    ['From', partyLines({ name: input.issuer.businessName, contactName: input.issuer.contactName, address: input.issuer.address, email: input.issuer.email, phone: input.issuer.phone, taxId: input.issuer.taxId })],
    ['Bill to', billToLines(input)],
  ];
  if (input.project) parties.push(['Project', [input.project.name]]);
  const pw = (W - 2 * M) / parties.length;
  let partyH = 0;
  parties.forEach(([title, ls], i) => {
    const x = M + i * pw;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    doc.text(title, x, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    let yy = y + 15;
    for (const l of ls) {
      for (const w of doc.splitTextToSize(pdfSafe(l), pw - 12) as string[]) {
        doc.text(w, x, yy);
        yy += 13;
      }
    }
    partyH = Math.max(partyH, yy - y);
  });
  y += partyH + 18;

  // Lines table
  const cols = [
    { h: 'Description', w: 0.46, align: 'left' as const },
    { h: 'Qty', w: 0.1, align: 'right' as const },
    { h: 'Rate', w: 0.16, align: 'right' as const },
    { h: 'Disc.', w: 0.08, align: 'right' as const },
    { h: `Amount (${cur})`, w: 0.2, align: 'right' as const },
  ];
  const tw = W - 2 * M;
  const xs: number[] = [];
  let acc = M;
  for (const c of cols) {
    xs.push(acc);
    acc += c.w * tw;
  }
  const drawHeader = () => {
    doc.setFillColor(...CREAM);
    doc.rect(M, y, tw, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...INK);
    cols.forEach((c, i) => {
      const x = c.align === 'right' ? (xs[i] as number) + c.w * tw - 6 : (xs[i] as number) + 6;
      doc.text(c.h, x, y + 15, { align: c.align });
    });
    y += 22;
  };
  drawHeader();
  doc.setFont('helvetica', 'normal');
  for (const l of sortedLines(input)) {
    const desc = doc.splitTextToSize(pdfSafe(l.description || '-'), cols[0].w * tw - 12) as string[];
    const rowH = Math.max(1, desc.length) * 13 + 12;
    if (y + rowH > H - M - 20) {
      doc.addPage();
      y = M;
      drawHeader();
      doc.setFont('helvetica', 'normal');
    }
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    desc.forEach((d, j) => doc.text(d, (xs[0] as number) + 6, y + 16 + j * 13));
    const disc = l.discountPercent && parseDecimal(l.discountPercent, 4) !== 0n ? `${l.discountPercent}%` : '';
    const cells = [l.quantity, formatMoney(l.unitRate, cur).slice(4), disc, formatMoney(lineAmount(l), cur).slice(4)];
    cells.forEach((v, j) => {
      const c = cols[j + 1];
      if (c) doc.text(pdfSafe(v), (xs[j + 1] as number) + c.w * tw - 6, y + 16, { align: 'right' });
    });
    y += rowH;
    doc.setDrawColor(...BORDER);
    doc.setLineWidth(0.75);
    doc.line(M, y, W - M, y);
  }
  y += 16;

  // Totals block, with the QR code (the whole invoice as text) beside it.
  const rows = invoiceTotalsRows(input);
  const qrText = opts.qr === false ? '' : invoiceQrText(input);
  const qrSize = qrText ? qrPdfSize(qrText) : 0;
  if (y + Math.max(rows.length * 18 + 20, qrSize + 26) > H - M - 20) {
    doc.addPage();
    y = M;
  }
  const qrTop = y - 12;
  if (qrText) {
    drawQr(doc, qrText, M - 4, qrTop, qrSize);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text(`Scan for the ${title.toLowerCase()} details`, M, qrTop + qrSize + 8);
  }
  for (const r of rows) {
    const balance = r.label === 'Balance due';
    doc.setFont('helvetica', r.strong ? 'bold' : 'normal');
    doc.setFontSize(balance ? 13 : 10);
    doc.setTextColor(...(balance ? accent : INK));
    doc.text(pdfSafe(r.label), W - M - 200, y);
    doc.text(pdfSafe(r.value), W - M, y, { align: 'right' });
    y += balance ? 22 : 17;
  }
  y += 10;
  if (qrText) y = Math.max(y, qrTop + qrSize + 26);

  const section = (title: string, body: string) => {
    if (!body.trim()) return;
    const ls = doc.splitTextToSize(pdfSafe(body), W - 2 * M) as string[];
    if (y + 18 + ls.length * 13 > H - M - 20) {
      doc.addPage();
      y = M;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    doc.text(title, M, y);
    y += 15;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...MUTED);
    for (const l of ls) {
      doc.text(l, M, y);
      y += 13;
    }
    y += 10;
  };
  const methods = (input.invoice.paymentMethods ?? []).filter((m) => m.label.trim() || m.details.trim());
  if (methods.length) {
    if (y + 30 > H - M - 20) {
      doc.addPage();
      y = M;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...INK);
    doc.text('How to pay', M, y);
    y += 18;
    for (const m of methods) section(m.label, m.details);
  }
  section(methods.length ? 'Payment notes' : 'Payment instructions', input.invoice.paymentInstructions || input.issuer.paymentInstructions || '');
  if (input.invoice.dueDate) section('Due date', `Please pay ${formatMoney(input.totals.balance, cur)} by ${formatLongDate(input.invoice.dueDate)}.`);
  section('Notes', input.invoice.notes || '');

  footer(doc, `${input.issuer.businessName} - ${title} ${number}`, M);
  return toBytes(doc);
}

const esc = (s: string | null | undefined) =>
  (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const nl2br = (s: string) => esc(s).replace(/\n/g, '<br>');

/** Standalone printable HTML invoice (Fyrway invoice look), safe-escaped. */
export function invoiceHtml(input: InvoiceDocInput): string {
  const cur = input.invoice.currency;
  const number = input.invoice.number || 'DRAFT';
  const accent = /^#[0-9a-f]{6}$/i.test(input.issuer.accentColor ?? '') ? (input.issuer.accentColor as string) : '#9F342E';
  const logo = input.issuer.logoDataUrl && imageFormat(input.issuer.logoDataUrl) && /^[A-Za-z0-9+/=:;,.-]+$/.test(input.issuer.logoDataUrl)
    ? `<img class="logo" src="${esc(input.issuer.logoDataUrl)}" alt="${esc(input.issuer.businessName)} logo">`
    : `<strong class="brand">${esc(input.issuer.businessName)}</strong>`;
  const party = (title: string, ls: string[]) => `<section><h2>${esc(title)}</h2>${ls.map(esc).join('<br>')}</section>`;
  const lines = sortedLines(input)
    .map((l) => {
      const disc = l.discountPercent && parseDecimal(l.discountPercent, 4) !== 0n ? `${esc(l.discountPercent)}%` : '';
      return `<tr><td>${nl2br(l.description)}</td><td class="n">${esc(l.quantity)}</td><td class="n">${esc(formatMoney(l.unitRate, cur))}</td><td class="n">${disc}</td><td class="n">${esc(formatMoney(lineAmount(l), cur))}</td></tr>`;
    })
    .join('\n');
  const totals = invoiceTotalsRows(input)
    .map((r) => `<tr class="${r.label === 'Balance due' ? 'balance' : r.strong ? 'strong' : ''}"><th scope="row">${esc(r.label)}</th><td>${esc(r.value)}</td></tr>`)
    .join('');
  const title = input.kind?.title ?? 'Invoice';
  const instructions = input.invoice.paymentInstructions || input.issuer.paymentInstructions || '';
  const methods = (input.invoice.paymentMethods ?? []).filter((m) => m.label.trim() || m.details.trim());
  const qr = qrSvg(invoiceQrText(input), `QR code with the details of ${title.toLowerCase()} ${number}`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} ${esc(number)}</title>
<style>
:root{--ink:#211725;--cream:#FFF7EF;--muted:#675668;--border:#E8D9E2;--accent:${accent}}
body{font:15px/1.55 "Open Sans",system-ui,sans-serif;background:var(--cream);color:var(--ink);margin:0;padding:24px}
main{box-sizing:border-box;max-width:780px;margin:auto;background:#fff;border:1px solid var(--border);padding:clamp(24px,6vw,60px);border-radius:16px}
header,dl{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap}
.logo{max-height:44px;max-width:180px}.brand{color:var(--accent);font-size:1.3rem}
.muted,small,dt{color:var(--muted)}h1{margin:28px 0 8px;font-size:2.5rem}h2{font-size:.95rem;margin:0 0 4px}
dl{margin:0}dd{margin:0}.status{color:var(--accent);font-weight:700;text-transform:uppercase;letter-spacing:.04em}
.parties{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:24px;margin:24px 0}
table{width:100%;border-collapse:collapse;text-align:left;margin-top:16px}th,td{padding:10px 7px;border-bottom:1px solid var(--border);vertical-align:top}
thead th{background:var(--cream)}.n{text-align:right;white-space:nowrap}
.sum{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;flex-wrap:wrap-reverse;margin-top:16px}.sum .totals{margin-top:0}
.qr{margin:0;text-align:center;font-size:.75rem;color:var(--muted)}.qr svg{display:block;width:132px;height:132px}
.totals{width:auto;margin-left:auto;min-width:300px}.totals th{font-weight:400}.totals td{text-align:right;white-space:nowrap}
.pay{margin-top:24px}.pay .method{border:1px solid var(--border);border-radius:10px;padding:10px 14px;margin:8px 0}.pay h3{margin:0 0 2px;font-size:.95rem}.pay p{margin:0}
.totals .strong th,.totals .strong td{font-weight:700}.totals .balance th,.totals .balance td{font-weight:700;font-size:1.2rem;color:var(--accent)}
@media print{body,main{padding:0;background:#fff}main{border:0;border-radius:0;max-width:none}}
</style></head>
<body><main>
<header>${logo}<small>${esc(title)} ${esc(number)} · <span class="status">${esc(input.statusLabel)}</span></small></header>
<h1>${esc(title)}</h1>
<dl><div><dt>${input.kind ? 'Date' : 'Issued'}</dt><dd>${esc(formatLongDate(input.invoice.issueDate))}</dd></div><div><dt>${esc(input.kind?.dueLabel ?? 'Payment due')}</dt><dd>${esc(formatLongDate(input.invoice.dueDate))}</dd></div><div><dt>Currency</dt><dd>${esc(cur)}</dd></div><div><dt>Status</dt><dd>${esc(input.statusLabel)}</dd></div></dl>
<div class="parties">${party('From', partyLines({ name: input.issuer.businessName, contactName: input.issuer.contactName, address: input.issuer.address, email: input.issuer.email, phone: input.issuer.phone, taxId: input.issuer.taxId }))}${party('Bill to', billToLines(input))}${input.project ? party('Project', [input.project.name]) : ''}</div>
<table><thead><tr><th scope="col">Description</th><th scope="col" class="n">Qty</th><th scope="col" class="n">Rate</th><th scope="col" class="n">Disc.</th><th scope="col" class="n">Amount</th></tr></thead>
<tbody>
${lines}
</tbody></table>
<div class="sum">${qr ? `<figure class="qr">${qr}<figcaption>Scan for the ${esc(title.toLowerCase())} details</figcaption></figure>` : ''}<table class="totals"><tbody>${totals}</tbody></table></div>
${methods.length ? `<section class="pay"><h2>How to pay</h2>${methods.map((m) => `<div class="method"><h3>${esc(m.label)}</h3><p class="muted">${nl2br(m.details)}</p></div>`).join('')}</section>` : ''}
${instructions.trim() ? `<h2>${methods.length ? 'Payment notes' : 'Payment instructions'}</h2><p class="muted">${nl2br(instructions)}</p>` : ''}
${input.invoice.notes?.trim() ? `<h2>Notes</h2><p class="muted">${nl2br(input.invoice.notes)}</p>` : ''}
</main></body></html>`;
}

// ------------------------------------------------------------------ generic table

export interface TableColumn {
  header: string;
  /** Relative width (default 1). */
  width?: number;
  align?: 'left' | 'right' | 'center';
}

export interface TablePdfInput {
  title: string;
  subtitle?: string;
  columns: readonly TableColumn[];
  rows: readonly (readonly (string | number | null | undefined)[])[];
  landscape?: boolean;
}

/** Paged, readable table PDF with the header row repeated on every page. */
export function tablePdf(input: TablePdfInput, opts: PdfOptions = {}): Uint8Array {
  const doc = newDoc(!!input.landscape, opts);
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 36;
  const tw = W - 2 * M;
  const total = input.columns.reduce((s, c) => s + (c.width ?? 1), 0) || 1;
  const widths = input.columns.map((c) => ((c.width ?? 1) / total) * tw);
  const xs: number[] = [];
  let acc = M;
  for (const w of widths) {
    xs.push(acc);
    acc += w;
  }
  let y = M;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(...INK);
  doc.text(pdfSafe(input.title), M, y + 6);
  y += 22;
  if (input.subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(...MUTED);
    doc.text(pdfSafe(input.subtitle), M, y);
    y += 16;
  }
  const cellX = (i: number) => {
    const a = input.columns[i]?.align ?? 'left';
    const x = xs[i] as number;
    const w = widths[i] as number;
    return a === 'right' ? x + w - 4 : a === 'center' ? x + w / 2 : x + 4;
  };
  const drawHeader = () => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    const hs = input.columns.map((c, i) => doc.splitTextToSize(pdfSafe(c.header), (widths[i] as number) - 8) as string[]);
    const h = Math.max(...hs.map((x) => x.length)) * 11 + 8;
    doc.setFillColor(...CREAM);
    doc.rect(M, y, tw, h, 'F');
    doc.setTextColor(...INK);
    hs.forEach((ls, i) => ls.forEach((l, j) => doc.text(l, cellX(i), y + 13 + j * 11, { align: input.columns[i]?.align ?? 'left' })));
    y += h;
    doc.setFont('helvetica', 'normal');
  };
  drawHeader();
  doc.setFontSize(9);
  for (const row of input.rows) {
    const cells = input.columns.map((_, i) => doc.splitTextToSize(pdfSafe(row[i] == null ? '' : String(row[i])), (widths[i] as number) - 8) as string[]);
    const h = Math.max(1, ...cells.map((c) => c.length)) * 11 + 6;
    if (y + h > H - M - 12) {
      doc.addPage();
      y = M;
      drawHeader();
      doc.setFontSize(9);
    }
    doc.setTextColor(...INK);
    cells.forEach((ls, i) => ls.forEach((l, j) => doc.text(l, cellX(i), y + 11 + j * 11, { align: input.columns[i]?.align ?? 'left' })));
    y += h;
    doc.setDrawColor(...BORDER);
    doc.setLineWidth(0.5);
    doc.line(M, y, W - M, y);
  }
  if (input.rows.length === 0) {
    doc.setTextColor(...MUTED);
    doc.text('No rows', M + 4, y + 14);
  }
  footer(doc, input.title, M);
  return toBytes(doc);
}

// ------------------------------------------------------------------ gantt

export interface GanttPdfRow {
  code: string;
  title: string;
  start?: string | null;
  finish?: string | null;
  /** 0..100 */
  progress?: number;
  critical?: boolean;
  milestone?: boolean;
  baselineStart?: string | null;
  baselineFinish?: string | null;
}

export interface GanttPdfInput {
  title: string;
  subtitle?: string;
  rows: readonly GanttPdfRow[];
  from: string;
  to: string;
  today?: string | null;
}

const dayNo = (d: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000) : null;
};
const fromDayNo = (n: number) => new Date(n * 86_400_000);
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Landscape Gantt chart: table columns on the left, bars on a timeline. Paged by rows. */
export function ganttPdf(input: GanttPdfInput, opts: PdfOptions = {}): Uint8Array {
  const doc = newDoc(true, opts);
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 32;
  const labelW = 240;
  const x0 = M + labelW;
  const tlW = W - M - x0;
  const f = dayNo(input.from);
  const t = dayNo(input.to);
  if (f === null || t === null || t < f) throw new RangeError('Invalid gantt range');
  const days = t - f + 1;
  const dayW = tlW / days;
  const rowH = 18;
  const headerH = 30;
  const topY = M + (input.subtitle ? 44 : 30);
  const bottom = H - M - 22;
  const perPage = Math.max(1, Math.floor((bottom - topY - headerH) / rowH));
  const xOf = (n: number) => x0 + (n - f) * dayW;
  const pages = Math.max(1, Math.ceil(input.rows.length / perPage));

  for (let p = 0; p < pages; p++) {
    if (p > 0) doc.addPage();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(...INK);
    doc.text(pdfSafe(input.title), M, M + 6);
    if (input.subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(...MUTED);
      doc.text(pdfSafe(input.subtitle), M, M + 22);
    }
    // Timeline header: months on top, then days / weeks.
    const gridRows = Math.max(1, Math.min(perPage, input.rows.length - p * perPage));
    let y = topY;
    doc.setFillColor(...CREAM);
    doc.rect(M, y, W - 2 * M, headerH, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...INK);
    doc.text('Code', M + 4, y + 19);
    doc.text('Task', M + 48, y + 19);
    doc.setFont('helvetica', 'normal');
    for (let n: number = f; n <= t; n++) {
      const d = fromDayNo(n);
      const x = xOf(n);
      if (d.getUTCDate() === 1 || n === f) {
        doc.setTextColor(...INK);
        doc.text(`${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`, x + 2, y + 10);
        doc.setDrawColor(...MUTED);
        doc.setLineWidth(0.5);
        doc.line(x, y, x, y + headerH + gridRows * rowH);
      }
      const showDay = dayW >= 12 || (dayW >= 3 && d.getUTCDay() === 1);
      if (showDay) {
        doc.setTextColor(...MUTED);
        doc.setFontSize(7);
        doc.text(String(d.getUTCDate()), x + 1, y + 24);
        doc.setFontSize(8);
        doc.setDrawColor(...BORDER);
        doc.setLineWidth(0.3);
        doc.line(x, y + headerH, x, y + headerH + gridRows * rowH);
      }
    }
    y += headerH;
    const slice = input.rows.slice(p * perPage, (p + 1) * perPage);
    slice.forEach((r, i) => {
      const ry = y + i * rowH;
      if (i % 2 === 1) {
        doc.setFillColor(252, 249, 246);
        doc.rect(M, ry, W - 2 * M, rowH, 'F');
      }
      doc.setFontSize(8);
      doc.setTextColor(...(r.critical ? BLOCKED : INK));
      doc.text(pdfSafe(r.code), M + 4, ry + 12);
      const title = doc.splitTextToSize(pdfSafe(r.title + (r.critical ? ' (critical)' : '')), labelW - 52) as string[];
      doc.text(`${title[0] ?? ''}${title.length > 1 ? '...' : ''}`, M + 48, ry + 12);
      const s = r.start ? dayNo(r.start) : null;
      const e = r.finish ? dayNo(r.finish) : s;
      // Baseline (thin bar below)
      const bs = r.baselineStart ? dayNo(r.baselineStart) : null;
      const be = r.baselineFinish ? dayNo(r.baselineFinish) : bs;
      if (bs !== null && be !== null && be >= f && bs <= t) {
        const a = Math.max(bs, f);
        const b = Math.min(be, t);
        doc.setFillColor(...MUTED);
        doc.rect(xOf(a), ry + 14, Math.max(1.5, (b - a + 1) * dayW), 2.5, 'F');
      }
      if (s === null || e === null) {
        doc.setTextColor(...MUTED);
        doc.text('unscheduled', x0 + 4, ry + 12);
        return;
      }
      if (e < f || s > t) return;
      const a = Math.max(s, f);
      const b = Math.min(e, t);
      if (r.milestone) {
        const cx = xOf(a) + dayW / 2;
        const cy = ry + 8;
        const k = 5;
        doc.setFillColor(...(r.critical ? BLOCKED : INK));
        doc.triangle(cx - k, cy, cx, cy - k, cx + k, cy, 'F');
        doc.triangle(cx - k, cy, cx, cy + k, cx + k, cy, 'F');
        return;
      }
      const bx = xOf(a);
      const bw = Math.max(2, (b - a + 1) * dayW);
      const fg = r.critical ? BLOCKED : ACTIVE;
      const bg = r.critical ? BLOCKED_BG : ACTIVE_BG;
      doc.setFillColor(...bg);
      doc.setDrawColor(...fg);
      doc.setLineWidth(0.6);
      doc.rect(bx, ry + 3, bw, 10, 'FD');
      const prog = Math.max(0, Math.min(100, r.progress ?? 0));
      if (prog > 0) {
        doc.setFillColor(...fg);
        doc.rect(bx, ry + 3, (bw * prog) / 100, 10, 'F');
      }
    });
    // Today marker
    const td = input.today ? dayNo(input.today) : null;
    if (td !== null && td >= f && td <= t) {
      const x = xOf(td) + dayW / 2;
      doc.setDrawColor(...EMBER);
      doc.setLineWidth(1);
      doc.setLineDashPattern([3, 2], 0);
      doc.line(x, topY, x, y + Math.max(1, slice.length) * rowH);
      doc.setLineDashPattern([], 0);
      doc.setFontSize(7);
      doc.setTextColor(...EMBER);
      doc.text('Today', x + 2, topY - 2);
    }
    // Legend
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text('Bar = planned dates (filled part = progress)  |  red = critical path  |  diamond = milestone  |  thin grey bar = baseline  |  dashed line = today', M, H - M - 8);
  }
  footer(doc, `${input.title} - ${input.from} to ${input.to}`, M);
  return toBytes(doc);
}

// ------------------------------------------------------------------ image

export interface ImagePdfInput {
  title: string;
  pngDataUrl: string;
  /** Source pixel size (used for aspect ratio). */
  width: number;
  height: number;
}

/** Single-page PDF of a sketch/image, fitted to A4 in the matching orientation. */
export function imagePdf(input: ImagePdfInput, opts: PdfOptions = {}): Uint8Array {
  const fmt = imageFormat(input.pngDataUrl);
  if (!fmt) throw new TypeError('Expected a PNG or JPEG data URL');
  const landscape = input.width > input.height;
  const doc = newDoc(landscape, opts);
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 36;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...INK);
  doc.text(pdfSafe(input.title), M, M + 6);
  const top = M + 22;
  const availW = W - 2 * M;
  const availH = H - top - M;
  const scale = Math.min(availW / Math.max(1, input.width), availH / Math.max(1, input.height));
  const w = input.width * scale;
  const h = input.height * scale;
  doc.setDrawColor(...BORDER);
  doc.rect(M + (availW - w) / 2, top, w, h, 'S');
  doc.addImage(input.pngDataUrl, fmt, M + (availW - w) / 2, top, w, h);
  return toBytes(doc);
}

// ------------------------------------------------------------------ single note

export interface NoteDocInput {
  title: string;
  body: string;
  kind: 'text' | 'sticky';
  tags?: readonly string[];
  /** Context line, e.g. project name. */
  context?: string | null;
  /** ISO instant of the last edit. */
  updatedAt?: string | null;
  /** Formatted note: Markdown body (replaces `body` in the Markdown export). */
  richMarkdown?: string | null;
  /** Formatted note: styled blocks (replaces `body` in the PDF export). */
  richBlocks?: readonly RichBlock[] | null;
}

/** Markdown export of a typed or sticky note (body is already Markdown/plain text). */
export function noteMarkdown(input: NoteDocInput): string {
  const title = input.title.trim() || 'Untitled note';
  const meta: string[] = [];
  if (input.context) meta.push(input.context);
  if (input.updatedAt) meta.push(`Updated ${formatLongDate(input.updatedAt)}`);
  if (input.tags?.length) meta.push(input.tags.map((t) => `#${t}`).join(' '));
  const parts = [`# ${title.replace(/\n+/g, ' ')}`];
  if (meta.length) parts.push(`_${meta.join(' · ')}_`);
  parts.push((input.richMarkdown ?? input.body).replace(/\r\n?/g, '\n').trimEnd());
  return parts.join('\n\n') + '\n';
}

/** Simple paged text PDF of a typed or sticky note. */
export function notePdf(input: NoteDocInput, opts: PdfOptions = {}): Uint8Array {
  const doc = newDoc(false, opts);
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 48;
  const tw = W - 2 * M;
  let y = M;
  const title = input.title.trim() || 'Untitled note';
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(...INK);
  for (const line of doc.splitTextToSize(pdfSafe(title), tw) as string[]) {
    doc.text(line, M, y + 14);
    y += 22;
  }
  const meta = [input.kind === 'sticky' ? 'Sticky note' : 'Note', input.context, input.updatedAt ? `Updated ${formatLongDate(input.updatedAt)}` : null]
    .filter((x): x is string => !!x)
    .join(' · ');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...MUTED);
  doc.text(pdfSafe(meta), M, y + 6);
  y += 14;
  if (input.tags?.length) {
    doc.text(pdfSafe(input.tags.map((t) => `#${t}`).join('  ')), M, y + 6);
    y += 14;
  }
  doc.setDrawColor(...BORDER);
  doc.line(M, y + 4, W - M, y + 4);
  y += 20;
  if (input.richBlocks?.length) {
    renderRichBlocks(doc, input.richBlocks, M, y, tw, H);
    footer(doc, title, M);
    return toBytes(doc);
  }
  doc.setFontSize(11);
  doc.setTextColor(...INK);
  const lh = 15;
  const body = pdfSafe(input.body.trim() || ' ');
  for (const para of body.split('\n')) {
    const lines = para === '' ? [''] : (doc.splitTextToSize(para, tw) as string[]);
    for (const line of lines) {
      if (y + lh > H - M) {
        doc.addPage();
        y = M;
      }
      doc.text(line, M, y + 11);
      y += lh;
    }
  }
  footer(doc, title, M);
  return toBytes(doc);
}

// ------------------------------------------------------------------ formatted note body

const BASE_PT: Record<RichBlock['kind'], number> = { p: 11, h1: 18, h2: 15, h3: 13, code: 9.5, hr: 11 };

function runFont(r: RichRun, heading: boolean): [string, string] {
  const family = r.code ? 'courier' : r.family === 'serif' ? 'times' : r.family === 'mono' ? 'courier' : 'helvetica';
  const bold = r.bold || heading;
  const style = bold && r.italic ? 'bolditalic' : bold ? 'bold' : r.italic ? 'italic' : 'normal';
  return [family, style];
}

interface Piece {
  text: string;
  run: RichRun;
  pt: number;
  w: number;
}

/**
 * Lay out styled blocks: word wrap across runs, per-run font/size/colour/highlight,
 * underline and strike lines, link annotations, list markers, quote bars, alignment.
 */
function renderRichBlocks(doc: jsPDF, blocks: readonly RichBlock[], M: number, startY: number, tw: number, H: number): number {
  let y = startY;
  const INDENT = 18;
  const newPageIfNeeded = (h: number) => {
    if (y + h > H - M) {
      doc.addPage();
      y = M;
    }
  };
  for (const b of blocks) {
    if (b.kind === 'hr') {
      newPageIfNeeded(14);
      doc.setDrawColor(...BORDER);
      doc.line(M + b.indent * INDENT, y + 6, M + tw, y + 6);
      y += 14;
      continue;
    }
    const heading = b.kind === 'h1' || b.kind === 'h2' || b.kind === 'h3';
    if (heading) y += 6;
    const base = BASE_PT[b.kind];
    const left = M + (b.indent + (b.quote ? 1 : 0)) * INDENT + (b.marker ? 16 : 0);
    const avail = M + tw - left;
    // Measure pieces (words and the spaces between them).
    const pieces: Piece[] = [];
    const runs = b.runs.length ? b.runs : [{ text: ' ' }];
    for (const run of runs) {
      const r = b.kind === 'code' ? { ...run, code: true } : run;
      const pt = r.size ? Math.round(((r.size * base) / 16) * 10) / 10 : base;
      const [fam, style] = runFont(r, heading);
      doc.setFont(fam, style);
      doc.setFontSize(pt);
      const text = pdfSafe(r.text);
      for (const part of text.split(/(\n|\s+)/)) {
        if (!part) continue;
        pieces.push({ text: part, run: r, pt, w: part === '\n' ? 0 : doc.getTextWidth(part) });
      }
    }
    // Break into lines.
    const lines: Piece[][] = [[]];
    let lw = 0;
    for (const p of pieces) {
      let line = lines[lines.length - 1];
      if (p.text === '\n') {
        lines.push([]);
        lw = 0;
        continue;
      }
      const isSpace = /^\s+$/.test(p.text);
      if (isSpace && !line.length) continue;
      if (lw + p.w > avail && line.length && !isSpace) {
        while (line.length && /^\s+$/.test(line[line.length - 1].text)) lw -= line.pop()!.w;
        lines.push([]);
        line = lines[lines.length - 1];
        lw = 0;
      }
      if (b.kind !== 'code' && p.w > avail && !isSpace) {
        // A single word wider than the line: hard-split by characters.
        let chunk = '';
        for (const ch of p.text) {
          doc.setFontSize(p.pt);
          if (doc.getTextWidth(chunk + ch) > avail && chunk) {
            line.push({ ...p, text: chunk, w: doc.getTextWidth(chunk) });
            lines.push([]);
            line = lines[lines.length - 1];
            chunk = '';
          }
          chunk += ch;
        }
        p.text = chunk;
        p.w = doc.getTextWidth(chunk);
        lw = 0;
      }
      line.push(p);
      lw += p.w;
    }
    if (b.kind === 'code') {
      const h = lines.length * base * 1.35 + 8;
      newPageIfNeeded(Math.min(h, H - 2 * M));
      doc.setFillColor(...CREAM);
      doc.rect(left - 4, y, avail + 8, Math.min(h, H - M - y), 'F');
      y += 4;
    }
    lines.forEach((line, li) => {
      while (line.length && /^\s+$/.test(line[line.length - 1].text)) line.pop();
      const pt = Math.max(base, ...line.map((p) => p.pt));
      const lh = pt * 1.35;
      newPageIfNeeded(lh);
      const width = line.reduce((s, p) => s + p.w, 0);
      let x = left + (b.align === 'center' ? (avail - width) / 2 : b.align === 'right' ? avail - width : 0);
      const baseline = y + pt;
      if (b.quote) {
        doc.setDrawColor(...BORDER);
        doc.setLineWidth(2);
        doc.line(M + b.indent * INDENT + 4, y, M + b.indent * INDENT + 4, y + lh);
        doc.setLineWidth(0.5);
      }
      if (li === 0 && b.marker) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(base);
        doc.setTextColor(...INK);
        doc.text(b.marker, left - 16, baseline);
      }
      for (const p of line) {
        const [fam, style] = runFont(p.run, heading);
        doc.setFont(fam, style);
        doc.setFontSize(p.pt);
        if (p.run.highlight) {
          doc.setFillColor(...p.run.highlight);
          doc.rect(x, baseline - p.pt * 0.85, p.w, p.pt * 1.1, 'F');
        }
        const color: RGB = p.run.color ?? (p.run.href ? ACTIVE : b.quote ? MUTED : INK);
        doc.setTextColor(...color);
        doc.text(p.text, x, baseline);
        doc.setDrawColor(...color);
        doc.setLineWidth(0.6);
        if ((p.run.underline || p.run.href) && !/^\s+$/.test(p.text)) doc.line(x, baseline + 1.5, x + p.w, baseline + 1.5);
        if (p.run.strike) doc.line(x, baseline - p.pt * 0.3, x + p.w, baseline - p.pt * 0.3);
        if (p.run.href) doc.link(x, baseline - p.pt, p.w, p.pt * 1.2, { url: p.run.href });
        x += p.w;
      }
      y += lh;
    });
    doc.setLineWidth(0.5);
    y += b.kind === 'code' ? 10 : heading ? 4 : 6;
  }
  doc.setTextColor(...INK);
  return y;
}

// ------------------------------------------------------------------ receipt

export interface ReceiptDocInput {
  /** e.g. "FYR-0007-R1" */
  number: string;
  issuer: IssuerDetails;
  /** Who paid, as it should read on the receipt (editable). */
  receivedFrom: string;
  /** Project line on the receipt (editable; empty = not shown). */
  project?: string | null;
  invoiceNumber: string;
  currency: string;
  amount: string;
  paidDate: string;
  /** Method and reference, e.g. "M-Pesa Paybill · QJK3XY12AB". */
  reference?: string | null;
  invoiceTotal: string;
  paidToDate: string;
  balance: string;
  note?: string | null;
}

/** Rows shown under the amount (same for PDF and HTML). */
function receiptRows(r: ReceiptDocInput): [string, string][] {
  const cur = r.currency as Invoice['currency'];
  const rows: [string, string][] = [
    ['Received from', r.receivedFrom],
    ['Payment date', formatLongDate(r.paidDate)],
    ['For invoice', r.invoiceNumber],
  ];
  if (r.project?.trim()) rows.push(['Project', r.project.trim()]);
  if (r.reference?.trim()) rows.push(['Paid by', r.reference.trim()]);
  rows.push(['Invoice total', formatMoney(r.invoiceTotal, cur)], ['Paid to date', formatMoney(r.paidToDate, cur)], ['Balance remaining', formatMoney(r.balance, cur)]);
  return rows;
}

/** True when nothing is left to pay on the invoice after this payment. */
export function receiptIsFull(r: Pick<ReceiptDocInput, 'balance'>): boolean {
  return parseDecimal(r.balance) <= 0n;
}

/** "PAID IN FULL" or "PART PAYMENT", as printed on the receipt and in its QR code. */
export function receiptStatus(r: Pick<ReceiptDocInput, 'balance'>): string {
  return receiptIsFull(r) ? 'PAID IN FULL' : 'PART PAYMENT';
}

/**
 * Text inside the receipt's QR code: the same facts as the printed receipt, line by line.
 * Only a very long note is shortened, so the code always fits and scans.
 */
export function receiptQrText(r: ReceiptDocInput): string {
  const cur = r.currency as Invoice['currency'];
  const from = [r.issuer.businessName, r.issuer.phone ? formatPhone(r.issuer.phone) : '', r.issuer.email ?? ''].filter((x) => x && x.trim());
  const head = [
    `RECEIPT ${r.number}`,
    `Status: ${receiptStatus(r)}`,
    `From: ${from.join(' · ')}`,
    `Amount received: ${formatMoney(r.amount, cur)}`,
    ...receiptRows(r).map(([k, v]) => `${k}: ${oneLine(v)}`),
  ];
  const note = oneLine(r.note ?? '');
  for (const max of [Infinity, 400, 120, 0]) {
    const text = [...head, ...(note && max > 0 ? [`Note: ${clip(note, max)}`] : [])].join('\n');
    if (utf8Length(text) <= INVOICE_QR_BUDGET) return text;
  }
  return head.join('\n');
}

/** One-page payment receipt PDF with the business logo and a QR code of its details. */
export function receiptPdf(r: ReceiptDocInput, opts: PdfOptions = {}): Uint8Array {
  const doc = newDoc(false, opts);
  const W = doc.internal.pageSize.getWidth();
  const M = 48;
  const accent = hexToRgb(r.issuer.accentColor, EMBER);
  let y = M;
  const logo = r.issuer.logoDataUrl;
  const fmt = logo ? imageFormat(logo) : null;
  let logoDrawn = false;
  if (logo && fmt) {
    try {
      const props = doc.getImageProperties(logo);
      const h = 40;
      doc.addImage(logo, fmt, M, y, Math.min(160, (props.width / Math.max(1, props.height)) * h), h);
      logoDrawn = true;
    } catch {
      logoDrawn = false;
    }
  }
  if (!logoDrawn) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(...accent);
    doc.text(pdfSafe(r.issuer.businessName), M, y + 24);
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...MUTED);
  doc.text(pdfSafe(`Receipt ${r.number}`), W - M, y + 14, { align: 'right' });
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...accent);
  doc.text(receiptStatus(r), W - M, y + 30, { align: 'right' });
  y += 76;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(30);
  doc.setTextColor(...INK);
  doc.text('Receipt', M, y);
  y += 22;
  const from = partyLines({ name: r.issuer.businessName, contactName: r.issuer.contactName, address: r.issuer.address, email: r.issuer.email, phone: r.issuer.phone ? formatPhone(r.issuer.phone) : undefined, taxId: r.issuer.taxId });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...MUTED);
  for (const l of from.slice(0, 6)) {
    doc.text(pdfSafe(l), M, y);
    y += 12;
  }
  y += 16;

  // Amount box
  doc.setFillColor(...CREAM);
  doc.setDrawColor(...BORDER);
  doc.roundedRect(M, y, W - 2 * M, 70, 8, 8, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...MUTED);
  doc.text('Amount received', M + 18, y + 24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(24);
  doc.setTextColor(...accent);
  doc.text(pdfSafe(formatMoney(r.amount, r.currency as Invoice['currency'])), M + 18, y + 54);
  y += 96;

  for (const [k, v] of receiptRows(r)) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(...MUTED);
    doc.text(k, M, y);
    doc.setFont('helvetica', k === 'Balance remaining' ? 'bold' : 'normal');
    doc.setFontSize(11);
    doc.setTextColor(...INK);
    const lines = doc.splitTextToSize(pdfSafe(v), W - 2 * M - 160) as string[];
    doc.text(lines, W - M, y, { align: 'right' });
    y += Math.max(1, lines.length) * 14 + 8;
    doc.setDrawColor(...BORDER);
    doc.line(M, y - 6, W - M, y - 6);
  }
  if (r.note?.trim()) {
    y += 10;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(...MUTED);
    doc.text(doc.splitTextToSize(pdfSafe(r.note.trim()), W - 2 * M) as string[], M, y);
  }
  y += 24;
  // QR code with the receipt's details (always shown), "Thank you" beside it.
  const qrText = receiptQrText(r);
  const qrSize = qrPdfSize(qrText);
  const H = doc.internal.pageSize.getHeight();
  if (y + qrSize + 40 > H - 40) {
    doc.addPage();
    y = M;
  }
  drawQr(doc, qrText, M, y, qrSize);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  doc.text('Scan for the receipt details', M + qrSize / 2, y + qrSize + 12, { align: 'center' });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...INK);
  doc.text('Thank you for your payment.', M + qrSize + 24, y + qrSize / 2);
  footer(doc, `${r.issuer.businessName} - Receipt ${r.number}`, M);
  return toBytes(doc);
}

/** Printable HTML receipt (escaped), same content as the PDF. */
export function receiptHtml(r: ReceiptDocInput): string {
  const accent = /^#[0-9a-f]{6}$/i.test(r.issuer.accentColor ?? '') ? (r.issuer.accentColor as string) : '#9F342E';
  const logo = r.issuer.logoDataUrl && imageFormat(r.issuer.logoDataUrl) && /^[A-Za-z0-9+/=:;,.-]+$/.test(r.issuer.logoDataUrl)
    ? `<img class="logo" src="${esc(r.issuer.logoDataUrl)}" alt="${esc(r.issuer.businessName)} logo">`
    : `<strong class="brand">${esc(r.issuer.businessName)}</strong>`;
  const rows = receiptRows(r).map(([k, v]) => `<tr${k === 'Balance remaining' ? ' class="strong"' : ''}><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
  const from = partyLines({ name: r.issuer.businessName, contactName: r.issuer.contactName, address: r.issuer.address, email: r.issuer.email, phone: r.issuer.phone ? formatPhone(r.issuer.phone) : undefined, taxId: r.issuer.taxId });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Receipt ${esc(r.number)}</title>
<style>
:root{--ink:#211725;--cream:#FFF7EF;--muted:#675668;--border:#E8D9E2;--accent:${accent}}
body{font:15px/1.55 "Open Sans",system-ui,sans-serif;background:var(--cream);color:var(--ink);margin:0;padding:24px}
main{box-sizing:border-box;max-width:640px;margin:auto;background:#fff;border:1px solid var(--border);padding:clamp(24px,6vw,52px);border-radius:16px}
header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}.logo{max-height:44px;max-width:180px}.brand{color:var(--accent);font-size:1.3rem}
small,.muted{color:var(--muted)}h1{margin:24px 0 4px;font-size:2.4rem}.paid{color:var(--accent);font-weight:700;letter-spacing:.04em}
.amount{background:var(--cream);border:1px solid var(--border);border-radius:12px;padding:16px 20px;margin:20px 0}.amount strong{display:block;font-size:2rem;color:var(--accent)}
table{width:100%;border-collapse:collapse}th,td{padding:10px 0;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}td{text-align:right}th{font-weight:400;color:var(--muted)}
.strong td{font-weight:700}.end{display:flex;align-items:center;gap:24px;margin-top:24px;flex-wrap:wrap}.qr{margin:0;text-align:center}.qr svg{display:block;width:132px;height:132px}.qr figcaption{font-size:.75rem;color:var(--muted)}@media print{body,main{padding:0;background:#fff}main{border:0;border-radius:0;max-width:none}}
</style></head>
<body><main>
<header>${logo}<small>Receipt ${esc(r.number)} · <span class="paid">${receiptStatus(r)}</span></small></header>
<h1>Receipt</h1>
<p class="muted">${from.map(esc).join('<br>')}</p>
<div class="amount"><span class="muted">Amount received</span><strong>${esc(formatMoney(r.amount, r.currency as Invoice['currency']))}</strong></div>
<table><tbody>${rows}</tbody></table>
${r.note?.trim() ? `<p class="muted">${nl2br(r.note)}</p>` : ''}
<div class="end"><figure class="qr">${qrSvg(receiptQrText(r), `QR code with the details of receipt ${r.number}`)}<figcaption>Scan for the receipt details</figcaption></figure>
<p><strong>Thank you for your payment.</strong></p></div>
</main></body></html>`;
}
