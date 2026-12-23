import { getDb } from '../../db/connection.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { profileService } from '../profile/profileService.js';
import { settingsService } from '../settings/settingsService.js';
import { contactService } from '../contacts/contactService.js';
import { scoringService } from '../contacts/scoring/scoringService.js';
import { needsCheck } from '../contacts/scoring/gating.js';
import { generateStructured, getAiProvider, aiConsentSatisfied } from '../../ai/index.js';
import { OUTREACH_SYSTEM, OUTREACH_PROMPT_VERSION, MESSAGE_SPECS, buildFacts, buildOutreachPrompt, outreachOutput } from '../../ai/prompts/outreach.js';
import { checkClaims, lintMessage } from './guardrail.js';
import { emailRepository } from '../../repositories/gmailRepository.js';
import { followupRepository } from '../../repositories/followupRepository.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';

const EDITABLE = ['draft', 'approved'];
/** LinkedIn invitation-note limit from settings (200 for free accounts, 300 for Premium). */
async function noteLimit(messageType) {
  if (messageType !== 'linkedin_connection') return MESSAGE_SPECS[messageType]?.maxChars ?? null;
  return (await settingsService.get()).linkedin_note_limit;
}

async function loadContext(jobId, contactId) {
  const [job, contact, profile] = await Promise.all([jobRepository.findById(jobId), contactRepository.findById(contactId), profileService.getFull()]);
  if (!job) throw notFound('Job');
  if (!contact) throw notFound('Contact');
  if (contact.company_id !== job.company_id) throw badRequest('Contact does not work at this job’s company');
  return { job, contact, profile, facts: buildFacts({ profile, job, contact }) };
}

function runGuardrail(ctx, { subject, body, aiClaims }) {
  return checkClaims({
    subject,
    body,
    facts: ctx.facts,
    aiClaims,
    skillsInProfile: ctx.profile.skills.map((s) => s.name),
    contextNames: [ctx.job.company_name, ctx.contact.full_name, ctx.profile.basics.full_name || ''],
  });
}

async function saveVersion(trx, outreachId, { subject, body, origin, tone, model, claims }) {
  const versionId = await outreachRepository.addVersion({ outreach_id: outreachId, subject, body, origin, tone, model, prompt_version: origin === 'edit' ? null : OUTREACH_PROMPT_VERSION }, trx);
  await outreachRepository.addClaims(claims.map((c) => ({ ...c, version_id: versionId })), trx);
  return versionId;
}

async function aiGenerate(ctx, { channel, messageType, tone, instructions, previous }) {
  const settings = await settingsService.get();
  if (!aiConsentSatisfied(settings)) throw new AppError(412, 'Enable "Allow sending profile and resume data to a cloud AI provider" in Settings to generate messages.', { code: 'AI_CONSENT_REQUIRED' });
  if (!ctx.profile.basics.full_name && !ctx.profile.experiences.length && !ctx.profile.projects.length) {
    throw badRequest('Your profile is empty. Add your experience or projects first — messages are written only from your profile.', { code: 'PROFILE_EMPTY' });
  }
  const out = await generateStructured({
    purpose: `outreach_${messageType}`,
    system: OUTREACH_SYSTEM,
    prompt: buildOutreachPrompt({ facts: ctx.facts, channel, messageType, tone, instructions, previous, maxChars: await noteLimit(messageType) }),
    schema: outreachOutput,
    temperature: 0.7,
  });
  let body = out.body.trim();
  if (settings.signature && channel === 'email' && !body.includes(settings.signature.trim().split('\n')[0])) body = `${body}\n\n${settings.signature.trim()}`;
  return { subject: channel === 'email' ? out.subject : null, body, aiClaims: out.claims, model: getAiProvider().model };
}

