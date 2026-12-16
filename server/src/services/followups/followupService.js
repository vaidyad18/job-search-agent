import { getDb } from '../../db/connection.js';
import { followupRepository, addDays } from '../../repositories/followupRepository.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';
import { emailRepository } from '../../repositories/gmailRepository.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { profileService } from '../profile/profileService.js';
import { settingsService } from '../settings/settingsService.js';
import { sendTrackedEmail } from '../gmail/sendService.js';
import { generateStructured, aiConsentSatisfied } from '../../ai/index.js';
import { OUTREACH_SYSTEM, buildFacts, outreachOutput } from '../../ai/prompts/outreach.js';
import { checkClaims } from '../outreach/guardrail.js';
import { parseJsonFields } from '../../repositories/helpers.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';

const OPEN = ['pending', 'drafted', 'approved'];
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

/** Keep outreach.next_followup_at = earliest open follow-up. */
async function syncNextDue(outreachId, db = getDb()) {
  const next = await db('followups').where({ outreach_id: outreachId }).whereIn('status', OPEN).min({ d: 'due_date' }).first();
  await outreachRepository.update(outreachId, { next_followup_at: next?.d ?? null }, db);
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

  /** Schedule a follow-up manually (e.g. another one after the first). */
  async schedule(outreachId, { due_date, kind = 'followup' } = {}) {
    const o = await outreachRepository.findById(outreachId);
    if (!o) throw notFound('Outreach');
    if (!['sent', 'no_response'].includes(o.status)) throw badRequest('Follow-ups can be scheduled only after the first message was sent');
    const { followup_interval_days } = await settingsService.get();
    // Never stack follow-ups: one open follow-up per thread at a time.
    const open = (await followupRepository.forOutreach(outreachId)).find((f) => OPEN.includes(f.status));
    if (open) return this.get(open.id);
    const id = await followupRepository.create({ outreach_id: outreachId, sequence_no: await followupRepository.nextSequence(outreachId), due_date: due_date || addDays(followup_interval_days), status: 'pending', kind });
    await syncNextDue(outreachId);
    await outreachRepository.addEvent(outreachId, 'followup_scheduled', { followup_id: id, due_date });
    return this.get(id);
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

  async edit(id, { subject, body, due_date }) {
    const f = await this.assertOpen(id);
    const patch = {};
    if (body !== undefined) Object.assign(patch, { body, status: 'drafted' });
    if (subject !== undefined && f.channel === 'email') patch.subject = subject;
    if (due_date) patch.due_date = due_date;
    await followupRepository.update(id, patch);
    if (due_date) await syncNextDue(f.outreach_id);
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
    await sendTrackedEmail({ outreach: o, followupId: id, subject: f.subject, body: f.body, idempotencyKey: `followup:${id}`, threadId: first?.gmail_thread_id ?? null });
    return this.markDone(id, 'sent');
  },

  /** sent (LinkedIn, sent manually) | completed (handled some other way) | skipped */
  async markDone(id, status, { reason } = {}) {
    const f = await this.assertOpen(id);
    if (status === 'sent' && f.channel === 'email' && !(await getDb()('email_messages').where({ followup_id: id, status: 'sent' }).first())) {
      throw badRequest('Email follow-ups are marked sent automatically when sent through Gmail');
    }
    await getDb().transaction(async (trx) => {
      await followupRepository.update(id, { status, completed_at: trx.fn.now(), skip_reason: status === 'skipped' ? reason || null : null }, trx);
      await outreachRepository.addEvent(f.outreach_id, `followup_${status}`, { followup_id: id, reason: reason || null }, trx);
      await syncNextDue(f.outreach_id, trx);
    });
    return this.get(id);
  },
};

export { syncNextDue };
