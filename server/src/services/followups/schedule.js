/**
 * M8.2 follow-up times. A follow-up's `due_at` is the moment it is due, stored in UTC as "YYYY-MM-DD HH:MM:SS" (the
 * app's CURRENT_TIMESTAMP form). `due_date` is kept as the calendar day of `due_at` in your time zone, for the older
 * date-only consumers (the outreach's next-due date, campaign next-action dates). Your time zone comes from your browser
 * with each request (an IANA name such as "Europe/London"); without one, the server's own time zone is used.
 *
 * Due status is computed from these times when asked. There is no background job, and nothing is ever sent because a
 * follow-up became due.
 */
import { badRequest } from '../../utils/errors.js';

const pad = (n) => String(n).padStart(2, '0');

/** A JS Date → "YYYY-MM-DD HH:MM:SS" (UTC). */
export const toDbTime = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
/** "YYYY-MM-DD HH:MM:SS" (UTC) → JS Date. */
export const fromDbTime = (s) => (s ? new Date(`${String(s).replace(' ', 'T')}Z`) : null);

export function isTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const serverZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
/** `tz` if it is a known IANA zone, else the server's zone (exported for M8.4 analytics). */
export const zoneOrServer = (tz) => (tz && isTimeZone(tz) ? tz : serverZone());

/** Wall-clock parts of `date` in `tz`. */
function partsIn(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second) };
}
const offsetMs = (date, tz) => {
  const p = partsIn(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(date.getTime() / 1000) * 1000;
};

/** The UTC instant of a wall-clock time in `tz` (handles daylight-saving changes). */
export function zonedToUtc({ y, m, d, h = 0, mi = 0 }, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi, 0);
  const first = guess - offsetMs(new Date(guess), tz);
  return new Date(guess - offsetMs(new Date(first), tz));
}

/** Calendar day ("YYYY-MM-DD") of an instant in `tz`. */
export function localDay(date, tz) {
  const p = partsIn(date, zoneOrServer(tz));
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** Start of today and of tomorrow in `tz`, as DB times: the boundaries of the "Today" section. */
export function dayBounds(tz, now = new Date()) {
  const zone = zoneOrServer(tz);
  const p = partsIn(now, zone);
  const start = zonedToUtc({ y: p.y, m: p.m, d: p.d }, zone);
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
  const end = zonedToUtc({ y: next.getUTCFullYear(), m: next.getUTCMonth() + 1, d: next.getUTCDate() }, zone);
  return { now: toDbTime(now), todayStart: toDbTime(start), tomorrowStart: toDbTime(end) };
}

/** A date-only value (older API) → 09:00 that day in `tz`. */
export function dateToDueAt(dateStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return zonedToUtc({ y, m, d, h: 9 }, zoneOrServer(tz));
}

/**
 * Resolve what a caller asked for into { due_at, due_date }.
 * - `dueAt` (ISO time with a zone, from the browser) is used as given.
 * - `dueDate` ("YYYY-MM-DD") means 09:00 that day in your time zone.
 * - neither: `fallbackDays` from now (the follow-up interval), at the same time of day.
 * With `requireFuture` (your own scheduling), a time already past is refused; a date-only value only needs to be today
 * or later.
 */
export function resolveDue({ dueAt, dueDate, tz, fallbackDays = null, requireFuture = false, now = new Date() }) {
  let at;
  if (dueAt) {
    at = dueAt instanceof Date ? dueAt : new Date(dueAt);
    if (Number.isNaN(at.getTime())) throw badRequest('Invalid date and time');
    if (requireFuture && at.getTime() < now.getTime() - 60_000) throw badRequest('Choose a time in the future', { code: 'DUE_IN_PAST' });
  } else if (dueDate) {
    if (requireFuture && dueDate < localDay(now, tz)) throw badRequest('Choose today or a later date', { code: 'DUE_IN_PAST' });
    at = dateToDueAt(dueDate, tz);
  } else {
    at = new Date(now.getTime() + (fallbackDays ?? 0) * 86_400_000);
  }
  if (at.getTime() > now.getTime() + 5 * 365 * 86_400_000) throw badRequest('Choose a date within the next five years');
  return { due_at: toDbTime(at), due_date: localDay(at, tz) };
}
