import { getDb } from '../../db/connection.js';
import { gmailService } from './gmailService.js';
import { buildMime, gmailSend } from '../../integrations/google.js';
import { emailRepository } from '../../repositories/gmailRepository.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { followupRepository } from '../../repositories/followupRepository.js';
import { settingsService } from '../settings/settingsService.js';
import { emailEligibility } from '../contacts/contactService.js';
import { completeFollowup, OPEN_FOLLOWUP_STATUSES } from '../followups/followupRecording.js';
import { resolveDue } from '../followups/schedule.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';
import { emailSendingEnabled } from './sendingSwitch.js';

/**
 * The single path through which any email leaves the app.
 * 1. Re-checks eligibility.  2. Inside one DB transaction: enforces the daily limit and reserves a unique
 * idempotency key (row status "sending").  3. Calls Gmail.  4. Records success, or a definite failure
 * (key released so the user can retry), or an unknown outcome (row stays "sending" — never auto-retried).
 *
 * M8.1: after Gmail confirms success, the email row becomes "sent" in ONE database transaction together with
 * everything the caller records about it (`onSent(trx, res)`: the outreach status, its "sent" event, the first
 * follow-up, or the follow-up's completion). Gmail itself is outside that transaction: if the database can't record
 * a send Gmail accepted, everything is rolled back, the row stays "sending" (outcome needs your check, never retried
 * automatically) and the call fails with SEND_RECORDING_FAILED. You then resolve it, as for an unknown outcome.
 */
export async function sendTrackedEmail({ outreach, followupId = null, subject, body, idempotencyKey, threadId = null, onSent = null }) {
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

  let res;
  try {
    res = await gmailSend(accessToken, buildMime({ from, to: contact.email, subject, body }), threadId);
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

  // Gmail accepted the email. Record it, and what the caller records about it, all or nothing.
  try {
    await getDb().transaction(async (trx) => {
      await emailRepository.update(emailId, { status: 'sent', gmail_message_id: res.id, gmail_thread_id: res.threadId, sent_at: trx.fn.now() }, trx);
      if (onSent) await onSent(trx, res);
    });
  } catch (err) {
    logger.error({ emailId }, 'Gmail accepted the email but recording it failed');
    // Keep the row "sending" (needs your check). Never retried automatically; the idempotency key blocks a resend.
    await emailRepository.update(emailId, { gmail_message_id: res.id, gmail_thread_id: res.threadId, error: 'Gmail accepted this email but the app could not record it. Check Gmail "Sent" and resolve it.' }).catch(() => {});
    throw new AppError(500, 'Gmail accepted the email, but the app could not record it. Nothing will be resent. Check Gmail "Sent" and resolve it on the message page.', { code: 'SEND_RECORDING_FAILED', details: { email_id: emailId } });
  }
  return { emailId, ...res };
}

/** The initial email of an outreach was sent: status, "sent" event (at most one per outreach) and the first follow-up. */
async function recordInitialSent(outreachId, gmail, followupIntervalDays, trx) {
  // M8.2: the first follow-up is a reminder due `followup_interval_days` after the send, at the same time of day.
  const due = resolveDue({ fallbackDays: followupIntervalDays });
  await outreachRepository.update(outreachId, { status: 'sent', sent_at: trx.fn.now(), next_followup_at: due.due_date }, trx);
  await outreachRepository.addEvent(outreachId, 'sent', gmail, trx);
  await followupRepository.create({ outreach_id: outreachId, sequence_no: await followupRepository.nextSequence(outreachId, trx), ...due, status: 'pending' }, trx);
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

    const { followup_interval_days } = await settingsService.get();
    const res = await sendTrackedEmail({
      outreach: o,
      subject: o.subject,
      body: o.body,
      idempotencyKey: `outreach:${o.id}:initial`,
      onSent: (trx, r) => recordInitialSent(o.id, { gmail_message_id: r.id, gmail_thread_id: r.threadId }, followup_interval_days, trx),
    });
    return { sent: true, gmail_message_id: res.id, gmail_thread_id: res.threadId };
  },

  /** Resolve an email stuck in "sending" (unknown outcome) after the user checked Gmail. */
  async resolveUnknown(outreachId, { email_id, outcome }) {
    const { followup_interval_days } = await settingsService.get();
    // M8.1: your resolution is recorded all or nothing, like a confirmed send. The "still pending" check is inside the
    // transaction, so a second resolution of the same email (e.g. a double click) finds it resolved and changes nothing.
    await getDb().transaction(async (trx) => {
      const e = await emailRepository.findById(email_id, trx);
      if (!e || e.outreach_id !== outreachId || e.status !== 'sending') throw notFound('Pending email');
      // Gmail returned a message id for this email, so it was sent: it can't be marked "not sent", which would release
      // its idempotency key and let the same email be sent again.
      if (outcome === 'not_sent' && e.gmail_message_id) {
        throw conflict('Gmail confirmed this email was sent, so it can’t be marked as not sent. Choose “It was sent” to record it.', { code: 'GMAIL_CONFIRMED_SENT' });
      }
      const o = await outreachRepository.findById(outreachId, trx);
      if (outcome === 'not_sent') {
        await emailRepository.update(e.id, { status: 'failed', idempotency_key: `${e.idempotency_key}:failed:${e.id}`, error: 'Marked as not sent by you' }, trx);
      } else {
        await emailRepository.update(e.id, { status: 'sent', sent_at: trx.fn.now(), error: e.gmail_message_id ? 'Marked as sent by you' : 'Marked as sent by you (Gmail ids unknown)' }, trx);
        if (!e.followup_id && o.status !== 'sent') {
          await recordInitialSent(o.id, { gmail_message_id: e.gmail_message_id ?? null, gmail_thread_id: e.gmail_thread_id ?? null, resolved_by_you: true }, followup_interval_days, trx);
        }
        // An email follow-up you confirmed as sent is completed with it, so its state matches the send.
        if (e.followup_id) {
          const f = await trx('followups').where({ id: e.followup_id }).first('id', 'status');
          if (f && OPEN_FOLLOWUP_STATUSES.includes(f.status)) await completeFollowup({ id: f.id, outreachId, status: 'sent' }, trx);
        }
      }
      await outreachRepository.addEvent(outreachId, 'send_resolved', { email_id, outcome }, trx);
    });
    return emailRepository.forOutreach(outreachId);
  },
};
