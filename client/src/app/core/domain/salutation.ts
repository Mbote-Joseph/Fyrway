/**
 * Greetings by local time of day:
 * 05:00–11:59 "Good morning", 12:00–16:59 "Good afternoon", 17:00–21:59 "Good evening",
 * 22:00–04:59 "Hello" / "Hi there" ("Good night" sounds like goodbye).
 */
import { splitCallingCode } from './phone';

export type DayPeriod = 'morning' | 'afternoon' | 'evening' | 'night';

/** Hour each period starts at, in order. */
const STARTS: readonly { hour: number; period: DayPeriod }[] = [
  { hour: 5, period: 'morning' },
  { hour: 12, period: 'afternoon' },
  { hour: 17, period: 'evening' },
  { hour: 22, period: 'night' },
];

export function periodForHour(hour: number): DayPeriod {
  let p: DayPeriod = 'night';
  for (const s of STARTS) if (hour >= s.hour) p = s.period;
  return p;
}

/** Wall-clock hour (0–23) of an instant in an IANA zone; the device's zone when omitted or unknown. */
export function hourIn(at: Date, timezone?: string | null): number {
  if (!timezone) return at.getHours();
  try {
    const h = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: timezone }).format(at);
    return Number(h) % 24;
  } catch {
    return at.getHours();
  }
}

export function dayPeriod(at: Date, timezone?: string | null): DayPeriod {
  return periodForHour(hourIn(at, timezone));
}

/** "Good morning" … ; after 10 pm "Hello" with a name, "Hi there" without one. */
export function salutation(at: Date, opts: { timezone?: string | null; named?: boolean } = {}): string {
  switch (dayPeriod(at, opts.timezone)) {
    case 'morning':
      return 'Good morning';
    case 'afternoon':
      return 'Good afternoon';
    case 'evening':
      return 'Good evening';
    case 'night':
      return opts.named === false ? 'Hi there' : 'Hello';
  }
}

/** Milliseconds until the device-local greeting next changes (at least 1 s). */
export function msUntilNextPeriod(now: Date): number {
  const next = STARTS.map(({ hour }) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return d.getTime();
  });
  return Math.max(1000, Math.min(...next) - now.getTime());
}

/** Countries with a single clock time, so the phone's country tells us the recipient's time of day. */
const ZONE_BY_CODE: Record<string, string> = {
  '254': 'Africa/Nairobi', '971': 'Asia/Dubai', '255': 'Africa/Dar_es_Salaam', '256': 'Africa/Kampala', '250': 'Africa/Kigali',
  '251': 'Africa/Addis_Ababa', '252': 'Africa/Mogadishu', '211': 'Africa/Juba', '257': 'Africa/Bujumbura', '27': 'Africa/Johannesburg',
  '234': 'Africa/Lagos', '233': 'Africa/Accra', '20': 'Africa/Cairo', '966': 'Asia/Riyadh', '974': 'Asia/Qatar', '968': 'Asia/Muscat',
  '973': 'Asia/Bahrain', '965': 'Asia/Kuwait', '44': 'Europe/London', '353': 'Europe/Dublin', '49': 'Europe/Berlin', '33': 'Europe/Paris',
  '31': 'Europe/Amsterdam', '46': 'Europe/Stockholm', '41': 'Europe/Zurich', '39': 'Europe/Rome', '91': 'Asia/Kolkata',
  '92': 'Asia/Karachi', '86': 'Asia/Shanghai', '81': 'Asia/Tokyo', '65': 'Asia/Singapore',
};

/** The recipient's time zone from their phone number, or null when the country spans several (US, Canada, Australia…). */
export function timezoneForPhone(e164: string | null | undefined): string | null {
  if (!e164?.startsWith('+')) return null;
  const parts = splitCallingCode(e164);
  return (parts && ZONE_BY_CODE[parts.code]) || null;
}
