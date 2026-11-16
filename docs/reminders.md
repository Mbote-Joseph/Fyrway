# Reminders and alarms

Code: `client/src/app/core/domain/reminders.ts` (model + reconciliation),
`client/src/app/core/domain/recurrence.ts` (DST-safe recurrence), tests in the
co-located `*.spec.ts` files. Platform delivery sits behind `NotificationBridge`
in `client/src/app/core/platform/platform.ts`.

## Model

A `Reminder` is a durable, synced record (`types.ts`). One record exists per
**offset**: a task due at 09:00 with "1 day before" and "15 minutes before"
has two reminder records. Important fields:

| Field | Meaning |
| --- | --- |
| `targetType`, `targetId` | task, milestone, project or invoice follow-up the reminder opens |
| `anchorAt` | the due instant (UTC). For recurring reminders, the first occurrence |
| `offsetMinutes` | minutes before the anchor. Fire time = anchor − offset |
| `timezone`, `localTime` | IANA zone and `HH:mm` wall-clock time the user chose. Recurrence expands in this zone |
| `recurrence` | optional `RecurrenceRule` (daily/weekly/monthly/yearly, interval, weekdays, month day, until, count) |
| `state` | `scheduled` · `snoozed` · `delivered` · `missed` · `dismissed` · `cancelled` |
| `nextFireAt` | next computed fire instant (or, for `missed`, the instant that was missed) |
| `snoozedUntil` | when snoozed, this instant takes priority over the computed fire time |
| `lastDeliveredAt` | one-off: when it fired. Recurring: the series cursor, meaning the last occurrence that was handled (delivered, missed, snoozed or dismissed) |
| `scheduledKey` | the dedup key last given to the OS (see below) |
| `osId` | `osIdFor(id)`, a stable numeric id for the record |

`buildReminders()` creates the records. `computeNextFire()` derives the
pending fire instant, `snoozeReminder()` and `dismissReminder()` handle user
actions, and `onTargetChanged()` reacts to edits of the target.

- **Due date edited**: reminders are re-anchored and return to `scheduled`. For
  recurring reminders, `localTime` follows the new anchor.
- **Due date removed, task completed or task deleted**: reminders become `cancelled`.
- **Task reopened**: cancelled reminders whose fire time is still in the future
  are restored. Past-due ones stay cancelled, so reopening never brings back
  stale alerts.
- **Title edited**: the title is patched. Pass the reminder in
  `forceReschedule` so the OS entry is replaced in place under the same `osId`.
- **Dismiss**: a one-off reminder ends. A recurring reminder moves to its next
  future occurrence and only ends when the series runs out.

## Reconciliation (idempotent)

The OS notification queue is treated as a **cache** derived from the reminder
records. Every time something might have changed, the app calls
`reconcileReminders()`. Triggers include app start or resume, any reminder or
target edit, a sync pull, a permission change, a timezone or clock change
event, wake from sleep, and Android boot.

```
reconcileReminders({ reminders, pending: await bridge.pending(), now, privacyMode })
  → { schedule, cancel, patches, missed, delivered }
bridge.cancel(cancel); bridge.schedule(schedule); store.patch(patches)
```

1. For each active reminder, compute the fire instant. If it is already in the
   past:
   - **delivered**: the key was handed to the OS earlier (`scheduledKey`
     matches), so the OS fired it or is firing it.
   - **missed**: it was never handed to the OS (offline device, permission
     denied, outside the horizon or cap). A one-off becomes `missed`, keeps
     `nextFireAt` as the missed instant, and appears as an in-app banner
     (`remindersDueForInApp`).
   - **recurring**: the series advances to the next occurrence. If several
     occurrences passed while the device was asleep, they collapse into one
     `missed` entry.
2. Future fire instants within the **horizon** (default 30 days) are sorted
   soonest-first and capped at **maxPending** (default 60, below the iOS limit
   of 64 pending requests). Freed slots fill on the next run.
3. Each wanted notification has key `${reminderId}@${fireAtISO}` and
   `osId = osIdFor(key)`. Entries already in the OS pending list (matched by
   key, or by osId when the platform drops the key) are not scheduled again.
4. Pending OS entries that no longer match a wanted key are **cancelled**.
   This covers edits, completion, deletion, dismissal, cancellation, unknown
   or orphaned ids, and items pushed out by the cap. One exception: a past-due
   entry for a still-active reminder is left alone, because it is firing right
   now.
5. Patches are minimal diffs against the input records (`scheduledKey`,
   `nextFireAt`, `state`, `lastDeliveredAt`).

**Idempotency guarantee** (tested): applying the patches, then running again
with the resulting pending set returns empty `schedule`, `cancel` and `patches`.

**Deduplication**

- One OS notification per (reminder, fire instant), enforced by the key.
- `osIdFor(key)` is deterministic, so a retried `schedule()` call replaces the
  existing entry rather than duplicating it.
- Identical reminders for the same target, mode and fire instant are scheduled
  once. This happens, for example, when the same reminder was created on two
  devices and then synced. The copies are treated as delivered with their
  primary, not as missed.

## Offline

Reminders are local OS notifications, so they fire with no network. Sync only
moves reminder records between devices. Each device reconciles its own OS
queue from those records, which makes the operation idempotent and convergent.

