import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { getAiProvider } from '../src/ai/index.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.y`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Fake Google: token endpoint + Gmail send. `sendMode`: 'ok' | 'error' | 'network'. */
function fakeGoogle(state = { sendMode: 'ok', sent: [] }) {
  return Object.assign(
    async (url, opts) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const p = new URLSearchParams(opts.body);
        if (p.get('grant_type') === 'authorization_code') {
          if (!p.get('code_verifier')) return json({ error: 'invalid_request' }, 400);
          return json({ access_token: 'at-1', refresh_token: 'rt-secret-1', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send', id_token: idToken('me@gmail.com') });
        }
        return json({ access_token: 'at-2', expires_in: 3600 });
      }
      if (url.startsWith('https://oauth2.googleapis.com/revoke')) return json({});
      if (url.startsWith('https://gmail.googleapis.com')) {
        if (state.sendMode === 'network') throw new Error('socket hang up');
        if (state.sendMode === 'error') return json({ error: { message: 'Backend Error' } }, 500);
        const raw = Buffer.from(JSON.parse(opts.body).raw, 'base64url').toString('utf8');
        state.sent.push(raw);
        return json({ id: `msg-${state.sent.length}`, threadId: `thr-${state.sent.length}` });
      }
      throw new Error(`unexpected ${url}`);
    },
    { state }
  );
}

async function connect() {
  const { body } = await api.post('/api/gmail/oauth/start');
  const state = new URL(body.url).searchParams.get('state');
  return api.get(`/api/gmail/oauth/callback?code=abc&state=${state}`);
}

async function approvedOutreach(opts) {
  const { job, contact } = await seedOutreach(opts);
  getAiProvider().enqueue(goodDraft);
  const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
  await api.post(`/api/outreach/${o.id}/approve`);
  return { job, contact, o };
}

let google;
beforeEach(() => {
  google = fakeGoogle();
  __setGoogleFetch(google);
  gmailService.__resetCache();
});

describe('Gmail OAuth', () => {
  it('builds a PKCE auth URL with minimal scopes', async () => {
    const { body } = await api.post('/api/gmail/oauth/start');
    const u = new URL(body.url);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send');
    expect(u.searchParams.get('access_type')).toBe('offline');
  });

  it('connects, stores the refresh token encrypted, and rejects reused state', async () => {
    const res = await connect();
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('gmail=connected');
    const status = (await api.get('/api/gmail/status')).body;
    expect(status).toMatchObject({ connected: true, account_email: 'me@gmail.com', daily_limit: 10, sent_today: 0 });
    expect(JSON.stringify(status)).not.toContain('rt-secret');
    const row = await getDb()('oauth_tokens').first();
    expect(row.refresh_token_enc).not.toContain('rt-secret');
    expect((await getDb()('oauth_states').count({ n: '*' }).first()).n).toBe(0);
  });

  it('rejects unknown state and user denial', async () => {
    expect((await api.get('/api/gmail/oauth/callback?code=abc&state=forged')).headers.location).toContain('gmail=error');
    expect((await api.get('/api/gmail/oauth/callback?error=access_denied')).headers.location).toContain('gmail=error');
    expect((await api.get('/api/gmail/status')).body.connected).toBe(false);
  });

  it('disconnects', async () => {
    await connect();
    expect((await api.post('/api/gmail/disconnect')).status).toBe(204);
    expect((await api.get('/api/gmail/status')).body.connected).toBe(false);
  });
});

describe('sending', () => {
  it('sends an approved email once, records ids and schedules a follow-up', async () => {
    await connect();
    const { o } = await approvedOutreach();
    let res = await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'wrong@x.com' });
    expect(res.body.error.code).toBe('CONFIRMATION_MISMATCH');
    res = await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('sent');
    expect(res.body.emails[0]).toMatchObject({ status: 'sent', gmail_message_id: 'msg-1', gmail_thread_id: 'thr-1', to_email: 'priya@acme.com', from_email: 'me@gmail.com' });
    expect(res.body.followups[0]).toMatchObject({ sequence_no: 1, status: 'pending' });
    expect(google.state.sent[0]).toContain('To: priya@acme.com');
    // Duplicate send blocked
    res = await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' });
    expect(res.status).toBe(409);
    expect(google.state.sent).toHaveLength(1);
    expect((await api.get('/api/gmail/status')).body.sent_today).toBe(1);
  });

  it('requires approval, connection and eligibility', async () => {
    const { o } = await approvedOutreach();
    expect((await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' })).body.error.code).toBe('GMAIL_NOT_CONNECTED');
    await connect();
    await api.patch(`/api/contacts/${o.contact_id}`).send({ email_status: 'public_unverified' });
    expect((await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' })).body.error.code).toBe('CONTACT_NOT_ELIGIBLE');
    expect(google.state.sent).toHaveLength(0);
  });

  it('enforces the daily limit', async () => {
    await connect();
    await api.patch('/api/settings').send({ daily_send_limit: 1 });
    const { o } = await approvedOutreach();
    await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' });
    // second approved email to another contact
    const { body: c2 } = await api.post('/api/contacts').send({ company_id: o.company_id, job_id: o.job_id, full_name: 'Ravi Kumar', designation: 'Engineering Manager', email: 'ravi@acme.com' });
    getAiProvider().enqueue({ ...goodDraft, body: goodDraft.body.replace(/Priya/g, 'Ravi') });
    const { body: o2 } = await api.post('/api/outreach/generate').send({ job_id: o.job_id, contact_id: c2.id, channel: 'email', message_type: 'hiring_manager' });
    await api.post(`/api/outreach/${o2.id}/approve`);
    const res = await api.post(`/api/outreach/${o2.id}/send`).send({ confirm_to: 'ravi@acme.com' });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('DAILY_LIMIT_REACHED');
  });

  it('a definite Gmail error releases the key so you can retry', async () => {
    await connect();
    const { o } = await approvedOutreach();
    google.state.sendMode = 'error';
    expect((await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' })).body.error.code).toBe('GMAIL_SEND_FAILED');
    google.state.sendMode = 'ok';
    const res = await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' });
    expect(res.body.status).toBe('sent');
    expect(res.body.emails.map((e) => e.status)).toEqual(['failed', 'sent']);
  });

  it('an unknown outcome blocks automatic retries until resolved', async () => {
    await connect();
    const { o } = await approvedOutreach();
    google.state.sendMode = 'network';
    expect((await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' })).body.error.code).toBe('GMAIL_SEND_UNKNOWN');
    google.state.sendMode = 'ok';
    let res = await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'priya@acme.com' });
    expect(res.body.error.code).toBe('SEND_IN_PROGRESS');
    const { body: full } = await api.get(`/api/outreach/${o.id}`);
    res = await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: full.emails[0].id, outcome: 'sent' });
    expect(res.body.status).toBe('sent');
    expect(res.body.followups).toHaveLength(1);
    expect(google.state.sent).toHaveLength(0);
  });
});
