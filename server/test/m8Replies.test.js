/**
 * M8.3 reply tracking: manual reply recording (received date, note, "Closed by reply"), and optional reply detection
 * through Gmail metadata: the default OAuth scopes, the explicit consent flow, conservative matching (exact sender;
 * own messages, drafts, automatic replies and bounces excluded or held for review), duplicate and concurrent checks,
 * Gmail errors, the pre-send check, confirm / dismiss, the timeline's fourth source, campaigns, sign-in, CSRF, rate limits,
 * no sensitive data in responses or logs, and the migration. Synthetic data, a fake Google, in-memory database: no live
 * Gmail call is made.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp } from '../src/app.js';
import { getAiProvider } from '../src/ai/index.js';
import { logger } from '../src/config/logger.js';
import { __setGoogleFetch, GMAIL_SCOPES } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { classifyMessage, parseAddress } from '../src/services/replies/replyMatching.js';
import { toDbTime } from '../src/services/followups/schedule.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';
import { approvedEmail, approvedFollowup, contactTimeline, RECIPIENT } from './timelineHelpers.js';

const db = () => getDb();
const LOCAL = 'http://localhost:5173';
const ME = 'me@example.test';
const METADATA = 'https://www.googleapis.com/auth/gmail.metadata';
const MIN = 60_000;
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.y`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const hex = (prefix, n) => `${prefix}${String(n).padStart(12, '0')}`;

/**
 * A fake Google: token endpoint (grants gmail.metadata only when `state.grantMetadata`), Gmail send (hex ids, follow-ups
 * stay in their thread) and threads.get (metadata fixtures in `state.threads`, or `state.readMode` errors).
 */
function fakeGoogle() {
  const state = { grantMetadata: false, sent: [], reads: [], threads: {}, readMode: 'ok', authUrls: [] };
  const fn = async (url, opts = {}) => {
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      if (p.get('grant_type') === 'authorization_code') {
        const scope = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.send', ...(state.grantMetadata ? [METADATA] : [])].join(' ');
        return json({ access_token: 'at-r-1', refresh_token: 'rt-r-secret', expires_in: 3600, scope, id_token: idToken(ME) });
      }
      return json({ access_token: 'at-r-2', expires_in: 3600 });
    }
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
      const body = JSON.parse(opts.body);
      state.sent.push(body);
      const n = state.sent.length;
      const id = hex('f0', n);
      const threadId = body.threadId || hex('a0', n);
      (state.threads[threadId] ||= []).push(msg({ id, threadId, labels: ['SENT'], from: `Jane <${ME}>`, at: Date.now() }));
      return json({ id, threadId });
    }
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/threads/')) {
      state.reads.push(url);
      const m = state.readMode;
      if (m === 'network') throw new Error('socket hang up token-leak');
      if (m !== 'ok') return json({ error: { code: Number(m), message: `Gmail says secret-leak-${m}`, errors: m === '403rate' ? [{ reason: 'rateLimitExceeded' }] : [] } }, m === '403rate' ? 403 : Number(m));
      const id = new URL(url).pathname.split('/').pop();
      if (!state.threads[id]) return json({ error: { code: 404, message: 'Not Found' } }, 404);
      return json({ messages: state.threads[id] });
    }
    throw new Error(`unexpected ${url}`);
  };
  return Object.assign(fn, { state });
}

/** A Gmail metadata message. Subject is included to prove it's never stored or returned. */
function msg({ id, threadId, labels = ['INBOX'], from, at, headers = {}, mimeType = 'text/plain' }) {
  const h = [{ name: 'From', value: from }, { name: 'Subject', value: 'Re: confidential subject line' }, ...Object.entries(headers).map(([name, value]) => ({ name, value }))];
  return { id, threadId, labelIds: labels, internalDate: String(at), snippet: 'private snippet text', payload: { mimeType, headers: h } };
}

