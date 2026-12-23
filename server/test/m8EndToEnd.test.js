/**
 * M8.5 end-to-end journeys across M8.1–M8.4, through the HTTP API only (as the app does), with a fake Google and an
 * in-memory database. Synthetic people at example.test; no live Gmail or paid provider call is possible: the fake throws
 * on any host it doesn't model.
 *
 * A: initial outreach through a campaign (contact review → campaign → draft edit → approve → confirmed send).
 * B: follow-up lifecycle (scheduled on send, snooze, reschedule, complete, skip, reopen, no duplicates, counts).
 * C: incoming replies (exact match, ambiguous review, confirm, dismiss, repeated checks, campaign, timeline, analytics).
 * D: send safety (concurrent sends, unknown outcomes, recording failure, replies before a follow-up, permissions).
 * E: analytics over everything the journeys wrote: global vs campaign scope, time zones, and strictly read-only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp } from '../src/app.js';
import { getAiProvider } from '../src/ai/index.js';
import { logger } from '../src/config/logger.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { campaignService } from '../src/services/campaigns/campaignService.js';
import { toDbTime } from '../src/services/followups/schedule.js';

const db = () => getDb();
const ME = 'me@example.test';
const SEND = 'https://www.googleapis.com/auth/gmail.send';
const METADATA = 'https://www.googleapis.com/auth/gmail.metadata';
const MIN = 60_000;
const TZ = 'Asia/Kolkata';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.y`;
const hex = (p, n) => `${p}${String(n).padStart(12, '0')}`;

/** Fake Google: tokens, send (modes ok / error / network / slow), metadata thread reads, revocation (401). */
function fakeGoogle() {
  const state = { grantMetadata: false, sendMode: 'ok', readMode: 'ok', sent: [], reads: [], threads: {}, hosts: [] };
  const fn = async (url, opts = {}) => {
    state.hosts.push(new URL(url).host);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      if (state.revoked) return json({ error: 'invalid_grant' }, 400);
      const p = new URLSearchParams(opts.body);
      if (p.get('grant_type') === 'authorization_code') return json({ access_token: 'at-e2e-1', refresh_token: 'rt-e2e-secret', expires_in: 3600, scope: ['openid', 'email', SEND, ...(state.grantMetadata ? [METADATA] : [])].join(' '), id_token: idToken(ME) });
      return json({ access_token: 'at-e2e-2', expires_in: 3600 });
    }
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
      if (state.sendMode === 'network') throw new Error('socket hang up at-e2e-leak');
      if (state.sendMode === 'error') return json({ error: { message: 'Backend Error at-e2e-leak' } }, 500);
      if (state.sendMode === 'revoked') return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
      if (state.sendMode === 'slow') await new Promise((r) => setTimeout(r, 50));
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
      if (state.readMode !== 'ok') return json({ error: { code: Number(state.readMode), message: 'nope' } }, Number(state.readMode));
      const id = new URL(url).pathname.split('/').pop();
      return state.threads[id] ? json({ messages: state.threads[id] }) : json({ error: { code: 404 } }, 404);
    }
    throw new Error(`unexpected host in test: ${url}`);
  };
  return Object.assign(fn, { state });
}
function msg({ id, threadId, labels = ['INBOX'], from, at, headers = {} }) {
  const h = [{ name: 'From', value: from }, { name: 'Subject', value: 'Re: private subject' }, ...Object.entries(headers).map(([name, value]) => ({ name, value }))];
  return { id, threadId, labelIds: labels, internalDate: String(at), snippet: 'private snippet', payload: { mimeType: 'text/plain', headers: h } };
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

// --------------------------------------------------------------------------------------------------- the journey
const draft = (name) => ({
  subject: 'Backend Engineer role at Acme',
  body: `Hello${name ? '' : ''},\n\nI saw the Backend Engineer opening at Acme. During my internship at Globex I built REST APIs serving 10k daily users with Node.js, and I work with PostgreSQL regularly.\n\nWould you be open to a short chat about the role?\n\nThanks,\nJane`,
  claims: [
    { text: 'Internship at Globex building REST APIs', source: 'profile', ref: 'P3' },
    { text: 'Backend Engineer role at Acme', source: 'job', ref: 'J2' },
  ],
});
const PEOPLE = [
  ['Priya Sharma', 'Technical Recruiter', 'priya@example.test'],
  ['Sam Lee', 'Engineering Manager', 'sam@example.test'],
  ['Ana Ruiz', 'Talent Acquisition Partner', 'ana@example.test'],
  ['Tom Ng', 'Senior Software Engineer', 'tom@example.test'],
];
const syncApp = createApp({ replySyncLimit: { perMinute: 100_000, perHour: 100_000 } });
const check = () => request(syncApp).post('/api/replies/sync').set('X-Requested-With', 'job-agent').send({ trigger: 'manual' });
const ageRuns = () => db()('gmail_sync_runs').update({ finished_at: toDbTime(new Date(Date.now() - 20 * MIN)), started_at: toDbTime(new Date(Date.now() - 21 * MIN)) });

async function connect({ replies = false } = {}) {
  google.state.grantMetadata = replies;
  const { body } = await api.post('/api/gmail/oauth/start').send(replies ? { enable_replies: true } : {});
  await api.get(`/api/gmail/oauth/callback?code=abc&state=${new URL(body.url).searchParams.get('state')}`);
  gmailService.__resetCache();
}

/** Profile, a job, four people (one added as pending and then approved by review), a campaign with edited, approved drafts. */
async function campaignReady() {
  await api.patch('/api/settings').send({ ai_data_consent: true });
  await api.patch('/api/profile/basics').send({ full_name: 'Jane Doe' });
  await api.post('/api/profile/skills').send({ name: 'Node.js' });
  await api.post('/api/profile/skills').send({ name: 'PostgreSQL' });
  await api.post('/api/profile/experiences').send({ type: 'internship', company: 'Globex', title: 'Backend Intern', bullets: ['Built REST APIs serving 10k daily users'], technologies: ['Node.js'] });
  const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', description: 'Build APIs with Node.js, PostgreSQL and Kubernetes.', required_skills: ['Node.js', 'PostgreSQL'], company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/9' });
  const contacts = [];
  for (const [full_name, designation, email] of PEOPLE) contacts.push((await api.post('/api/contacts').send({ company_id: job.company_id, job_id: job.id, full_name, designation, email })).body);
  // review: one person goes back to pending, then you approve them again
  expect((await api.post(`/api/contacts/${contacts[3].id}/review`).send({ review_status: 'pending' })).status).toBe(200);
  expect((await api.post(`/api/contacts/${contacts[3].id}/review`).send({ review_status: 'approved' })).status).toBe(200);

  const ai = getAiProvider();
  for (const [name] of PEOPLE) ai.enqueue(draft(name.split(' ')[0]));
  const prep = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: contacts.map((c) => c.id) });
  expect(prep.status).toBe(200);
  const rows = prep.body.contacts;
  expect(rows.filter((r) => r.email?.status === 'draft')).toHaveLength(4);
  // you edit one draft before approving
  const priyaEmail = rows.find((r) => r.full_name === 'Priya Sharma').email.id;
  const edited = await api.put(`/api/outreach/${priyaEmail}/content`).send({ subject: 'Backend Engineer role at Acme (edited)', body: draft().body.replace('a short chat', 'a 15-minute chat') });
  expect(edited.status).toBe(200);
  const appr = await api.post(`/api/jobs/${job.id}/campaign/approve-drafts`);
  expect(appr.body.approved).toHaveLength(4);
  const byName = Object.fromEntries(appr.body.contacts.map((r) => [r.full_name, r]));
  return { job, contacts, byName };
}

