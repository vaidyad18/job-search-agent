import { getDb } from '../../../db/connection.js';
import { conflict } from '../../../utils/errors.js';
import { scoringService } from './scoringService.js';
import { gateReasons, GATE_REASONS } from './gating.js';

/**
 * Server-side enforcement of the M7.5 gating rules for one person (approve or shortlist).
 *
 * check() brings the person's identity and employment up to date, then:
 *   - not gated → [] (go ahead);
 *   - gated without acknowledge → 409 ACKNOWLEDGEMENT_REQUIRED, with the reasons;
 *   - gated with acknowledge: true → the reasons (the caller makes the change, then calls record()).
 * record() writes the acknowledgement to audit_log: the action, the reasons and the scores, never names or emails.
 */
export const approvalGate = {
  async check(contactId, { action, acknowledge = false }, db = getDb()) {
    await scoringService.ensureContacts([contactId], db);
    const c = await db('contacts').where({ id: contactId }).first('id', 'identity_confidence', 'employment_status');
    const reasons = c ? gateReasons(c) : [];
    if (reasons.length && acknowledge !== true) {
      throw conflict(`Check this person before you ${action} them: ${reasons.map((r) => GATE_REASONS[r]).join('; ')}. Send acknowledge: true to ${action} anyway.`, {
        code: 'ACKNOWLEDGEMENT_REQUIRED',
        details: { contact_id: contactId, action, reasons, identity_confidence: c.identity_confidence, employment_status: c.employment_status },
      });
    }
    return reasons.length ? { reasons, identity_confidence: c.identity_confidence, employment_status: c.employment_status } : null;
  },

  async record(contactId, action, gate, { job_id = null } = {}, db = getDb()) {
    if (!gate) return;
    await db('audit_log').insert({ entity_type: 'contact', entity_id: contactId, action: `gated_${action}_acknowledged`, changes: JSON.stringify({ ...gate, ...(job_id ? { job_id } : {}) }) });
  },
};
