/**
 * Per-contact campaign states. LinkedIn steps are only advanced when the USER confirms them
 * (the app never sends anything on LinkedIn). Email steps advance when Gmail confirms a send.
 */
export const STATES = ['discovered', 'draft_ready', 'connection_pending', 'connected', 'referral_pending', 'referral_sent', 'email_sent', 'replied', 'not_interested', 'closed'];
export const TERMINAL = ['replied', 'not_interested', 'closed'];

export const TRANSITIONS = {
  discovered: ['draft_ready', 'not_interested', 'closed'],
  draft_ready: ['connection_pending', 'email_sent', 'not_interested', 'closed'],
  connection_pending: ['connected', 'email_sent', 'replied', 'not_interested', 'closed'],
  connected: ['referral_pending', 'email_sent', 'replied', 'not_interested', 'closed'],
  referral_pending: ['referral_sent', 'replied', 'not_interested', 'closed'],
  referral_sent: ['email_sent', 'replied', 'not_interested', 'closed'],
  email_sent: ['connection_pending', 'connected', 'replied', 'not_interested', 'closed'],
  replied: ['closed', 'not_interested'],
  not_interested: ['closed'],
  closed: [],
};

export const canTransition = (from, to) => (TRANSITIONS[from] || []).includes(to);

/** User actions → target state. */
export const ACTIONS = {
  connection_sent: 'connection_pending',
  connection_accepted: 'connected',
  referral_sent: 'referral_sent',
  replied: 'replied',
  not_interested: 'not_interested',
  close: 'closed',
};

/** States where a follow-up can be due (shown as "Follow-up due" when one is). */
export const AWAITING_REPLY = ['connection_pending', 'referral_sent', 'email_sent'];