async function startAll(job, byName, names = PEOPLE.map((p) => p[0])) {
  const ids = names.map((n) => byName[n].email.id);
  const recips = names.map((n) => PEOPLE.find((p) => p[0] === n)[2]);
  return api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: ids, confirm_recipients: recips });
}
const threadOf = async (outreachId) => (await db()('email_messages').where({ outreach_id: outreachId, status: 'sent' }).orderBy('id').first()).gmail_thread_id;
const openFollowup = async (outreachId) => db()('followups').where({ outreach_id: outreachId }).whereIn('status', ['pending', 'drafted', 'approved']);

// ==================================================================================================== A
describe('M8.5 Workflow A: initial outreach through a campaign', () => {
  it('review → campaign → edited draft → approve → confirmed send, recorded atomically, on the timeline and in the stats', async () => {
    const { job, contacts, byName } = await campaignReady();
    await connect();
    // an unconfirmed recipient is refused and nothing leaves the app
    const refused = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [byName['Priya Sharma'].email.id], confirm_recipients: ['someone-else@example.test'] });
    expect(refused.body.sends[0].status).toBe('error');
    expect(google.state.sent).toHaveLength(0);

    const res = await startAll(job, byName, ['Priya Sharma']);
    expect(res.body.sends[0].status).toBe('sent');
    expect(google.state.sent).toHaveLength(1);
    const o = byName['Priya Sharma'].email.id;
    // the edited text is what went out
    expect((await db()('email_messages').where({ outreach_id: byName['Priya Sharma'].email.id }).first()).body).toMatch(/15-minute chat/);
    // atomic recording: one sent email row, outreach sent, exactly one "sent" event, one open follow-up
    expect(await db()('email_messages').where({ outreach_id: o })).toHaveLength(1);
    expect(await db()('email_messages').where({ outreach_id: o }).first()).toMatchObject({ status: 'sent' });
    expect((await db()('outreach').where({ id: o }).first()).status).toBe('sent');
    expect(await db()('outreach_events').where({ outreach_id: o, event_type: 'sent' })).toHaveLength(1);
    expect(await openFollowup(o)).toHaveLength(1);
    // campaign state and stats
    const view = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    expect(view.campaign.status).toBe('active');
    expect(view.contacts.find((c) => c.full_name === 'Priya Sharma').state).toBe('email_sent');
    expect(view.stats.emails_sent).toBe(1);
    // timeline: one email entry for the send, never the body, subject or address
    const tl = (await api.get(`/api/contacts/${contacts[0].id}/timeline`)).body;
    const sends = tl.items.filter((i) => i.id.startsWith('email-'));
    expect(sends).toHaveLength(1);
    expect(JSON.stringify(tl)).not.toMatch(/priya@example|15-minute|edited\)|f0000/);
    // analytics agree
    const a = (await api.get(`/api/analytics/overview?job_id=${job.id}&tz=${TZ}`)).body;
    expect(a.email).toMatchObject({ sent: 1, first_emails: 1, followup_emails: 0, conversations_sent: 1 });
    expect(a.funnel.stages.map((s) => s.count)).toEqual([4, 4, 1, 0]);
    expect(a.funnel.nested).toBe(true);
  });
});

