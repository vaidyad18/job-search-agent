import { getDb } from '../../db/connection.js';
import { followupRepository } from '../../repositories/followupRepository.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';
import { emailRepository } from '../../repositories/gmailRepository.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { profileService } from '../profile/profileService.js';
import { settingsService } from '../settings/settingsService.js';
import { sendTrackedEmail } from '../gmail/sendService.js';
import { syncNextDue, completeFollowup, OPEN_FOLLOWUP_STATUSES } from './followupRecording.js';
import { resolveDue, dayBounds, fromDbTime } from './schedule.js';
import { replySyncService } from '../replies/replySyncService.js';
import { encodeCursor } from '../../schemas/timeline.js';
import { generateStructured, aiConsentSatisfied } from '../../ai/index.js';
import { OUTREACH_SYSTEM, buildFacts, outreachOutput } from '../../ai/prompts/outreach.js';
import { checkClaims } from '../outreach/guardrail.js';
import { parseJsonFields } from '../../repositories/helpers.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';

const OPEN = OPEN_FOLLOWUP_STATUSES;
const parse = (f) => parseJsonFields(f, ['dismissed_flags']);

async function context(f) {
  const [job, contact, profile] = await Promise.all([jobRepository.findById(f.job_id), contactRepository.findById(f.contact_id), profileService.getFull()]);
  return { job, contact, profile, facts: buildFacts({ profile, job, contact }) };
}

function flagsFor(ctx, f) {
  if (!f.body) return [];
  const dismissed = new Set(f.dismissed_flags || []);
  return checkClaims({ subject: f.subject, body: f.body, facts: ctx.facts, skillsInProfile: ctx.profile.skills.map((s) => s.name), contextNames: [ctx.job.company_name, ctx.contact.full_name, ctx.profile.basics.full_name || ''] })
    .filter((c) => c.status === 'unsupported')
    .map((c) => ({ text: c.claim_text, dismissed: dismissed.has(c.claim_text) }));
}


