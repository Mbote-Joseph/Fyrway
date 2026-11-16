/**
 * IPC trust boundary helpers. Pure (no electron import) so they are unit-testable.
 *
 * Every ipcMain.handle in Fyrway goes through `guarded()`:
 *  1. the sender frame must be the bundled app (`app://fyrway/…`) — any other
 *     origin (remote page, data:, file:, devtools-injected frame) is rejected;
 *  2. arguments are checked by a small validator before the handler runs.
 */

export const APP_ORIGIN = 'app://fyrway';
export const APP_URL_PREFIX = 'app://fyrway/';

export class IpcRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IpcRejected';
  }
}

/** Minimal shape of IpcMainInvokeEvent that the guard needs. */
export interface SenderLike {
  senderFrame?: { url: string } | null;
}

export function isAppUrl(url: unknown): boolean {
  if (typeof url !== 'string' || !url.startsWith(APP_URL_PREFIX)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'app:' && u.host === 'fyrway' && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function assertAppSender(event: SenderLike): void {
  const url = event?.senderFrame?.url;
  if (!isAppUrl(url)) throw new IpcRejected(`IPC rejected: untrusted sender ${String(url ?? '<none>').slice(0, 80)}`);
}

// ------------------------------------------------------------------ validators

export type Validator<T> = (v: unknown, path: string) => T;

const fail = (path: string, msg: string): never => {
  throw new IpcRejected(`IPC rejected: ${path} ${msg}`);
};

export const v = {
  string:
    (max: number, opts: { min?: number; pattern?: RegExp } = {}): Validator<string> =>
    (x, p) => {
      if (typeof x !== 'string') return fail(p, 'must be a string');
      if (x.length > max) return fail(p, `exceeds ${max} chars`);
      if (x.length < (opts.min ?? 0)) return fail(p, `shorter than ${opts.min}`);
      if (opts.pattern && !opts.pattern.test(x)) return fail(p, 'has an invalid format');
      return x;
    },
  int:
    (min: number, max: number): Validator<number> =>
    (x, p) => {
      if (typeof x !== 'number' || !Number.isInteger(x)) return fail(p, 'must be an integer');
      if (x < min || x > max) return fail(p, `out of range [${min}, ${max}]`);
      return x;
    },
  bool: (): Validator<boolean> => (x, p) => (typeof x === 'boolean' ? x : fail(p, 'must be a boolean')),
  oneOf:
    <T extends string>(...values: T[]): Validator<T> =>
    (x, p) =>
      typeof x === 'string' && (values as string[]).includes(x) ? (x as T) : fail(p, `must be one of ${values.join('|')}`),
  optional:
    <T>(inner: Validator<T>): Validator<T | undefined> =>
    (x, p) =>
      x === undefined || x === null ? undefined : inner(x, p),
  array:
    <T>(inner: Validator<T>, max: number): Validator<T[]> =>
    (x, p) => {
      if (!Array.isArray(x)) return fail(p, 'must be an array');
      if (x.length > max) return fail(p, `has more than ${max} items`);
      return x.map((e, i) => inner(e, `${p}[${i}]`));
    },
  object:
    <S extends Record<string, Validator<unknown>>>(shape: S): Validator<{ [K in keyof S]: ReturnType<S[K]> }> =>
    (x, p) => {
      if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail(p, 'must be an object');
      const src = x as Record<string, unknown>;
      for (const k of Object.keys(src)) if (!(k in shape)) fail(`${p}.${k}`, 'is not allowed');
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(shape)) {
        const r = val(src[k], `${p}.${k}`);
        if (r !== undefined) out[k] = r;
      }
      return out as { [K in keyof S]: ReturnType<S[K]> };
    },
  bytesOrString:
    (maxBytes: number): Validator<Uint8Array | string> =>
    (x, p) => {
      if (typeof x === 'string') return x.length > maxBytes ? fail(p, 'too large') : x;
      if (x instanceof Uint8Array) return x.byteLength > maxBytes ? fail(p, 'too large') : x;
      return fail(p, 'must be bytes or a string');
    },
};

// ------------------------------------------------------------------ SQL

/**
 * SQL params allowed across IPC: null, finite numbers, strings, bigint, bytes.
 * Booleans are coerced to 0/1 (SQLite has no boolean type).
 */
export type SqlParam = null | number | string | bigint | Uint8Array;

export const MAX_SQL_LENGTH = 20_000;
export const MAX_PARAMS = 999;
export const MAX_BATCH = 5_000;
export const MAX_PARAM_BYTES = 25 * 1024 * 1024;

function sqlParam(x: unknown, p: string): SqlParam {
  if (x === null || x === undefined) return null;
  if (typeof x === 'boolean') return x ? 1 : 0;
  if (typeof x === 'number') return Number.isFinite(x) ? x : fail(p, 'must be finite');
  if (typeof x === 'bigint') return x;
  if (typeof x === 'string') return x.length > MAX_PARAM_BYTES ? fail(p, 'too large') : x;
  if (x instanceof Uint8Array) return x.byteLength > MAX_PARAM_BYTES ? fail(p, 'too large') : x;
  return fail(p, 'has an unsupported type');
}

/**
 * Statements allowed from the renderer. The renderer is our own bundled code
 * (sender is checked first), but we still refuse statements that could escape
 * the app database: ATTACH/DETACH (other files), load_extension, VACUUM INTO,
 * and PRAGMAs other than a small read-mostly allow-list. Only one statement per
 * call (no `;`-chained SQL outside string literals).
 */
const FORBIDDEN = /\b(ATTACH|DETACH|load_extension|VACUUM\s+INTO|readfile|writefile|fts3_tokenizer)\b/i;
const ALLOWED_PRAGMA = /^\s*PRAGMA\s+(user_version|foreign_keys|table_info\s*\(\s*'?\w+'?\s*\)|index_list\s*\(\s*'?\w+'?\s*\)|integrity_check|quick_check|page_count|page_size|freelist_count)\s*(=\s*\d+\s*)?;?\s*$/i;

function stripStringsAndComments(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

export function validateSql(x: unknown, p = 'sql'): string {
  const sql = v.string(MAX_SQL_LENGTH, { min: 1 })(x, p);
  const bare = stripStringsAndComments(sql);
  if (FORBIDDEN.test(bare)) fail(p, 'uses a forbidden SQL feature');
  if (/^\s*PRAGMA\b/i.test(bare) && !ALLOWED_PRAGMA.test(sql)) fail(p, 'uses a PRAGMA that is not allowed');
  if (/\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b|\bSAVEPOINT\b|\bRELEASE\b/i.test(bare) && !/^\s*CREATE\s+TRIGGER\b/i.test(bare))
    fail(p, 'must not control transactions (use batch)');
  const semi = bare.indexOf(';');
  if (semi !== -1 && bare.slice(semi + 1).trim() !== '' && !/^\s*CREATE\s+TRIGGER\b/i.test(bare))
    fail(p, 'must contain a single statement');
  return sql;
}

export function validateParams(x: unknown, p = 'params'): SqlParam[] {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) return fail(p, 'must be an array');
  if (x.length > MAX_PARAMS) return fail(p, `has more than ${MAX_PARAMS} items`);
  return x.map((e, i) => sqlParam(e, `${p}[${i}]`));
}

export interface ValidStatement {
  sql: string;
  params: SqlParam[];
}

export function validateBatch(x: unknown, p = 'statements'): ValidStatement[] {
  if (!Array.isArray(x)) return fail(p, 'must be an array');
  if (x.length > MAX_BATCH) return fail(p, `has more than ${MAX_BATCH} statements`);
  return x.map((s, i) => {
    if (typeof s !== 'object' || s === null) return fail(`${p}[${i}]`, 'must be an object');
    const o = s as Record<string, unknown>;
    for (const k of Object.keys(o)) if (k !== 'sql' && k !== 'params') fail(`${p}[${i}].${k}`, 'is not allowed');
    return { sql: validateSql(o['sql'], `${p}[${i}].sql`), params: validateParams(o['params'], `${p}[${i}].params`) };
  });
}

// ------------------------------------------------------------------ domain validators

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
/** In-app route: /segment/segment… with safe characters only. */
export const ROUTE = /^\/[A-Za-z0-9\-._~/%?=&]*$/;

export const osNotification = v.object({
  osId: v.int(1, 2 ** 31 - 1),
  reminderId: v.string(64, { min: 1 }),
  key: v.string(200, { min: 1 }),
  title: v.string(300),
  body: v.string(2000),
  at: v.string(40, { pattern: ISO }),
  sound: v.bool(),
  mode: v.oneOf('notification', 'alarm'),
  deepLink: v.string(300, { pattern: ROUTE }),
});
export type ValidOsNotification = ReturnType<typeof osNotification>;

export const secureKey = v.string(128, { min: 1, pattern: /^[A-Za-z0-9._:-]+$/ });
export const secureValue = v.string(64 * 1024);
export const fileName = v.string(255, { min: 1, pattern: /^[^/\\:\0]+$/ });
export const mimeType = v.string(127, { min: 1, pattern: /^[\w.+-]+\/[\w.+-]+$/ });
export const acceptList = v.array(v.string(127, { min: 1, pattern: /^(\.[\w-]+|[\w.+-]+\/[\w.+*-]+)$/ }), 50);

/** Validates an external link opened in the system browser (https only, or mailto). */
export function isSafeExternalUrl(url: unknown): boolean {
  if (typeof url !== 'string' || url.length > 2048) return false;
  try {
    const u = new URL(url);
    if (u.protocol === 'mailto:') return true;
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Parses a `fyrway://` URL into an app route (or null when invalid). */
export function parseDeepLink(raw: unknown): { path: string; reminderId?: string; key?: string } | null {
  if (typeof raw !== 'string' || raw.length > 1024) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'fyrway:') return null;
  // fyrway://auth/callback?code=…&state=… (Google sign-in result): keep only known, URL-safe params.
  if (u.host === 'auth' && u.pathname.replace(/\/+$/, '') === '/callback') {
    const q = new URLSearchParams();
    for (const k of ['code', 'state', 'error']) {
      const v = u.searchParams.get(k);
      if (v && /^[A-Za-z0-9_-]{1,128}$/.test(v)) q.set(k, v);
    }
    return { path: `/auth/callback?${q.toString()}` };
  }
  // fyrway://open?path=/tasks/123  or  fyrway://tasks/123
  let path: string;
  if (u.host === 'open') path = u.searchParams.get('path') ?? '/today';
  else path = `/${u.host}${u.pathname}`.replace(/\/+$/, '') || '/today';
  if (!ROUTE.test(path) || path.length > 300 || path.includes('..') || path.startsWith('//')) return null;
  const reminderId = u.searchParams.get('reminderId') || undefined;
  const key = u.searchParams.get('key') || undefined;
  return {
    path,
    ...(reminderId && reminderId.length <= 64 ? { reminderId } : {}),
    ...(key && key.length <= 200 ? { key } : {}),
  };
}
