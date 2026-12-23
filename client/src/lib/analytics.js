import { browserTimeZone } from './followups.js';
import { localToday } from './replies.js';

/** M8.4: date ranges, intervals and formatting for the Performance tab. Pure functions. */
export const RANGES = [
  { id: '30d', label: 'Last 30 days', days: 30, interval: 'day' },
  { id: '90d', label: 'Last 90 days', days: 90, interval: 'week' },
  { id: '12m', label: 'Last 12 months', days: 365, interval: 'month' },
  { id: 'all', label: 'All time', days: null, interval: 'month' },
];
export const rangeOrDefault = (id) => RANGES.find((r) => r.id === id) ?? RANGES[0];

const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/** Query for a range in your zone. "All time" has no start for figures; its chart shows the last 12 months. */
export function rangeQuery(id, now = new Date()) {
  const r = rangeOrDefault(id);
  const to = localToday(now);
  const tz = browserTimeZone();
  const from = r.days ? addDays(to, -(r.days - 1)) : undefined;
  return { figures: { from, to, tz }, trend: { from: from ?? addDays(to, -364), to, tz, interval: r.interval } };
}

export const MIN_RATE_BASE = 5;
export const pct = (v) => (v == null ? '—' : `${Math.round(v * 1000) / 10}%`);
/** A rate, or why it isn't shown (decision 4). */
export const rateText = (value, hidden) => (hidden || value == null ? `Needs ${MIN_RATE_BASE}+` : pct(value));
export function hoursText(h) {
  if (h == null) return '—';
  if (h < 1) return '< 1 h';
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round((h / 24) * 10) / 10} d`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A bucket key (YYYY-MM-DD, or YYYY-MM for months) as a short label; weeks read "Week of …" in full form. */
export function bucketLabel(key, interval, { long = false } = {}) {
  const [y, m, d] = key.split('-').map(Number);
  if (interval === 'month') return long ? `${MONTHS[m - 1]} ${y}` : `${MONTHS[m - 1]}${m === 1 ? ` ${String(y).slice(2)}` : ''}`;
  const day = `${d} ${MONTHS[m - 1]}`;
  if (interval === 'week') return long ? `Week of ${day} ${y}` : day;
  return long ? `${day} ${y}` : day;
}

/** Nice y-axis maximum and ticks for counts (integers only). */
export function countTicks(max) {
  if (max <= 0) return { top: 4, ticks: [0, 2, 4] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((s) => s * mag).find((s) => s >= raw));
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let t = 0; t <= top; t += step) ticks.push(t);
  return { top, ticks };
}

/** Which labels to print under the columns so they never collide: about 8 at most. */
export const labelEvery = (n) => Math.max(1, Math.ceil(n / 8));

/** Funnel bar widths relative to the first stage (0..1). */
export const funnelWidths = (stages) => {
  const base = stages[0]?.count || 0;
  return stages.map((s) => (base ? Math.min(1, s.count / base) : 0));
};

/** "1 Dec 2026 – 30 Dec 2026 · Asia/Kolkata", or "All time" for an open start. */
export function rangeText(r) {
  const day = (k) => bucketLabel(k, 'day', { long: true });
  const span = r.from ? `${day(r.from)} – ${day(r.to)}` : `All time, to ${day(r.to)}`;
  return `${span}${r.tz ? ` · ${r.tz}` : ''}`;
}

export const SORTS = [
  { id: 'started_at', label: 'Started' },
  { id: 'enrolled', label: 'Contacts added' },
  { id: 'emails_sent', label: 'Emails sent' },
  { id: 'replied', label: 'Replies' },
  { id: 'reply_rate', label: 'Reply rate' },
];