export const followupService = {
  async list(q) {
    return (await followupRepository.list(q)).map(parse);
  },

  async get(id) {
    const f = parse(await followupRepository.findById(id));
    if (!f) throw notFound('Follow-up');
    const ctx = await context(f);
    const flags = flagsFor(ctx, f);
    return { ...f, flags, open_flags: flags.filter((x) => !x.dismissed).length, contact_email: ctx.contact.email };
  },

  async assertOpen(id) {
    const f = parse(await followupRepository.findById(id));
    if (!f) throw notFound('Follow-up');
    if (!OPEN.includes(f.status)) throw conflict(`This follow-up is already ${f.status}`);
    return f;
  },

  /**
   * Schedule a follow-up (a reminder; nothing is sent). One open follow-up per thread: if one is open, it is returned
   * unchanged. `source` records who scheduled it: 'you' (your own action, shown in the outreach history) or 'app'
   * (automatic, e.g. a campaign's next step, not shown). Your own scheduling must be in the future and needs an
   * approved or pending contact.
   */
  async schedule(outreachId, { due_date, due_at, tz, kind = 'followup', source = 'app' } = {}) {
    const o = await outreachRepository.findById(outreachId);
    if (!o) throw notFound('Outreach');
    if (!['sent', 'no_response'].includes(o.status)) throw badRequest('Follow-ups can be scheduled only after the first message was sent');
    if (source === 'you') {
      const contact = await contactRepository.findById(o.contact_id);
      if (contact?.review_status === 'rejected') throw conflict('You rejected this contact. Restore them before scheduling a follow-up.', { code: 'CONTACT_REJECTED' });
    }
    const { followup_interval_days } = await settingsService.get();
    // Never stack follow-ups: one open follow-up per thread at a time.
    const open = (await followupRepository.forOutreach(outreachId)).find((f) => OPEN.includes(f.status));
    if (open) return this.get(open.id);
    const due = resolveDue({ dueAt: due_at, dueDate: due_date, tz, fallbackDays: followup_interval_days, requireFuture: source === 'you' });
    const id = await getDb().transaction(async (trx) => {
      const newId = await followupRepository.create({ outreach_id: outreachId, sequence_no: await followupRepository.nextSequence(outreachId, trx), ...due, status: 'pending', kind }, trx);
      await syncNextDue(outreachId, trx);
      await outreachRepository.addEvent(outreachId, 'followup_scheduled', { followup_id: newId, due_at: due.due_at, source }, trx);
      return newId;
    });
    return this.get(id);
  },

  /** Move an open follow-up to a new time (one record; no new follow-up). The same time again changes nothing. */
  async reschedule(id, { due_at, due_date, tz }, { event = 'followup_rescheduled', requireFuture = true } = {}) {
    const f = await this.assertOpen(id);
    const due = resolveDue({ dueAt: due_at, dueDate: due_date, tz, requireFuture });
    if (due.due_at === f.due_at) return this.get(id);
    await getDb().transaction(async (trx) => {
      await followupRepository.update(id, due, trx);
      await syncNextDue(f.outreach_id, trx);
      await outreachRepository.addEvent(f.outreach_id, event, { followup_id: id, from: f.due_at, to: due.due_at }, trx);
    });
    return this.get(id);
  },

  /** Remind me later: from now, or from its due time if that is later. `days` (1–30) or `until` (a time). */
  async snooze(id, { days, until, tz }) {
    const f = await this.assertOpen(id);
    if (until) return this.reschedule(id, { due_at: until, tz }, { event: 'followup_snoozed' });
    const base = Math.max(Date.now(), fromDbTime(f.due_at)?.getTime() ?? 0);
    return this.reschedule(id, { due_at: new Date(base + days * 86_400_000), tz }, { event: 'followup_snoozed' });
  },

  /**
   * Reopen a completed or skipped follow-up (never a sent one). Only while the conversation is still waiting for a
   * reply, the contact isn't rejected, and no other follow-up is open for the thread. It needs approving again before
   * anything can be sent.
   */
  async reopen(id, { due_at, tz } = {}) {
    const f = parse(await followupRepository.findById(id));
    if (!f) throw notFound('Follow-up');
    if (OPEN.includes(f.status)) throw conflict('This follow-up is already open', { code: 'ALREADY_OPEN' });
    if (f.status === 'sent') throw conflict('A sent follow-up can’t be reopened. Schedule a new one instead.', { code: 'FOLLOWUP_SENT' });
    if (!['sent', 'no_response'].includes(f.outreach_status)) throw conflict(`The conversation is "${f.outreach_status.replace(/_/g, ' ')}", so there is nothing to follow up`, { code: 'OUTREACH_CLOSED' });
    const contact = await contactRepository.findById(f.contact_id);
    if (contact?.review_status === 'rejected') throw conflict('You rejected this contact. Restore them first.', { code: 'CONTACT_REJECTED' });
    if ((await followupRepository.forOutreach(f.outreach_id)).some((x) => x.id !== id && OPEN.includes(x.status))) {
      throw conflict('Another follow-up is already open for this conversation', { code: 'FOLLOWUP_OPEN' });
    }
    const due = due_at ? resolveDue({ dueAt: due_at, tz, requireFuture: true }) : {};
    await getDb().transaction(async (trx) => {
      await followupRepository.update(id, { status: f.body?.trim() ? 'drafted' : 'pending', completed_at: null, skip_reason: null, ...due }, trx);
      await syncNextDue(f.outreach_id, trx);
      await outreachRepository.addEvent(f.outreach_id, 'followup_reopened', { followup_id: id, from_status: f.status }, trx);
    });
    return this.get(id);
  },

  /** One page of a section (overdue | today | upcoming | completed | skipped | open), newest-relevant first. */
  async section({ section, tz, contact_id, job_id, channel, cursor, limit }) {
    const bounds = dayBounds(tz);
    const after = cursor ? { k: cursor.t, i: cursor.i } : null;
    const rows = await followupRepository.section({ section, bounds, contactId: contact_id, jobId: job_id, channel, after, limit: limit + 1 });
    const more = rows.length > limit;
    const shown = more ? rows.slice(0, limit) : rows;
    const last = shown.at(-1);
    const open = ['overdue', 'today', 'upcoming', 'open'].includes(section);
    const iso = (t) => (t ? `${String(t).replace(' ', 'T')}Z` : null);
    return {
      section,
      items: shown.map((r) => ({
        id: r.id,
        outreach_id: r.outreach_id,
        contact_id: r.contact_id,
        contact_name: r.contact_name,
        contact_rejected: r.contact_review_status === 'rejected',
        company: r.company_name,
        job: { id: r.job_id, title: r.job_title },
        channel: r.channel,
        kind: r.kind,
        sequence_no: r.sequence_no,
        status: r.status,
        outreach_status: r.outreach_status,
        due_at: iso(r.due_at),
        overdue: open && r.due_at < bounds.now,
        completed_at: iso(r.completed_at),
        last_interaction_at: iso(r.last_interaction_at),
        // M8.3: closed because the person replied (not a reason you typed: that is never returned)
        closed_by_reply: r.status === 'skipped' && r.skip_reason === 'reply',
        replied_at: iso(r.replied_at),
      })),
      next_cursor: more && last ? encodeCursor({ t: open ? last.due_at : last.done_at, r: 0, s: 1, i: last.id }) : null,
    };
  },

  async summary({ tz, contact_id, job_id } = {}) {
    return followupRepository.sectionCounts({ bounds: dayBounds(tz), contactId: contact_id, jobId: job_id });
  },

  /** AI draft of the follow-up, using the original message as context. Never sent automatically. */
  async generate(id, { tone, instructions } = {}) {
    const f = await this.assertOpen(id);
    const settings = await settingsService.get();
    if (!aiConsentSatisfied(settings)) throw new AppError(412, 'Enable "Allow sending profile and resume data to a cloud AI provider" in Settings first.', { code: 'AI_CONSENT_REQUIRED' });
    const o = await outreachRepository.findById(f.outreach_id);
    const ctx = await context(f);
    const days = Math.max(1, Math.round((Date.now() - new Date(String(o.sent_at).replace(' ', 'T') + 'Z')) / 86_400_000));
    const extra = instructions ? `\nExtra instructions: ${instructions.slice(0, 500)}` : '';
    const toneLine = `Tone: ${tone || o.tone || 'professional'}.`;
    // Follow up on the most recent message actually sent in this thread (e.g. the referral request), not just the first one.
    const lastSent = (await followupRepository.forOutreach(f.outreach_id)).filter((x) => x.status === 'sent' && x.body).at(-1);
    const prompt =
      f.kind === 'referral'
        ? `FACTS\n${ctx.facts.text}\n\nTASK\nThe recipient accepted the candidate's LinkedIn connection request (note below). Write a LinkedIn message (60-120 words) asking whether they'd be comfortable referring the candidate for the role.
Name the role and include the job posting URL if it is in the facts. Give the 2 most relevant candidate facts. Make it easy to say no. Subject null. ${toneLine}${extra}

CONNECTION NOTE:\n"""${(o.body || '').slice(0, 1000)}"""`
        : `FACTS\n${ctx.facts.text}\n\nTASK\nWrite a brief, polite follow-up (40-90 words) to the message below, sent about ${days} day(s) ago with no reply.
Channel: ${o.channel === 'email' ? 'email (subject null — it is sent as a reply in the same thread)' : 'LinkedIn message (subject null)'}. ${toneLine}
Add at most one new relevant fact from the candidate facts. No guilt-tripping, no "just bumping this".${extra}

PREVIOUS MESSAGE:\n"""${(lastSent?.body || o.body || '').slice(0, 2000)}"""`;
    const out = await generateStructured({ purpose: f.kind === 'referral' ? 'referral_request' : 'followup', system: OUTREACH_SYSTEM, prompt, schema: outreachOutput, temperature: 0.7 });
    const subject = o.channel === 'email' ? (/^re:/i.test(o.subject || '') ? o.subject : `Re: ${o.subject}`) : null;
    await followupRepository.update(id, { subject, body: out.body.trim(), status: 'drafted', dismissed_flags: '[]' });
    await outreachRepository.addEvent(f.outreach_id, 'followup_drafted', { followup_id: id });
    return this.get(id);
  },

  async edit(id, { subject, body, due_date, due_at, tz }) {
    const f = await this.assertOpen(id);
    const patch = {};
    if (body !== undefined) Object.assign(patch, { body, status: 'drafted' });
    if (subject !== undefined && f.channel === 'email') patch.subject = subject;
    if (Object.keys(patch).length) await followupRepository.update(id, patch);
    if (due_at || due_date) return this.reschedule(id, { due_at, due_date, tz });
    return this.get(id);
  },

  async dismissFlag(id, text) {
    const f = await this.assertOpen(id);
    await followupRepository.update(id, { dismissed_flags: JSON.stringify([...new Set([...(f.dismissed_flags || []), text])]) });
    await outreachRepository.addEvent(f.outreach_id, 'claim_dismissed', { claim: text, followup_id: id });
    return this.get(id);
  },

  async approve(id) {
    await this.assertOpen(id);
    const f = await this.get(id);
    if (!f.body?.trim()) throw badRequest('Write or generate the follow-up first');
    if (f.open_flags) throw new AppError(422, `Resolve ${f.open_flags} flagged claim(s) first`, { code: 'UNSUPPORTED_CLAIMS' });
    await followupRepository.update(id, { status: 'approved' });
    return this.get(id);
  },

  /** Email follow-ups: send as a reply in the original Gmail thread, through the guarded send path. */
  async send(id, { confirm_to }) {
    const f = await this.get(id);
    if (f.status !== 'approved') throw badRequest('Approve the follow-up before sending');
    if (f.channel !== 'email') throw badRequest('LinkedIn follow-ups are sent manually — use "Mark as sent"');
    if (!confirm_to || confirm_to.toLowerCase() !== String(f.contact_email).toLowerCase()) throw badRequest('Send confirmation does not match the recipient', { code: 'CONFIRMATION_MISMATCH' });
    const o = await outreachRepository.findById(f.outreach_id);
    const first = await emailRepository.lastSentForOutreach(o.id);
    // M8.3: with reply detection on, check the thread first. A new reply (or a message awaiting your review) stops this
    // send with 409 before anything is reserved or sent; a confirmed reply also closes the follow-up.
    await replySyncService.preSendCheck(o.id, first?.gmail_thread_id);
    // M8.1: the follow-up is completed in the same transaction that records its email as sent.
    await sendTrackedEmail({
      outreach: o,
      followupId: id,
      subject: f.subject,
      body: f.body,
      idempotencyKey: `followup:${id}`,
      threadId: first?.gmail_thread_id ?? null,
      onSent: (trx) => completeFollowup({ id, outreachId: f.outreach_id, status: 'sent' }, trx),
    });
    return this.get(id);
  },

  /** sent (LinkedIn, sent manually) | completed (handled some other way) | skipped */
  async markDone(id, status, { reason } = {}) {
    const f = await this.assertOpen(id);
    if (status === 'sent' && f.channel === 'email' && !(await getDb()('email_messages').where({ followup_id: id, status: 'sent' }).first())) {
      throw badRequest('Email follow-ups are marked sent automatically when sent through Gmail');
    }
    await getDb().transaction((trx) => completeFollowup({ id, outreachId: f.outreach_id, status, reason }, trx));
    return this.get(id);
  },
};

export { syncNextDue };
