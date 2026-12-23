import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { getAiProvider } from '../src/ai/index.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { canTransition, TRANSITIONS, STATES } from '../src/services/campaigns/stateMachine.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
let sent;
beforeEach(() => {
  sent = [];
  gmailService.__resetCache();
  __setGoogleFetch(async (url, opts) => {
    if (url.includes('oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      return p.get('grant_type') === 'authorization_code'
        ? json({ access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/gmail.send', id_token: `x.${Buffer.from('{"email":"me@gmail.com"}').toString('base64url')}.y` })
        : json({ access_token: 'a2', expires_in: 3600 });
    }
    sent.push(JSON.parse(opts.body));
    return json({ id: `m${sent.length}`, threadId: 't1' });
  });
});
async function connectGmail() {
  const { body } = await api.post('/api/gmail/oauth/start');
  await api.get(`/api/gmail/oauth/callback?code=c&state=${new URL(body.url).searchParams.get('state')}`);
}
const NOTE = { subject: null, body: 'Hi, I build Node.js APIs and saw the Backend Engineer role at Acme. Would be glad to connect. Jane', claims: [] };

async function seedCampaign() {
  const { job, contact: recruiter } = await seedOutreach(); // Priya Sharma, Technical Recruiter, user-confirmed email, approved
  await api.patch(`/api/contacts/${recruiter.id}`).send({ linkedin_url: 'https://www.linkedin.com/in/priya-sharma' });
  const mk = (b) => api.post('/api/contacts').send({ company_id: job.company_id, job_id: job.id, ...b }).then((r) => r.body);
  const em = await mk({ full_name: 'Omar Haddad', designation: 'Engineering Manager', linkedin_url: 'https://www.linkedin.com/in/omar-h' });
  const pending = await mk({ full_name: 'Lee Wong', designation: 'Senior Software Engineer', linkedin_url: 'https://www.linkedin.com/in/lee-w' });
  await api.post(`/api/contacts/${pending.id}/review`).send({ review_status: 'pending' });
  const cto = await mk({ full_name: 'Big Boss', designation: 'CTO', linkedin_url: 'https://www.linkedin.com/in/big-boss' });
  return { job, recruiter, em, pending, cto };
}

describe('state machine', () => {
  it('defines transitions for every state and blocks illegal ones', () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...STATES].sort());
    expect(canTransition('draft_ready', 'connection_pending')).toBe(true);
    expect(canTransition('connection_pending', 'referral_sent')).toBe(false);
    expect(canTransition('replied', 'connection_pending')).toBe(false);
    expect(TRANSITIONS.closed).toEqual([]);
  });
});

