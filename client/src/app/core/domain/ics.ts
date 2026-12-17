/**
 * iCalendar (.ics, RFC 5545) export: due dates, milestones, invoice due dates
 * and reminders as all-day events, importable into Google, Apple or Outlook calendars.
 */
import type { ISODate } from '../model/types';

export interface CalendarItem {
  /** Stable across exports, so re-importing updates instead of duplicating. */
  uid: string;
  date: ISODate;
  title: string;
  description?: string;
  /** Deep link back into Fyrway (optional). */
  url?: string;
  category?: string;
}

/** RFC 5545 TEXT escaping. */
function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Folds lines longer than 75 octets (continuation lines start with a space). */
function fold(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let curLen = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (curLen + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      curLen = 0;
    }
    cur += ch;
    curLen += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const ymd = (d: ISODate) => d.replace(/-/g, '');
function nextDay(d: ISODate): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10).replace(/-/g, '');
}

export function buildIcs(items: readonly CalendarItem[], calName: string, now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fyrway//Fyrway//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(calName)}`];
  for (const it of [...items].sort((a, b) => a.date.localeCompare(b.date) || a.uid.localeCompare(b.uid))) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date)) continue;
    lines.push('BEGIN:VEVENT', `UID:${esc(it.uid)}@fyrway`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${ymd(it.date)}`, `DTEND;VALUE=DATE:${nextDay(it.date)}`, `SUMMARY:${esc(it.title)}`);
    if (it.description) lines.push(`DESCRIPTION:${esc(it.description)}`);
    if (it.category) lines.push(`CATEGORIES:${esc(it.category)}`);
    if (it.url) lines.push(`URL:${it.url}`);
    lines.push('TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
