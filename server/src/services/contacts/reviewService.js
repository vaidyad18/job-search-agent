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
const SKIP_MESSAGES = { not_linked: 'Not one of this job’s people', rejected: 'You rejected this person' };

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
    const updated = [];
    const skipped = [];
    const skip = (id, reasons) => skipped.push({ contact_id: id, reasons, messages: reasons.map((r) => GATE_REASONS[r] || SKIP_MESSAGES[r]) });
    for (const id of ids) {
      if (!linked.has(id)) {
        skip(id, ['not_linked']);
        continue;
      }
      // Each person is checked and written in one transaction (contactService.update): approving in bulk never restores
      // someone you rejected and never passes a gated person, even if their evidence changed a moment ago.
      try {
        const c = await db('contacts').where({ id }).first('review_status');
        // Already in this status: nothing to write (as for one person; an earlier approval is not re-gated, M7.7).
        if (c.review_status !== review_status) await contactService.update(id, { review_status }, { refuseRejected: review_status === 'approved' });
        updated.push(id);
      } catch (err) {
        if (err.code === 'ACKNOWLEDGEMENT_REQUIRED') skip(id, err.details.reasons);
        else if (err.code === 'CONTACT_REJECTED') skip(id, ['rejected']);
        else throw err;
      }
    }
    return { review_status, updated, skipped };
  },

  /** Shortlist / skip one of a job's people. Shortlisting a gated or rejected person is refused unless acknowledged / allowed. */
  async setSelection(jobId, contactId, { selection, acknowledge = false }, db = getDb()) {
    // Checked and written in one transaction (M7.7), so a change in between can't slip a gated person through.
    await db.transaction(async (trx) => {
      const linked = await linkedIds(jobId, [contactId], trx);
      if (!linked.has(contactId)) throw notFound('This contact is not linked to the job');
      if (selection === 'shortlisted') {
        const c = await trx('contacts').where({ id: contactId }).first('review_status');
        if (c.review_status === 'rejected') throw badRequest('You rejected this person; restore them before shortlisting', { code: 'CONTACT_REJECTED' });
      }
      // Repeating the same choice changes nothing: no second check, no second audit row (M7.7).
      const link = await trx('job_contacts').where({ job_id: jobId, contact_id: contactId }).first('selection');
      if ((link.selection ?? null) === (selection ?? null)) return;
      const gate = selection === 'shortlisted' ? await approvalGate.check(contactId, { action: 'shortlist', acknowledge }, trx) : null;
      await trx('job_contacts').where({ job_id: jobId, contact_id: contactId }).update({ selection: selection ?? null, selection_updated_at: new Date().toISOString() });
      await approvalGate.record(contactId, 'shortlist', gate, { job_id: jobId }, trx);
    });
    return { job_id: jobId, contact_id: contactId, selection: selection ?? null };
  },

  async bulkSelection(jobId, { contact_ids, selection }, db = getDb()) {
    const ids = [...new Set(contact_ids)].slice(0, BULK_MAX);
    // One transaction: who is gated or rejected is read in the same transaction that writes the shortlist (M7.7).
    return db.transaction(async (trx) => {
      const linked = await linkedIds(jobId, ids, trx);
      await scoringService.ensureContacts([...linked], trx);
      const rows = await trx('contacts').whereIn('id', [...linked]).select('id', 'review_status', 'identity_confidence', 'employment_status');
      const byId = new Map(rows.map((r) => [r.id, r]));
      const updated = [];
      const skipped = [];
      for (const id of ids) {
        const c = byId.get(id);
        const reasons = !c ? ['not_linked'] : selection !== 'shortlisted' ? [] : c.review_status === 'rejected' ? ['rejected'] : gateReasons(c);
        if (reasons.length) skipped.push({ contact_id: id, reasons, messages: reasons.map((r) => GATE_REASONS[r] || SKIP_MESSAGES[r]) });
        else updated.push(id);
      }
      if (updated.length) await trx('job_contacts').where({ job_id: jobId }).whereIn('contact_id', updated).update({ selection: selection ?? null, selection_updated_at: new Date().toISOString() });
      return { selection: selection ?? null, updated, skipped };
    });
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
