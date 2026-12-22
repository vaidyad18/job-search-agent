/**
 * Recipient selection, drafting and sending decisions for the Home workflow (Milestone 3), free of React for tests.
 * The backend enforces every rule again (eligibility, approval, recipient confirmation, daily limit, idempotency);
 * these helpers only decide what the UI offers.
 */
import { SENDABLE_EMAIL_STATUSES } from './homeFlow.js';

/** Drafts are generated in batches of at most this many people (server: MAX_PREPARE). */
export const MAX_BATCH = 15;

export const ROLE_GROUPS = [
  { id: 'all', label: 'All' },
  { id: 'leads', label: 'Managers & leads', levels: ['engineering_manager', 'hiring_manager', 'engineering_director', 'tech_lead'] },
  { id: 'engineers', label: 'Engineers', levels: ['senior_engineer', 'engineer_ii', 'engineer', 'engineer_i'] },
  { id: 'recruiters', label: 'Recruiters', levels: ['recruiter', 'talent_acquisition'] },
];

const SENT_STATUSES = ['sent', 'replied', 'no_response', 'unsuccessful'];

/**
 * Can this person be picked as an email recipient?
 * Only verified-public or user-confirmed addresses qualify; a publicly listed but unverified address can be confirmed
 * by the user (an explicit click); inferred / pattern-guessed addresses never qualify.
 */
export function recipientState(person, campaignRow = null) {
  const sent = campaignRow?.email && SENT_STATUSES.includes(campaignRow.email.status);
  if (sent) return { selectable: false, kind: 'emailed', reason: 'Already emailed about this job' };
  if (person.review_status === 'rejected') return { selectable: false, kind: 'rejected', reason: 'You rejected this contact' };
  if (!person.email) return { selectable: false, kind: 'no_email', reason: 'No email address found' };
  if (SENDABLE_EMAIL_STATUSES.includes(person.email_status)) return { selectable: true, kind: 'eligible', reason: null };
  if (person.email_status === 'public_unverified') return { selectable: false, kind: 'unverified', reason: 'Publicly listed, not verified — confirm it to email', canConfirm: true };
  if (person.email_status === 'inferred') return { selectable: false, kind: 'inferred', reason: 'Guessed from a pattern — never used for sending' };
  return { selectable: false, kind: 'not_verified', reason: 'Email not verified' };
}

/** Filters on the people list: role group, "has email", and a text search over name / designation / email. */
export function filterPeople(people, { role = 'all', hasEmail = false, query = '' } = {}) {
  const group = ROLE_GROUPS.find((g) => g.id === role);
  const q = query.trim().toLowerCase();
  return people.filter(
    (p) =>
      (!group?.levels || group.levels.includes(p.role_level)) &&
      (!hasEmail || !!p.email) &&
      (!q || [p.full_name, p.designation, p.email].some((v) => String(v || '').toLowerCase().includes(q)))
  );
}

/** ids of every visible person who can be selected, capped at one batch. */
export const selectableIds = (people, stateOf) => people.filter((p) => stateOf(p).selectable).map((p) => p.id);

/** Email drafts of a campaign view that haven't been sent: what the Drafts step reviews. */
export function unsentDrafts(view) {
  return (view?.contacts || [])
    .filter((r) => r.email && ['draft', 'approved'].includes(r.email.status))
    .map((r) => ({ ccId: r.id, contactId: r.contact_id, name: r.full_name, designation: r.designation, to: r.email_address, canEmail: !!r.can_email, blockReason: r.email_block_reason, needsCheck: r.needs_check || null, outreach: r.email }));
}

/** Approved, sendable drafts: the only ones the Send step offers. */
export const sendableDrafts = (drafts) => drafts.filter((d) => d.outreach.status === 'approved' && d.canEmail && d.to && !d.outreach.open_claims);

/** Emails left today under the daily limit (null when Gmail status is unknown). */
export function remainingToday(gmail) {
  if (!gmail || !Number.isFinite(gmail.daily_limit) || !Number.isFinite(gmail.sent_today)) return null;
  return Math.max(0, gmail.daily_limit - gmail.sent_today);
}

/** Whether the send button may be pressed, and why not. */
export function sendBlocker({ gmail, count }) {
  if (!gmail?.connected) return 'Connect Gmail in Settings to send.';
  // Older servers don't report it (undefined) — only an explicit false blocks.
  if (gmail.sending_enabled === false) return 'Email sending is turned off on this server (EMAIL_SENDING=disabled).';
  if (!count) return 'Select at least one approved email.';
  const left = remainingToday(gmail);
  if (left === 0) return `Daily limit reached (${gmail.daily_limit}). Send tomorrow or change the limit in Settings.`;
  if (left != null && count > left) return `Only ${left} more email${left === 1 ? '' : 's'} can be sent today (daily limit ${gmail.daily_limit}). Unselect ${count - left}.`;
  return null;
}

/** Step ids inside an open job (?step=). */
export const JOB_STEPS = ['people', 'drafts', 'send'];
export const jobStepOrDefault = (s) => (JOB_STEPS.includes(s) ? s : 'people');
/** Map a job step to the progress indicator step. */
export const flowStepFor = (s) => ({ people: 'people', drafts: 'send', send: 'send' })[jobStepOrDefault(s)];

/**
 * M8.1 review fix: how an email with an unknown outcome ("sending") can be resolved. When Gmail returned a message id,
 * the email was sent (only recording it failed), so "It was not sent" is not offered: it would allow a second send.
 */
export function resolveChoices(email) {
  if (email?.status !== 'sending') return [];
  return email.gmail_message_id ? ['sent'] : ['sent', 'not_sent'];
}
