import { getDb } from '../../db/connection.js';
import { followupRepository } from '../../repositories/followupRepository.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';

/**
 * Database-only follow-up bookkeeping, usable inside another transaction. It's separate from followupService so the
 * send path (sendService) can complete a follow-up in the same transaction that records its email as sent (M8.1),
 * without a circular import.
 */
export const OPEN_FOLLOWUP_STATUSES = ['pending', 'drafted', 'approved'];

/** Keep outreach.next_followup_at = earliest open follow-up. */
export async function syncNextDue(outreachId, db = getDb()) {
  const next = await db('followups').where({ outreach_id: outreachId }).whereIn('status', OPEN_FOLLOWUP_STATUSES).min({ d: 'due_date' }).first();
  await outreachRepository.update(outreachId, { next_followup_at: next?.d ?? null }, db);
}

/** Mark a follow-up done (sent | completed | skipped), with its outreach event and the next due date, using `db`. */
export async function completeFollowup({ id, outreachId, status, reason = null }, db = getDb()) {
  await followupRepository.update(id, { status, completed_at: db.fn.now(), skip_reason: status === 'skipped' ? reason || null : null }, db);
  await outreachRepository.addEvent(outreachId, `followup_${status}`, { followup_id: id, reason: reason || null }, db);
  await syncNextDue(outreachId, db);
}
