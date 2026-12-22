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
 * Returns the result, or null when you declined.
 */
export async function withAcknowledgement(call, { name, action = 'approve', confirm = (q) => window.confirm(q) } = {}) {
  try {
    return await call({ acknowledge: false });
  } catch (err) {
    if (!needsAcknowledgement(err)) throw err;
    if (!confirm(acknowledgementQuestion(err, { name, action }))) return null;
    return call({ acknowledge: true });
  }
}

/** One line about the people a bulk action skipped (gated or not linked), or null. */
export function skippedSummary(skipped = [], byId = new Map()) {
  if (!skipped.length) return null;
  const names = skipped.map((s) => byId.get(s.contact_id)?.full_name || `#${s.contact_id}`);
  return `Skipped ${skipped.length} (needs your individual check: weak identity or may have left the company): ${names.slice(0, 5).join(', ')}${names.length > 5 ? '…' : ''}`;
}
