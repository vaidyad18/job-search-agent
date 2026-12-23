/**
 * M8.2 follow-up reminders (client): sections, local date and time handling, and snooze choices. Times arrive from the
 * server as ISO UTC and are shown, and entered, in your browser's time zone. Nothing here sends anything.
 */
export const SECTIONS = [
  { id: 'overdue', label: 'Overdue', tone: 'red', empty: 'Nothing overdue.' },
  { id: 'today', label: 'Today', tone: 'amber', empty: 'Nothing else due today.' },
  { id: 'upcoming', label: 'Upcoming', tone: 'indigo', empty: 'Nothing scheduled yet. A follow-up is scheduled after each message you send.' },
  { id: 'completed', label: 'Completed', tone: 'green', empty: 'No completed follow-ups yet.' },
  { id: 'skipped', label: 'Skipped', tone: 'gray', empty: 'No skipped follow-ups.' },
];
export const sectionOrDefault = (id) => (SECTIONS.some((s) => s.id === id) ? id : 'overdue');
export const OPEN_STATUSES = ['pending', 'drafted', 'approved'];

/** Your IANA time zone (sent with each request), or undefined if the browser can't tell. */
export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** The badge number: overdue plus due today. */
export const dueCount = (summary) => (summary ? (summary.overdue || 0) + (summary.today || 0) : 0);

const pad = (n) => String(n).padStart(2, '0');
/** A Date → the values for <input type="date"> and <input type="time"> in local time. */
export function toLocalInputs(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return { date: '', time: '' };
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** Local date + time inputs → ISO UTC, or null when invalid. */
export function fromLocalInputs(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:\d{2}$/.test(time || '')) return null;
  const d = new Date(`${date}T${time}:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Why a chosen time can't be used (or null): it must be valid and not in the past. */
export function scheduleError(iso, now = new Date()) {
  if (!iso) return 'Choose a date and a time.';
  if (new Date(iso).getTime() < now.getTime() - 60_000) return 'Choose a time in the future.';
  return null;
}

/** A sensible default for a new follow-up: tomorrow at 09:00 local time. */
export function defaultDue(now = new Date()) {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

export const SNOOZE_CHOICES = [
  { days: 1, label: '1 day' },
  { days: 3, label: '3 days' },
  { days: 7, label: '1 week' },
];

/** "Tue, 5 Jan, 09:30" in local time. */
export function formatDue(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** "3 days overdue", "due in 2 hours", "due in 4 days". */
export function relativeDue(iso, now = new Date()) {
  const diff = new Date(iso).getTime() - now.getTime();
  if (Number.isNaN(diff)) return '';
  // Round first, then pick the unit, so 59.9 minutes reads "1 hour" and 23.9 hours "1 day".
  const minutes = Math.max(1, Math.round(Math.abs(diff) / 60_000));
  const [n, unit] = minutes >= 1440 - 30 ? [Math.max(1, Math.round(minutes / 1440)), 'day'] : minutes >= 60 ? [Math.round(minutes / 60), 'hour'] : [minutes, 'minute'];
  const text = `${n} ${unit}${n === 1 ? '' : 's'}`;
  return diff < 0 ? `${text} overdue` : `due in ${text}`;
}

export const STATUS_LABELS = { pending: 'To write', drafted: 'Draft', approved: 'Approved', sent: 'Sent', completed: 'Completed', skipped: 'Skipped' };
export const kindLabel = (f) => `${f.kind === 'referral' ? 'Referral message' : `Follow-up #${f.sequence_no}`} · ${f.channel === 'email' ? 'Email' : 'LinkedIn'}`;

/** Append a page, skipping any follow-up already shown. */
export function mergeFollowups(existing, page) {
  const seen = new Set((existing || []).map((f) => f.id));
  return [...(existing || []), ...(page?.items || []).filter((f) => !seen.has(f.id))];
}

/** Tell the badge (and any open list) that follow-ups changed. */
export const FOLLOWUPS_CHANGED = 'followups:changed';
export function notifyFollowupsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FOLLOWUPS_CHANGED));
}