export const outreachService = {
  list: (q) => outreachRepository.list(q),

  async get(id) {
    const o = await outreachRepository.findById(id);
    if (!o) throw notFound('Outreach');
    await scoringService.ensureContacts([o.contact_id]); // so the needs-check warning reflects current evidence
    const [versions, events, others, contact, emails, followups] = await Promise.all([
      outreachRepository.versions(id),
      outreachRepository.events(id),
      outreachRepository.otherForContact(o.contact_id, o.job_id),
      contactRepository.findById(o.contact_id),
      emailRepository.forOutreach(id),
      followupRepository.forOutreach(id),
    ]);
    const claims = o.current_version_id ? await outreachRepository.claims(o.current_version_id) : [];
    const spec = MESSAGE_SPECS[o.message_type];
    return {
      ...o,
      versions,
      claims,
      open_claims: claims.filter((c) => c.status === 'unsupported').length,
      warnings: lintMessage({ channel: o.channel, messageType: o.message_type, subject: o.subject, body: o.body || '', maxChars: await noteLimit(o.message_type), words: spec?.words }),
      events,
      emails,
      followups: followups.map((f) => ({ ...f, closed_by_reply: f.status === 'skipped' && f.skip_reason === 'reply' })), // M8.3
      other_outreach_to_contact: others,
      contact_eligibility: contactService.emailEligibility(contact),
      // M7.7: warning only. Never changes eligibility, approval or the send checks.
      contact_needs_check: needsCheck(contact),
    };
  },

  /** Create the outreach record for (job, contact, channel) and its first AI draft. */
  async generate({ job_id, contact_id, channel, message_type, tone, instructions }) {
    const spec = MESSAGE_SPECS[message_type];
    if (!spec.channels.includes(channel)) throw badRequest(`${message_type} can't be sent via ${channel}`);
    const existing = await outreachRepository.findByKey(job_id, contact_id, channel);
    if (existing) throw conflict(`You already have ${channel} outreach to this contact for this job`, { code: 'DUPLICATE_OUTREACH', details: { outreach_id: existing.id } });
    const ctx = await loadContext(job_id, contact_id);
    if (ctx.contact.review_status === 'rejected') throw badRequest('This contact was rejected. Approve it first.');
    const gen = await aiGenerate(ctx, { channel, messageType: message_type, tone, instructions });
    const claims = runGuardrail(ctx, gen);
    const id = await getDb().transaction(async (trx) => {
      const oid = await outreachRepository.create({ job_id, contact_id, channel, message_type, tone, subject: gen.subject, body: gen.body, status: 'draft' }, trx);
      const vid = await saveVersion(trx, oid, { ...gen, origin: 'ai', tone, claims });
      await outreachRepository.update(oid, { current_version_id: vid }, trx);
      await outreachRepository.addEvent(oid, 'generated', { message_type, tone }, trx);
      return oid;
    });
    return this.get(id);
  },

  async regenerate(id, { tone, instructions }) {
    const o = await this.assertEditable(id);
    const ctx = await loadContext(o.job_id, o.contact_id);
    const useTone = tone || o.tone;
    const gen = await aiGenerate(ctx, { channel: o.channel, messageType: o.message_type, tone: useTone, instructions, previous: o.body });
    const claims = runGuardrail(ctx, gen);
    await getDb().transaction(async (trx) => {
      const vid = await saveVersion(trx, id, { ...gen, origin: 'regenerate', tone: useTone, claims });
      await outreachRepository.update(id, { subject: gen.subject, body: gen.body, tone: useTone, current_version_id: vid, status: 'draft', approved_at: null }, trx);
      await outreachRepository.addEvent(id, 'regenerated', { tone: useTone, instructions: instructions || null }, trx);
    });
    return this.get(id);
  },

  /** Save a user edit as a new version; the deterministic guardrail runs again on the edited text. */
  async edit(id, { subject, body }) {
    const o = await this.assertEditable(id);
    const ctx = await loadContext(o.job_id, o.contact_id);
    const newSubject = o.channel === 'email' ? (subject ?? o.subject) : null;
    const claims = runGuardrail(ctx, { subject: newSubject, body, aiClaims: [] });
    // Keep dismissals the user already made for identical flags.
    const prev = o.current_version_id ? await outreachRepository.claims(o.current_version_id) : [];
    const dismissed = new Set(prev.filter((c) => c.status === 'dismissed').map((c) => c.claim_text));
    const merged = claims.map((c) => (c.status === 'unsupported' && dismissed.has(c.claim_text) ? { ...c, status: 'dismissed' } : c));
    await getDb().transaction(async (trx) => {
      const vid = await saveVersion(trx, id, { subject: newSubject, body, origin: 'edit', tone: o.tone, model: null, claims: merged });
      await outreachRepository.update(id, { subject: newSubject, body, current_version_id: vid, status: 'draft', approved_at: null }, trx);
      await outreachRepository.addEvent(id, 'edited', null, trx);
    });
    return this.get(id);
  },

  async restoreVersion(id, versionId) {
    const v = await outreachRepository.findVersion(versionId);
    if (!v || v.outreach_id !== id) throw notFound('Version');
    return this.edit(id, { subject: v.subject, body: v.body });
  },

  /** User confirms a flagged statement is true. Recorded as an event. */
  async dismissClaim(id, claimId) {
    const o = await this.assertEditable(id);
    const claim = await outreachRepository.findClaim(claimId);
    if (!claim || claim.version_id !== o.current_version_id) throw notFound('Claim');
    await outreachRepository.dismissClaim(claimId);
    await outreachRepository.addEvent(id, 'claim_dismissed', { claim: claim.claim_text });
    return this.get(id);
  },

  async approve(id) {
    const o = await this.assertEditable(id);
    if (o.status === 'approved') return this.get(id);
    if (!o.body?.trim()) throw badRequest('Message body is empty');
    if (o.channel === 'email' && !o.subject?.trim()) throw badRequest('Add a subject before approving');
    const open = await outreachRepository.openClaimCount(o.current_version_id);
    if (open) throw new AppError(422, `Resolve ${open} flagged claim${open > 1 ? 's' : ''} first: edit the message or confirm each one is true.`, { code: 'UNSUPPORTED_CLAIMS' });
    const spec = MESSAGE_SPECS[o.message_type];
    const max = await noteLimit(o.message_type);
    if (max && o.body.length > max) throw badRequest(`LinkedIn connection notes must be ${max} characters or fewer (Settings → LinkedIn note limit)`);
    await outreachRepository.update(id, { status: 'approved', approved_at: getDb().fn.now() });
    await outreachRepository.addEvent(id, 'approved');
    return this.get(id);
  },

  async remove(id) {
    const o = await outreachRepository.findById(id);
    if (!o) throw notFound('Outreach');
    if (!EDITABLE.includes(o.status)) throw conflict('Sent outreach is kept for your history and cannot be deleted');
    await outreachRepository.delete(id);
  },

  async assertEditable(id) {
    const o = await outreachRepository.findById(id);
    if (!o) throw notFound('Outreach');
    if (!EDITABLE.includes(o.status)) throw conflict(`This message is already ${o.status} and can no longer be edited`);
    return o;
  },
};

