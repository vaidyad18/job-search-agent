/**
 * M7.5 gating on the client. The server decides: approving or shortlisting a person with weak identity, or one who
 * may have left the company, answers 409 ACKNOWLEDGEMENT_REQUIRED. We then ask you, and only retry with
 * acknowledge: true if you say yes (the server records that in the audit log).
 */
const REASON_TEXT = {
  weak_identity: 'we may not have identified the right person (weak identity)',
  possibly_former: 'they may no longer work at the company',
  former: 'they no longer work at the company',
};

export const needsAcknowledgement = (err) => err?.code === 'ACKNOWLEDGEMENT_REQUIRED';

/** The question shown before an acknowledged approval or shortlisting. */
export function acknowledgementQuestion(err, { name, action = 'approve' } = {}) {
  const reasons = (err?.details?.reasons || []).map((r) => REASON_TEXT[r]).filter(Boolean);
  const who = name || 'this person';
  const why = reasons.length ? reasons.join(', and ') : 'their identity or employment is uncertain';
  return `Check before you ${action} ${who}: ${why}.\n\n${action === 'approve' ? 'Approve' : 'Shortlist'} anyway? This is recorded.`;
}

/**
 * Run `call({ acknowledge })`; if the server asks for an acknowledgement, ask you, and retry once if you agree.
 * `confirm(question, { error, name, action })` may return a boolean or a promise of one (the in-app dialog does).
 * Returns the result, or null when you declined.
 */
export async function withAcknowledgement(call, { name, action = 'approve', confirm = (q) => window.confirm(q) } = {}) {
  try {
    return await call({ acknowledge: false });
  } catch (err) {
    if (!needsAcknowledgement(err)) throw err;
    if (!(await confirm(acknowledgementQuestion(err, { name, action }), { error: err, name, action }))) return null;
    return call({ acknowledge: true });
  }
}

/** Why a bulk action left someone out, in words (the server's reason codes). */
export const SKIP_REASON_TEXT = {
  weak_identity: 'weak identity',
  possibly_former: 'may have left the company',
  former: 'left the company',
  rejected: 'you rejected them',
  not_linked: 'not one of this job’s people',
};

/** Each skipped person with their name and reasons in words. */
export function describeSkips(skipped = [], byId = new Map()) {
  return skipped.map((s) => ({
    contact_id: s.contact_id,
    name: byId.get(s.contact_id)?.full_name || `#${s.contact_id}`,
    reasons: (s.reasons || []).map((r) => SKIP_REASON_TEXT[r] || r),
  }));
}

/** One line about the people a bulk action skipped, each with their own reason, or null. */
export function skippedSummary(skipped = [], byId = new Map()) {
  if (!skipped.length) return null;
  const items = describeSkips(skipped, byId).map((s) => `${s.name} (${s.reasons.join(', ') || 'not changed'})`);
  return `Skipped ${skipped.length} — check them one at a time: ${items.slice(0, 5).join('; ')}${items.length > 5 ? '…' : ''}`;
}
