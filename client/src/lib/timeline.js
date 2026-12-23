/**
 * M8.1 outreach history: display rules for timeline entries from the server. The server decides what each entry is
 * and sends only an allowlist of fields; this module picks icons, tones and day groups, and merges pages.
 */
import { CalendarClock, CalendarX, CheckCircle2, CircleDashed, Clock, RotateCcw, FilePen, HelpCircle, MailCheck, MailX, MessageSquareReply, Send, ShieldCheck, ThumbsDown, UserCheck, XCircle } from 'lucide-react';

/** Icon per entry type. Unknown types fall back to a neutral icon. */
export const TYPE_ICONS = {
  draft_created: FilePen,
  draft_regenerated: FilePen,
  draft_edited: FilePen,
  approved: ShieldCheck,
  email_sent: MailCheck,
  followup_email_sent: MailCheck,
  email_send_failed: MailX,
  followup_email_send_failed: MailX,
  email_send_unknown: HelpCircle,
  followup_email_send_unknown: HelpCircle,
  marked_sent: Send,
  connection_accepted: UserCheck,
  followup_recorded: Send,
  followup_scheduled: CalendarClock,
  followup_skipped: CalendarX,
  followup_reopened: RotateCcw,
  response_recorded: MessageSquareReply,
  reply_received: MessageSquareReply, // M8.3: found by reply detection
  reply_needs_review: HelpCircle,
  no_response_recorded: Clock,
  marked_unsuccessful: XCircle,
  not_interested: ThumbsDown,
  closed: CheckCircle2,
};
export const iconFor = (type) => TYPE_ICONS[type] || CircleDashed;

/** Outcome badge text and tone. */
export const OUTCOMES = {
  draft: { label: 'Draft', tone: 'gray' },
  approved: { label: 'Approved', tone: 'indigo' },
  sent: { label: 'Sent', tone: 'green' },
  confirmed_by_you: { label: 'Sent (you confirmed)', tone: 'green' },
  failed: { label: 'Not sent', tone: 'red' },
  marked_not_sent: { label: 'Not sent (you confirmed)', tone: 'gray' },
  needs_check: { label: 'Needs your check', tone: 'amber' },
  accepted: { label: 'Accepted', tone: 'green' },
  completed: { label: 'Done', tone: 'gray' },
  replied: { label: 'Replied', tone: 'blue' },
  no_response: { label: 'No response', tone: 'gray' },
  unsuccessful: { label: 'Unsuccessful', tone: 'red' },
  not_interested: { label: 'Not interested', tone: 'red' },
  closed: { label: 'Closed', tone: 'gray' },
  scheduled: { label: 'Scheduled', tone: 'indigo' },
  skipped: { label: 'Skipped', tone: 'gray' },
  reopened: { label: 'Reopened', tone: 'indigo' },
  needs_review: { label: 'Needs your review', tone: 'amber' },
};
export const outcomeDisplay = (outcome) => OUTCOMES[outcome] || (outcome ? { label: String(outcome).replace(/_/g, ' '), tone: 'gray' } : null);

export const CHANNELS = { email: { label: 'Email' }, linkedin: { label: 'LinkedIn' } };
export const channelDisplay = (channel) => CHANNELS[channel] || null;

/** Per-channel outreach status shown in the summary. */
export const STATUS_LABELS = { draft: 'Draft', approved: 'Approved', sent: 'Sent', replied: 'Replied', no_response: 'No response', unsuccessful: 'Unsuccessful' };

const pad = (n) => String(n).padStart(2, '0');
/** Local calendar day key (YYYY-MM-DD) of an ISO timestamp. */
export function dayKey(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return 'unknown';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "Today", "Yesterday", or a date such as "Mon, 7 Dec 2026". `now` is injectable for tests. */
export function dayLabel(key, now = new Date()) {
  if (key === 'unknown') return 'Unknown date';
  const today = dayKey(now.toISOString());
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (key === today) return 'Today';
  if (key === dayKey(y.toISOString())) return 'Yesterday';
  const [yy, mm, dd] = key.split('-').map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

export const timeLabel = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

/** Group entries (already newest first) into days, keeping their order. */
export function groupByDay(items) {
  const groups = [];
  for (const item of items || []) {
    const key = dayKey(item.occurred_at);
    const last = groups.at(-1);
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, items: [item] });
  }
  return groups;
}

/** Append a page, skipping any entry already shown (by id). */
export function mergePages(existing, page) {
  const seen = new Set((existing || []).map((i) => i.id));
  return [...(existing || []), ...(page?.items || []).filter((i) => !seen.has(i.id))];
}

/** Jobs to offer in the job filter: only when the contact has more than one. */
export function jobFilterOptions(summary) {
  const jobs = (summary || []).map((s) => s.job).filter(Boolean);
  return jobs.length > 1 ? jobs : [];
}

/** The note to show, if any (the server caps it at 280 characters). */
export const noteText = (item) => (typeof item?.note === 'string' && item.note.trim() ? item.note.trim() : null);