let google;
beforeEach(() => {
  google = fakeGoogle();
  __setGoogleFetch(google);
  gmailService.__resetCache();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function connect({ replies = false } = {}) {
  google.state.grantMetadata = replies;
  const { body } = await api.post('/api/gmail/oauth/start').send(replies ? { enable_replies: true } : {});
  google.state.authUrls.push(body.url);
  await api.get(`/api/gmail/oauth/callback?code=abc&state=${new URL(body.url).searchParams.get('state')}`);
  gmailService.__resetCache();
}

/** An email sent through the fake Gmail, its thread, and its automatically scheduled follow-up. */
async function sentEmail(opts) {
  const a = await approvedEmail(opts);
  const r = await api.post(`/api/outreach/${a.o.id}/send`).send({ confirm_to: opts?.email ?? RECIPIENT });
  expect([r.status, JSON.stringify(r.body?.error ?? null)]).toEqual([200, 'null']);
  const e = await db()('email_messages').where({ outreach_id: a.o.id, status: 'sent' }).first();
  const fu = (await api.get(`/api/outreach/${a.o.id}`)).body.followups[0];
  return { ...a, threadId: e.gmail_thread_id, sentAt: Date.parse(`${e.sent_at.replace(' ', 'T')}Z`), fid: fu?.id };
}

/** A second contact (Sam Lee, sam@acme.com) on the same job, emailed through the fake Gmail. */
async function secondEmail(first) {
  const { body: contact } = await api.post('/api/contacts').send({ company_id: first.job.company_id, job_id: first.job.id, full_name: 'Sam Lee', designation: 'Engineering Manager', email: 'sam@acme.com' });
  getAiProvider().enqueue({ ...goodDraft, body: goodDraft.body.replace('Hi Priya', 'Hi Sam') });
  const { body: o } = await api.post('/api/outreach/generate').send({ job_id: first.job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
  expect((await api.post(`/api/outreach/${o.id}/approve`)).status).toBe(200);
  const r = await api.post(`/api/outreach/${o.id}/send`).send({ confirm_to: 'sam@acme.com' });
  expect([r.status, JSON.stringify(r.body?.error ?? null)]).toEqual([200, 'null']);
  const e = await db()('email_messages').where({ outreach_id: o.id, status: 'sent' }).first();
  return { job: first.job, contact, o, threadId: e.gmail_thread_id, sentAt: Date.parse(`${e.sent_at.replace(' ', 'T')}Z`) };
}

let seq = 0;
/** Add an incoming message to a thread `minutes` after the first send. */
function incoming(t, { from = `Priya Sharma <${RECIPIENT}>`, minutes = 30, ...rest } = {}) {
  seq += 1;
  const m = msg({ id: hex('b', seq), threadId: t.threadId, from, at: t.sentAt + minutes * MIN, ...rest });
  google.state.threads[t.threadId].push(m);
  return m;
}
// The shared test app counts every request against the reply-check rate limit; checks here use their own app (same
// database) so the server's own cooldown and one-at-a-time rules are what's tested. The limit has its own test below.
const syncApp = createApp({ replySyncLimit: { perMinute: 100_000, perHour: 100_000 } });
const check = (trigger = 'manual') => request(syncApp).post('/api/replies/sync').set('X-Requested-With', 'job-agent').send({ trigger });
/** Let the next manual check past the one-minute cooldown, as if time passed. */
const ageRuns = () => db()('gmail_sync_runs').update({ finished_at: toDbTime(new Date(Date.now() - 20 * MIN)), started_at: toDbTime(new Date(Date.now() - 21 * MIN)) });
const replies = (outreachId) => db()('email_replies').where({ outreach_id: outreachId }).orderBy('id');
const events = (outreachId, type) => db()('outreach_events').where({ outreach_id: outreachId, event_type: type });
const followups = (outreachId) => db()('followups').where({ outreach_id: outreachId }).orderBy('id');

// ============================================================================================== matching (pure)
describe('M8.3 reply matching rules', () => {
  const base = { accountEmail: ME, ownMessageIds: new Set(['own1']), contactEmail: 'Priya@Acme.com', firstSentAt: Date.UTC(2027, 0, 5), sharedThread: false };
  const m = (over = {}) => ({ id: 'x1', labelIds: ['INBOX'], internalDate: Date.UTC(2027, 0, 6), mimeType: 'text/plain', headers: { from: 'Priya <priya@acme.com>' }, ...over });

  it('parses only a real address from From', () => {
    expect(parseAddress('Priya Sharma <Priya@Acme.COM>')).toBe('priya@acme.com');
    expect(parseAddress('priya@acme.com')).toBe('priya@acme.com');
    expect(parseAddress('"Sharma, Priya" <priya@acme.com>')).toBe('priya@acme.com');
    expect(parseAddress('Priya Sharma')).toBeNull();
    expect(parseAddress('')).toBeNull();
  });
  it('confirms only an exact (case-insensitive) sender match', () => {
    expect(classifyMessage(m(), base)).toMatchObject({ kind: 'reply', status: 'confirmed', match_reason: 'sender_matches_contact', from_email: 'priya@acme.com' });
    expect(classifyMessage(m({ headers: { from: 'priya@acme.co' } }), base)).toMatchObject({ kind: 'other_sender', status: 'needs_review' });
    expect(classifyMessage(m({ headers: { from: 'priya.sharma@acme.com' } }), base)).toMatchObject({ status: 'needs_review', match_reason: 'different_sender' });
    expect(classifyMessage(m({ headers: { from: 'Priya Sharma' } }), base)).toMatchObject({ status: 'needs_review', match_reason: 'no_sender' });
    expect(classifyMessage(m(), { ...base, sharedThread: true })).toMatchObject({ kind: 'reply', status: 'needs_review', match_reason: 'thread_shared' });
  });
  it('excludes own sent messages, drafts, messages from your address and anything before the first send', () => {
    expect(classifyMessage(m({ id: 'own1' }), base)).toBeNull();
    expect(classifyMessage(m({ labelIds: ['SENT'] }), base)).toBeNull();
    expect(classifyMessage(m({ labelIds: ['DRAFT'] }), base)).toBeNull();
    expect(classifyMessage(m({ headers: { from: `Me <${ME.toUpperCase()}>` } }), base)).toBeNull();
    expect(classifyMessage(m({ internalDate: base.firstSentAt - 10 * MIN }), base)).toBeNull();
    expect(classifyMessage(m({ internalDate: base.firstSentAt - 2 * MIN }), base)).not.toBeNull(); // clock skew allowed
  });
  it('holds automatic replies and bounces for review, even from the contact', () => {
    for (const headers of [{ 'auto-submitted': 'auto-replied' }, { 'x-autoreply': 'yes' }, { 'x-autorespond': '1' }, { precedence: 'auto_reply' }, { precedence: 'bulk' }]) {
      expect(classifyMessage(m({ headers: { from: 'priya@acme.com', ...headers } }), base)).toMatchObject({ kind: 'auto_reply', status: 'needs_review' });
    }
    expect(classifyMessage(m({ headers: { from: 'priya@acme.com', 'auto-submitted': 'no' } }), base)).toMatchObject({ status: 'confirmed' });
    expect(classifyMessage(m({ headers: { from: 'Mail Delivery Subsystem <MAILER-DAEMON@googlemail.com>' } }), base)).toMatchObject({ kind: 'bounce', status: 'needs_review' });
    expect(classifyMessage(m({ headers: { from: 'postmaster@acme.com' } }), base)).toMatchObject({ kind: 'bounce' });
    expect(classifyMessage(m({ mimeType: 'multipart/report' }), base)).toMatchObject({ kind: 'bounce' });
  });
});

// =========================================================================================== scopes and consent
describe('M8.3 Gmail permission: send-only by default, metadata only on request', () => {
  it('the normal connect asks for openid, email and gmail.send only', async () => {
    expect(GMAIL_SCOPES).toEqual(['openid', 'email', 'https://www.googleapis.com/auth/gmail.send']);
    const { body } = await api.post('/api/gmail/oauth/start');
    expect(new URL(body.url).searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send');
  });
  it('only the explicit "enable reply detection" request adds gmail.metadata, never readonly or full access', async () => {
    const { body } = await api.post('/api/gmail/oauth/start').send({ enable_replies: true });
    const scope = new URL(body.url).searchParams.get('scope').split(' ');
    expect(scope).toEqual(['openid', 'email', 'https://www.googleapis.com/auth/gmail.send', METADATA]);
    expect(scope.join(' ')).not.toMatch(/readonly|gmail\.modify|mail\.google\.com/);
    for (const b of [{ enable_replies: false }, { enable_replies: 'yes' }, { scope: 'https://mail.google.com/' }]) {
      expect((await api.post('/api/gmail/oauth/start').send(b)).status).toBe(400);
    }
  });
  it('declining the extra permission leaves a working send-only connection', async () => {
    google.state.grantMetadata = false;
    const { body } = await api.post('/api/gmail/oauth/start').send({ enable_replies: true });
    await api.get(`/api/gmail/oauth/callback?code=abc&state=${new URL(body.url).searchParams.get('state')}`);
    gmailService.__resetCache();
    const s = (await api.get('/api/gmail/status')).body;
    expect(s).toMatchObject({ connected: true, can_read_replies: false });
    const t = await sentEmail();
    expect(t.threadId).toBeTruthy();
    expect((await api.get('/api/replies/sync-status')).body).toMatchObject({ available: false, reason: 'send_only' });
    const r = await check();
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('READ_SCOPE_MISSING');
    expect((await check('on_open')).body).toEqual({ ran: false, reason: 'send_only' });
    expect(google.state.reads).toHaveLength(0);
  });
  it('with permission granted, status says reply detection is on; stored scopes never include unknown ones', async () => {
    await connect({ replies: true });
    expect((await api.get('/api/gmail/status')).body).toMatchObject({ connected: true, can_read_replies: true, account_email: ME });
    expect((await db()('oauth_tokens').first()).scopes.split(' ')).toContain(METADATA);
  });
  it('not connected: detection unavailable, checks refused, no Gmail call', async () => {
    expect((await api.get('/api/replies/sync-status')).body).toMatchObject({ available: false, reason: 'not_connected' });
    expect((await check()).body.error.code).toBe('GMAIL_NOT_CONNECTED');
    expect(google.state.reads).toHaveLength(0);
  });
});

// ================================================================================================= detection
describe('M8.3 reply detection', () => {
  it('a reply from the contact’s exact address marks the conversation replied and closes its open follow-up', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t, { from: 'Priya Sharma <PRIYA@acme.com>', minutes: 90 });
    const scheduledBefore = (await events(t.o.id, 'followup_scheduled')).length;
    const r = await check();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ran: true, run: { status: 'ok', threads_checked: 1, replies_found: 1, needs_review: 0, error_code: null } });
    // metadata only, with the allowlisted headers
    const url = new URL(google.state.reads[0]);
    expect(url.searchParams.get('format')).toBe('metadata');
    expect(url.searchParams.getAll('metadataHeaders')).toEqual(['From', 'Auto-Submitted', 'X-Autoreply', 'X-Autorespond', 'Precedence', 'Content-Type']);

    const o = await db()('outreach').where({ id: t.o.id }).first();
    expect(o.status).toBe('replied');
    expect(o.replied_at).toBe(toDbTime(new Date(t.sentAt + 90 * MIN)));
    expect(o.reply_checked_at).toBeTruthy();
    const [fu] = await followups(t.o.id);
    expect(fu).toMatchObject({ status: 'skipped', skip_reason: 'reply' });
    expect((await api.get(`/api/outreach/${t.o.id}`)).body.followups[0].closed_by_reply).toBe(true);
    const rows = await replies(t.o.id);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['created_at', 'from_email', 'gmail_message_id', 'gmail_thread_id', 'id', 'kind', 'match_reason', 'outreach_id', 'received_at', 'reviewed_at', 'status', 'updated_at']);
    expect(rows[0]).toMatchObject({ from_email: 'priya@acme.com', kind: 'reply', status: 'confirmed' });
    expect(JSON.stringify(rows)).not.toMatch(/confidential subject|private snippet/);
    const ev = await events(t.o.id, 'marked_replied');
    expect(ev).toHaveLength(1);
    expect(JSON.parse(ev[0].payload)).toEqual({ source: 'gmail', reply_id: rows[0].id });
    // nothing was sent, drafted or scheduled because of the reply
    expect(google.state.sent).toHaveLength(1);
    expect(await followups(t.o.id)).toHaveLength(1);
    expect(await events(t.o.id, 'followup_scheduled')).toHaveLength(scheduledBefore);
    expect(await events(t.o.id, 'followup_reopened')).toHaveLength(0);
  });

  it('own messages, drafts and messages from your own address are ignored', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t, { labels: ['DRAFT'], from: `Jane <${ME}>` });
    incoming(t, { labels: ['SENT'], from: `Jane <${ME}>` });
    incoming(t, { labels: ['INBOX'], from: `Jane <${ME}>` });
    incoming(t, { minutes: -60 }); // before the first email
    const r = await check();
    expect(r.body.run).toMatchObject({ status: 'ok', replies_found: 0, needs_review: 0 });
    expect(await replies(t.o.id)).toHaveLength(0);
    expect((await db()('outreach').where({ id: t.o.id }).first()).status).toBe('sent');
  });

  it('automatic replies, bounces and other senders wait for review and change nothing', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t, { headers: { 'Auto-Submitted': 'auto-replied' } });
    incoming(t, { from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', mimeType: 'multipart/report' });
    incoming(t, { from: 'Sam Lee <sam@acme.com>' });
    const r = await check();
    expect(r.body.run).toMatchObject({ replies_found: 0, needs_review: 3 });
    expect((await replies(t.o.id)).map((x) => [x.kind, x.status])).toEqual([
      ['auto_reply', 'needs_review'],
      ['bounce', 'needs_review'],
      ['other_sender', 'needs_review'],
    ]);
    expect((await db()('outreach').where({ id: t.o.id }).first()).status).toBe('sent');
    expect((await followups(t.o.id))[0].status).toBe('pending');
    expect(await events(t.o.id, 'marked_replied')).toHaveLength(0);
    expect((await api.get('/api/replies/sync-status')).body.pending_review).toBe(3);
  });

  it('several replies in one thread: each stored once, one status change', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t, { minutes: 30 });
    incoming(t, { minutes: 50 });
    const r = await check();
    expect(r.body.run.replies_found).toBe(2);
    expect((await replies(t.o.id)).map((x) => x.status)).toEqual(['confirmed', 'confirmed']);
    expect(await events(t.o.id, 'marked_replied')).toHaveLength(1);
    expect((await db()('outreach').where({ id: t.o.id }).first()).replied_at).toBe(toDbTime(new Date(t.sentAt + 30 * MIN)));
  });

  it('checking again never adds a message, a status change or a timeline entry twice', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t);
    incoming(t, { from: 'sam@acme.com' });
    await check();
    const tl = (await contactTimeline(t.contact.id, '?limit=100')).body.items;
    for (let i = 0; i < 2; i++) {
      await ageRuns();
      const r = await check();
      expect(r.body.run).toMatchObject({ status: 'ok', replies_found: 0, needs_review: 0 });
    }
    expect(await replies(t.o.id)).toHaveLength(2);
    expect(await events(t.o.id, 'marked_replied')).toHaveLength(1);
    expect((await contactTimeline(t.contact.id, '?limit=100')).body.items).toEqual(tl);
  });

  it('a later reply after a confirmed one is recorded without changing anything else', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t);
    await check();
    const before = await db()('outreach').where({ id: t.o.id }).first();
    incoming(t, { minutes: 300 });
    await ageRuns();
    expect((await check()).body.run.replies_found).toBe(1);
    const after = await db()('outreach').where({ id: t.o.id }).first();
    expect(after.replied_at).toBe(before.replied_at);
    expect(await events(t.o.id, 'marked_replied')).toHaveLength(1);
  });

  it('one check at a time, a one-minute cooldown, and on-open checks only when stale', async () => {
    await connect({ replies: true });
    await sentEmail();
    const [runId] = await db()('gmail_sync_runs').insert({ trigger: 'manual', status: 'running', started_at: toDbTime(new Date()) });
    const busy = await check();
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('SYNC_RUNNING');
    expect((await check('on_open')).body).toEqual({ ran: false, reason: 'running' });
    await expect(db()('gmail_sync_runs').insert({ trigger: 'manual', status: 'running' })).rejects.toThrow(/UNIQUE/);
    // a "running" check older than ten minutes was interrupted
    await db()('gmail_sync_runs').where({ id: runId }).update({ started_at: toDbTime(new Date(Date.now() - 11 * MIN)) });
    expect((await check()).status).toBe(200);
    expect(await db()('gmail_sync_runs').where({ id: runId }).first()).toMatchObject({ status: 'failed', error_code: 'INTERRUPTED' });
    const again = await check();
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe('SYNC_COOLDOWN');
    expect((await check('on_open')).body).toEqual({ ran: false, reason: 'fresh' });
    const reads = google.state.reads.length;
    await ageRuns();
    expect((await check('on_open')).body.ran).toBe(true);
    expect(google.state.reads.length).toBe(reads + 1);
  });

  it('two checks at once: one runs, the other is refused, nothing is recorded twice', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t);
    const real = google;
    __setGoogleFetch(async (url, opts) => {
      if (url.includes('/threads/')) await new Promise((r) => setTimeout(r, 100)); // keep the first check in flight
      return real(url, opts);
    });
    const [a, b] = await Promise.all([check(), check()]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((x) => x.status === 409).body.error.code).toBe('SYNC_RUNNING');
    expect(await replies(t.o.id)).toHaveLength(1);
    expect(await events(t.o.id, 'marked_replied')).toHaveLength(1);
  });

  it.each([
    ['401', 'GMAIL_RECONNECT_REQUIRED'],
    ['403', 'READ_SCOPE_MISSING'],
    ['403rate', 'GMAIL_RATE_LIMITED'],
    ['429', 'GMAIL_RATE_LIMITED'],
    ['500', 'GMAIL_UNAVAILABLE'],
    ['network', 'GMAIL_UNAVAILABLE'],
    ['400', 'GMAIL_READ_FAILED'],
  ])('Gmail %s → a failed check with code %s, no Gmail text, no changes', async (mode, code) => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t);
    google.state.readMode = mode;
    const r = await check();
    expect(r.status).toBe(200);
    expect(r.body.run).toMatchObject({ status: 'failed', error_code: code, threads_checked: 0 });
    expect(JSON.stringify(r.body)).not.toMatch(/leak|Gmail says/);
    expect(await replies(t.o.id)).toHaveLength(0);
    expect((await api.get('/api/replies/sync-status')).body.last_run.error_code).toBe(code);
  });

  it('a thread deleted from Gmail (404) is skipped; the others are still checked', async () => {
    await connect({ replies: true });
    const a = await sentEmail();
    const b = await secondEmail(a);
    delete google.state.threads[a.threadId];
    incoming(b, { from: 'sam@acme.com' });
    const r = await check();
    expect(r.body.run).toMatchObject({ status: 'ok', threads_checked: 2, replies_found: 1 });
    expect((await db()('outreach').where({ id: b.o.id }).first()).status).toBe('replied');
  });

  it('a stop part-way records what was checked as partial', async () => {
    await connect({ replies: true });
    const a = await sentEmail();
    await secondEmail(a);
    incoming(a);
    const real = google;
    let n = 0;
    __setGoogleFetch(async (url, opts) => (url.includes('/threads/') && ++n === 2 ? json({ error: { message: 'x' } }, 429) : real(url, opts)));
    const r = await check();
    expect(r.body.run).toMatchObject({ status: 'partial', threads_checked: 1, replies_found: 1, error_code: 'GMAIL_RATE_LIMITED' });
  });

  it('conversations without a Gmail thread id (LinkedIn, or marked sent by hand) are never read', async () => {
    await connect({ replies: true });
    const { job, contact } = await seedOutreach();
    await api.patch(`/api/contacts/${contact.id}`).send({ linkedin_url: `https://www.linkedin.com/in/test-${contact.id}` });
    getAiProvider().enqueue({ subject: null, body: 'Hi Priya, I build Node.js APIs and saw the Backend Engineer role at Acme. Would love to connect. Jane', claims: [] });
    const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'linkedin', message_type: 'linkedin_followup' });
    await api.post(`/api/outreach/${o.id}/approve`);
    await api.post(`/api/outreach/${o.id}/status`).send({ status: 'sent' });
    const r = await check();
    expect(r.body.run).toMatchObject({ status: 'ok', threads_checked: 0 });
    expect(google.state.reads).toHaveLength(0);
  });

  it('a thread shared by two conversations is never confirmed automatically', async () => {
    await connect({ replies: true });
    const a = await sentEmail();
    const b = await secondEmail(a);
    await db()('email_messages').where({ outreach_id: b.o.id }).update({ gmail_thread_id: a.threadId });
    incoming(a);
    await check();
    expect((await replies(a.o.id)).map((x) => [x.status, x.match_reason])).toEqual([['needs_review', 'thread_shared']]);
    expect((await db()('outreach').where({ id: a.o.id }).first()).status).toBe('sent');
  });

  it('a reply closes only open follow-ups: skipped and completed ones are left as they were', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    // completing one may schedule the next automatically (M8.2); otherwise schedule it yourself
    const openOne = async (hours) => {
      const open = (await followups(t.o.id)).find((f) => ['pending', 'drafted', 'approved'].includes(f.status));
      if (open) return open;
      expect((await api.post(`/api/outreach/${t.o.id}/followups`).send({ due_at: new Date(Date.now() + hours * 3_600_000).toISOString() })).status).toBe(201);
      return (await followups(t.o.id)).find((f) => f.status === 'pending');
    };
    expect((await api.post(`/api/followups/${t.fid}/mark`).send({ status: 'completed' })).status).toBe(200);
    const second = await openOne(48);
    expect((await api.post(`/api/followups/${second.id}/mark`).send({ status: 'skipped', reason: 'Not needed' })).status).toBe(200);
    const third = await openOne(96);
    expect(new Set([t.fid, second.id, third.id]).size).toBe(3);
    const before = await followups(t.o.id);
    incoming(t);
    await check();
    const after = await followups(t.o.id);
    expect(after).toHaveLength(before.length);
    for (const f of before.filter((x) => x.id !== third.id)) expect(after.find((x) => x.id === f.id)).toEqual(f);
    expect(after.find((x) => x.id === third.id)).toMatchObject({ status: 'skipped', skip_reason: 'reply' });
    expect(before.find((x) => x.id === second.id).skip_reason).not.toBe('reply');
  });

  it('a status you set (replied by hand, unsuccessful) is never changed, but the detected reply is still shown', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    expect((await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'replied', note: 'They called me' })).status).toBe(200);
    const manual = await db()('outreach').where({ id: t.o.id }).first();
    incoming(t);
    await check();
    expect(await db()('outreach').where({ id: t.o.id }).first()).toEqual({ ...manual, reply_checked_at: expect.any(String) });
    expect(await events(t.o.id, 'marked_replied')).toHaveLength(1); // yours only
    const labels = (await contactTimeline(t.contact.id, '?limit=100')).body.items.map((i) => i.label);
    expect(labels).toContain('Reply recorded');
    expect(labels).toContain('Reply received');

    const u = await secondEmail(t);
    await api.post(`/api/outreach/${u.o.id}/status`).send({ status: 'unsuccessful' });
    incoming(u, { from: 'sam@acme.com' });
    await ageRuns();
    await check();
    expect((await db()('outreach').where({ id: u.o.id }).first()).status).toBe('unsuccessful');
  });

  it('the campaign shows the reply (its own status follows on view)', async () => {
    await connect({ replies: true });
    const { job, contact } = await seedOutreach();
    await api.patch(`/api/contacts/${contact.id}`).send({ linkedin_url: 'https://www.linkedin.com/in/priya-sharma-test' });
    getAiProvider().enqueue({ subject: null, body: 'Hi Priya, I build Node.js APIs and saw the Backend Engineer role. Would love to connect. Jane', claims: [] });
    getAiProvider().enqueue(goodDraft);
    expect((await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [contact.id] })).status).toBe(200);
    const row = (await api.post(`/api/jobs/${job.id}/campaign/approve-drafts`)).body.contacts[0];
    expect((await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [row.email.id], confirm_recipients: [RECIPIENT] })).status).toBe(200);
    const e = await db()('email_messages').where({ outreach_id: row.email.id, status: 'sent' }).first();
    incoming({ threadId: e.gmail_thread_id, sentAt: Date.parse(`${e.sent_at.replace(' ', 'T')}Z`) });
    await check();
    const view = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    expect(view.contacts[0].state).toBe('replied');
    // the campaign's mirror of the reply doesn't add a second timeline entry
    const items = (await contactTimeline(contact.id, '?limit=100')).body.items;
    expect(items.filter((i) => ['response_recorded', 'reply_received'].includes(i.type)).map((i) => i.type)).toEqual(['reply_received']);
  });
});

