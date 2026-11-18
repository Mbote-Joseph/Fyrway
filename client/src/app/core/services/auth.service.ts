import { Injectable, computed, inject, signal } from '@angular/core';
import { StoreService } from '../data/store.service';
import { newId } from '../data/ids';
import { PLATFORM } from '../platform/platform';

/** Secure-storage keys (OS keychain/keystore on native; dev-only browser storage on web). */
export const TOKEN_KEY = 'auth.token';
export const USER_KEY = 'auth.user';
/** localStorage: the person chose to use Fyrway on this device without an account. */
export const OFFLINE_KEY = 'fyrway.auth.offline';
/** localStorage: PKCE verifier + state of a Google sign-in in progress (single use, 15 min). */
export const GOOGLE_PENDING_KEY = 'fyrway.auth.google';
/** Native apps receive the Google result on this deep link (registered on iOS, Android and Mac). */
export const NATIVE_CALLBACK = 'fyrway://auth/callback';

export interface AccountUser {
  id: string;
  email: string;
  username?: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  avatarUrl?: string;
  hasPassword?: boolean;
  googleLinked?: boolean;
}

export interface RegisterInput {
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  phone: string;
  password: string;
}

export interface ProfilePatch {
  firstName?: string;
  lastName?: string;
  username?: string;
  phone?: string;
}

/** Messages for `?error=` codes the server puts on the Google callback. */
export const GOOGLE_ERRORS: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled.',
  not_configured: 'Google sign-in is not set up on this server yet. Use your email or username.',
  google_unverified: 'Your Google email address is not verified. Verify it with Google, or sign up with email.',
  google_no_email: 'Google did not share an email address for this account.',
  google_unreachable: 'Could not reach Google. Check your connection and try again.',
  inactive: 'This account is disabled.',
  state_expired: 'The sign-in took too long. Please try again.',
};

/** First name for greetings: firstName, else the first word of name, else the username. */
export function firstNameOf(u: AccountUser | null | undefined): string {
  if (!u) return '';
  return (u.firstName || u.name?.split(/\s+/)[0] || u.username || '').trim();
}

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(len = 32): string {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  return base64url(a);
}

/** PKCE S256 challenge for a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage blocked: the choice just isn't remembered */
  }
}

/** Error from the Fyrway API with its machine code and HTTP status (0 = network). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string = 'error',
    /** Per-field validation messages from the server, e.g. `{ username: ['This username is taken.'] }`. */
    readonly fields: Record<string, string[]> = {},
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
  let fields: Record<string, string[]> = {};
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; fields?: Record<string, string[]> }; detail?: string };
    if (body.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      const f = body.error.fields;
      if (f) fields = f;
      if (f) {
        const first = Object.entries(f)[0];
        if (first) message = `${message} ${first[0]}: ${first[1].join(' ')}`.trim();
      }
    } else if (body.detail) message = body.detail;
  } catch {
    /* non-JSON */
  }
  return new ApiError(message, res.status, code, fields);
}