describe('outreach campaign', () => {
  it('prepares drafts per channel, approves, sends approved emails only on confirmation, and runs the LinkedIn sequence', async () => {
    const { job, recruiter, em, pending, cto } = await seedCampaign();
    const ai = getAiProvider();

    let v = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    expect(v.campaign).toBeNull();
    expect(v.stats).toMatchObject({ contacts: 3, linkedin_available: 3, verified_emails: 1 }); // CTO excluded
    expect(v.available.map((c) => c.id)).not.toContain(cto.id);

    // EM ranks first → its note, then the recruiter's note + email
    ai.enqueue(NOTE);
    ai.enqueue(NOTE);
    ai.enqueue(goodDraft);
    let res = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [em.id, recruiter.id, pending.id, cto.id] });
    expect(res.status).toBe(200);
    v = res.body;
    const prep = Object.fromEntries(v.prepared.map((p) => [p.name, p]));
    expect(prep['Omar Haddad']).toMatchObject({ linkedin: 'drafted', email: 'skipped' });
    expect(prep['Omar Haddad'].notes.join(' ')).toMatch(/No email/);
    expect(prep['Priya Sharma']).toMatchObject({ linkedin: 'drafted', email: 'drafted' });
    expect(prep['Lee Wong'].notes).toContain('Approve this contact first');
    expect(prep['Big Boss']).toBeUndefined(); // excluded roles never enter a campaign
    expect(v.contacts.filter((c) => c.state === 'draft_ready')).toHaveLength(2);
    expect(ai.calls[0].prompt).toMatch(/at most 200 characters/); // free-account invitation-note limit

    // Re-preparing doesn't duplicate drafts
    res = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [em.id, recruiter.id] });
    expect(res.body.prepared.every((p) => p.linkedin === 'existing')).toBe(true);

    res = await api.post(`/api/jobs/${job.id}/campaign/approve-drafts`);
    expect(res.body.approved).toHaveLength(3);
    const row = (name) => res.body.contacts.find((c) => c.full_name === name);
    const emailId = row('Priya Sharma').email.id;

    // Start: unconfirmed recipient is refused; Gmail not connected is reported; nothing sent
    res = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId] });
    expect(res.body.sends[0]).toMatchObject({ status: 'error', error: 'Recipient not confirmed' });
    res = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId], confirm_recipients: ['priya@acme.com'] });
    expect(res.body.sends[0].code).toBe('GMAIL_NOT_CONNECTED');
    expect(sent).toHaveLength(0);
    await connectGmail();
    res = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId], confirm_recipients: ['priya@acme.com'] });
    expect(res.body.sends[0].status).toBe('sent');
    expect(res.body.campaign.status).toBe('active');
    expect(res.body.stats.emails_sent).toBe(1);
    expect(res.body.contacts.find((c) => c.full_name === 'Priya Sharma').state).toBe('email_sent');
    // Duplicate send is blocked
    res = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId], confirm_recipients: ['priya@acme.com'] });
    expect(res.body.sends[0].code).toBe('ALREADY_SENT');
    expect(sent).toHaveLength(1);
    expect(res.body.contacts.find((c) => c.full_name === 'Omar Haddad').next_action).toMatch(/Send the connection request on LinkedIn/);

    // LinkedIn sequence (user-confirmed steps only)
    const omar = res.body.contacts.find((c) => c.full_name === 'Omar Haddad');
    const act = (a, body = {}) => api.post(`/api/campaign-contacts/${omar.id}/action`).send({ action: a, ...body });
    expect((await act('referral_sent')).body.error.code).toBe('INVALID_TRANSITION');
    res = await act('connection_sent');
    let o = res.body.contacts.find((c) => c.id === omar.id);
    expect(o).toMatchObject({ state: 'connection_pending' });
    expect(o.linkedin.status).toBe('sent');
    expect((await api.get(`/api/outreach/${o.linkedin.id}`)).body.followups).toHaveLength(0); // no message follow-up for a connection note
    expect(res.body.stats.connection_pending).toBe(1);

    ai.enqueue({ subject: null, body: 'Thanks for connecting, Omar! I applied for the Backend Engineer role at Acme. I built REST APIs serving 10k daily users with Node.js. Would you be comfortable referring me? No worries if not. Jane', claims: [] });
    res = await act('connection_accepted');
    o = res.body.contacts.find((c) => c.id === omar.id);
    expect(o.state).toBe('referral_pending');
    expect(o.referral.body).toMatch(/referring me/);
    expect(ai.calls.at(-1).prompt).toMatch(/accepted the candidate's LinkedIn connection request/);
    expect(res.body.stats.referral_pending).toBe(1);

    res = await act('referral_sent');
    o = res.body.contacts.find((c) => c.id === omar.id);
    expect(o.state).toBe('referral_sent');
    expect(o.referral.status).toBe('sent');
    const fus = (await api.get(`/api/outreach/${o.linkedin.id}`)).body.followups;
    expect(fus.filter((f) => ['pending', 'drafted', 'approved'].includes(f.status))).toHaveLength(1);
    // Idempotent: no duplicate follow-ups on a repeated confirmation
    await act('referral_sent');
    expect((await api.get(`/api/outreach/${o.linkedin.id}`)).body.followups.filter((f) => f.status === 'pending')).toHaveLength(1);

    // Follow-up due → effective state
    const due = fus.find((f) => f.status === 'pending');
    await getDb()('followups').where({ id: due.id }).update({ due_date: '2020-01-01', due_at: '2020-01-01 09:00:00' }); // as if time passed (M8.2: the API refuses past times)
    v = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    expect(v.contacts.find((c) => c.id === omar.id).effective_state).toBe('followup_due');
    expect(v.stats.followups_due).toBe(1);

    // Reply stops the sequence on all channels
    res = await act('replied', { note: 'Happy to refer' });
    o = res.body.contacts.find((c) => c.id === omar.id);
    expect(o.state).toBe('replied');
    expect(o.linkedin.status).toBe('replied');
    expect((await api.get(`/api/outreach/${o.linkedin.id}`)).body.followups.some((f) => f.status === 'pending')).toBe(false);
    expect((await act('connection_sent')).body.error.code).toBe('INVALID_TRANSITION');
    expect(res.body.stats.replies).toBe(1);

    // Not interested stops the email sequence
    const priya = res.body.contacts.find((c) => c.full_name === 'Priya Sharma');
    res = await api.post(`/api/campaign-contacts/${priya.id}/action`).send({ action: 'not_interested' });
    const p2 = res.body.contacts.find((c) => c.id === priya.id);
    expect(p2.state).toBe('not_interested');
    expect(p2.email.status).toBe('unsuccessful');
  });

  it('syncs replies recorded elsewhere and validates prerequisites', async () => {
    const { job, em } = await seedCampaign();
    await api.patch('/api/settings').send({ ai_data_consent: false });
    expect((await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [em.id] })).body.error.code).toBe('AI_CONSENT_REQUIRED');
    await api.patch('/api/settings').send({ ai_data_consent: true });
    getAiProvider().enqueue({ ...NOTE, body: `${'x'.repeat(220)} Jane` }); // too long for a 200-char note
    const res = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [em.id] });
    const blocked = (await api.post(`/api/jobs/${job.id}/campaign/approve-drafts`)).body.blocked;
    expect(blocked[0].reason).toMatch(/200 characters/);
    const row = res.body.contacts[0];
    expect((await api.post(`/api/campaign-contacts/${row.id}/action`).send({ action: 'connection_sent' })).body.error.message).toMatch(/Approve the connection note/);
    // Shorten + approve via the composer, mark sent + replied there → campaign picks it up
    await api.put(`/api/outreach/${row.linkedin.id}/content`).send({ body: 'Hi Omar, I build Node.js APIs and saw the Backend Engineer role at Acme. Jane' });
    await api.post(`/api/outreach/${row.linkedin.id}/approve`);
    await api.post(`/api/outreach/${row.linkedin.id}/status`).send({ status: 'sent' });
    expect((await api.get(`/api/jobs/${job.id}/campaign`)).body.contacts[0].state).toBe('connection_pending');
    await api.post(`/api/outreach/${row.linkedin.id}/status`).send({ status: 'replied' });
    expect((await api.get(`/api/jobs/${job.id}/campaign`)).body.contacts[0].state).toBe('replied');
  });

  it('one-click email send requires confirmation of the exact recipient', async () => {
    const { job, recruiter } = await seedCampaign();
    getAiProvider().enqueue(NOTE);
    getAiProvider().enqueue(goodDraft);
    const { body } = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [recruiter.id] });
    await api.post(`/api/jobs/${job.id}/campaign/approve-drafts`);
    await connectGmail();
    const cc = body.contacts[0];
    expect((await api.post(`/api/campaign-contacts/${cc.id}/send-email`).send({ confirm_to: 'other@acme.com' })).body.error.code).toBe('CONFIRMATION_MISMATCH');
    const r = await api.post(`/api/campaign-contacts/${cc.id}/send-email`).send({ confirm_to: 'priya@acme.com' });
    expect(r.body.contacts[0].state).toBe('email_sent');
    expect(sent).toHaveLength(1);
  });
});