// ============================================================================================== review actions
describe('M8.3 needs-your-review: confirm and dismiss', () => {
  async function review() {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t, { from: 'Priya at home <priya.sharma@gmail.com>' });
    await check();
    const [r] = (await api.get('/api/replies?status=needs_review')).body.items;
    return { ...t, r };
  }

  it('lists the message with only the listed fields, no Gmail message id, subject or text', async () => {
    const { r } = await review();
    expect(Object.keys(r).sort()).toEqual(['company', 'contact_id', 'contact_name', 'from_email', 'gmail_thread_id', 'id', 'job', 'kind', 'match_reason', 'outreach_id', 'outreach_status', 'received_at', 'reviewed_at', 'status']);
    expect(r).toMatchObject({ kind: 'other_sender', status: 'needs_review', from_email: 'priya.sharma@gmail.com', contact_name: 'Priya Sharma', company: 'Acme' });
    const all = JSON.stringify((await api.get('/api/replies')).body);
    expect(all).not.toMatch(/confidential subject|private snippet|gmail_message_id|at-r-|rt-r-/);
  });

  it('confirm: marks the conversation replied and closes its follow-up; repeating it changes nothing', async () => {
    const { r, o } = await review();
    const c = await api.post(`/api/replies/${r.id}/confirm`);
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ status: 'confirmed', outreach_status: 'replied' });
    expect((await followups(o.id))[0]).toMatchObject({ status: 'skipped', skip_reason: 'reply' });
    expect((await api.post(`/api/replies/${r.id}/confirm`)).status).toBe(200);
    expect(await events(o.id, 'marked_replied')).toHaveLength(1);
    const d = await api.post(`/api/replies/${r.id}/dismiss`);
    expect(d.status).toBe(409);
    expect(d.body.error.code).toBe('REPLY_CONFIRMED');
  });

  it('dismiss: hidden from the list and the timeline; repeat-safe; can still be confirmed later', async () => {
    const { r, o, contact } = await review();
    expect((await contactTimeline(contact.id, '?limit=100')).body.items.some((i) => i.type === 'reply_needs_review')).toBe(true);
    expect((await api.post(`/api/replies/${r.id}/dismiss`)).body.status).toBe('dismissed');
    expect((await api.post(`/api/replies/${r.id}/dismiss`)).body.status).toBe('dismissed');
    expect((await api.get('/api/replies?status=needs_review')).body.items).toHaveLength(0);
    expect((await contactTimeline(contact.id, '?limit=100')).body.items.some((i) => i.id === `reply-${r.id}`)).toBe(false);
    expect((await db()('outreach').where({ id: o.id }).first()).status).toBe('sent');
    expect((await api.post(`/api/replies/${r.id}/confirm`)).body.status).toBe('confirmed');
  });

  it('unknown ids are 404; bad ids and filters are 400', async () => {
    expect((await api.post('/api/replies/999/confirm')).status).toBe(404);
    expect((await api.post('/api/replies/999/dismiss')).status).toBe(404);
    expect((await api.post('/api/replies/abc/confirm')).status).toBe(400);
    expect((await api.get('/api/replies?status=everything')).status).toBe(400);
    expect((await api.get('/api/replies?cursor=bad')).status).toBe(400);
    expect((await check('pre_send')).status).toBe(400);
  });

  it('paginates newest first by received time', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    for (let i = 1; i <= 3; i++) incoming(t, { from: `x${i}@acme.com`, minutes: i * 10 });
    await check();
    const p1 = (await api.get('/api/replies?limit=2')).body;
    expect(p1.items.map((x) => x.from_email)).toEqual(['x3@acme.com', 'x2@acme.com']);
    const p2 = (await api.get(`/api/replies?limit=2&cursor=${p1.next_cursor}`)).body;
    expect(p2.items.map((x) => x.from_email)).toEqual(['x1@acme.com']);
    expect(p2.next_cursor).toBeNull();
  });
});

