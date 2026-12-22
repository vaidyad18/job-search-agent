import { getDb } from '../../db/connection.js';
import { gmailService } from './gmailService.js';
import { buildMime, gmailSend } from '../../integrations/google.js';
import { emailRepository } from '../../repositories/gmailRepository.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { followupRepository, addDays } from '../../repositories/followupRepository.js';
import { settingsService } from '../settings/settingsService.js';
import { emailEligibility } from '../contacts/contactService.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';
import { emailSendingEnabled } from './sendingSwitch.js';

/**
 * The single path through which any email leaves the app.
 * 1. Re-checks eligibility.  2. Inside one DB transaction: enforces the daily limit and reserves a unique
 * idempotency key (row status "sending").  3. Calls Gmail.  4. Records success, or a definite failure
 * (key released so the user can retry), or an unknown outcome (row stays "sending" — never auto-retried).
 */
export async function sendTrackedEmail({ outreach, followupId = null, subject, body, idempotencyKey, threadId = null }) {
  // Checked first: with sending off, nothing is reserved, recorded or sent.
  if (!emailSendingEnabled()) {
    throw new AppError(503, 'Email sending is turned off on this server (EMAIL_SENDING=disabled). Nothing was sent.', { code: 'EMAIL_SENDING_DISABLED' });
  }
  const contact = await contactRepository.findById(outreach.contact_id);
  const elig = emailEligibility(contact);
  if (!elig.can_email) throw new AppError(422, `Can't email this contact: ${elig.email_block_reason}`, { code: 'CONTACT_NOT_ELIGIBLE' });
  if (!subject?.trim() || !body?.trim()) throw badRequest('Subject and body are required');

  const accessToken = await gmailService.getAccessToken(); // fail fast if not connected, before reserving
  const from = await gmailService.accountEmail();
  const { daily_send_limit } = await settingsService.get();

  const emailId = await getDb().transaction(async (trx) => {
    const existing = await emailRepository.findByKey(idempotencyKey, trx);
    if (existing?.status === 'sent') throw conflict('This email was already sent', { code: 'ALREADY_SENT' });
    if (existing?.status === 'sending') throw conflict('This email is already being sent, or its result is unknown. Check Gmail "Sent" and resolve it.', { code: 'SEND_IN_PROGRESS' });
    const today = await emailRepository.countToday(trx);
    if (today >= daily_send_limit) throw new AppError(429, `Daily sending limit reached (${daily_send_limit}). Change it in Settings or send tomorrow.`, { code: 'DAILY_LIMIT_REACHED' });
    return emailRepository.reserve({ outreach_id: outreach.id, followup_id: followupId, idempotency_key: idempotencyKey, to_email: contact.email, from_email: from, subject, body }, trx);
  });

  try {
    const res = await gmailSend(accessToken, buildMime({ from, to: contact.email, subject, body }), threadId);
    await emailRepository.update(emailId, { status: 'sent', gmail_message_id: res.id, gmail_thread_id: res.threadId, sent_at: getDb().fn.now() });
    return { emailId, ...res };
  } catch (err) {
    if (err.details?.outcome === 'not_sent') {
      await emailRepository.update(emailId, { status: 'failed', error: err.message.slice(0, 1000), idempotency_key: `${idempotencyKey}:failed:${emailId}` });
    } else {
      await emailRepository.update(emailId, { error: err.message.slice(0, 1000) });
      logger.warn({ emailId }, 'Gmail send outcome unknown');
    }
    await outreachRepository.addEvent(outreach.id, 'send_failed', { outcome: err.details?.outcome ?? 'unknown', error: err.message, followup_id: followupId });
    throw err;
  }
}

export const sendService = {
  /** Send an approved email outreach. `confirm_to` must equal the recipient — an explicit, per-send confirmation. */
  async sendOutreach(outreachId, { confirm_to }) {
    const o = await outreachRepository.findById(outreachId);
    if (!o) throw notFound('Outreach');
    if (o.channel !== 'email') throw badRequest('LinkedIn messages are sent manually from LinkedIn');
    if (o.status === 'sent' || o.sent_at) throw conflict('This email was already sent', { code: 'ALREADY_SENT' });
    if (o.status !== 'approved') throw badRequest('Approve the message before sending');
    if (!confirm_to || confirm_to.toLowerCase() !== String(o.contact_email).toLowerCase()) throw badRequest('Send confirmation does not match the recipient', { code: 'CONFIRMATION_MISMATCH' });
    if (await outreachRepository.openClaimCount(o.current_version_id)) throw new AppError(422, 'Resolve flagged claims first', { code: 'UNSUPPORTED_CLAIMS' });

    const res = await sendTrackedEmail({ outreach: o, subject: o.subject, body: o.body, idempotencyKey: `outreach:${o.id}:initial` });
    const { followup_interval_days } = await settingsService.get();
    const due = addDays(followup_interval_days);
    await getDb().transaction(async (trx) => {
      await outreachRepository.update(o.id, { status: 'sent', sent_at: trx.fn.now(), next_followup_at: due }, trx);
      await outreachRepository.addEvent(o.id, 'sent', { gmail_message_id: res.id, gmail_thread_id: res.threadId }, trx);
      await followupRepository.create({ outreach_id: o.id, sequence_no: await followupRepository.nextSequence(o.id, trx), due_date: due, status: 'pending' }, trx);
    });
    return { sent: true, gmail_message_id: res.id, gmail_thread_id: res.threadId };
  },

  /** Resolve an email stuck in "sending" (unknown outcome) after the user checked Gmail. */
  async resolveUnknown(outreachId, { email_id, outcome }) {
    const e = await emailRepository.findById(email_id);
    if (!e || e.outreach_id !== outreachId || e.status !== 'sending') throw notFound('Pending email');
    const o = await outreachRepository.findById(outreachId);
    if (outcome === 'not_sent') {
      await emailRepository.update(e.id, { status: 'failed', idempotency_key: `${e.idempotency_key}:failed:${e.id}`, error: 'Marked as not sent by you' });
    } else {
      await emailRepository.update(e.id, { status: 'sent', sent_at: getDb().fn.now(), error: 'Marked as sent by you (Gmail ids unknown)' });
      if (!e.followup_id && o.status !== 'sent') {
        const { followup_interval_days } = await settingsService.get();
        const due = addDays(followup_interval_days);
        await outreachRepository.update(o.id, { status: 'sent', sent_at: getDb().fn.now(), next_followup_at: due });
        await followupRepository.create({ outreach_id: o.id, sequence_no: await followupRepository.nextSequence(o.id), due_date: due, status: 'pending' });
      }
    }
    await outreachRepository.addEvent(outreachId, 'send_resolved', { email_id, outcome });
    return emailRepository.forOutreach(outreachId);
  },
};
