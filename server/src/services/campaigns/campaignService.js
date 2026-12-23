import { getDb } from '../../db/connection.js';
import { campaignRepository } from '../../repositories/campaignRepository.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';
import { followupRepository, addDays } from '../../repositories/followupRepository.js';
import { emailRepository } from '../../repositories/gmailRepository.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { contactService } from '../contacts/contactService.js';
import { outreachService } from '../outreach/outreachService.js';
import { followupService } from '../followups/followupService.js';
import { sendService } from '../gmail/sendService.js';
import { settingsService } from '../settings/settingsService.js';
import { profileService } from '../profile/profileService.js';
import { aiConsentSatisfied } from '../../ai/index.js';
import { hasJobDescription } from '../../ai/prompts/outreach.js';
import { TERMINAL, ACTIONS, AWAITING_REPLY, canTransition } from './stateMachine.js';
import { needsCheck } from '../contacts/scoring/gating.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';

const OPEN_FU = ['pending', 'drafted', 'approved'];
const SENT = ['sent', 'replied', 'no_response', 'unsuccessful'];
const MAX_PREPARE = 15;
const today = () => new Date().toLocaleDateString('en-CA');

function emailTypeFor(level) {
  if (['recruiter', 'talent_acquisition'].includes(level)) return 'recruiter_outreach';
  if (['engineering_manager', 'hiring_manager', 'engineering_director', 'tech_lead'].includes(level)) return 'hiring_manager';
  return 'referral_request';
}

async function transition(cc, to, { event, note, patch = {} } = {}, db = getDb()) {
  if (cc.state !== to && !canTransition(cc.state, to)) throw conflict(`Can't move from "${cc.state}" to "${to}"`, { code: 'INVALID_TRANSITION' });
  await campaignRepository.updateContact(cc.id, { state: to, last_activity_at: db.fn.now(), last_error: null, ...patch }, db);
  await campaignRepository.addEvent({ campaign_contact_id: cc.id, event: event || to, from_state: cc.state, to_state: to, note: note || null }, db);
  return { ...cc, state: to, ...patch };
}

async function outreachSummary(id) {
  if (!id) return null;
  const o = await outreachRepository.findById(id);
  if (!o) return null;
  return { id: o.id, status: o.status, message_type: o.message_type, subject: o.subject, body: o.body, sent_at: o.sent_at, open_claims: o.current_version_id ? await outreachRepository.openClaimCount(o.current_version_id) : 0 };
}

/** Bring a campaign contact up to date with what happened elsewhere (composer, follow-ups page, Gmail). */
async function sync(cc, job) {
  let cur = cc;
  const lo = cur.linkedin_outreach_id ? await outreachRepository.findById(cur.linkedin_outreach_id) : await outreachRepository.findByKey(job.id, cur.contact_id, 'linkedin');
  const eo = cur.email_outreach_id ? await outreachRepository.findById(cur.email_outreach_id) : await outreachRepository.findByKey(job.id, cur.contact_id, 'email');
  const link = {};
  if (lo && !cur.linkedin_outreach_id) link.linkedin_outreach_id = lo.id;
  if (eo && !cur.email_outreach_id) link.email_outreach_id = eo.id;
  if (Object.keys(link).length) {
    await campaignRepository.updateContact(cur.id, link);
    cur = { ...cur, ...link };
  }
  if (TERMINAL.includes(cur.state)) return { cur, lo, eo };
  if ([lo, eo].some((o) => o?.status === 'replied')) cur = await transition(cur, 'replied', { event: 'reply_recorded', patch: { next_action: null, next_action_at: null } });
  else if (eo && SENT.includes(eo.status) && ['discovered', 'draft_ready'].includes(cur.state)) cur = await transition(cur, 'email_sent', { event: 'email_sent' });
  else if (lo?.message_type === 'linkedin_connection' && SENT.includes(lo.status) && cur.state === 'draft_ready') cur = await transition(cur, 'connection_pending', { event: 'connection_sent' });
  if (cur.referral_followup_id && cur.state === 'referral_pending') {
    const rf = await followupRepository.findById(cur.referral_followup_id);
    if (rf?.status === 'sent') cur = await transition(cur, 'referral_sent', { event: 'referral_sent' });
  }
  // Suggest the next follow-up from the last outreach date (one open follow-up per thread, capped by max_followups).
  if (['referral_sent', 'email_sent'].includes(cur.state)) {
    const { max_followups, followup_interval_days } = await settingsService.get();
    for (const o of [cur.state === 'referral_sent' ? lo : eo].filter((x) => x && SENT.includes(x.status))) {
      const fus = await followupRepository.forOutreach(o.id);
      const sentFus = fus.filter((f) => f.kind === 'followup' && ['sent', 'completed'].includes(f.status));
      // M8.2: a follow-up you skipped ends the automatic sequence for this thread (you can still schedule one yourself).
      const stopped = fus.some((f) => f.status === 'skipped');
      if (!stopped && !fus.some((f) => OPEN_FU.includes(f.status)) && sentFus.length < max_followups && o.status === 'sent') {
        const last = [o.sent_at, ...fus.map((f) => f.completed_at)].filter(Boolean).sort().at(-1);
        const base = last ? new Date(String(last).replace(' ', 'T') + 'Z') : new Date();
        base.setDate(base.getDate() + followup_interval_days);
        await followupService.schedule(o.id, { due_date: base.toLocaleDateString('en-CA'), kind: 'followup' });
      }
    }
  }
  return { cur, lo, eo };
}