// ==================================================================================================== B
describe('M8.5 Workflow B: follow-up lifecycle', () => {
  it('scheduled on send; snooze, reschedule, complete, skip, reopen; never duplicated; counts agree everywhere', async () => {
    const { job, byName } = await campaignReady();
    await connect();
    expect((await startAll(job, byName)).body.sends.every((s) => s.status === 'sent')).toBe(true);
    const ids = PEOPLE.map(([n]) => byName[n].email.id);
    const fid = async (o) => (await openFollowup(o))[0].id;
    const [fPriya, fSam, fAna, fTom] = await Promise.all(ids.map(fid));
    for (const o of ids) expect(await openFollowup(o)).toHaveLength(1);

    // Follow-ups page sections (in your zone): everything is upcoming right after sending
    const upcoming = (await api.get(`/api/followups?section=upcoming&tz=${TZ}`)).body;
    expect(upcoming.items.map((f) => f.id).sort()).toEqual([fPriya, fSam, fAna, fTom].sort());

    // snooze one, reschedule it: same record
    const due0 = (await db()('followups').where({ id: fPriya }).first()).due_at;
    expect((await api.post(`/api/followups/${fPriya}/snooze`).send({ days: 3, tz: TZ })).status).toBe(200);
    const due1 = (await db()('followups').where({ id: fPriya }).first()).due_at;
    expect(due1 > due0).toBe(true);
    const later = new Date(Date.now() + 10 * 86_400_000).toISOString();
    expect((await api.patch(`/api/followups/${fPriya}`).send({ due_at: later, tz: TZ })).status).toBe(200);
    expect((await db()('followups').where({ id: fPriya }).first()).due_at).toBe(toDbTime(new Date(later)));
    // complete one, skip one, reopen the skipped one
    expect((await api.post(`/api/followups/${fSam}/mark`).send({ status: 'completed' })).status).toBe(200);
    expect((await api.post(`/api/followups/${fAna}/mark`).send({ status: 'skipped', reason: 'Not needed yet' })).status).toBe(200);
    expect((await api.post(`/api/followups/${fAna}/reopen`).send({ due_at: later, tz: TZ })).status).toBe(200);
    // scheduling again while one is open returns that one: never a second
    const again = await api.post(`/api/outreach/${ids[2]}/followups`).send({ due_at: later, tz: TZ });
    expect(again.body.followups.filter((f) => ['pending', 'drafted', 'approved'].includes(f.status)).map((f) => f.id)).toEqual([fAna]);

    // never duplicated: one row per follow-up; each conversation has at most one open
    expect(await db()('followups')).toHaveLength(4);
    for (const o of ids) expect((await openFollowup(o)).length).toBeLessThanOrEqual(1);
    expect(await openFollowup(ids[1])).toHaveLength(0);

    // the campaign's sequence: after you complete follow-up #1, the next view schedules #2 (capped by max_followups);
    // viewing again adds nothing, and the reopened thread keeps its single open follow-up
    await api.get(`/api/jobs/${job.id}/campaign`);
    expect(await db()('followups')).toHaveLength(5);
    expect((await openFollowup(ids[1])).map((f) => f.sequence_no)).toEqual([2]);
    await api.get(`/api/jobs/${job.id}/campaign`);
    expect(await db()('followups')).toHaveLength(5);
    for (const o of ids) expect(await openFollowup(o)).toHaveLength(1);

    // counts agree: Follow-ups summary, dashboard, analytics
    const summary = (await api.get(`/api/followups/summary?tz=${TZ}`)).body;
    expect(summary).toMatchObject({ overdue: 0, today: 0 });
    const a = (await api.get(`/api/analytics/overview?tz=${TZ}`)).body.followups;
    expect(a).toMatchObject({ scheduled: 5, completed: 1, skipped: 0, open: 4, overdue: 0 });
    const done = (await api.get(`/api/followups?section=completed&tz=${TZ}`)).body.items.map((f) => f.id);
    expect(done).toEqual([fSam]);
    // nothing was sent by any of it
    expect(google.state.sent).toHaveLength(4);
  });
});

