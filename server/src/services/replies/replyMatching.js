/**
 * M8.3 reply classification: pure functions, no I/O. Conservative by design: a message counts as a confirmed reply only
 * when it comes from the contact's exact address, isn't automatic, and the thread belongs to one conversation. Anything
 * else is kept for your review and never changes a status on its own.
 */

/** Five minutes of clock difference between Gmail and this machine. */
export const CLOCK_SKEW_MS = 5 * 60_000;

/** The address in a From header ("Name <a@b.c>" or "a@b.c"), lower-cased; null if there is none. */
export function parseAddress(header) {
  const s = String(header || '');
  const angle = s.match(/<([^<>\s]+@[^<>\s]+)>/);
  const bare = angle ? angle[1] : (s.match(/[^\s<>"',;:]+@[^\s<>"',;:]+/) || [])[0];
  if (!bare) return null;
  const addr = bare.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) ? addr : null;
}

export const normEmail = (e) => (e ? String(e).trim().toLowerCase() : null);

const AUTO_PRECEDENCE = ['auto_reply', 'bulk', 'junk', 'list'];
export function isAutomatic(headers = {}) {
  const auto = String(headers['auto-submitted'] || '').trim().toLowerCase();
  if (auto && auto !== 'no') return true;
  if (headers['x-autoreply'] != null || headers['x-autorespond'] != null) return true;
  return AUTO_PRECEDENCE.includes(String(headers.precedence || '').trim().toLowerCase());
}
export function isBounce(msg, from) {
  const local = from ? from.split('@')[0] : '';
  if (['mailer-daemon', 'postmaster'].includes(local)) return true;
  const type = `${msg.mimeType || ''} ${msg.headers?.['content-type'] || ''}`.toLowerCase();
  return type.includes('multipart/report');
}

/**
 * Classify one message of a thread the app sent.
 * ctx: { accountEmail, ownMessageIds: Set, contactEmail, firstSentAt (ms), sharedThread (thread linked to >1 conversation) }
 * Returns null when the message is excluded (ours, a draft, from your own address, or older than the first send), else
 * { kind, status, match_reason, from_email, received_at (ms) }.
 */
export function classifyMessage(msg, ctx) {
  const labels = msg.labelIds || [];
  if (ctx.ownMessageIds?.has(msg.id)) return null; // an email this app sent
  if (labels.includes('SENT') || labels.includes('DRAFT')) return null; // yours, sent from Gmail, or a draft
  const from = parseAddress(msg.headers?.from);
  const account = normEmail(ctx.accountEmail);
  if (from && account && from === account) return null; // from your own address
  const receivedAt = Number(msg.internalDate) || 0;
  if (!receivedAt || (ctx.firstSentAt && receivedAt < ctx.firstSentAt - CLOCK_SKEW_MS)) return null; // before you wrote

  const base = { from_email: from, received_at: receivedAt };
  if (isBounce(msg, from)) return { ...base, kind: 'bounce', status: 'needs_review', match_reason: 'delivery_failure' };
  if (isAutomatic(msg.headers)) return { ...base, kind: 'auto_reply', status: 'needs_review', match_reason: 'automatic_reply' };
  const contact = normEmail(ctx.contactEmail);
  if (!from) return { ...base, kind: 'other_sender', status: 'needs_review', match_reason: 'no_sender' };
  if (contact && from === contact) {
    return ctx.sharedThread ? { ...base, kind: 'reply', status: 'needs_review', match_reason: 'thread_shared' } : { ...base, kind: 'reply', status: 'confirmed', match_reason: 'sender_matches_contact' };
  }
  return { ...base, kind: 'other_sender', status: 'needs_review', match_reason: 'different_sender' };
}
