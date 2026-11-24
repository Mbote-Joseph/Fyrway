import { app, Notification, powerMonitor } from 'electron';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ValidOsNotification } from './guard';
import { isRepeat, latestPerReminder, withoutRepeats } from './repeats';
import {
  helperAuthorize,
  helperAvailable,
  helperCancel,
  helperDelivered,
  helperStatus,
  helperSync,
  helperSyncBlocking,
  type HelperStatus,
} from '../helper';

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export interface NotificationAction {
  reminderId: string;
  key?: string;
  action: 'open' | 'snooze' | 'dismiss' | 'delivered';
  deepLink?: string;
  /** The renderer plays the reminder sound (Windows toasts can't use a custom file). */
  playSound?: boolean;
}

type Item = ValidOsNotification;

/** Items within this window of their fire time are owned by the running app, not the helper. */
const HANDOFF_MS = 60_000;
const SNOOZE_MS = 10 * 60_000;
/** Missed reminders older than this are reported as delivered but not shown again. */
const MISSED_SHOW_MS = 6 * 3600_000;
const TICK_MS = 15_000;
const RING_WINDOW_MS = 180 * 60_000;
const WIN = process.platform === 'win32';
/** In Contents/Resources (electron-builder.config.js). */
const SOUND_FILE = 'fyrway_reminder.wav';

/**
 * Desktop reminder engine (main process).
 *
 * Delivery modes:
 *  - app open / window closed (app still running): main-process timers show
 *    Electron notifications (Snooze / Dismiss actions, click opens the item).
 *  - app quit: on quit the full future schedule is handed to FyrwayReminders.app,
 *    which schedules UNCalendarNotificationTriggers that macOS delivers itself.
 *  - Mac asleep: on `suspend` the full schedule is handed to the helper; macOS
 *    delivers due notifications on wake; on `resume` the app reads the helper's
 *    delivered list so nothing is shown twice.
 *
 * While running, the helper holds every item more than HANDOFF_MS in the future;
 * HANDOFF_MS before an item is due the app removes it from the helper and shows
 * it itself, so one reminder produces one notification.
 */
export class ReminderEngine {
  private items = new Map<number, Item>();
  private handedOff = new Set<number>();
  /** On screen or in the notification list, by reminder: a repeat replaces the one before it. */
  private live = new Map<string, { n: Notification; done: () => void }>();
  private queue: NotificationAction[] = [];
  private rendererReady = false;
  private timer: NodeJS.Timeout | null = null;
  private tick: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private lastHelper: HelperStatus | null = null;

  constructor(
    private readonly userData: string,
    private readonly send: (a: NotificationAction) => boolean,
    private readonly focusApp: () => void,
  ) {}

  private get scheduleFile() {
    return path.join(this.userData, 'reminders-schedule.json');
  }
  private get actionsFile() {
    return path.join(this.userData, 'reminder-actions.jsonl');
  }

  start(): void {
    this.load();
    this.ingestHelperActions();
    void this.reconcileAfterGap().then(() => this.scheduleSync());
    this.tick = setInterval(() => this.check(), TICK_MS);
    // Asleep: one alert per reminder on wake is enough; the app goes on repeating after that.
    powerMonitor.on('suspend', () => this.syncFullBlocking(false));
    powerMonitor.on('resume', () => void this.reconcileAfterGap());
    this.arm();
  }

  stop(): void {
    if (this.tick) clearInterval(this.tick);
    if (this.timer) clearTimeout(this.timer);
    if (this.syncTimer) clearTimeout(this.syncTimer);
  }

  // ------------------------------------------------------------ persistence

  private load() {
    if (!existsSync(this.scheduleFile)) return;
    try {
      const arr = JSON.parse(readFileSync(this.scheduleFile, 'utf8')) as Item[];
      for (const i of arr) if (i && typeof i.osId === 'number') this.items.set(i.osId, i);
    } catch {
      /* corrupt file: the renderer re-schedules everything on next reconcile */
    }
  }