// ==================================================================================================== C
describe('M8.5 Workflow C: incoming replies', () => {
  it('exact match confirmed, ambiguous held for review, confirm and dismiss, repeat-safe, campaign, timeline, analytics', async () => {
    const { job, contacts, byName } = await campaignReady();
    await connect({ replies: true });
    await startAll(job, byName);
    const [oPriya, oSam, oAna] = PEOPLE.map(([n]) => byName[n].email.id);
    const t = async (o) => ({ id: await threadOf(o), at: Date.now() });
    const [tp, ts, ta] = await Promise.all([t(oPriya), t(oSam), t(oAna)]);
    const add = (th, from, n, headers) => google.state.threads[th.id].push(msg({ id: hex('b', n), threadId: th.id, from, at: th.at + 30 * MIN, headers }));
    add(tp, 'Priya Sharma <PRIYA@example.test>', 1); // exact (case-insensitive)
    add(ts, 'Assistant <assistant@example.test>', 2); // someone else: review
    add(ta, 'Ana Ruiz <ana@example.test>', 3, { 'Auto-Submitted': 'auto-replied' }); // automatic: review

    expect((await check()).status).toBe(200);
    expect((await db()('outreach').where({ id: oPriya }).first()).status).toBe('replied');
    expect((await db()('followups').where({ outreach_id: oPriya }).first()).skip_reason).toBe('reply');
    expect((await db()('outreach').where({ id: oSam }).first()).status).toBe('sent');
    const review = (await api.get('/api/replies?status=needs_review')).body.items;
    expect(review).toHaveLength(2);
    // the sender's address is shown so you can decide (by design); never the subject, snippet or Gmail message id
    expect(JSON.stringify(review)).not.toMatch(/private|b0000|Re: |gmail_message_id/);

    // confirm the one on Sam's thread, dismiss Ana's automatic reply
    const samItem = review.find((r) => r.outreach_id === oSam);
    const anaItem = review.find((r) => r.outreach_id === oAna);
    expect((await api.post(`/api/replies/${samItem.id}/confirm`)).status).toBe(200);
    expect((await api.post(`/api/replies/${anaItem.id}/dismiss`)).status).toBe(200);
    expect((await db()('outreach').where({ id: oSam }).first()).status).toBe('replied');
    expect((await db()('outreach').where({ id: oAna }).first()).status).toBe('sent');
    expect(await openFollowup(oAna)).toHaveLength(1);

    // repeated checks: nothing twice
    const before = { r: await db()('email_replies').count({ n: '*' }).first(), e: await db()('outreach_events').where({ event_type: 'marked_replied' }).count({ n: '*' }).first() };
    for (let i = 0; i < 2; i++) {
      await ageRuns();
      expect((await check()).status).toBe(200);
    }
    expect(await db()('email_replies').count({ n: '*' }).first()).toEqual(before.r);
    expect(await db()('outreach_events').where({ event_type: 'marked_replied' }).count({ n: '*' }).first()).toEqual(before.e);

    // campaign follows; timeline shows the reply once; analytics count confirmed replies only, per person
    const view = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    expect(view.contacts.filter((c) => c.state === 'replied').map((c) => c.full_name).sort()).toEqual(['Priya Sharma', 'Sam Lee']);
    const tl = (await api.get(`/api/contacts/${contacts[0].id}/timeline`)).body.items;
    expect(tl.filter((i) => i.id.startsWith('reply-')).map((i) => i.label)).toEqual(['Reply received']);
    const a = (await api.get(`/api/analytics/overview?job_id=${job.id}&tz=${TZ}`)).body;
    expect(a.email).toMatchObject({ conversations_sent: 4, replied_conversations: 2, replies_detected: 2, replies_recorded: 0, reply_rate: null, reply_rate_hidden: true, pending_review: 0 });
    expect(a.followups.closed_by_reply).toBe(2);
    // nothing was ever sent because of a reply
    expect(google.state.sent).toHaveLength(4);
  });
});

