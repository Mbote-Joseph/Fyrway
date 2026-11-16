import type { PlatformBridge } from './platform';
import { createWebPlatform } from './web-platform';

/**
 * Picks the platform bridge at startup.
 * - Electron: preload exposes `window.fyrway` (contextBridge, validated IPC).
 * - Capacitor (iOS/Android): `window.Capacitor.isNativePlatform()`.
 * - Otherwise: web (dev server, Playwright e2e).
 */
export async function detectPlatform(): Promise<PlatformBridge> {
  const w = globalThis as unknown as {
    fyrway?: unknown;
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  if (w.fyrway) {
    const { createElectronPlatform } = await import('./electron-platform');
    return createElectronPlatform();
  }
  if (w.Capacitor?.isNativePlatform?.()) {
    const { createCapacitorPlatform } = await import('./capacitor-platform');
    return createCapacitorPlatform();
  }
  return createWebPlatform();
}