## Time zones, DST and clock changes

- Recurrence is expanded from **local calendar dates plus wall-clock time** in
  the reminder's IANA zone, then converted to UTC per occurrence, so "09:00
  daily" stays at 09:00 across DST changes. Tests cover America/New_York and
  Europe/London across both transitions, and Asia/Dubai and Africa/Nairobi,
  which have fixed offsets.
- **Nonexistent local time** (spring forward): shifted forward by the gap. For
  example, 02:30 becomes 03:30 EDT on 2026-03-08 in New York.
- **Ambiguous local time** (fall back): the first occurrence, so 01:30 fires once.
- **Month end**: a `byMonthDay` of 31 clamps to the last day of shorter months,
  and Feb 29 clamps to Feb 28 in non-leap years.
- **Device timezone change**: fire instants depend on the reminder's own zone,
  not the device zone, so re-running reconcile is a no-op. If the user changes
  the reminder's zone or anchor, the old entry is cancelled and the new one
  scheduled.
- **Clock jumps forward or wake after sleep**: reconcile runs with the new
  `now`. Fires that passed are marked delivered (if they were handed to the
  OS) or missed. They are never scheduled again, and recurring series move to
  the next future occurrence.
- **Clock jumps backward**: delivered one-offs stay delivered, and recurring
  cursors (`lastDeliveredAt`) stop a re-fire. Nothing is duplicated.

## Privacy mode

When `workspace.settings.privacyMode` is on, every scheduled OS notification
uses the title **"Fyrway reminder"** and the body **"Open Fyrway to view
details"**. Lock-screen previews then never show task, client or invoice
details. The deep link still opens the item after unlock. Redaction happens in
`reconcileReminders`, before anything reaches the platform bridge. Turning
privacy mode on or off should run reconcile with every reminder id in
`forceReschedule`, so existing OS entries are replaced.

## Delivery per platform

Reminders are **local only**. No remote or push reminders are implemented, so
a server-sent notification can never duplicate a local one. Reminder records
sync, and each device schedules its own notifications.

### iOS (Capacitor, iPhone 14 Pro Max)

- Local notifications through `UNUserNotificationCenter`
  (`@capacitor/local-notifications`) with calendar or date triggers. They fire
  with the app closed.
- **Alarm mode**: on iOS 26 and later, where AlarmKit is available and
  authorised, alarm-mode reminders use the AlarmKit bridge. On earlier versions,
  or when AlarmKit permission is denied, alarm mode falls back to a
  time-sensitive local notification with sound. Settings → Reminders labels
  this "notification fallback".
- At most 64 pending requests per app. Fyrway keeps 60 or fewer and refills
  slots on every reconcile.
- Focus, Silent mode and notification summary settings are controlled by the
  user. Delivery or sound through them is **not guaranteed**, and the app says
  so in Settings.
- Notification actions (open, snooze, dismiss) are routed through
  `NotificationBridge.onAction` and the deep link.

### Android (Capacitor, sideloaded APK)

- Notification channels: "Reminders" (default importance) and "Alarms" (high
  importance, alarm sound). The user can adjust both in system settings.
- Android 13 and later: the `POST_NOTIFICATIONS` runtime permission is
  requested. If it is denied, the app shows the permission state and falls back
  to in-app banners only.
- Exact timing: `SCHEDULE_EXACT_ALARM` (or `USE_EXACT_ALARM` where allowed).
  - **Permission granted**: reminders use exact alarms.
  - **Permission denied or revoked**: reminders are scheduled as **inexact**.
    Settings → Reminders states that they may arrive several minutes late, and
    `requestExactAlarm()` opens the system screen to grant it.
- **Reboot**: the plugin's boot receiver restores scheduled notifications, and
  the app reconciles again on next launch.
- **Force-stop**: the system clears all of the app's alarms. They come back the
  next time the user opens Fyrway, when reconcile runs on start.
- **OEM battery optimisation** can delay or drop alarms on some
  manufacturers, such as Xiaomi, Huawei, Samsung and OnePlus. Settings links to
  the battery-optimisation exemption screen, and the docs list the manual
  check.

### macOS (Electron, Apple Silicon)

- **App running** (window open or closed to the menu bar): Electron
  `Notification` for immediate notices and actions.
- **App quit or Mac asleep**: a signed native Swift helper bundled with the
  app schedules `UNCalendarNotificationTrigger` requests in
  `UNUserNotificationCenter`. macOS delivers them with Fyrway not running, and
  a notification that comes due while the Mac is asleep is delivered on wake.
  The helper receives the same `schedule` and `cancel` lists from reconcile, so
  the open-app and closed-app paths share one source of truth and the same
  keys, with no duplicates.
- A renderer timer alone is never used for closed-app delivery. If the helper
  is unavailable, Settings reports "closed-app delivery unavailable" and only
  in-app banners work.

## In-app surfaces

- `remindersDueForInApp(reminders, now)` returns due-but-unhandled and
  `missed` reminders for banners. This is also the fallback when notification
  permission is denied.
- `upcomingReminders(reminders, now)` returns the scheduled alerts listed in
  Settings → Reminders and on the Today view.
- `NotificationCapabilities` from the bridge reports what the current platform
  supports, so Settings can show the permission state, closed-app delivery,
  alarm support and the exact-alarm state.