// ============================================================================================ pre-send check
describe('M8.3 pre-send reply check for follow-up emails', () => {
  async function ready() {
    await connect({ replies: true });
    const t = await sentEmail();
    const fid = await approvedFollowup(t.o.id);
    return { ...t, fid };
  }
  const sendFollowup = (fid) => api.post(`/api/followups/${fid}/send`).send({ confirm_to: RECIPIENT });

  it('a new reply blocks the send: nothing is reserved or sent, and the follow-up closes by reply', async () => {
    const t = await ready();
    incoming(t);
    const r = await sendFollowup(t.fid);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('REPLY_DETECTED');
    expect(google.state.sent).toHaveLength(1); // only the first email
    expect(await db()('email_messages').where({ followup_id: t.fid })).toHaveLength(0);
    expect(await db()('followups').where({ id: t.fid }).first()).toMatchObject({ status: 'skipped', skip_reason: 'reply' });
    expect((await db()('outreach').where({ id: t.o.id }).first()).status).toBe('replied');
    expect(await db()('gmail_sync_runs').where({ trigger: 'pre_send' }).first()).toMatchObject({ status: 'ok', replies_found: 1 });
  });

  it('a message awaiting review blocks the send until you decide; after dismissing, the send goes ahead', async () => {
    const t = await ready();
    incoming(t, { headers: { 'Auto-Submitted': 'auto-replied' } });
    const r = await sendFollowup(t.fid);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('REPLY_NEEDS_REVIEW');
    expect(google.state.sent).toHaveLength(1);
    expect((await db()('followups').where({ id: t.fid }).first()).status).toBe('approved');
    const [rev] = (await api.get('/api/replies?status=needs_review')).body.items;
    await api.post(`/api/replies/${rev.id}/dismiss`);
    expect((await sendFollowup(t.fid)).status).toBe(200);
    expect(google.state.sent).toHaveLength(2);
    expect(google.state.sent[1].threadId).toBe(t.threadId);
  });

  it('no reply: the send goes ahead after a single metadata read of that thread', async () => {
    const t = await ready();
    expect((await sendFollowup(t.fid)).status).toBe(200);
    expect(google.state.reads).toHaveLength(1);
    expect(google.state.reads[0]).toContain(t.threadId);
    expect(google.state.sent).toHaveLength(2);
  });

  it('send-only permission: no thread is read and sending works as before', async () => {
    await connect({ replies: false });
    const t = await sentEmail();
    const fid = await approvedFollowup(t.o.id);
    incoming(t); // there is a reply, but the app can't see it
    expect((await sendFollowup(fid)).status).toBe(200);
    expect(google.state.reads).toHaveLength(0);
  });

  it('Gmail unreadable (rate limited): the send still goes ahead as before M8.3', async () => {
    const t = await ready();
    google.state.readMode = '429';
    expect((await sendFollowup(t.fid)).status).toBe(200);
    expect(google.state.sent).toHaveLength(2);
    expect(await db()('gmail_sync_runs').where({ trigger: 'pre_send' }).first()).toMatchObject({ status: 'failed', error_code: 'GMAIL_RATE_LIMITED' });
  });

  it('a revoked connection (401) stops the send before anything is reserved or sent', async () => {
    const t = await ready();
    google.state.readMode = '401';
    const r = await sendFollowup(t.fid);
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('GMAIL_RECONNECT_REQUIRED');
    expect(google.state.sent).toHaveLength(1);
    expect(await db()('email_messages').where({ followup_id: t.fid })).toHaveLength(0);
    expect((await db()('followups').where({ id: t.fid }).first()).status).toBe('approved');
  });

  it('a message that arrived before your last email doesn’t block the next follow-up', async () => {
    const t = await ready();
    incoming(t, { from: 'sam@acme.com', minutes: 1 }); // right after the first email
    await check();
    const [rev] = (await api.get('/api/replies?status=needs_review')).body.items;
    expect(rev).toBeTruthy();
    // you sent a follow-up after it (simulated: the first email's send time moves before, a later email after)
    await db()('email_messages').where({ outreach_id: t.o.id }).update({ sent_at: toDbTime(new Date(t.sentAt + 60 * MIN)) });
    expect((await sendFollowup(t.fid)).status).toBe(200);
  });
});