/**
 * Account sign-in (email/username + password, or Google) so the same workspaces follow the
 * person to every device. The token lives only in `PLATFORM.secure` (never in localStorage).
 * Signing out never deletes local data.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly platform = inject(PLATFORM);
  private readonly store = inject(StoreService);
  private token: string | null = null;
  private loaded: Promise<void> | null = null;
  /** True once the stored session has been read (guards can then decide synchronously). */
  initialized = false;

  readonly user = signal<AccountUser | null>(null);
  readonly isSignedIn = computed(() => this.user() !== null);
  readonly busy = signal(false);
  /** The person chose "Continue on this device" (no account). */
  readonly offline = signal(lsGet(OFFLINE_KEY) === '1');
  readonly firstName = computed(() => firstNameOf(this.user()));
  readonly platformKind = this.platform.kind;
  private configCache: Promise<{ google: boolean }> | null = null;

  baseUrl(): string {
    return this.platform.apiBaseUrl().replace(/\/+$/, '');
  }

  /** False until a sync server URL is configured for this build (see environment.prod.ts). */
  serverConfigured(): boolean {
    return this.baseUrl() !== '';
  }

  /** Whether to show the welcome / sign-in screen before the app. */
  async needsWelcome(): Promise<boolean> {
    await this.init();
    return !this.isSignedIn() && !this.offline();
  }

  chooseOffline() {
    lsSet(OFFLINE_KEY, '1');
    this.offline.set(true);
  }

  /** Sign-in options of the server (cached; `google: false` when unreachable). */
  config(): Promise<{ google: boolean }> {
    if (!this.serverConfigured()) return Promise.resolve({ google: false });
    this.configCache ??= this.request<{ google: boolean }>('GET', '/api/auth/config').catch(() => {
      this.configCache = null;
      return { google: false };
    });
    return this.configCache;
  }

  async usernameAvailable(username: string): Promise<{ available: boolean; message: string }> {
    return this.request('GET', `/api/auth/username-available?username=${encodeURIComponent(username)}`);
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
      this.initialized = true;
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

  async register(input: RegisterInput): Promise<AccountUser> {
    return this.signIn('/api/auth/register', { ...input, deviceLabel: this.deviceLabel() });
  }

  /** `identifier` is an email address or a username. */
  async login(identifier: string, password: string): Promise<AccountUser> {
    return this.signIn('/api/auth/login', { identifier, password, deviceLabel: this.deviceLabel() });
  }

  /**
   * Start Google sign-in: the server runs the OAuth exchange (its client secret never ships in the
   * app) and returns a one-time code to `#/auth/callback` (web) or `fyrway://auth/callback` (apps).
   * The code is bound to a PKCE verifier that stays on this device.
   */
  async startGoogle(): Promise<void> {
    if (!this.serverConfigured()) throw new ApiError('No sync server is configured for this build yet.', 0, 'not_configured');
    if (!globalThis.crypto?.subtle) throw new ApiError('This browser cannot do a secure Google sign-in here.', 0, 'insecure_context');
    const verifier = randomToken(48);
    const state = randomToken(16);
    lsSet(GOOGLE_PENDING_KEY, JSON.stringify({ verifier, state, at: Date.now() }));
    const returnTo = this.platform.kind === 'web' ? `${location.origin}${location.pathname}#/auth/callback` : NATIVE_CALLBACK;
    const q = new URLSearchParams({ returnTo, challenge: await pkceChallenge(verifier), state, deviceLabel: this.deviceLabel() });
    await this.platform.openExternal(`${this.baseUrl()}/api/auth/google/start?${q.toString()}`);
  }

  /** Finish Google sign-in with the one-time code from the callback. */
  async completeGoogle(code: string, state: string): Promise<{ user: AccountUser; created: boolean }> {
    const raw = lsGet(GOOGLE_PENDING_KEY);
    lsSet(GOOGLE_PENDING_KEY, null);
    let pending: { verifier?: string; state?: string; at?: number } = {};
    try {
      pending = raw ? (JSON.parse(raw) as typeof pending) : {};
    } catch {
      /* corrupt: treated as missing */
    }
    if (!pending.verifier || pending.state !== state || Date.now() - (pending.at ?? 0) > 15 * 60_000) {
      throw new ApiError('This sign-in was not started on this device, or it expired. Please try again.', 400, 'bad_state');
    }
    let created = false;
    const user = await this.signIn('/api/auth/google/exchange', { code, verifier: pending.verifier, deviceLabel: this.deviceLabel() }, (r) => {
      created = !!r.created;
    });
    return { user, created };
  }

  async updateProfile(patch: ProfilePatch): Promise<AccountUser> {
    const u = await this.request<AccountUser>('PATCH', '/api/auth/me', patch);
    this.user.set(u);
    await this.platform.secure.set(USER_KEY, JSON.stringify(u));
    return u;
  }

  /** Change the password (or set a first one on a Google account: `current` is then ignored). */
  async changePassword(current: string, next: string): Promise<void> {
    await this.request('POST', '/api/auth/password', { currentPassword: current, newPassword: next });
    if (this.user() && !this.user()!.hasPassword) await this.me().catch(() => undefined);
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
      await this.request('DELETE', '/api/auth/me', { password, confirm: 'DELETE' });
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

  private async signIn(
    path: string,
    body: object,
    onResponse?: (r: { created?: boolean }) => void,
  ): Promise<AccountUser> {
    this.busy.set(true);
    try {
      await this.init();
      const r = await this.request<{ token: string; user: AccountUser; created?: boolean }>('POST', path, body);
      onResponse?.(r);
      this.token = r.token;
      await this.platform.secure.set(TOKEN_KEY, r.token);
      await this.platform.secure.set(USER_KEY, JSON.stringify(r.user));
      this.user.set(r.user);
      lsSet(OFFLINE_KEY, null);
      this.offline.set(false);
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
