/**
 * M8.1 test helpers: a fake Google (token endpoint and Gmail send; no network), a connected Gmail, and synthetic
 * approved outreach. Nothing here can send a real email.
 */
import { api } from './helpers.js';
import { getAiProvider } from '../src/ai/index.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.y`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const RECIPIENT = 'priya@acme.com';
export const FOLLOWUP_BODY = 'Hi Priya, following up on the Backend Engineer role at Acme. Happy to share more about my Node.js work. Thanks, Jane';

/** `state.sendMode`: 'ok' | 'error' (definite failure, HTTP 500) | 'network' (unknown outcome). */
export function fakeGoogle(state = { sendMode: 'ok', sent: [] }) {
  return Object.assign(
    async (url, opts) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const p = new URLSearchParams(opts.body);
        if (p.get('grant_type') === 'authorization_code') return json({ access_token: 'at-tl-1', refresh_token: 'rt-tl-secret', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/gmail.send', id_token: idToken('me@example.test') });
        return json({ access_token: 'at-tl-2', expires_in: 3600 });
      }
      if (url.startsWith('https://gmail.googleapis.com')) {
        if (state.sendMode === 'network') throw new Error('socket hang up');
        if (state.sendMode === 'error') return json({ error: { message: 'Backend Error token-tl-leak' } }, 500);
        state.sent.push(url);
        return json({ id: `gmail-msg-${state.sent.length}`, threadId: `gmail-thr-${state.sent.length}` });
      }
      throw new Error(`unexpected ${url}`);
    },
    { state }
  );
}

export async function connectGmail() {
  const { body } = await api.post('/api/gmail/oauth/start');
  await api.get(`/api/gmail/oauth/callback?code=abc&state=${new URL(body.url).searchParams.get('state')}`);
}

/** A synthetic job, approved contact and approved email outreach (mock AI draft). */
export async function approvedEmail(opts) {
  const { job, contact } = await seedOutreach(opts);
  getAiProvider().enqueue(goodDraft);
  const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
  await api.post(`/api/outreach/${o.id}/approve`);
  return { job, contact, o };
}

/** After the first email was sent: write and approve its scheduled follow-up. Returns the follow-up id. */
export async function approvedFollowup(outreachId) {
  const fid = (await api.get(`/api/outreach/${outreachId}`)).body.followups[0].id;
  await api.patch(`/api/followups/${fid}`).send({ subject: 'Re: Backend Engineer role at Acme', body: FOLLOWUP_BODY });
  await api.post(`/api/followups/${fid}/approve`);
  return fid;
}

export const send = (outreachId) => api.post(`/api/outreach/${outreachId}/send`).send({ confirm_to: RECIPIENT });
export const contactTimeline = (contactId, q = '') => api.get(`/api/contacts/${contactId}/timeline${q}`);
