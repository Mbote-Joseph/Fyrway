let chime: HTMLAudioElement | null = null;

/** Play the reminder sound inside the app (ignored when the browser blocks audio before any tap). */
export function playChime(): void {
  if (typeof Audio === 'undefined') return;
  try {
    chime ??= new Audio('sounds/fyrway_reminder.wav');
    chime.currentTime = 0;
    void chime.play()?.catch(() => undefined);
  } catch {
    /* no audio on this device */
  }
}
export function stopChime(): void {
  chime?.pause();
}