  private persist() {
    const tmp = `${this.scheduleFile}.tmp`;
    writeFileSync(tmp, JSON.stringify([...this.items.values()]), { mode: 0o600 });
    renameSync(tmp, this.scheduleFile);
  }

  // ------------------------------------------------------------ renderer API

  setRendererReady() {
    this.rendererReady = true;
    this.ingestHelperActions();
    this.flush();
  }

  private emit(a: NotificationAction) {
    this.queue.push(a);
    this.flush();
  }

  private flush() {
    if (!this.rendererReady) return;
    while (this.queue.length) {
      const a = this.queue[0];
      if (!this.send(a)) return;
      this.queue.shift();
    }
  }

  schedule(items: Item[]) {
    for (const i of items) {
      this.items.set(i.osId, i);
      this.handedOff.delete(i.osId);
    }
    this.persist();
    this.arm();
    this.scheduleSync();
  }

  cancel(osIds: number[]) {
    for (const id of osIds) {
      this.items.delete(id);
      this.handedOff.delete(id);
    }
    this.persist();
    void helperCancel(osIds);
    this.arm();
    this.scheduleSync();
  }

  pending() {
    const now = Date.now();
    return [...this.items.values()]
      .filter((i) => Date.parse(i.at) > now - TICK_MS)
      .map((i) => ({ osId: i.osId, at: i.at, key: i.key }));
  }

  async permission(): Promise<PermissionState> {
    if (helperAvailable()) {
      const s = (this.lastHelper = await helperStatus());
      switch (s.authorization) {
        case 'authorized':
        case 'provisional':
        case 'ephemeral':
          return 'granted';
        case 'denied':
          return 'denied';
        case 'notDetermined':
          return 'prompt';
      }
    }
    return Notification.isSupported() ? 'granted' : 'unsupported';
  }

  async requestPermission(): Promise<PermissionState> {
    if (helperAvailable()) {
      const s = (this.lastHelper = await helperAuthorize());
      this.scheduleSync();
      if (s.authorization === 'authorized' || s.authorization === 'provisional') return 'granted';
      if (s.authorization === 'denied') return 'denied';
      if (s.authorization === 'notDetermined') return 'prompt';
    }
    return Notification.isSupported() ? 'granted' : 'unsupported';
  }

  async capabilities() {
    if (WIN)
      return {
        closedApp: 'none' as const,
        alarm: 'fallback' as const,
        exact: 'not_applicable' as const,
        notes: [
          'Closing the window keeps Fyrway in the notification area, so reminders keep coming. “Quit” there stops them.',
          'Fyrway starts with Windows so reminders work after a restart. Turn this off from its icon in the notification area.',
          'Reminders don’t come while the PC is asleep; the ones you missed appear when it wakes.',
          'Focus and Do not disturb can hide notifications.',
        ],
      };
    const status = helperAvailable() ? (this.lastHelper = await helperStatus()) : null;
    const helperOk = status?.authorization === 'authorized' || status?.authorization === 'provisional';
    const notes = [
      'App open: Fyrway shows reminders as macOS notifications with Snooze (10 min) and Stop; clicking opens the item.',
      'Window closed: Fyrway keeps running in the Dock until you quit (⌘Q), so reminders keep firing.',
    ];
    if (!status) {
      notes.push('App quit: NOT supported in this build — the Fyrway Reminders helper is missing. Keep Fyrway running (close the window instead of quitting).');
    } else if (helperOk) {
      notes.push('App quit: reminders are handed to macOS through the “Fyrway Reminders” helper and are delivered by the OS while Fyrway is not running.');
    } else {
      notes.push(
        status.authorization === 'denied'
          ? 'App quit: NOT active — notifications for “Fyrway Reminders” are turned off. Enable them in System Settings → Notifications → Fyrway Reminders, or keep Fyrway running.'
          : 'App quit: NOT active yet — click “Allow notifications” so macOS can deliver reminders while Fyrway is quit (a one-time macOS prompt).',
      );
    }
    notes.push('Mac asleep: macOS delivers reminders that came due during sleep when the Mac wakes; Fyrway does not wake a sleeping Mac.');
    notes.push('Alarm mode on macOS is a time-sensitive notification (macOS has no third-party alarm API). Focus modes and Do Not Disturb may still silence it.');
    return {
      closedApp: helperOk ? ('helper' as const) : ('none' as const),
      alarm: 'fallback' as const,
      exact: 'not_applicable' as const,
      notes,
    };
  }

