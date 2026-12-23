import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { getAiProvider } from '../src/ai/index.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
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
    const body = JSON.parse(opts.body);
    sent.push(body);
    return json({ id: `m${sent.length}`, threadId: body.threadId || 'thread-1' });
  });
});

async function connect() {
  const { body } = await api.post('/api/gmail/oauth/start');
  await api.get(`/api/gmail/oauth/callback?code=c&state=${new URL(body.url).searchParams.get('state')}`);
}

async function linkedinApproved() {
  const { job, contact } = await seedOutreach();
  await api.patch(`/api/contacts/${contact.id}`).send({ linkedin_url: 'https://www.linkedin.com/in/priya-sharma' });
  getAiProvider().enqueue({ subject: null, body: 'Hi Priya, I build Node.js APIs and saw the Backend Engineer role at Acme. Would love to connect. Jane', claims: [] });
  // A LinkedIn message (after connecting) — connection notes themselves get no message follow-up.
  const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'linkedin', message_type: 'linkedin_followup' });
  await api.post(`/api/outreach/${o.id}/approve`);
  return o;
}

describe('LinkedIn manual assist and status tracking', () => {
  it('marks LinkedIn as sent manually, schedules a follow-up, and a reply closes it', async () => {
    const o = await linkedinApproved();
    let res = await api.post(`/api/outreach/${o.id}/status`).send({ status: 'sent' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('sent');
    expect(res.body.followups).toHaveLength(1);
    expect(res.body.next_followup_at).toBe(res.body.followups[0].due_date);
    expect(res.body.events[0].event_type).toBe('marked_sent_manually');

    res = await api.post(`/api/outreach/${o.id}/status`).send({ status: 'replied' });
    expect(res.body.replied_at).toBeTruthy();
    expect(res.body.followups[0].status).toBe('skipped');
    expect(res.body.next_followup_at).toBeNull();
  });

  it('rejects invalid transitions and manual "sent" for email', async () => {
    const o = await linkedinApproved();
    expect((await api.post(`/api/outreach/${o.id}/status`).send({ status: 'replied' })).status).toBe(400);
    const { job } = { job: { id: o.job_id } };
    getAiProvider().enqueue(goodDraft);
    const { body: e } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: o.contact_id, channel: 'email', message_type: 'recruiter_outreach' });
    await api.post(`/api/outreach/${e.id}/approve`);
    expect((await api.post(`/api/outreach/${e.id}/status`).send({ status: 'sent' })).body.error.message).toMatch(/Gmail/);
  });
});

describe('follow-ups', () => {
  it('drafts with AI, flags unsupported claims, approves and sends as a reply in the same thread', async () => {
    await connect();
    const { job, contact } = await seedOutreach();
    getAiProvider().enqueue(goodDraft);
    const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    await api.post(`/api/outreach/${o.id}/approve`);
    await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' });

    let list = await api.get('/api/followups?status=open');
    expect(list.body).toHaveLength(1);
    const fid = list.body[0].id;
    expect((await api.get('/api/followups?due=today')).body).toHaveLength(0); // due in 5 days

    getAiProvider().enqueue({ subject: null, body: 'Hi Priya, following up on the Backend Engineer role. I recently shipped a Rust service. Thanks, Jane', claims: [] });
    let res = await api.post(`/api/followups/${fid}/generate`).send({});
    expect(res.body.status).toBe('drafted');
    expect(res.body.subject).toBe('Re: Backend Engineer role at Acme');
    expect(res.body.open_flags).toBe(1);
    expect((await api.post(`/api/followups/${fid}/approve`)).body.error.code).toBe('UNSUPPORTED_CLAIMS');

    res = await api.patch(`/api/followups/${fid}`).send({ body: 'Hi Priya, following up on the Backend Engineer role at Acme. Happy to share more about my Node.js work. Thanks, Jane' });
    expect(res.body.open_flags).toBe(0);
    expect((await api.post(`/api/followups/${fid}/approve`)).body.status).toBe('approved');
    expect((await api.post(`/api/followups/${fid}/mark`).send({ status: 'sent' })).status).toBe(400); // email must go through Gmail
    res = await api.post(`/api/followups/${fid}/send`).send({ confirm_to: 'priya@acme.com' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('sent');
    expect(sent[1].threadId).toBe('thread-1');
    // idempotent
    expect((await api.post(`/api/followups/${fid}/send`).send({ confirm_to: 'priya@acme.com' })).status).toBe(400);
    expect(sent).toHaveLength(2);
  });

  it('skips, completes, reschedules and schedules another follow-up', async () => {
    const o = await linkedinApproved();
    const { body: s } = await api.post(`/api/outreach/${o.id}/status`).send({ status: 'sent' });
    const fid = s.followups[0].id;
    expect((await api.patch(`/api/followups/${fid}`).send({ due_date: '2020-01-01' })).body.error.code).toBe('DUE_IN_PAST'); // M8.2
    await getDb()('followups').where({ id: fid }).update({ due_date: '2020-01-01', due_at: '2020-01-01 09:00:00' }); // as if time passed (M8.2: the API refuses past times)
    let res = await api.get(`/api/followups/${fid}`);
    expect(res.body.due_date).toBe('2020-01-01');
    expect((await api.get('/api/followups?due=overdue')).body).toHaveLength(1);
    res = await api.post(`/api/followups/${fid}/mark`).send({ status: 'skipped', reason: 'Not needed' });
    expect(res.body).toMatchObject({ status: 'skipped', skip_reason: 'Not needed' });
    expect((await api.post(`/api/followups/${fid}/mark`).send({ status: 'completed' })).status).toBe(409);

    res = await api.post(`/api/outreach/${o.id}/followups`).send({});
    expect(res.status).toBe(201);
    expect(res.body.followups.map((f) => f.sequence_no)).toEqual([1, 2]);
    const f2 = res.body.followups[1].id;
    res = await api.post(`/api/followups/${f2}/mark`).send({ status: 'completed' });
    expect(res.body.status).toBe('completed');
    expect((await api.get('/api/followups?status=done')).body).toHaveLength(2);
    expect((await api.get(`/api/outreach/${o.id}`)).body.next_followup_at).toBeNull();
  });
});
