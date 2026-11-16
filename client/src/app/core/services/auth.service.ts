import { Injectable, computed, inject, signal } from '@angular/core';
import { StoreService } from '../data/store.service';
import { newId } from '../data/ids';
import { PLATFORM } from '../platform/platform';

/** Secure-storage keys (OS keychain/keystore on native; dev-only browser storage on web). */
export const TOKEN_KEY = 'auth.token';
export const USER_KEY = 'auth.user';

export interface AccountUser {
  id: string;
  email: string;
  name?: string;
}

/** Error from the Fyrway API with its machine code and HTTP status (0 = network). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string = 'error',
  ) {
    super(message);
    this.name = 'ApiError';
  }
  get network(): boolean {
    return this.status === 0;
  }
}

/** Parse the server error envelope `{error: {code, message, fields}}`. */
export async function toApiError(res: Response): Promise<ApiError> {
  let message = `Request failed (${res.status}).`;
  let code = 'http_' + res.status;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; fields?: Record<string, string[]> }; detail?: string };
    if (body.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      const f = body.error.fields;
      if (f) {
        const first = Object.entries(f)[0];
        if (first) message = `${message} ${first[0]}: ${first[1].join(' ')}`.trim();
      }
    } else if (body.detail) message = body.detail;
  } catch {
    /* non-JSON */
  }
  return new ApiError(message, res.status, code);
}

/**
 * Account sign-in for opt-in sync. The token lives only in `PLATFORM.secure`
 * (never written to localStorage directly). Signing out never deletes local data.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly platform = inject(PLATFORM);
  private readonly store = inject(StoreService);
  private token: string | null = null;
  private loaded: Promise<void> | null = null;

  readonly user = signal<AccountUser | null>(null);
  readonly isSignedIn = computed(() => this.user() !== null);
  readonly busy = signal(false);

  baseUrl(): string {
    return this.platform.apiBaseUrl().replace(/\/+$/, '');
  }

  /** Load the stored token/user once. */
  init(): Promise<void> {
    this.loaded ??= (async () => {
      try {
        this.token = await this.platform.secure.get(TOKEN_KEY);
        const u = await this.platform.secure.get(USER_KEY);
        if (this.token && u) this.user.set(JSON.parse(u) as AccountUser);
      } catch {
        this.token = null;
      }
    })();
    return this.loaded;
  }

  async deviceId(): Promise<string> {
    let id = await this.store.kvGet('deviceId');
    if (!id) {
      id = newId();
      await this.store.kvSet('deviceId', id);
    }
    return id;
  }

  /** `Authorization: Token <token>` (empty when signed out). */
  async authHeaders(): Promise<Record<string, string>> {
    await this.init();
    return this.token ? { Authorization: `Token ${this.token}` } : {};
  }

  /** JSON request against the API. Throws ApiError (status 0 for network failures). */
  async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const h: Record<string, string> = { Accept: 'application/json', ...(await this.authHeaders()), ...headers };
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await fetch(this.baseUrl() + path, { method, headers: h, body: payload });
    } catch (e) {
      throw new ApiError(`Could not reach the sync server (${(e as Error).message}).`, 0, 'network');
    }
    if (res.status === 401 && this.token) {
      // Expired/revoked token: forget it but keep all local data.
      await this.clearSession();
    }
    if (!res.ok) throw await toApiError(res);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async register(email: string, password: string, name = ''): Promise<AccountUser> {
    return this.signIn('/api/auth/register', { email, password, name, deviceLabel: this.deviceLabel() });
  }

  async login(email: string, password: string): Promise<AccountUser> {
    return this.signIn('/api/auth/login', { email, password, deviceLabel: this.deviceLabel() });
  }

  /** Revoke the token on the server when reachable; local data always stays on the device. */
  async logout(): Promise<void> {
    try {
      if (this.token) await this.request('POST', '/api/auth/logout');
    } catch {
      /* offline: still sign out locally */
    }
    await this.clearSession();
  }

  /**
   * Permanently delete the account on the server (`DELETE /api/auth/me` with the password):
   * removes every workspace it owns and its memberships. Then signs out locally.
   * Local workspaces and data stay on this device.
   */
  async deleteAccount(password: string): Promise<void> {
    this.busy.set(true);
    try {
      await this.request('DELETE', '/api/auth/me', { password });
      await this.clearSession();
      // The server copy no longer exists: keep every workspace on this device as local-only
      // and drop sync bookkeeping (pending ops, conflicts, cursors). Records themselves are kept.
      this.store.transaction(() => {
        for (const ws of this.store.workspaces()) if (ws.mode === 'synced') this.store.update('workspace', ws.id, { mode: 'local' });
      });
      await this.store.persist([
        { sql: 'DELETE FROM outbox' },
        { sql: 'DELETE FROM conflicts' },
        { sql: "DELETE FROM kv WHERE key LIKE 'cursor:%'" },
      ]);
      await this.store.refreshPending();
    } finally {
      this.busy.set(false);
    }
  }

  async me(): Promise<AccountUser> {
    const u = await this.request<AccountUser>('GET', '/api/auth/me');
    this.user.set(u);
    await this.platform.secure.set(USER_KEY, JSON.stringify(u));
    return u;
  }

  private async signIn(path: string, body: Record<string, string>): Promise<AccountUser> {
    this.busy.set(true);
    try {
      await this.init();
      const r = await this.request<{ token: string; user: AccountUser }>('POST', path, body);
      this.token = r.token;
      await this.platform.secure.set(TOKEN_KEY, r.token);
      await this.platform.secure.set(USER_KEY, JSON.stringify(r.user));
      this.user.set(r.user);
      return r.user;
    } finally {
      this.busy.set(false);
    }
  }

  private async clearSession() {
    this.token = null;
    this.user.set(null);
    await this.platform.secure.remove(TOKEN_KEY);
    await this.platform.secure.remove(USER_KEY);
  }

  private deviceLabel(): string {
    const kind = this.platform.kind;
    const ua = globalThis.navigator?.userAgent ?? '';
    const browser = /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : /Firefox/.test(ua) ? 'Firefox' : '';
    return `Fyrway ${kind}${browser && kind === 'web' ? ' (' + browser + ')' : ''}`;
  }
}