// ==================================================================================== manual reply (Phase A)
describe('M8.3 recording a reply yourself', () => {
  it('accepts the received date and a note; closes open follow-ups as "closed by reply"', async () => {
    await connect();
    const t = await sentEmail();
    const sentAt = t.sentAt - 5 * 60 * MIN; // as if sent five hours ago
    await db()('outreach').where({ id: t.o.id }).update({ sent_at: toDbTime(new Date(sentAt)) });
    const when = new Date(sentAt + 120 * MIN).toISOString();
    const r = await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'replied', replied_at: when, note: 'Asked for my CV' });
    expect(r.status).toBe(200);
    expect((await db()('outreach').where({ id: t.o.id }).first()).replied_at).toBe(toDbTime(new Date(when)));
    expect((await api.get(`/api/outreach/${t.o.id}`)).body.followups[0]).toMatchObject({ status: 'skipped', closed_by_reply: true });
    const fu = (await api.get('/api/followups?section=skipped&tz=UTC')).body.items[0];
    expect(fu).toMatchObject({ closed_by_reply: true, replied_at: expect.any(String) });
    expect(fu).not.toHaveProperty('skip_reason');
    // reopening is refused while the conversation is replied
    expect((await api.post(`/api/followups/${fu.id}/reopen`)).status).toBe(409);
  });
  it('refuses a received date in the future, before the email, or on another status', async () => {
    await connect();
    const t = await sentEmail();
    const future = await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'replied', replied_at: new Date(Date.now() + 3 * 3_600_000).toISOString() });
    expect([future.status, future.body.error.code]).toEqual([400, 'REPLY_IN_FUTURE']);
    const early = await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'replied', replied_at: new Date(t.sentAt - 3 * 24 * 3_600_000).toISOString() });
    expect([early.status, early.body.error.code]).toEqual([400, 'REPLY_BEFORE_SEND']);
    expect((await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'no_response', replied_at: new Date().toISOString() })).status).toBe(400);
    expect((await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'replied', replied_at: 'yesterday' })).status).toBe(400);
    expect((await db()('outreach').where({ id: t.o.id }).first()).status).toBe('sent');
  });
  it('no_response leaves follow-ups alone; not interested closes them without "by reply"', async () => {
    await connect();
    const t = await sentEmail();
    await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'no_response' });
    expect((await followups(t.o.id))[0].status).toBe('pending');
    await api.post(`/api/outreach/${t.o.id}/status`).send({ status: 'unsuccessful' });
    expect((await followups(t.o.id))[0]).toMatchObject({ status: 'skipped' });
    expect((await followups(t.o.id))[0].skip_reason).not.toBe('reply');
  });
  it('the outreach and dashboard rows carry the Gmail thread id for "Open in Gmail"', async () => {
    await connect();
    const t = await sentEmail();
    expect((await api.get(`/api/outreach/${t.o.id}`)).body.gmail_thread_id).toBe(t.threadId);
    expect((await api.get(`/api/outreach?contact_id=${t.contact.id}`)).body.find((x) => x.id === t.o.id).gmail_thread_id).toBe(t.threadId);
  });
});