async function dueFollowup(...outreaches) {
  for (const o of outreaches.filter(Boolean)) {
    const due = (await followupRepository.forOutreach(o.id)).find((f) => OPEN_FU.includes(f.status) && f.kind === 'followup' && f.due_date <= today());
    if (due) return due;
  }
  return null;
}

export const campaignService = {
  /** Campaign dashboard for a job: stats, per-contact rows (state, drafts, next action) and contacts not yet in the campaign. */
  async view(jobId) {
    const job = await jobRepository.findById(jobId);
    if (!job) throw notFound('Job');
    const campaign = await campaignRepository.findByJob(jobId);
    const { linked } = await contactService.forJob(jobId);
    const relevant = linked.filter((c) => !c.excluded && c.review_status !== 'rejected');
    const rows = [];
    if (campaign) {
      for (const raw of await campaignRepository.contacts(campaign.id)) {
        const { cur, lo, eo } = await sync(raw, job);
        const fresh = { ...raw, ...cur };
        const due = AWAITING_REPLY.includes(fresh.state) ? await dueFollowup(lo, eo) : null;
        const checkDue = fresh.state === 'connection_pending' && fresh.next_action_at && fresh.next_action_at <= today();
        const contact = linked.find((c) => c.id === fresh.contact_id) || {};
        rows.push({
          ...fresh,
          effective_state: due || checkDue ? 'followup_due' : fresh.state,
          due_followup_id: due?.id ?? null,
          can_email: !!contact.can_email,
          email_block_reason: contact.email_block_reason ?? null,
          needs_check: needsCheck(contact), // M7.7: warning only (approved before identity/employment changed)
          linkedin: await outreachSummary(lo?.id),
          email: await outreachSummary(eo?.id),
          referral: fresh.referral_followup_id ? await followupService.get(fresh.referral_followup_id).catch(() => null) : null,
          events: await campaignRepository.events(fresh.id),
        });
      }
    }
    const inCampaign = new Set(rows.map((r) => r.contact_id));
    const emailsSent = Number((await getDb()('email_messages as e').join('outreach as o', 'o.id', 'e.outreach_id').where('o.job_id', jobId).where('e.status', 'sent').count({ n: '*' }).first()).n);
    const count = (fn) => rows.filter(fn).length;
    return {
      job: { id: job.id, title: job.title, company_name: job.company_name },
      campaign,
      stats: {
        contacts: relevant.length,
        linkedin_available: relevant.filter((c) => c.linkedin_url).length,
        verified_emails: relevant.filter((c) => c.can_email).length,
        connection_pending: count((r) => r.state === 'connection_pending'),
        connected: count((r) => ['connected', 'referral_pending', 'referral_sent'].includes(r.state)),
        referral_pending: count((r) => r.state === 'referral_pending'),
        emails_sent: emailsSent,
        replies: count((r) => r.state === 'replied'),
        followups_due: count((r) => r.effective_state === 'followup_due'),
      },
      contacts: rows,
      available: relevant.filter((c) => !inCampaign.has(c.id)).map((c) => ({ id: c.id, full_name: c.full_name, designation: c.designation, role_level: c.role_level, review_status: c.review_status, linkedin_url: c.linkedin_url, email: c.email, can_email: c.can_email, email_block_reason: c.email_block_reason, relevance_score: c.relevance_score, needs_check: needsCheck(c) })),
    };
  },

  /**
   * Steps 1–4 of "Start Outreach Campaign": validate, add contacts, generate personalised drafts
   * (LinkedIn connection note when a profile exists; email when the address is verified/confirmed), and report per contact.
   */
  async prepare(jobId, { contact_ids, channels = { linkedin: true, email: true }, tone = 'professional' } = {}) {
    const job = await jobRepository.findById(jobId);
    if (!job) throw notFound('Job');
    // No JD is fine: drafts become generic-but-personal referral requests built from the profile, role and company,
    // and the guardrail flags any claim about the posting's requirements (see buildFacts / checkClaims).
    const jdMissing = !hasJobDescription(job);
    const settings = await settingsService.get();
    if (!aiConsentSatisfied(settings)) throw new AppError(412, 'Enable "Allow sending profile and resume data to a cloud AI provider" in Settings to generate messages.', { code: 'AI_CONSENT_REQUIRED' });
    const profile = await profileService.getFull();
    if (!profile.basics.full_name && !profile.experiences.length && !profile.projects.length) throw badRequest('Your profile is empty — add your experience first. Messages are written only from your profile.', { code: 'PROFILE_EMPTY' });

    const { linked } = await contactService.forJob(jobId);
    const pool = linked.filter((c) => !c.excluded && c.review_status !== 'rejected');
    const chosen = contact_ids?.length ? pool.filter((c) => contact_ids.includes(c.id)) : pool.filter((c) => c.review_status === 'approved').slice(0, MAX_PREPARE);
    if (!chosen.length) throw badRequest('No approved contacts to include. Approve contacts on the Discover page first.', { code: 'NO_CONTACTS' });

    const campaign = (await campaignRepository.findByJob(jobId)) || (await campaignRepository.create({ job_id: jobId, status: 'draft', settings: { channels, tone } }));
    const results = [];
    for (const c of chosen.slice(0, MAX_PREPARE)) {
      const r = { contact_id: c.id, name: c.full_name, linkedin: 'skipped', email: 'skipped', notes: [] };
      if (c.review_status !== 'approved') {
        r.notes.push('Approve this contact first');
        results.push(r);
        continue;
      }
      let cc = await campaignRepository.findContactBy(campaign.id, c.id);
      if (!cc) cc = await campaignRepository.findContact(await campaignRepository.addContact({ campaign_id: campaign.id, contact_id: c.id, state: 'discovered' }));
      const patch = {};
      try {
        if (channels.linkedin && c.linkedin_url) {
          const existing = await outreachRepository.findByKey(jobId, c.id, 'linkedin');
          if (existing) r.linkedin = 'existing';
          else {
            const o = await outreachService.generate({ job_id: jobId, contact_id: c.id, channel: 'linkedin', message_type: 'linkedin_connection', tone });
            r.linkedin = 'drafted';
            patch.linkedin_outreach_id = o.id;
          }
          patch.linkedin_outreach_id ??= existing?.id;
        } else if (channels.linkedin) r.notes.push('No LinkedIn profile URL');

        if (channels.email && c.can_email) {
          const existing = await outreachRepository.findByKey(jobId, c.id, 'email');
          const others = await outreachRepository.otherForContact(c.id, jobId);
          const recentEmail = others.find((o) => o.channel === 'email' && o.sent_at);
          if (existing) r.email = 'existing';
          else if (recentEmail) {
            r.email = 'skipped';
            r.notes.push(`Already emailed about "${recentEmail.job_title}" — not preparing another email automatically`);
          } else {
            const o = await outreachService.generate({ job_id: jobId, contact_id: c.id, channel: 'email', message_type: emailTypeFor(c.role_level), tone });
            r.email = 'drafted';
            patch.email_outreach_id = o.id;
          }
          patch.email_outreach_id ??= existing?.id;
        } else if (channels.email) r.notes.push(c.email ? `Email not sendable: ${c.email_block_reason}` : `No email: ${c.email_search_note || 'none found'}`);
      } catch (err) {
        if (['AI_CONSENT_REQUIRED', 'PROFILE_EMPTY'].includes(err.code)) throw err;
        r.notes.push(`Draft failed: ${err.message}`);
        patch.last_error = err.message;
      }
      await campaignRepository.updateContact(cc.id, patch);
      cc = { ...cc, ...patch };
      if (cc.state === 'discovered' && (cc.linkedin_outreach_id || cc.email_outreach_id)) {
        await transition(cc, 'draft_ready', { event: 'drafts_generated', patch: { next_action: 'Review drafts and start the campaign' } });
      }
      results.push(r);
    }
    return { ...(await this.view(jobId)), prepared: results, jd_missing: jdMissing };
  },

  /** Approve every draft that has no unresolved fact-check flags; report the ones that need attention. */
  async approveDrafts(jobId) {
    const v = await this.view(jobId);
    const approved = [];
    const blocked = [];
    for (const row of v.contacts) {
      for (const o of [row.linkedin, row.email].filter((x) => x?.status === 'draft')) {
        try {
          await outreachService.approve(o.id);
          approved.push(o.id);
        } catch (err) {
          blocked.push({ outreach_id: o.id, contact: row.full_name, reason: err.message });
        }
      }
    }
    return { ...(await this.view(jobId)), approved, blocked };
  },

  /**
   * Step 6: start the approved workflow. Emails are sent ONLY for outreach ids the user selected AND whose recipient
   * address the user confirmed in this request; every send goes through the guarded Gmail path (eligibility, daily limit,
   * idempotency). LinkedIn steps are queued as user actions — nothing is sent on LinkedIn by the app.
   */
  async start(jobId, { send_email_outreach_ids = [], confirm_recipients = [] } = {}) {
    const campaign = await campaignRepository.findByJob(jobId);
    if (!campaign) throw badRequest('Prepare the campaign first');
    await campaignRepository.update(campaign.id, { status: 'active', ...(campaign.started_at ? {} : { started_at: getDb().fn.now() }) });
    const confirmed = new Set(confirm_recipients.map((e) => String(e).toLowerCase()));
    const sends = [];
    for (const id of send_email_outreach_ids) {
      const cc = (await campaignRepository.contacts(campaign.id)).find((r) => r.email_outreach_id === id);
      if (!cc) {
        sends.push({ outreach_id: id, status: 'error', error: 'Not part of this campaign' });
        continue;
      }
      const o = await outreachRepository.findById(id);
      if (!confirmed.has(String(o.contact_email).toLowerCase())) {
        sends.push({ outreach_id: id, status: 'error', error: 'Recipient not confirmed' });
        continue;
      }
      try {
        await sendService.sendOutreach(id, { confirm_to: o.contact_email });
        await transition(cc, 'email_sent', { event: 'email_sent', note: `Sent to ${o.contact_email}`, patch: { next_action: 'Wait for a reply; a follow-up is scheduled' } });
        sends.push({ outreach_id: id, status: 'sent' });
      } catch (err) {
        sends.push({ outreach_id: id, status: 'error', error: err.message, code: err.code });
        if (err.code === 'DAILY_LIMIT_REACHED') break;
      }
    }
    for (const row of await campaignRepository.contacts(campaign.id)) {
      if (row.state === 'draft_ready' && row.linkedin_outreach_id) {
        const lo = await outreachRepository.findById(row.linkedin_outreach_id);
        await campaignRepository.updateContact(row.id, { next_action: lo.status === 'approved' ? 'Send the connection request on LinkedIn, then click "I sent it"' : 'Approve the connection note' });
      }
    }
    return { ...(await this.view(jobId)), sends };
  },

  /** User-confirmed steps (LinkedIn) and outcome tracking. */
  async action(ccId, { action, note }) {
    let cc = await campaignRepository.findContact(ccId);
    if (!cc) throw notFound('Campaign contact');
    const campaign = await getDb()('campaigns').where({ id: cc.campaign_id }).first();
    const job = await jobRepository.findById(campaign.job_id);
    ({ cur: cc } = await sync(cc, job));
    const { followup_interval_days, max_followups } = await settingsService.get();
    const lo = cc.linkedin_outreach_id ? await outreachRepository.findById(cc.linkedin_outreach_id) : null;
    const eo = cc.email_outreach_id ? await outreachRepository.findById(cc.email_outreach_id) : null;

    if (action === 'prepare_referral') {
      if (cc.state !== 'connected') throw conflict('A referral message can be prepared once the connection is accepted', { code: 'INVALID_TRANSITION' });
      return this.makeReferral(cc, lo, job.id);
    }
    const target = ACTIONS[action];
    if (!target) throw badRequest(`Unknown action "${action}"`);
    if (cc.state !== target && !canTransition(cc.state, target)) throw conflict(`Can't "${action.replace(/_/g, ' ')}" while the contact is "${cc.state.replace(/_/g, ' ')}"`, { code: 'INVALID_TRANSITION' });

    if (action === 'connection_sent') {
      if (!lo) throw badRequest('Prepare a LinkedIn connection note first');
      if (lo.status === 'draft') throw badRequest('Approve the connection note first');
      if (lo.status === 'approved') await outreachService.setStatus(lo.id, { status: 'sent' }, { source: 'campaign' });
      await transition(cc, 'connection_pending', { event: 'connection_sent', note: 'You confirmed the request was sent on LinkedIn', patch: { next_action: 'Check whether they accepted', next_action_at: addDays(7) } });
    } else if (action === 'connection_accepted') {
      cc = await transition(cc, 'connected', { event: 'connection_accepted', note: 'You confirmed the connection was accepted', patch: { next_action: 'Preparing referral message', next_action_at: null } });
      return this.makeReferral(cc, lo, job.id);
    } else if (action === 'referral_sent') {
      const rf = cc.referral_followup_id ? await followupService.get(cc.referral_followup_id) : null;
      if (!rf) throw badRequest('There is no referral message for this contact yet');
      if (rf.status === 'drafted' || rf.status === 'pending') {
        if (!rf.body) throw badRequest('Generate or write the referral message first');
        await followupService.approve(rf.id); // throws if fact-check flags are open
      }
      if (rf.status !== 'sent') await followupService.markDone(rf.id, 'sent');
      const sentCount = (await followupRepository.forOutreach(lo.id)).filter((f) => f.kind === 'followup' && f.status === 'sent').length;
      const nextDue = addDays(followup_interval_days);
      if (sentCount < max_followups) await followupService.schedule(lo.id, { due_date: nextDue, kind: 'followup' });
      await transition(cc, 'referral_sent', { event: 'referral_sent', note: 'You confirmed the referral message was sent on LinkedIn', patch: { next_action: 'Follow up if there is no reply', next_action_at: nextDue } });
    } else {
      // replied / not_interested / close: stop the sequence on every channel for this job.
      const outStatus = action === 'replied' ? 'replied' : action === 'not_interested' ? 'unsuccessful' : null;
      for (const o of [lo, eo].filter((x) => x && ['sent', 'no_response'].includes(x.status))) {
        if (outStatus) await outreachService.setStatus(o.id, { status: outStatus, note }, { source: 'campaign' });
        else await followupRepository.closeOpen(o.id, 'skipped');
      }
      for (const o of [lo, eo].filter(Boolean)) await followupRepository.closeOpen(o.id, 'skipped', undefined, { reason: action === 'replied' ? 'reply' : undefined });
      await transition(cc, target, { event: action, note, patch: { next_action: null, next_action_at: null } });
    }
    return this.view(job.id);
  },

  /** Referral request after an accepted connection: a LinkedIn message in the same thread (follow-up kind "referral"). */
  async makeReferral(cc, lo, jobId) {
    if (!lo || !SENT.includes(lo.status)) throw badRequest('The connection note must be marked as sent first');
    try {
      const f = await followupService.schedule(lo.id, { due_date: today(), kind: 'referral' });
      const gen = await followupService.generate(f.id);
      await transition(cc, 'referral_pending', { event: 'referral_drafted', patch: { referral_followup_id: gen.id, next_action: 'Review the referral message, send it on LinkedIn, then click "I sent it"', next_action_at: today() } });
    } catch (err) {
      await campaignRepository.updateContact(cc.id, { last_error: err.message, next_action: 'Retry "Prepare referral message"' });
    }
    return this.view(jobId);
  },

  /** One-click email send for a single contact (explicit recipient confirmation; guarded Gmail path). */
  async sendEmail(ccId, { confirm_to }) {
    const cc = await campaignRepository.findContact(ccId);
    if (!cc) throw notFound('Campaign contact');
    if (!cc.email_outreach_id) throw badRequest('No email draft for this contact');
    if (cc.state !== 'email_sent' && !canTransition(cc.state, 'email_sent')) throw conflict(`Can't email while the contact is "${cc.state}"`, { code: 'INVALID_TRANSITION' });
    await sendService.sendOutreach(cc.email_outreach_id, { confirm_to });
    await transition(cc, 'email_sent', { event: 'email_sent', note: `Sent to ${confirm_to}`, patch: { next_action: 'Wait for a reply; a follow-up is scheduled' } });
    const campaign = await getDb()('campaigns').where({ id: cc.campaign_id }).first();
    return this.view(campaign.job_id);
  },
};

export { emailRepository };