// ==================================================================================================== D
describe('M8.5 Workflow D: send safety across milestones', () => {
  it('two simultaneous sends of one email: one Gmail call, one record', async () => {
    const { job, byName } = await campaignReady();
    await connect();
    google.state.sendMode = 'slow';
    const o = byName['Priya Sharma'].email.id;
    const rs = await Promise.all([api.post(`/api/outreach/${o}/send`).send({ confirm_to: 'priya@example.test' }), api.post(`/api/outreach/${o}/send`).send({ confirm_to: 'priya@example.test' }), startAll(job, byName, ['Priya Sharma'])]);
    expect(google.state.sent).toHaveLength(1);
    expect(rs.map((r) => r.status).filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    expect(await db()('email_messages').where({ outreach_id: o, status: 'sent' })).toHaveLength(1);
    expect(await db()('outreach_events').where({ outreach_id: o, event_type: 'sent' })).toHaveLength(1);
  });

  it('a timeout leaves the outcome unknown; neither the message, the campaign nor a follow-up can send it again until you decide', async () => {
    const { job, byName } = await campaignReady();
    await connect();
    const o = byName['Priya Sharma'].email.id;
    google.state.sendMode = 'network';
    await api.post(`/api/outreach/${o}/send`).send({ confirm_to: 'priya@example.test' });
    expect((await db()('email_messages').where({ outreach_id: o }).first()).status).toBe('sending');
    google.state.sendMode = 'ok';
    const again = await api.post(`/api/outreach/${o}/send`).send({ confirm_to: 'priya@example.test' });
    expect(again.status).toBe(409);
    const camp = await startAll(job, byName, ['Priya Sharma']);
    expect(camp.body.sends[0].status).not.toBe('sent');
    expect(google.state.sent).toHaveLength(0);
    // analytics: needs your check, never sent or failed
    const a = (await api.get(`/api/analytics/overview?job_id=${job.id}`)).body.email;
    expect(a).toMatchObject({ sent: 0, failed_attempts: 0, needs_check: 1 });
  });

  it('a confirmed Gmail send whose recording fails is never resent', async () => {
    const { byName } = await campaignReady();
    await connect();
    const o = byName['Priya Sharma'].email.id;
    const orig = db().transaction.bind(db());
    let fail = true;
    vi.spyOn(db(), 'transaction').mockImplementation((fn, ...rest) => {
      if (fail && google.state.sent.length === 1) {
        fail = false;
        return Promise.reject(new Error('disk full'));
      }
      return orig(fn, ...rest);
    });
    await api.post(`/api/outreach/${o}/send`).send({ confirm_to: 'priya@example.test' });
    vi.restoreAllMocks();
    expect(fail).toBe(false); // the recording really failed after Gmail confirmed
    expect(google.state.sent).toHaveLength(1);
    expect((await db()('outreach').where({ id: o }).first()).status).not.toBe('sent'); // rolled back
    expect((await db()('email_messages').where({ outreach_id: o }).first()).status).toBe('sending'); // left for you to check
    const again = await api.post(`/api/outreach/${o}/send`).send({ confirm_to: 'priya@example.test' });
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(google.state.sent).toHaveLength(1);
  });

  it('follow-up sends: a detected reply or one awaiting review stops the send; read permission missing keeps M6 behaviour; revoked stops everything', async () => {
    const { job, byName } = await campaignReady();
    await connect({ replies: true });
    await startAll(job, byName, ['Priya Sharma', 'Sam Lee', 'Ana Ruiz']);
    const approveFu = async (o) => {
      const f = (await openFollowup(o))[0];
      await api.patch(`/api/followups/${f.id}`).send({ subject: 'Re: Backend Engineer role at Acme', body: 'Hi, following up on the Backend Engineer role at Acme. Happy to share more about my Node.js work. Thanks, Jane' });
      expect((await api.post(`/api/followups/${f.id}/approve`)).status).toBe(200);
      return f.id;
    };
    const [oP, oS, oA] = PEOPLE.slice(0, 3).map(([n]) => byName[n].email.id);
    const fP = await approveFu(oP);
    const fS = await approveFu(oS);
    const fA = await approveFu(oA);
    const sentBefore = google.state.sent.length;
    // reply arrived just before the follow-up: refused, closed by reply
    const tP = await threadOf(oP);
    google.state.threads[tP].push(msg({ id: hex('c', 1), threadId: tP, from: 'Priya <priya@example.test>', at: Date.now() + MIN }));
    const r1 = await api.post(`/api/followups/${fP}/send`).send({ confirm_to: 'priya@example.test' });
    expect(r1.status).toBeGreaterThanOrEqual(400);
    expect((await db()('followups').where({ id: fP }).first()).skip_reason).toBe('reply');
    // a message awaiting your review: refused until you decide
    const tS = await threadOf(oS);
    google.state.threads[tS].push(msg({ id: hex('c', 2), threadId: tS, from: 'Someone <x@example.test>', at: Date.now() + MIN }));
    const r2 = await api.post(`/api/followups/${fS}/send`).send({ confirm_to: 'sam@example.test' });
    expect(r2.status).toBeGreaterThanOrEqual(400);
    expect(google.state.sent.length).toBe(sentBefore);
    // read permission unavailable (403): the send goes ahead as it did before reply detection
    google.state.readMode = '403';
    const r3 = await api.post(`/api/followups/${fA}/send`).send({ confirm_to: 'ana@example.test' });
    expect(r3.status).toBe(200);
    expect(google.state.sent.length).toBe(sentBefore + 1);
    // revoked connection: nothing reserved or sent
    google.state.readMode = '401';
    const r4 = await api.post(`/api/followups/${fS}/send`).send({ confirm_to: 'sam@example.test' });
    expect(r4.status).toBeGreaterThanOrEqual(400);
    expect(google.state.sent.length).toBe(sentBefore + 1);
    expect(await db()('email_messages').where({ followup_id: fS })).toHaveLength(0);
  });
});

// ==================================================================================================== E
describe('M8.5 Workflow E: analytics over what the journeys recorded', () => {
  it('global vs campaign scope, mixed outcomes, time zones, sorting and paging, and no record changes', async () => {
    // campaign 1 (active): 4 sends, one failure-then-retry, one unknown, a confirmed, an ambiguous and a dismissed reply
    const one = await campaignReady();
    await connect({ replies: true });
    const [oP, oS, oA, oT] = PEOPLE.map(([n]) => one.byName[n].email.id);
    await startAll(one.job, one.byName, ['Priya Sharma', 'Sam Lee']);
    google.state.sendMode = 'error';
    await api.post(`/api/outreach/${oA}/send`).send({ confirm_to: 'ana@example.test' });
    google.state.sendMode = 'ok';
    await api.post(`/api/outreach/${oA}/send`).send({ confirm_to: 'ana@example.test' });
    google.state.sendMode = 'network';
    await api.post(`/api/outreach/${oT}/send`).send({ confirm_to: 'tom@example.test' });
    google.state.sendMode = 'ok';
    const add = async (o, from, n) => {
      const th = await threadOf(o);
      google.state.threads[th].push(msg({ id: hex('d', n), threadId: th, from, at: Date.now() + MIN }));
    };
    await add(oP, 'Priya <priya@example.test>', 1);
    await add(oS, 'Other <other@example.test>', 2);
    await add(oA, 'Other <other2@example.test>', 3);
    await check();
    const pending = (await api.get('/api/replies?status=needs_review')).body.items;
    await api.post(`/api/replies/${pending.find((p) => p.outreach_id === oA).id}/dismiss`);

    // campaign 2 (draft): a second job with a campaign that never started
    const { body: job2 } = await api.post('/api/jobs').send({ title: 'Data Engineer', description: 'Pipelines.', company: { name: 'Globex' } });
    const { body: c2 } = await api.post('/api/contacts').send({ company_id: job2.company_id, job_id: job2.id, full_name: 'Lina Park', designation: 'Technical Recruiter', email: 'lina@example.test' });
    getAiProvider().enqueue(draft('Lina'));
    expect((await api.post(`/api/jobs/${job2.id}/campaign/prepare`).send({ contact_ids: [c2.id] })).status).toBe(200);
    // an email outside any campaign, to the same company as campaign 1
    const { body: c3 } = await api.post('/api/contacts').send({ company_id: one.job.company_id, job_id: one.job.id, full_name: 'Raj Iyer', designation: 'Recruiter', email: 'raj@example.test' });
    getAiProvider().enqueue(draft('Raj'));
    const { body: o3 } = await api.post('/api/outreach/generate').send({ job_id: one.job.id, contact_id: c3.id, channel: 'email', message_type: 'recruiter_outreach' });
    await api.post(`/api/outreach/${o3.id}/approve`);
    await api.post(`/api/outreach/${o3.id}/send`).send({ confirm_to: 'raj@example.test' });

    const snap = async () => {
      const out = {};
      for (const tname of ['campaigns', 'campaign_contacts', 'campaign_events', 'outreach', 'outreach_events', 'email_messages', 'followups', 'email_replies', 'gmail_sync_runs', 'contacts']) out[tname] = await db()(tname).orderBy('id').select();
      return out;
    };
    const view = vi.spyOn(campaignService, 'view');
    const before = await snap();
    const readsBefore = google.state.hosts.length;

    const g = (await api.get(`/api/analytics/overview?tz=${TZ}`)).body;
    const s = (await api.get(`/api/analytics/overview?tz=${TZ}&job_id=${one.job.id}`)).body;
    // global includes Raj's non-campaign email; campaign scope doesn't
    expect(g.email).toMatchObject({ sent: 4, first_emails: 4, failed_attempts: 1, not_delivered: 0, needs_check: 1, conversations_sent: 4, replied_conversations: 1, pending_review: 1 });
    expect(s.email).toMatchObject({ sent: 3, conversations_sent: 3, replied_conversations: 1, needs_check: 1 });
    expect(g.campaigns).toMatchObject({ total: 2, active: 1, draft: 1 });
    expect(s.campaigns).toMatchObject({ total: 1, active: 1 });
    expect(g.funnel.stages.map((x) => x.count)).toEqual([5, 5, 3, 1]);
    // dates: a range that ends yesterday has none of today's sends, in any zone
    for (const tz of ['UTC', TZ, 'America/Los_Angeles']) {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
      const y = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      expect((await api.get(`/api/analytics/overview?tz=${tz}&from=2020-01-01&to=${y}`)).body.email.sent).toBe(0);
      expect((await api.get(`/api/analytics/overview?tz=${tz}&from=${today}&to=${today}`)).body.email.sent).toBe(4);
      const tr = (await api.get(`/api/analytics/trends?tz=${tz}&from=${y}&to=${today}`)).body.buckets;
      expect(tr.map((b) => b.first_emails)).toEqual([0, 4]);
    }
    // sorting and paging
    const p1 = (await api.get('/api/analytics/campaigns?sort=emails_sent&dir=desc&limit=1')).body;
    expect(p1.items[0]).toMatchObject({ job: { id: one.job.id }, emails_sent: 3 });
    const p2 = (await api.get(`/api/analytics/campaigns?sort=emails_sent&dir=desc&limit=1&cursor=${p1.next_cursor}`)).body;
    expect(p2.items[0]).toMatchObject({ job: { id: job2.id }, emails_sent: 0, status: 'draft' });
    expect(p2.next_cursor).toBeNull();
    // privacy in every response
    expect(JSON.stringify([g, s, p1, p2])).not.toMatch(/@example\.test|Priya|Sam Lee|Raj|private|f0000|a0000/);

    // read-only: no record changed, no Google request, no campaign sync
    expect(await snap()).toEqual(before);
    expect(google.state.hosts.length).toBe(readsBefore);
    expect(view).not.toHaveBeenCalled();
  });
});

// ==================================================================================================== logs
describe('M8.5 logs across the journeys', () => {
  it('no token, address, subject, snippet or Gmail error text is logged while sending, checking and reporting', async () => {
    const lines = [];
    for (const level of ['info', 'warn', 'error', 'debug']) vi.spyOn(logger, level).mockImplementation((...a) => lines.push(JSON.stringify(a)));
    const { job, byName } = await campaignReady();
    await connect({ replies: true });
    await startAll(job, byName, ['Priya Sharma']);
    google.state.sendMode = 'error';
    await startAll(job, byName, ['Sam Lee']);
    const th = await threadOf(byName['Priya Sharma'].email.id);
    google.state.threads[th].push(msg({ id: hex('e', 1), threadId: th, from: 'Priya <priya@example.test>', at: Date.now() + MIN }));
    await check();
    await api.get('/api/analytics/overview');
    const all = lines.join('\n');
    expect(all).not.toMatch(/at-e2e|rt-e2e|priya@|sam@|private subject|private snippet|Backend Error/);
  });
});

// ================================================================================================ M8.5 fix
describe('M8.5 database errors never carry record values', () => {
  it('a failed query’s message has placeholders, not the address or text that was being written, and the 500 is generic', async () => {
    const { getDb: gdb } = await import('../src/db/connection.js');
    const err = await gdb()('contacts').insert({ company_id: 999_999, full_name: 'Secret Person', normalized_name: 'secret person', email: 'secret.person@example.test' }).catch((e) => e);
    expect(err.message).toMatch(/FOREIGN KEY/);
    expect(err.message).not.toMatch(/secret|Secret/);
    expect(err.message).toMatch(/\?/);

    const lines = [];
    vi.spyOn(logger, 'error').mockImplementation((...a) => lines.push(a));
    const { errorHandler } = await import('../src/middleware/errorHandler.js');
    const boom = await gdb()('companies').insert({ name: null, normalized_name: 'private-value@example.test' }).catch((e) => e);
    const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    errorHandler(boom, { path: '/api/x', method: 'POST' }, res, () => {});
    expect(res.code).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/private-value/);
    expect(lines).toHaveLength(1);
    expect(lines.map((l) => `${l[0]?.err?.message} ${l[0]?.err?.stack}`).join('\n')).not.toMatch(/private-value/);
  });
});