  // ------------------------------------------------------------ timing

  private arm() {
    if (this.timer) clearTimeout(this.timer);
    const now = Date.now();
    let next = Infinity;
    for (const i of this.items.values()) {
      const at = Date.parse(i.at);
      const t = this.handedOff.has(i.osId) ? at : Math.min(at, at - HANDOFF_MS);
      if (t < next) next = t;
    }
    if (next === Infinity) return;
    const delay = Math.min(Math.max(0, next - now), 2_000_000_000);
    this.timer = setTimeout(() => this.check(), delay);
  }

  private check() {
    const now = Date.now();
    const handoff: number[] = [];
    // After sleep several repeats can be due at once: show one alert per reminder.
    const showNow = latestPerReminder([...this.items.values()].filter((i) => Date.parse(i.at) <= now));
    for (const i of [...this.items.values()]) {
      const at = Date.parse(i.at);
      if (at <= now) {
        this.items.delete(i.osId);
        this.handedOff.delete(i.osId);
        const visible = now - at <= MISSED_SHOW_MS && showNow.has(i.osId);
        if (visible) this.show(i);
        this.emit({ reminderId: i.reminderId, key: i.key, action: 'delivered', deepLink: i.deepLink, ...(WIN && visible && i.sound ? { playSound: true } : {}) });
        handoff.push(i.osId);
      } else if (at - now <= HANDOFF_MS && !this.handedOff.has(i.osId)) {
        this.handedOff.add(i.osId);
        handoff.push(i.osId);
      }
    }
    if (handoff.length) {
      void helperCancel(handoff);
      this.persist();
    }
    this.arm();
  }

  /** After sleep or app restart: skip what macOS already delivered via the helper. */
  private async reconcileAfterGap() {
    const now = Date.now();
    const due = [...this.items.values()].filter((i) => Date.parse(i.at) <= now);
    if (due.length && helperAvailable()) {
      const delivered = await helperDelivered();
      const ids = new Set(delivered.map((d) => d.osId));
      for (const i of due) {
        if (ids.has(i.osId)) {
          this.items.delete(i.osId);
          this.emit({ reminderId: i.reminderId, key: i.key, action: 'delivered', deepLink: i.deepLink });
        }
      }
      this.persist();
    }
    this.check();
    this.scheduleSync();
  }

  private show(i: Item) {
    if (!Notification.isSupported()) return;
    this.live.get(i.reminderId)?.done();
    let handled = false;
    const n = new Notification({
      title: i.title,
      body: i.body,
      // Windows: the renderer plays the sound.
      silent: WIN || !i.sound,
      ...(i.sound && app.isPackaged ? { sound: SOUND_FILE } : {}),
      timeoutType: i.mode === 'alarm' ? 'never' : 'default',
      urgency: i.mode === 'alarm' ? 'critical' : 'normal',
      actions: [
        { type: 'button', text: 'Snooze 10 min' },
        { type: 'button', text: 'Stop' },
      ],
      closeButtonText: 'Stop',
    });
    const forget = () => {
      if (this.live.get(i.reminderId)?.n === n) this.live.delete(i.reminderId);
    };
    const answer = (action: 'open' | 'snooze' | 'dismiss') => {
      if (handled) return;
      handled = true;
      forget();
      this.dropRepeats(i.reminderId);
      if (action === 'open') this.focusApp();
      if (action === 'snooze') this.snoozeLocally(i);
      this.emit({ reminderId: i.reminderId, key: i.key, action, deepLink: i.deepLink });
    };
    n.on('click', () => answer('open'));
    n.on('action', (e, index) => answer((e.actionIndex ?? index) === 1 ? 'dismiss' : 'snooze'));
    n.on('close', (e) => {
      // Timed out on screen (Windows) is not an answer: it rings again.
      if (e?.reason === 'timedOut' || e?.reason === 'applicationHidden') return;
      answer('dismiss');
    });
    this.live.set(i.reminderId, {
      n,
      done: () => {
        handled = true;
        forget();
        n.close();
      },
    });
    n.show();
  }

