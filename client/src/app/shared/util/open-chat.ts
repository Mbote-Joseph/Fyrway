import type { PlatformBridge } from '../../core/platform/platform';

/**
 * Open a chat/website link without leaving the app: a new tab on the web build,
 * the system browser or WhatsApp app on desktop and phones.
 */
export function openOutside(platform: Pick<PlatformBridge, 'kind' | 'openExternal'>, url: string): void {
  if (platform.kind === 'web') {
    const w = window.open(url, '_blank');
    if (w) {
      w.opener = null;
      return;
    }
  }
  void platform.openExternal(url);
}
