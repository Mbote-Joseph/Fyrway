/**
 * App lock passcode hashing (PBKDF2-SHA-256 via WebCrypto). The passcode itself is
 * never stored; only a salted, slow hash in this device's local database.
 */
export interface PasscodeRecord {
  v: 1;
  salt: string;
  hash: string;
  iterations: number;
}

export const PASSCODE_ITERATIONS = 150_000;

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

async function derive(passcode: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(passcode), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt.slice().buffer as ArrayBuffer, iterations }, key, 256);
  return hex(bits);
}

/** 4–12 digits. */
export function validPasscode(p: string): boolean {
  return /^\d{4,12}$/.test(p);
}

export async function hashPasscode(passcode: string, iterations = PASSCODE_ITERATIONS): Promise<PasscodeRecord> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { v: 1, salt: hex(salt), hash: await derive(passcode, salt, iterations), iterations };
}

/** Constant-time compare of the derived hash. */
export async function checkPasscode(passcode: string, rec: PasscodeRecord): Promise<boolean> {
  const got = await derive(passcode, unhex(rec.salt), rec.iterations);
  if (got.length !== rec.hash.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ rec.hash.charCodeAt(i);
  return diff === 0;
}

/** Seconds to wait after `failures` wrong tries in a row (0 for the first 4). */
export function lockoutSeconds(failures: number): number {
  if (failures < 5) return 0;
  return Math.min(15 * 60, 30 * 2 ** (failures - 5));
}
