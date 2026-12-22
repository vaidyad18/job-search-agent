import { IDENTITY_WEAK_BELOW } from './identity.js';

/**
 * Gating (M7.5, approved): a high relevance score can never make up for doubtful identity or employment.
 *
 *  - Weak identity: identity confidence below 40. A team inbox has no identity score and is not gated by it.
 *  - Possibly former or former employees.
 * Gated people are skipped by bulk approve and bulk shortlist. Approving or shortlisting one of them individually
 * needs an explicit acknowledgement, which is written to audit_log. Enforced on the server.
 *
 * Ranking order for a job: identity reliability first (solid before weak), employment second (current, unknown,
 * possibly former, former), job relevance third.
 */
export const GATE_REASONS = {
  weak_identity: `Weak identity (confidence below ${IDENTITY_WEAK_BELOW}): we may not have the right person`,
  possibly_former: 'May no longer work at the company',
  former: 'No longer works at the company',
};
const EMPLOYMENT_ORDER = { current: 0, unknown: 1, possibly_former: 2, former: 3 };

export const isWeakIdentity = (c) => c.identity_confidence !== null && c.identity_confidence !== undefined && c.identity_confidence < IDENTITY_WEAK_BELOW;

/** Why this person is gated (empty list = not gated). */
export function gateReasons(c) {
  const reasons = [];
  if (isWeakIdentity(c)) reasons.push('weak_identity');
  if (c.employment_status === 'possibly_former' || c.employment_status === 'former') reasons.push(c.employment_status);
  return reasons;
}

export function gating(c) {
  const reasons = gateReasons(c);
  return { bulk_allowed: reasons.length === 0, requires_acknowledgement: reasons.length > 0, reasons, messages: reasons.map((r) => GATE_REASONS[r]) };
}

/**
 * Sort a job's people: people you rejected last; then identity tier, employment, relevance (then name and id, for a
 * stable order).
 */
export function rankForJob(people) {
  return [...people].sort(
    (a, b) =>
      Number(a.review_status === 'rejected') - Number(b.review_status === 'rejected') ||
      Number(isWeakIdentity(a)) - Number(isWeakIdentity(b)) ||
      (EMPLOYMENT_ORDER[a.employment_status] ?? 1) - (EMPLOYMENT_ORDER[b.employment_status] ?? 1) ||
      (b.relevance_score ?? 0) - (a.relevance_score ?? 0) ||
      String(a.full_name || '').localeCompare(String(b.full_name || '')) ||
      a.id - b.id
  );
}

/**
 * M7.7 stale-approval warning: the gating reasons that apply to someone right now, or null. Shown on the campaign
 * and sending screens for people approved or shortlisted before their identity or employment changed. Information
 * only: it never revokes an approval and never blocks drafting or sending (those keep their own safeguards).
 */
export function needsCheck(c) {
  const reasons = c ? gateReasons(c) : [];
  return reasons.length ? { reasons, messages: reasons.map((r) => GATE_REASONS[r]) } : null;
}

