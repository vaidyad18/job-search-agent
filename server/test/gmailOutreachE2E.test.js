/**
 * M6 cross-layer check of Gmail + outreach with real sending turned off (EMAIL_SENDING=disabled).
 * Google is a fake (no network); the AI provider is the test mock. Nothing here can send an email.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { getAiProvider } from '../src/ai/index.js';
import { __setGoogleFetch, GMAIL_SCOPES } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { __setEmailSendingForTest } from '../src/services/gmail/sendingSwitch.js';
import { logger } from '../src/config/logger.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

const RECIPIENT = 'priya@acme.com';
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.y`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeGoogle() {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push(url);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      if (p.get('grant_type') === 'authorization_code') {
        return json({ access_token: 'at-1', refresh_token: 'rt-secret-1', expires_in: 3600, scope: GMAIL_SCOPES.join(' '), id_token: idToken('me@gmail.com') });
      }
      return json({ access_token: 'at-2', expires_in: 3600 });
    }
    if (url.startsWith('https://gmail.googleapis.com')) return json({ id: 'msg-1', threadId: 'thr-1' });
    throw new Error(`unexpected ${url}`);
  };
  return Object.assign(fn, { calls });
}

let google;
let logged;
beforeEach(() => {
  google = fakeGoogle();
  __setGoogleFetch(google);
  gmailService.__resetCache();
  logged = [];
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
    vi.spyOn(logger, level).mockImplementation((...args) => { logged.push(JSON.stringify(args)); });
  }
});
afterEach(() => {
  __setEmailSendingForTest(null);
  vi.restoreAllMocks();
});

describe('M6: Gmail + outreach with sending disabled', () => {
  it('connects, drafts, edits and approves, but the send is refused and nothing leaves the app', async () => {
    __setEmailSendingForTest(false);

    // OAuth: minimal scopes, PKCE, callback, status.
    const { body: start } = await api.post('/api/gmail/oauth/start');
    const authUrl = new URL(start.url);
    expect(authUrl.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send');
    expect(authUrl.searchParams.get('scope')).not.toMatch(/gmail\.(readonly|modify|compose)|mail\.google\.com/);
    const cb = await api.get(`/api/gmail/oauth/callback?code=abc&state=${authUrl.searchParams.get('state')}`);
    expect(cb.status).toBe(302);
    const status = (await api.get('/api/gmail/status')).body;
    expect(status).toMatchObject({ connected: true, configured: true, sent_today: 0 });
    expect(JSON.stringify(status)).not.toMatch(/rt-secret-1|at-1/);
    const tokenRow = await getDb()('oauth_tokens').first();
    expect(JSON.stringify(tokenRow)).not.toContain('rt-secret-1');

    // Draft generation, edit, approval.
    const { job, contact } = await seedOutreach({ email: RECIPIENT });
    getAiProvider().enqueue(goodDraft);
    const gen = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    expect(gen.status).toBe(201);
    const id = gen.body.id;
    const edited = await api.put(`/api/outreach/${id}/content`).send({ subject: 'Backend Engineer role at Acme', body: `${goodDraft.body}\n\nP.S. Edited by me.` });
    expect(edited.status).toBe(200);
    const approved = await api.post(`/api/outreach/${id}/approve`);
    expect(approved.status).toBe(200);

    // Send attempt is refused before anything is reserved or contacted.
    const googleCallsBefore = google.calls.length;
    const send = await api.post(`/api/outreach/${id}/send`).send({ confirm_to: RECIPIENT });
    expect(send.status).toBe(503);
    expect(send.body.error.code).toBe('EMAIL_SENDING_DISABLED');
    expect(google.calls.slice(googleCallsBefore).some((u) => u.startsWith('https://gmail.googleapis.com'))).toBe(false);
    expect(google.calls.some((u) => u.startsWith('https://gmail.googleapis.com'))).toBe(false);
    expect((await getDb()('email_messages').count({ n: '*' }).first()).n).toBe(0);
    expect((await api.get('/api/gmail/status')).body.sent_today).toBe(0);
    const after = (await api.get(`/api/outreach/${id}`)).body;
    expect(after.status).not.toBe('sent');

    // Nothing sensitive reached the logs.
    const all = logged.join('\n');
    expect(all).toContain('Gmail connected'); // the spy really captured log calls
    expect(all).not.toMatch(/rt-secret-1|"at-1"|at-2|abc&state|P\.S\. Edited/);
    expect(all).not.toContain(RECIPIENT);
  });

  it('an unapproved draft cannot be sent even with sending enabled, and the fake Gmail is never called', async () => {
    __setEmailSendingForTest(true);
    const { body: start } = await api.post('/api/gmail/oauth/start');
    await api.get(`/api/gmail/oauth/callback?code=abc&state=${new URL(start.url).searchParams.get('state')}`);
    const { job, contact } = await seedOutreach({ email: RECIPIENT });
    getAiProvider().enqueue(goodDraft);
    const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    const send = await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: RECIPIENT });
    expect(send.status).toBeGreaterThanOrEqual(400);
    expect(google.calls.some((u) => u.startsWith('https://gmail.googleapis.com'))).toBe(false);
    expect((await getDb()('email_messages').count({ n: '*' }).first()).n).toBe(0);
  });
});