// ---- Manual status tracking (LinkedIn sends, replies, outcomes) ------------------------------
import { resolveDue, toDbTime, fromDbTime } from '../followups/schedule.js';
import { syncNextDue } from '../followups/followupService.js';

const TRANSITIONS = {
  sent: ['approved'], // LinkedIn only: user sent it manually
  replied: ['sent', 'no_response', 'unsuccessful'],
  no_response: ['sent', 'replied', 'unsuccessful'],
  unsuccessful: ['sent', 'replied', 'no_response'],
};

/**
 * `source` (M8.1) records who made the change: 'outreach' (you, on the message) or 'campaign' (a campaign action, which
 * records the same fact as its own campaign event). The timeline uses it to show each interaction exactly once.
 */
outreachService.setStatus = async function setStatus(id, { status, note, replied_at }, { source = 'outreach' } = {}) {
  const o = await outreachRepository.findById(id);
  if (!o) throw notFound('Outreach');
  if (!TRANSITIONS[status]?.includes(o.status)) throw badRequest(`Can't change status from ${o.status} to ${status}`);
  // M8.3: when you record a reply you can say when it arrived (now by default). Never in the future or before the send.
  let repliedAt = null;
  if (replied_at) {
    if (status !== 'replied') throw badRequest('A received time goes with a reply only');
    const at = new Date(replied_at);
    if (at.getTime() > Date.now() + 60_000) throw badRequest('A reply can’t arrive in the future', { code: 'REPLY_IN_FUTURE' });
    // A day's slack: a date you pick is sent as a time on that day in your zone.
    if (o.sent_at && at.getTime() < fromDbTime(o.sent_at).getTime() - 86_400_000) throw badRequest('That is before the message was sent', { code: 'REPLY_BEFORE_SEND' });
    repliedAt = toDbTime(at);
  }
  if (status === 'sent' && o.channel === 'email') throw badRequest('Emails are marked sent automatically when sent through Gmail');
  const { followup_interval_days } = await settingsService.get();
  await getDb().transaction(async (trx) => {
    const patch = { status };
    if (status === 'sent') patch.sent_at = trx.fn.now();
    if (status === 'replied') patch.replied_at = repliedAt ?? trx.fn.now();
    await outreachRepository.update(id, patch, trx);
    // A connection note gets no message follow-up (you can't message until they accept); campaigns track acceptance instead.
    if (status === 'sent' && o.message_type !== 'linkedin_connection') {
      await followupRepository.create({ outreach_id: id, sequence_no: await followupRepository.nextSequence(id, trx), ...resolveDue({ fallbackDays: followup_interval_days }), status: 'pending' }, trx);
    }
    // A reply or a final outcome closes any open follow-ups.
    if (['replied', 'unsuccessful'].includes(status)) await followupRepository.closeOpen(id, 'skipped', trx, { reason: status === 'replied' ? 'reply' : undefined });
    await outreachRepository.addEvent(id, status === 'sent' ? 'marked_sent_manually' : `marked_${status}`, { ...(note ? { note } : {}), source }, trx);
    await syncNextDue(id, trx);
  });
  return this.get(id);
};
