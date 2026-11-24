# Automatic reminders, daily plan and backups

## On the device (no setup)

Code: `client/src/app/core/domain/automation.ts`, `uninvoiced.ts`, `salutation.ts`.

- **Nudges**: work not invoiced (daily 10:00), plan your day (working days 08:00), update your task list
  (working days 17:30), backup due. Change or turn off in Settings → Reminders and Settings → Data.
  They are built from the data on every reconcile for the next 7 days and go through the normal reminder scheduler;
  they are never stored. The id carries the day and a hash of the text, so stale wording is replaced and a nudge with
  nothing left to say is cancelled. Opening the app at least once a week keeps them coming.
- **Greetings**: 05:00–11:59 Good morning, 12:00–16:59 Good afternoon, 17:00–21:59 Good evening, 22:00–04:59 Hello
  (Hi there without a name). Today uses the device clock. WhatsApp messages use the recipient's time when their phone
  country has one time zone, else the device clock. `{greeting}` works in templates.
- **Names in WhatsApp**: WhatsApp shows the name saved in the phone's contacts and no app can change that. "Save
  contact" (a chat dialog, a client, or all clients) saves the Fyrway name: Android opens the New contact screen,
  other platforms get a `.vcf` file.

## Sound and repeats

`client/scripts/make-reminder-sound.py` makes the sound (original, no samples) for the web, Android and iOS copies; the
desktop apps bundle the web copy. iOS and macOS play it from the bundle, Android through the `reminders-chime` and
`alarms-chime` channels (a channel's sound can't change, so a new sound needs new channel ids and a higher
`QUEUE_REVISION`), Windows and the browser play it in the app.

A reminder with sound that isn't opened, snoozed or stopped rings again every `automation.repeatMinutes` (10) for 3 hours.
Repeats are separate queued alerts (`<id>~r<n>@<instant>`) so they work with the app closed. iOS queues 60 at most, so
the soonest reminders get their repeats first and opening the app tops them up. `ackAt` on the reminder records the
answer and syncs; automatic reminders keep theirs on the device. Swiping an alert away on a phone is not an answer.

## Windows

`cd desktop && npm run dist:win` builds `release/Fyrway-Windows-Setup.exe` (NSIS, per user, x64; also works from a Mac).
Closing the window keeps Fyrway in the notification area; it starts with Windows (switch in that icon's menu). Nothing
is delivered after Quit. Unsigned unless `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` are set, so SmartScreen warns.

## From the server (optional, synced workspaces)

The worker (`run_worker --once` from cron, every 5–15 minutes) queues what is due in the workspace's time zone.
Everything is opt-in per workspace and goes **only** to the workspace owner's account email and account phone number.
Nothing needs a database migration.

### Email

Set `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL`
(port 465: `EMAIL_USE_SSL=true`), restart, then tick the options in Settings → Data and Settings → Reminders.

### WhatsApp (Meta WhatsApp Cloud API)

1. In Meta for Developers create a Business app, add WhatsApp and register a number that is **not** your personal one.
2. Create a permanent token (System user, `whatsapp_business_messaging`).
3. Set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ALLOWED_EMAILS` (your Fyrway account email).
4. Add your phone number in Settings → Account.
5. Outside 24 hours after you last messaged that number, WhatsApp only delivers approved templates. Create two utility
   templates and set their names: `WHATSAPP_TEMPLATE_DIGEST` (body with one variable `{{1}}`) and
   `WHATSAPP_TEMPLATE_BACKUP` (document header, body with one variable `{{1}}`).

Meta charges for template messages. Without this setup, "To my WhatsApp" and "Plan to my WhatsApp" send in a tap.

## Backups and recovery

A backup is the app's own JSON format (`.json`, `.txt` from WhatsApp, or `.json.gz` when large). Restore it in
Settings → Data → Restore from backup on any device; a preview shows what changes first. Server-sent backups hold every
record but not attached files (those stay on the server). "Include attached files" adds them to an exported backup,
up to 60 MB. Backups are not encrypted.
