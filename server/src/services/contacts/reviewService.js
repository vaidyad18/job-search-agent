import { getDb } from '../../db/connection.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { contactService } from './contactService.js';
import { approvalGate } from './scoring/approvalGate.js';
import { scoringService } from './scoring/scoringService.js';
import { gateReasons, GATE_REASONS } from './scoring/gating.js';

/**
 * M7.5 review actions with gating enforced on the server:
 *  - review(): approve / reject / reset one person (approval of a gated person needs acknowledge: true);
 *  - bulkReview(): the same for several of a job's people; bulk approval skips gated people (and says why);
 *  - setSelection() / bulkSelection(): the per-job shortlist (shortlisted | skipped | null), gated the same way;
 *  - markEmployment(): your "still works here" / "left the company" mark, which outranks automated evidence.
 * Every acknowledged gated action and every employment mark is written to audit_log (no names or emails).
 */
const BULK_MAX = 100;

async function linkedIds(jobId, ids, db) {
  if (!(await db('jobs').where({ id: jobId }).first('id'))) throw notFound('Job');
  return new Set(await db('job_contacts').where({ job_id: jobId }).whereIn('contact_id', ids).pluck('contact_id'));
}

export const reviewService = {
  /** One person. Approving a gated person without acknowledge → 409 ACKNOWLEDGEMENT_REQUIRED. */
  review(contactId, { review_status, acknowledge = false }) {
    return contactService.update(contactId, { review_status, acknowledge });
  },

  async bulkReview(jobId, { contact_ids, review_status }, db = getDb()) {
    const ids = [...new Set(contact_ids)].slice(0, BULK_MAX);
    const linked = await linkedIds(jobId, ids, db);
    await scoringService.ensureContacts([...linked], db);
    const rows = await db('contacts').whereIn('id', [...linked]).select('id', 'review_status', 'identity_confidence', 'employment_status');
    const byId = new Map(rows.map((r) => [r.id, r]));
    const updated = [];
    const skipped = [];
    for (const id of ids) {
      const c = byId.get(id);
      if (!c) {
        skipped.push({ contact_id: id, reasons: ['not_linked'], messages: ['Not one of this job’s people'] });
        continue;
      }
      // Approving in bulk never restores someone you rejected (do that one at a time), and skips gated people.
      const reasons = review_status !== 'approved' ? [] : c.review_status === 'rejected' ? ['rejected'] : gateReasons(c);
      if (reasons.length) {
        skipped.push({ contact_id: id, reasons, messages: reasons.map((r) => GATE_REASONS[r] || 'You rejected this person') });
        continue;
      }
      if (c.review_status !== review_status) await contactService.update(id, { review_status });
      updated.push(id);
    }
    return { review_status, updated, skipped };
  },

  /** Shortlist / skip one of a job's people. Shortlisting a gated or rejected person is refused unless acknowledged / allowed. */
  async setSelection(jobId, contactId, { selection, acknowledge = false }, db = getDb()) {
    const linked = await linkedIds(jobId, [contactId], db);
    if (!linked.has(contactId)) throw notFound('This contact is not linked to the job');
    let gate = null;
    if (selection === 'shortlisted') {
      const c = await db('contacts').where({ id: contactId }).first('review_status');
      if (c.review_status === 'rejected') throw badRequest('You rejected this person; restore them before shortlisting', { code: 'CONTACT_REJECTED' });
      gate = await approvalGate.check(contactId, { action: 'shortlist', acknowledge }, db);
    }
    await db.transaction(async (trx) => {
      await trx('job_contacts').where({ job_id: jobId, contact_id: contactId }).update({ selection: selection ?? null, selection_updated_at: new Date().toISOString() });
      await approvalGate.record(contactId, 'shortlist', gate, { job_id: jobId }, trx);
    });
    return { job_id: jobId, contact_id: contactId, selection: selection ?? null };
  },

  async bulkSelection(jobId, { contact_ids, selection }, db = getDb()) {
    const ids = [...new Set(contact_ids)].slice(0, BULK_MAX);
    const linked = await linkedIds(jobId, ids, db);
    await scoringService.ensureContacts([...linked], db);
    const rows = await db('contacts').whereIn('id', [...linked]).select('id', 'review_status', 'identity_confidence', 'employment_status');
    const byId = new Map(rows.map((r) => [r.id, r]));
    const updated = [];
    const skipped = [];
    for (const id of ids) {
      const c = byId.get(id);
      if (!c) {
        skipped.push({ contact_id: id, reasons: ['not_linked'], messages: ['Not one of this job’s people'] });
        continue;
      }
      if (selection === 'shortlisted') {
        const reasons = c.review_status === 'rejected' ? ['rejected'] : gateReasons(c);
        if (reasons.length) {
          skipped.push({ contact_id: id, reasons, messages: reasons.map((r) => GATE_REASONS[r] || 'You rejected this person') });
          continue;
        }
      }
      updated.push(id);
    }
    if (updated.length) await db('job_contacts').where({ job_id: jobId }).whereIn('contact_id', updated).update({ selection: selection ?? null, selection_updated_at: new Date().toISOString() });
    return { selection: selection ?? null, updated, skipped };
  },

  /** Your employment mark: 'current' | 'former' | null (clear). Always wins over automated evidence. */
  async markEmployment(contactId, { status }, db = getDb()) {
    const c = await db('contacts').where({ id: contactId }).first('id', 'employment_user_status');
    if (!c) throw notFound('Contact');
    await db.transaction(async (trx) => {
      await trx('contacts').where({ id: contactId }).update({ employment_user_status: status ?? null, employment_user_marked_at: status ? new Date().toISOString() : null, updated_at: trx.fn.now() });
      await trx('audit_log').insert({ entity_type: 'contact', entity_id: contactId, action: 'employment_marked', changes: JSON.stringify({ from: c.employment_user_status || null, to: status ?? null }) });
      await scoringService.refreshContact(contactId, trx);
    });
    return contactService.get(contactId);
  },
};
