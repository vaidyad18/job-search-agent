/**
 * M8.3 replies (client). Replies are what you record, plus, with the optional Gmail metadata permission, what the app
 * found in the threads it sent. Only the sender, the time and a link to Gmail are ever shown: no subject or message text.
 */

/** "Open in Gmail" for a thread the app sent. Best effort: Gmail's web addresses aren't a documented API. */
export function gmailThreadUrl(threadId, accountEmail) {
  if (!/^[0-9a-f]{6,32}$/i.test(String(threadId || ''))) return null;
  const who = accountEmail ? `?authuser=${encodeURIComponent(accountEmail)}` : '';
  return `https://mail.google.com/mail/u/${who}#all/${threadId}`;
}

const pad = (n) => String(n).padStart(2, '0');
export const localToday = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

/** The day a reply arrived → the time sent to the server: now for today, otherwise midday that day (local). */
export function replyReceivedIso(day, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return null;
  if (day === localToday(now)) return now.toISOString();
  const d = new Date(`${day}T12:00:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Why a reply date can't be used, or null. */
export function replyDayError(day, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return 'Choose the day the reply arrived.';
  if (day > localToday(now)) return 'A reply can’t arrive in the future.';
  return null;
}

/** A follow-up's status label: one closed by a reply reads "Closed by reply", not "Skipped". */
export function followupStatusLabel(f) {
  const byReply = f?.closed_by_reply || (f?.status === 'skipped' && f?.skip_reason === 'reply');
  if (byReply) return 'Closed by reply';
  return { pending: 'To write', drafted: 'Draft', approved: 'Approved', sent: 'Sent', completed: 'Completed', skipped: 'Skipped' }[f?.status] || f?.status;
}
export const closedByReply = (f) => !!(f?.closed_by_reply || (f?.status === 'skipped' && f?.skip_reason === 'reply'));

/** How a detected message reads (M8.3 Phase B). */
export const REPLY_KIND_LABELS = {
  reply: 'Reply',
  other_sender: 'Reply from someone else',
  auto_reply: 'Automatic reply (e.g. out of office)',
  bounce: 'Delivery failure',
};

/** Reply-detection state for the status card. */
export function detectionState(gmail, sync) {
  if (!gmail?.connected) return { key: 'not_connected', label: 'Gmail isn’t connected' };
  if (!gmail.can_read_replies) return { key: 'off', label: 'Automatic reply detection is off' };
  if (sync?.last_run?.status === 'running') return { key: 'running', label: 'Checking for replies…' };
  if (sync?.last_run && ['failed', 'partial'].includes(sync.last_run.status)) return { key: 'error', label: 'The last check had a problem' };
  if (!sync?.last_success_at) return { key: 'never', label: 'Not checked yet' };
  return { key: 'ok', label: 'Reply detection is on' };
}

/** Friendly text for the safe error codes the server records (never Gmail's own message text). */
export const SYNC_ERROR_TEXT = {
  GMAIL_NOT_CONNECTED: 'Gmail isn’t connected.',
  GMAIL_RECONNECT_REQUIRED: 'Google needs you to reconnect Gmail.',
  READ_SCOPE_MISSING: 'The reply-detection permission isn’t granted.',
  GMAIL_RATE_LIMITED: 'Gmail asked the app to slow down. Try again in a few minutes.',
  GMAIL_UNAVAILABLE: 'Gmail couldn’t be reached.',
  GMAIL_READ_FAILED: 'Gmail returned an error.',
  INTERRUPTED: 'The previous check didn’t finish.',
};
export const syncErrorText = (code) => SYNC_ERROR_TEXT[code] || (code ? 'The check failed.' : null);

/** Tell open lists (replies, follow-ups, badge) that replies changed. */
export const REPLIES_CHANGED = 'replies:changed';
export function notifyRepliesChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(REPLIES_CHANGED));
    window.dispatchEvent(new Event('followups:changed')); // a reply closes follow-ups
  }
}
