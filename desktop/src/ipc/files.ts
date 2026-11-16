import { BrowserWindow, dialog, session } from 'electron';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ics': 'text/calendar',
  '.zip': 'application/zip',
  '.sqlite': 'application/vnd.sqlite3',
};
const EXT_BY_MIME = Object.fromEntries(Object.entries(MIME_BY_EXT).map(([e, m]) => [m, e.slice(1)]));

export const MAX_PICK_BYTES = 50 * 1024 * 1024;

/** Turns `accept` entries (".pdf", "image/png", "image/*") into dialog filters. */
export function acceptToExtensions(accept: string[]): string[] {
  const exts = new Set<string>();
  for (const a of accept) {
    if (a.startsWith('.')) exts.add(a.slice(1).toLowerCase());
    else if (a.endsWith('/*')) {
      const prefix = a.slice(0, -1);
      for (const [e, m] of Object.entries(MIME_BY_EXT)) if (m.startsWith(prefix)) exts.add(e.slice(1));
    } else if (EXT_BY_MIME[a]) exts.add(EXT_BY_MIME[a]);
  }
  return [...exts];
}

function parentWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
}

export async function saveFile(name: string, mime: string, data: Uint8Array | string): Promise<boolean> {
  const ext = path.extname(name).slice(1) || EXT_BY_MIME[mime] || '';
  const opts = {
    defaultPath: name,
    filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [],
  };
  const win = parentWindow();
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (r.canceled || !r.filePath) return false;
  await fs.writeFile(r.filePath, typeof data === 'string' ? data : Buffer.from(data));
  return true;
}

export async function pickFile(accept: string[]): Promise<{ name: string; mime: string; data: Uint8Array } | null> {
  const exts = acceptToExtensions(accept);
  const opts: Electron.OpenDialogOptions = {
    properties: ['openFile'],
    filters: exts.length ? [{ name: 'Supported files', extensions: exts }] : [],
  };
  const win = parentWindow();
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  const file = r.filePaths[0];
  if (r.canceled || !file) return null;
  const stat = await fs.stat(file);
  if (!stat.isFile()) return null;
  if (stat.size > MAX_PICK_BYTES) throw new Error(`File is larger than ${MAX_PICK_BYTES / 1024 / 1024} MB`);
  const ext = path.extname(file).toLowerCase();
  if (exts.length && !exts.includes(ext.slice(1))) throw new Error('File type not allowed');
  const data = new Uint8Array(await fs.readFile(file));
  return { name: path.basename(file), mime: MIME_BY_EXT[ext] ?? 'application/octet-stream', data };
}

/**
 * Renders HTML in a hidden, sandboxed, JavaScript-disabled window on an isolated
 * session that refuses all network requests (only file:/data: resources load).
 */
async function withRenderedHtml<T>(html: string, title: string, fn: (win: BrowserWindow) => Promise<T>): Promise<T> {
  const ses = session.fromPartition('fyrway-print', { cache: false });
  if (!(ses as unknown as { __fyrwayGuard?: boolean }).__fyrwayGuard) {
    ses.webRequest.onBeforeRequest((details, cb) => {
      const ok = details.url.startsWith('file://') || details.url.startsWith('data:');
      cb({ cancel: !ok });
    });
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    (ses as unknown as { __fyrwayGuard?: boolean }).__fyrwayGuard = true;
  }
  const file = path.join(tmpdir(), `fyrway-print-${randomBytes(8).toString('hex')}.html`);
  await fs.writeFile(file, html, { mode: 0o600 });
  const win = new BrowserWindow({
    show: false,
    title,
    width: 900,
    height: 1200,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      webSecurity: true,
      webviewTag: false,
    },
  });
  try {
    await win.loadFile(file);
    return await fn(win);
  } finally {
    if (!win.isDestroyed()) win.destroy();
    fs.rm(file, { force: true }).catch(() => undefined);
  }
}

export function printHtml(html: string, title: string): Promise<boolean> {
  return withRenderedHtml(
    html,
    title,
    (win) =>
      new Promise<boolean>((resolve) => {
        win.webContents.print({ silent: false, printBackground: true }, (success) => resolve(success));
      }),
  );
}

export async function htmlToPdf(html: string, title: string): Promise<Uint8Array> {
  return withRenderedHtml(html, title, async (win) => {
    const buf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true });
    return new Uint8Array(buf);
  });
}

export async function saveHtmlAsPdf(html: string, name: string): Promise<boolean> {
  const pdf = await htmlToPdf(html, name);
  const fileName = name.toLowerCase().endsWith('.pdf') ? name : `${name}.pdf`;
  return saveFile(fileName, 'application/pdf', pdf);
}