// ====================================================================================== security and privacy
describe('M8.3 sign-in, CSRF, rate limits and logs', () => {
  it('needs sign-in for every endpoint and the CSRF header for checks and decisions', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    for (const u of ['/api/replies', '/api/replies/sync-status']) expect([u, (await request(app).get(u)).status]).toEqual([u, 401]);
    for (const u of ['/api/replies/sync', '/api/replies/1/confirm', '/api/replies/1/dismiss']) {
      expect([401, 403]).toContain((await request(app).post(u).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({})).status);
    }
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    expect((await s.get('/api/replies/sync-status')).status).toBe(200);
    expect((await request(app).post('/api/replies/sync').set('Cookie', s.cookie).set('Origin', LOCAL).send({ trigger: 'manual' })).status).toBe(403);
    expect(await db()('gmail_sync_runs')).toHaveLength(0);
  });

  it('reply checks have their own rate limit', async () => {
    const app = createApp({ auth: null, replySyncLimit: { perMinute: 2, perHour: 10 } });
    const post = () => request(app).post('/api/replies/sync').set('X-Requested-With', 'job-agent').send({ trigger: 'on_open' });
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    const r = await post();
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('RATE_LIMITED');
  });

  it('logs never contain tokens, addresses, headers or Gmail’s error text', async () => {
    const logged = [];
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) vi.spyOn(logger, level).mockImplementation((...args) => logged.push(JSON.stringify(args)));
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t);
    incoming(t, { from: 'sam@acme.com' });
    await check();
    google.state.readMode = '403';
    await ageRuns();
    await check();
    google.state.readMode = 'network';
    await ageRuns();
    await check();
    const all = logged.join('\n');
    expect(all).not.toMatch(/at-r-|rt-r-|priya@|sam@|confidential|snippet|leak|Gmail says|Bearer/i);
    expect(all).toContain('READ_SCOPE_MISSING');
  });

  it('sync status and runs expose counts and codes only', async () => {
    await connect({ replies: true });
    await sentEmail();
    await check();
    const s = (await api.get('/api/replies/sync-status')).body;
    expect(Object.keys(s).sort()).toEqual(['available', 'last_run', 'last_success_at', 'pending_review', 'reason']);
    expect(Object.keys(s.last_run).sort()).toEqual(['error_code', 'finished_at', 'id', 'needs_review', 'replies_found', 'started_at', 'status', 'threads_checked', 'trigger']);
  });
});

