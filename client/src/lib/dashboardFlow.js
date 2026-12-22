/**
 * Dashboard decisions (Milestone 4), free of React for tests. Everything is derived from stored rows
 * (GET /api/dashboard/jobs, /api/dashboard/outreach, /api/followups); nothing is estimated or invented.
 */

export const todayIso = () => new Date().toLocaleDateString('en-CA');

/**
 * Where one email outreach stands:
 * - pending: draft or approved, not sent yet
 * - failed: the last send attempt definitely failed (it can be sent again from Home)
 * - unknown: a send started but its outcome is unknown — check Gmail "Sent" and resolve it (never retried automatically)
 * - sent / replied / no_response / unsuccessful: as recorded
 */
export function outreachState(row) {
  if (['draft', 'approved'].includes(row.status)) {
    if (row.last_send_status === 'sending') return 'unknown';
    if (row.last_send_status === 'failed') return 'failed';
    return 'pending';
  }
  return row.status;
}

/** A sent email whose next follow-up is due today or earlier, and no reply recorded. */
export const followupDue = (row, today = todayIso()) => ['sent', 'no_response'].includes(row.status) && !!row.next_followup_due && row.next_followup_due <= today;

export const OUTREACH_FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'sent', label: 'Sent', test: (r) => outreachState(r) === 'sent' },
  { id: 'pending', label: 'Pending', test: (r) => outreachState(r) === 'pending' },
  { id: 'failed', label: 'Failed', test: (r) => ['failed', 'unknown'].includes(outreachState(r)) },
  { id: 'replied', label: 'Replied', test: (r) => r.status === 'replied' },
  { id: 'no_response', label: 'No response', test: (r) => r.status === 'no_response' },
  { id: 'followup_due', label: 'Follow-up due', test: (r, today) => followupDue(r, today) },
];

export function filterOutreach(rows, filter, today = todayIso()) {
  const f = OUTREACH_FILTERS.find((x) => x.id === filter) || OUTREACH_FILTERS[0];
  return rows.filter((r) => f.test(r, today));
}

export function outreachCounts(rows, today = todayIso()) {
  return Object.fromEntries(OUTREACH_FILTERS.map((f) => [f.id, rows.filter((r) => f.test(r, today)).length]));
}

export const STATE_LABEL = {
  pending: ['gray', 'Not sent yet'],
  failed: ['red', 'Send failed'],
  unknown: ['amber', 'Outcome unknown'],
  sent: ['blue', 'Sent'],
  replied: ['green', 'Replied'],
  no_response: ['gray', 'No response'],
  unsuccessful: ['gray', 'Closed'],
};

/** Where a job stands, from its counts. */
export function jobStage(j) {
  if (j.replies > 0) return { tone: 'green', label: `${j.replies} repl${j.replies === 1 ? 'y' : 'ies'}` };
  if (j.followups_due > 0) return { tone: 'amber', label: 'Follow-up due' };
  if (j.emails_sent > 0) return { tone: 'blue', label: 'Waiting for replies' };
  if (j.drafts > 0) return { tone: 'indigo', label: 'Drafts to review' };
  if (j.people > 0) return { tone: 'gray', label: 'Pick recipients' };
  return { tone: 'gray', label: 'Find people' };
}

/** Where "Continue" on a job goes on Home. */
export function jobContinueUrl(j) {
  if (j.drafts > 0) return `/?job=${j.id}&step=drafts`;
  return `/?job=${j.id}`;
}

/** Sent emails still waiting on an answer: where a reply can be recorded. */
export const awaitingReply = (rows) => rows.filter((r) => ['sent', 'no_response'].includes(r.status));
export const repliedRows = (rows) => rows.filter((r) => r.status === 'replied');
