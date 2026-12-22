/**
 * M7.6 review and selection: how the four measures are shown, and the actions on a job's people. The server stays the
 * judge of every rule (gating, rejected people, linking): nothing here filters people out of an action. The UI sends
 * the request and shows what the server answered.
 */
import { withAcknowledgement } from './contactReview.js';
import { DELIVERABILITY } from './providers.js';

// ------------------------------------------------------------------------------------------------ the four measures

/** What each measure means: shown as the tooltip and under each section heading. */
export const MEASURE_HELP = {
  identity: 'How sure we are that this is a real person, matched correctly to this company. It uses only where the name was found and identifiers such as LinkedIn. Below 40 is weak.',
  employment: 'Whether they still work at the company, judged from how recent and how clear the evidence is. Your own mark always wins.',
  email_trust: 'Where the email address comes from: confirmed by you, published by the company (verified), seen publicly, or guessed (inferred). Only confirmed and verified addresses can be emailed.',
  deliverability: 'Whether a mailbox accepts mail, if you ran a check. It never changes email trust and never makes an address sendable.',
  relevance: 'How useful this person is for this particular job: role, team, location, seniority and skills. It never uses identity, employment or email.',
};

const IDENTITY_LEVELS = {
  strong: { label: 'Strong', tone: 'green' },
  moderate: { label: 'Moderate', tone: 'blue' },
  weak: { label: 'Weak', tone: 'red' },
  not_applicable: { label: 'Team inbox', tone: 'gray' },
  not_scored: { label: 'Not scored yet', tone: 'gray' },
};
export function identityDisplay(identity) {
  const level = identity?.weak ? 'weak' : identity?.level || 'not_scored';
  const meta = IDENTITY_LEVELS[level] || IDENTITY_LEVELS.not_scored;
  const score = identity?.confidence ?? null;
  return { ...meta, level, score, text: score === null ? meta.label : `${score} · ${meta.label}`, weak: level === 'weak' };
}

const EMPLOYMENT = {
  current: { label: 'Current', tone: 'green' },
  possibly_former: { label: 'May have left', tone: 'amber' },
  former: { label: 'Left company', tone: 'red' },
  unknown: { label: 'Unknown', tone: 'gray' },
};
export function employmentDisplay(employment) {
  const status = EMPLOYMENT[employment?.status] ? employment.status : 'unknown';
  return { ...EMPLOYMENT[status], status, confidence: employment?.confidence ?? null, userMarked: employment?.user_marked || null };
}

const TRUST = {
  user_confirmed: { label: 'Confirmed by you', tone: 'blue' },
  verified: { label: 'Verified', tone: 'green' },
  public: { label: 'Public', tone: 'amber' },
  inferred: { label: 'Inferred', tone: 'red' },
};
/** Email trust (M7.1 label) and deliverability, kept apart: a deliverable address is never shown as verified. */
export function emailTrustDisplay(emailTrust) {
  const t = emailTrust?.trust;
  const trust = t ? { ...(TRUST[t] || TRUST.inferred), key: t } : { label: 'No email', tone: 'gray', key: null };
  const d = emailTrust?.deliverability?.status || 'unknown';
  return {
    trust,
    deliverability: { ...(DELIVERABILITY[d] || DELIVERABILITY.unknown), status: d, checkedAt: emailTrust?.deliverability?.checked_at || null },
    sendable: !!emailTrust?.sendable,
    blockReason: emailTrust?.block_reason || null,
  };
}

export function relevanceDisplay(relevance) {
  const score = relevance?.score ?? null;
  if (score === null) return { score: null, label: 'Not scored', tone: 'gray' };
  const s = Math.round(score);
  return { score: s, label: s >= 70 ? 'High' : s >= 40 ? 'Medium' : 'Low', tone: s >= 70 ? 'indigo' : s >= 40 ? 'blue' : 'gray' };
}

const COMPONENT_TONE = { match: 'green', partial: 'blue', mismatch: 'red', unknown: 'gray' };
/** Relevance components as rows: label, points of max, and the explanation. */
export const relevanceRows = (relevance) =>
  (relevance?.components || []).map((c) => ({ key: c.key, label: c.label, points: c.points, max: c.max, detail: c.detail, status: c.status, tone: COMPONENT_TONE[c.status] || 'gray' }));

// ------------------------------------------------------------------------------------------------ list helpers

export const SELECTION = {
  shortlisted: { label: 'Shortlisted', tone: 'indigo' },
  skipped: { label: 'Skipped', tone: 'gray' },
};

/** Status filters for a job's people. "Needs a check" = the server's gating flags (weak identity, may have left). */
export const STATUS_FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'shortlisted', label: 'Shortlisted', test: (p) => p.selection === 'shortlisted' },
  { key: 'pending', label: 'Needs review', test: (p) => p.review_status === 'pending' },
  { key: 'approved', label: 'Approved', test: (p) => p.review_status === 'approved' },
  { key: 'check', label: 'Needs a check', test: (p) => !!p.gating?.requires_acknowledgement },
  { key: 'rejected', label: 'Rejected', test: (p) => p.review_status === 'rejected' },
];
export const statusFilter = (key) => STATUS_FILTERS.find((f) => f.key === key) || STATUS_FILTERS[0];