// ================================================================================================ timeline
describe('M8.3 timeline: the fourth source', () => {
  it('shows "Reply received" once, never the address or subject, with M8.1 ids and pagination intact', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t);
    incoming(t, { from: 'mailer-daemon@googlemail.com', mimeType: 'multipart/report', minutes: 40 });
    await check();
    const items = (await contactTimeline(t.contact.id, '?limit=100')).body.items;
    const got = items.filter((i) => i.id.startsWith('reply-'));
    expect(got.map((i) => i.label)).toEqual(['Delivery failure reported: needs your review', 'Reply received']);
    expect(items.filter((i) => i.type === 'response_recorded')).toHaveLength(0); // the gmail mirror event is hidden
    expect(JSON.stringify(items)).not.toMatch(/priya@|mailer-daemon|confidential|gmail_message_id/);
    // page by one: every item exactly once
    const seen = [];
    let cursor = '';
    for (let i = 0; i < 50; i++) {
      const p = (await contactTimeline(t.contact.id, `?limit=1${cursor ? `&cursor=${cursor}` : ''}`)).body;
      seen.push(...p.items.map((x) => x.id));
      if (!p.next_cursor) break;
      cursor = p.next_cursor;
    }
    expect(seen).toEqual(items.map((i) => i.id));
    expect(new Set(seen).size).toBe(seen.length);
  });
});

