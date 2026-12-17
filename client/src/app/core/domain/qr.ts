/**
 * QR codes for printed and shared documents (framework free, pure).
 *
 * Text is encoded as UTF-8 in byte mode, so any phone camera shows it as plain
 * text, accents and Arabic included. Error correction M (~15%) survives a
 * creased or slightly smudged print.
 */
import qrcode from 'qrcode-generator';

const utf8 = new TextEncoder();

/** Byte-mode UTF-8 (the library's default keeps only the low byte of each char). */
function toUtf8Bytes(s: string): number[] {
  return Array.from(utf8.encode(s));
}

/** Largest UTF-8 payload we put in one code: a version-40 code at level M holds 2331 bytes. */
export const QR_MAX_BYTES = 2331;

export function utf8Length(s: string): number {
  return utf8.encode(s).length;
}

/**
 * Module matrix for `text` (true = dark), smallest version that fits.
 * Throws when the text is longer than one code can hold.
 */
export function qrMatrix(text: string, level: 'L' | 'M' | 'Q' | 'H' = 'M'): boolean[][] {
  const saved = qrcode.stringToBytes;
  qrcode.stringToBytes = toUtf8Bytes;
  try {
    const qr = qrcode(0, level);
    qr.addData(text, 'Byte');
    qr.make();
    const n = qr.getModuleCount();
    const out: boolean[][] = [];
    for (let r = 0; r < n; r++) {
      const row: boolean[] = [];
      for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
      out.push(row);
    }
    return out;
  } finally {
    qrcode.stringToBytes = saved;
  }
}

/**
 * Scalable SVG for HTML documents: one path, with a 4-module quiet zone.
 * `label` becomes the accessible name.
 */
export function qrSvg(text: string, label: string, sizePx = 132): string {
  const m = qrMatrix(text);
  const n = m.length;
  const q = 4;
  let d = '';
  m.forEach((row, r) => {
    let c = 0;
    while (c < n) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && row[c]) c++;
      d += `M${start + q} ${r + q}h${c - start}v1h-${c - start}z`;
    }
  });
  const vb = n + 2 * q;
  const safe = label.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string);
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${safe}" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${vb} ${vb}" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
}