  /** Answered: cancel the queued repeats of what just rang (a later occurrence keeps its own). */
  private dropRepeats(reminderId: string) {
    const until = Date.now() + RING_WINDOW_MS;
    const ids = [...this.items.values()].filter((i) => i.reminderId === reminderId && isRepeat(i.key) && Date.parse(i.at) <= until).map((i) => i.osId);
    if (ids.length) this.cancel(ids);
  }

  /** Default snooze: re-arm the same OS id 10 minutes out (the renderer may replace it). */
  private snoozeLocally(i: Item) {
    this.schedule([{ ...i, at: new Date(Date.now() + SNOOZE_MS).toISOString() }]);
  }

  // ------------------------------------------------------------ helper sync

  private helperSet(full: boolean, repeats = true) {
    const horizon = Date.now() + (full ? 1000 : HANDOFF_MS);
    const all = [...this.items.values()].filter((i) => Date.parse(i.at) > horizon);
    return (repeats ? all : withoutRepeats(all)).slice(0, 500);
  }

  private scheduleSync() {
    if (!helperAvailable()) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      void helperSync(this.helperSet(false));
    }, 250);
  }

  /** before-quit / suspend: give the OS the complete future schedule, synchronously. */
  syncFullBlocking(repeats = true) {
    if (!helperAvailable()) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    helperSyncBlocking(this.helperSet(true, repeats));
    this.handedOff.clear();
  }

  /** Responses to helper notifications (clicked/snoozed/dismissed while Fyrway was quit). */
  ingestHelperActions(): NotificationAction[] {
    if (!existsSync(this.actionsFile)) return [];
    const work = `${this.actionsFile}.${process.pid}.processing`;
    try {
      renameSync(this.actionsFile, work);
    } catch {
      return [];
    }
    const out: NotificationAction[] = [];
    try {
      for (const line of readFileSync(work, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line) as Record<string, unknown>;
          const action = o['action'];
          if (action !== 'open' && action !== 'snooze' && action !== 'dismiss') continue;
          const reminderId = typeof o['reminderId'] === 'string' ? o['reminderId'].slice(0, 64) : '';
          if (!reminderId) continue;
          const a: NotificationAction = {
            reminderId,
            action,
            ...(typeof o['key'] === 'string' ? { key: o['key'].slice(0, 200) } : {}),
            ...(typeof o['deepLink'] === 'string' && /^\/[\w\-./]*$/.test(o['deepLink']) ? { deepLink: o['deepLink'] } : {}),
          };
          // open actions also arrive as fyrway:// URLs; emit only snooze/dismiss from the file to avoid doubles.
          if (action === 'snooze' && typeof o['osId'] === 'number' && typeof o['until'] === 'string') {
            const prev = this.items.get(o['osId']);
            if (prev) this.items.set(prev.osId, { ...prev, at: o['until'] });
          }
          this.dropRepeats(reminderId);
          if (action !== 'open') this.emit(a);
          out.push(a);
        } catch {
          /* skip bad line */
        }
      }
    } finally {
      rmSync(work, { force: true });
    }
    if (out.length) this.persist();
    return out;
  }

  /** Called by main for a fyrway://open?…&reminderId= URL (notification click handled by the helper). */
  openedFromHelper(reminderId: string, key: string | undefined, deepLink: string) {
    this.dropRepeats(reminderId);
    this.emit({ reminderId, ...(key ? { key } : {}), action: 'open', deepLink });
  }
}