// =============================================================================================== migration
describe('M8.3 migration', () => {
  const NAME = '20261225000021_reply_tracking.js';
  it('rolls back and re-applies with data present, keeping every earlier record', async () => {
    await connect({ replies: true });
    const t = await sentEmail();
    incoming(t);
    await check();
    const snap = async () => ({
      outreach: (await db()('outreach').orderBy('id').select()).map(({ reply_checked_at: _r, ...o }) => o),
      emails: await db()('email_messages').orderBy('id').select(),
      events: await db()('outreach_events').orderBy('id').select(),
      followups: await db()('followups').orderBy('id').select(),
    });
    const before = await snap();
    for (let cycle = 0; cycle < 2; cycle++) {
      await db().migrate.down();
      expect((await db()('knex_migrations').where({ name: NAME })).length).toBe(0);
      expect(await db().schema.hasTable('email_replies')).toBe(false);
      expect(await db().schema.hasTable('gmail_sync_runs')).toBe(false);
      expect(await db().schema.hasColumn('outreach', 'reply_checked_at')).toBe(false);
      expect(await snap()).toEqual(before);
      await db().migrate.latest();
      expect(await db().schema.hasTable('email_replies')).toBe(true);
      expect(await snap()).toEqual(before);
    }
    expect((await db().raw("SELECT name FROM sqlite_master WHERE type='index' AND name='gmail_sync_runs_one_running'"))).toHaveLength(1);
    expect((await db().raw('PRAGMA foreign_key_check')).length).toBe(0);
  });
});
