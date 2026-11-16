import { safeStorage } from 'electron';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/**
 * Credentials store (sync API token etc.).
 * Values are encrypted with Electron `safeStorage`, whose key lives in the macOS
 * Keychain ("Fyrway Safe Storage" item), and written to `secure-store.json` in
 * userData with mode 0600. Plaintext never touches disk; if encryption is not
 * available the store refuses to write instead of falling back to plaintext.
 */
export class SecureStore {
  constructor(private readonly file: string) {}

  private load(): Record<string, string> {
    if (!existsSync(this.file)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private save(map: Record<string, string>): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(map), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  available(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  get(key: string): string | null {
    const enc = this.load()[key];
    if (!enc) return null;
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return null;
    }
  }

  set(key: string, value: string): void {
    if (!this.available()) throw new Error('OS encryption (Keychain) is not available; refusing to store credentials');
    const map = this.load();
    map[key] = safeStorage.encryptString(value).toString('base64');
    this.save(map);
  }

  remove(key: string): void {
    const map = this.load();
    if (key in map) {
      delete map[key];
      this.save(map);
    }
  }
}