/** The server's order (rank); without one, rejected people still go last. Never reorders by relevance alone. */
export function byServerRank(people = []) {
  return [...people].sort(
    (a, b) => Number(a.review_status === 'rejected') - Number(b.review_status === 'rejected') || (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id - b.id
  );
}

/** Toggle one id in a selection set (returns a new Set). */
export function toggleId(set, id) {
  const next = new Set(set);
  next.has(id) ? next.delete(id) : next.add(id);
  return next;
}
/** Select or clear every visible id (all of them: the server decides who an action applies to). */
export function toggleAll(set, ids) {
  const all = ids.length > 0 && ids.every((id) => set.has(id));
  const next = new Set(set);
  for (const id of ids) all ? next.delete(id) : next.add(id);
  return next;
}

// ------------------------------------------------------------------------------------------------ actions

export const BULK_ACTIONS = {
  shortlist: { label: 'Shortlist', done: 'shortlisted', run: (api, jobId, ids) => api.bulkSelection(jobId, ids, 'shortlisted') },
  skip: { label: 'Skip', done: 'marked as skipped', run: (api, jobId, ids) => api.bulkSelection(jobId, ids, 'skipped') },
  clear: { label: 'Clear shortlist', done: 'cleared', run: (api, jobId, ids) => api.bulkSelection(jobId, ids, null) },
  approve: { label: 'Approve', done: 'approved', run: (api, jobId, ids) => api.bulkReview(jobId, ids, 'approved') },
  reject: { label: 'Reject', done: 'rejected', run: (api, jobId, ids) => api.bulkReview(jobId, ids, 'rejected') },
};
export const BULK_MAX = 100; // the server's limit per request

/** Run a bulk action. Returns { action, updated, skipped, message }: skipped people keep their server reasons. */
export async function runBulk(api, jobId, action, ids) {
  const a = BULK_ACTIONS[action];
  if (!a) throw new Error(`Unknown action ${action}`);
  if (!ids.length) return { action, updated: [], skipped: [], message: 'Nobody selected' };
  if (ids.length > BULK_MAX) throw new Error(`Select up to ${BULK_MAX} people at a time`);
  const res = await a.run(api, jobId, ids);
  const updated = res.updated || [];
  const skipped = res.skipped || [];
  const message = `${updated.length} ${updated.length === 1 ? 'person' : 'people'} ${a.done}${skipped.length ? `, ${skipped.length} skipped` : ''}`;
  return { action, updated, skipped, message };
}

/**
 * Shortlist, skip or clear one person for this job. Shortlisting a gated person goes through the server's
 * acknowledgement (you're asked, with the exact reasons). Returns the server result, or null if you declined.
 */
export function setOneSelection(api, jobId, person, selection, confirm) {
  return withAcknowledgement(({ acknowledge }) => api.setSelection(jobId, person.id, selection, { acknowledge }), { name: person.full_name, action: 'shortlist', confirm });
}
/** Approve, reject or restore (pending) one person; approval of a gated person needs your acknowledgement. */
export function reviewOne(api, person, status, confirm) {
  return withAcknowledgement(({ acknowledge }) => api.review(person.id, status, { acknowledge }), { name: person.full_name, action: 'approve', confirm });
}

/** The message shown when an action fails (the server's message, with clearer wording for known codes). */
export function actionErrorMessage(err) {
  if (err?.code === 'CONTACT_REJECTED') return 'You rejected this person. Restore them before shortlisting.';
  if (err?.code === 'RATE_LIMITED') return 'Too many bulk actions in a short time. Wait a minute and try again.';
  if (err?.code === 'NOT_FOUND') return 'This person is no longer linked to this job. Reload the list.';
  return err?.message || 'Something went wrong';
}

// ------------------------------------------------------------------------------------------------ possible duplicates

const norm = (v) => (v == null || v === '' ? null : String(v).trim().toLowerCase());
const normLinkedIn = (v) => norm(v)?.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '') ?? null;
const normUrl = (v) => norm(v)?.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '') ?? null;

/**
 * Compare two contacts that share a name. Each signal is a match, a conflict (both have a value and they differ) or
 * missing (one or both have none). Identifiers that conflict mean two different people; nothing is merged here.
 */
export function compareDuplicates(a, b) {
  const signals = [
    { key: 'linkedin_url', label: 'LinkedIn profile', strong: true, norm: normLinkedIn },
    { key: 'email', label: 'Email', strong: true, norm },
    { key: 'github_username', label: 'GitHub', strong: true, norm },
    { key: 'designation', label: 'Role', norm },
    { key: 'department', label: 'Team / department', norm },
    { key: 'location', label: 'Location', norm },
  ].map((s) => {
    const x = s.norm(a?.[s.key]);
    const y = s.norm(b?.[s.key]);
    return { key: s.key, label: s.label, strong: !!s.strong, a: a?.[s.key] ?? null, b: b?.[s.key] ?? null, status: !x || !y ? 'missing' : x === y ? 'match' : 'conflict' };
  });
  const urls = (c) => new Set((c?.sources || []).map((s) => normUrl(s.source_url)).filter(Boolean));
  const ua = urls(a);
  const shared = [...urls(b)].filter((u) => ua.has(u));
  const strongConflict = signals.some((s) => s.strong && s.status === 'conflict' && s.key !== 'email');
  const strongMatch = signals.some((s) => s.strong && s.status === 'match');
  const verdict = strongMatch
    ? 'They share an identifier, so they may be the same person. Nothing is merged automatically.'
    : strongConflict
      ? 'Different LinkedIn or GitHub accounts: most likely two different people with the same name.'
      : 'Only the name matches. There isn’t enough evidence to tell whether this is one person or two.';
  return { signals, matches: signals.filter((s) => s.status === 'match'), conflicts: signals.filter((s) => s.status === 'conflict'), sharedSources: shared, verdict };
}
