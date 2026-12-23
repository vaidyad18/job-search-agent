/**
 * M8.4 campaign analytics: metric definitions (sent / failed / needs check, confirmed replies per conversation, reply
 * rate and its minimum, time to reply, follow-ups), the funnel and its "approved now" stage, campaign scope, rejected
 * and closed contacts, empty and incomplete data, time zones (UTC, Asia/Kolkata, a DST zone), week and month buckets,
 * paging and sorting, sign-in, field allowlists, read-only behaviour (no writes, no Google calls, no campaign sync),
 * a real send + reply flow, and a large synthetic dataset. In-memory database, synthetic records only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp } from '../src/app.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { campaignService } from '../src/services/campaigns/campaignService.js';
import { bucketKey, emailMetrics, resolveRange, weekStart } from '../src/services/analytics/analyticsService.js';
import { fakeGoogle, connectGmail, approvedEmail, send } from './timelineHelpers.js';

const db = () => getDb();
const LOCAL = 'http://localhost:5173';
const overview = (q = '') => api.get(`/api/analytics/overview${q}`);
const trends = (q = '') => api.get(`/api/analytics/trends${q}`);
const campaigns = (q = '') => api.get(`/api/analytics/campaigns${q}`);

let google;
beforeEach(() => {
  google = Object.assign(async (url) => {
    throw new Error(`analytics must not call Google: ${url}`);
  });
  __setGoogleFetch(google);
  gmailService.__resetCache();
});
afterEach(() => vi.restoreAllMocks());

// ----------------------------------------------------------------------------------------------- synthetic data
let n = 0;
const uid = () => (n += 1);
async function company(name = `Co ${uid()}`) {
  const [id] = await db()('companies').insert({ name, normalized_name: `${name.toLowerCase()}-${uid()}` });
  return id;
}
async function job({ title = 'Backend Engineer', companyId } = {}) {
  const cid = companyId ?? (await company());
  const [id] = await db()('jobs').insert({ company_id: cid, title });
  return id;
}
async function contact(jobId, { review = 'approved', name = `Person ${uid()}` } = {}) {
  const { company_id } = await db()('jobs').where({ id: jobId }).first('company_id');
  const [id] = await db()('contacts').insert({ company_id, full_name: name, normalized_name: name.toLowerCase(), review_status: review, email: `p${uid()}@example.test` });
  return id;
}
async function campaign(jobId, { status = 'active', created = '2027-01-01 00:00:00', started = '2027-01-01 00:00:00' } = {}) {
  const [id] = await db()('campaigns').insert({ job_id: jobId, status, settings: '{}', created_at: created, started_at: status === 'draft' ? null : started });
  return id;
}
async function enrol(campaignId, contactId, { state = 'email_sent', at = '2027-01-02 00:00:00' } = {}) {
  const [id] = await db()('campaign_contacts').insert({ campaign_id: campaignId, contact_id: contactId, state, created_at: at });
  return id;
}
async function conv(jobId, contactId, { channel = 'email', status = 'sent', sent = '2027-01-05 10:00:00', replied = null } = {}) {
  const [id] = await db()('outreach').insert({ job_id: jobId, contact_id: contactId, channel, message_type: channel === 'email' ? 'recruiter_outreach' : 'linkedin_followup', tone: 'professional', body: 'Synthetic.', status, sent_at: sent, replied_at: replied });
  return id;
}
async function email(outreachId, { status = 'sent', sent = '2027-01-05 10:00:00', created, followupId = null } = {}) {
  await db()('email_messages').insert({ outreach_id: outreachId, followup_id: followupId, idempotency_key: `k-${uid()}`, to_email: 'x@example.test', body: 'Synthetic.', status, sent_at: status === 'sent' ? sent : null, created_at: created ?? sent });
}
const event = (outreachId, type, payload = {}, at = '2027-01-06 10:00:00') => db()('outreach_events').insert({ outreach_id: outreachId, event_type: type, payload: JSON.stringify(payload), created_at: at });
let seq = 0;
async function followup(outreachId, { status = 'pending', created = '2027-01-05 10:00:00', completed = null, due = '2027-01-09 09:00:00', skipReason = null } = {}) {
  const [id] = await db()('followups').insert({ outreach_id: outreachId, sequence_no: (seq += 1), due_date: due.slice(0, 10), due_at: due, status, created_at: created, completed_at: completed, skip_reason: skipReason });
  return id;
}
/** A sent email conversation in a campaign, optionally replied (recorded by you unless source is given). */
async function sentConv(jobId, campId, { review = 'approved', replied = null, source = 'outreach', sent = '2027-01-05 10:00:00', status, markedAt } = {}) {
  const k = await contact(jobId, { review });
  if (campId) await enrol(campId, k);
  const o = await conv(jobId, k, { status: status ?? (replied ? 'replied' : 'sent'), sent, replied });
  await email(o, { sent });
  if (replied) await event(o, 'marked_replied', { source }, markedAt ?? replied);
  return { k, o };
}
const snapshot = async () => {
  const out = {};
  for (const t of ['campaigns', 'campaign_contacts', 'campaign_events', 'outreach', 'outreach_events', 'email_messages', 'followups', 'email_replies', 'contacts', 'gmail_sync_runs']) out[t] = await db()(t).orderBy('id').select();
  return out;
};

// ==================================================================================================== emails
describe('M8.4 email and reply definitions', () => {
  it('counts sent rows, first emails vs follow-ups; drafts are not sent; failed attempts and "needs your check" apart', async () => {
    const j = await job();
    const c = await campaign(j);
    const { o } = await sentConv(j, c);
    await email(o, { status: 'sent', sent: '2027-01-08 10:00:00', followupId: await followup(o, { status: 'sent', completed: '2027-01-08 10:00:00' }) });
    const draftK = await contact(j);
    await enrol(c, draftK, { state: 'draft_ready' });
    await conv(j, draftK, { status: 'draft', sent: null });
    // a failed attempt, then a successful retry: one sent conversation, not "not delivered"
    const retry = await sentConv(j, c);
    await email(retry.o, { status: 'failed', created: '2027-01-05 09:00:00' });
    // failed with no success: not delivered
    const failK = await contact(j);
    await enrol(c, failK, { state: 'draft_ready' });
    const failO = await conv(j, failK, { status: 'approved', sent: null });
    await email(failO, { status: 'failed', created: '2027-01-05 09:00:00' });
    await email(failO, { status: 'failed', created: '2027-01-05 09:30:00' });
    // unknown outcome
    const unkK = await contact(j);
    const unkO = await conv(j, unkK, { status: 'approved', sent: null });
    await email(unkO, { status: 'sending', created: '2027-01-05 11:00:00' });

    const e = (await overview()).body.email;
    expect(e).toMatchObject({ sent: 3, first_emails: 2, followup_emails: 1, failed_attempts: 3, not_delivered: 1, needs_check: 1, conversations_sent: 2 });
  });

  it('a conversation with several messages and replies counts once; awaiting review and dismissed never count', async () => {
    const j = await job();
    const c = await campaign(j);
    const a = await sentConv(j, c, { replied: '2027-01-06 10:00:00', source: 'gmail' });
    // two more detected messages in the same thread, plus a reply you also recorded
    for (const [i, status] of ['confirmed', 'confirmed', 'needs_review', 'dismissed'].entries()) {
      await db()('email_replies').insert({ outreach_id: a.o, gmail_message_id: `m${i}`, gmail_thread_id: 't1', from_email: 'x@example.test', received_at: '2027-01-06 10:00:00', kind: 'reply', status, match_reason: 'x' });
    }
    await event(a.o, 'marked_replied', { source: 'outreach' }, '2027-01-06 12:00:00');
    // only messages awaiting review: not replied
    const b = await sentConv(j, c);
    await db()('email_replies').insert({ outreach_id: b.o, gmail_message_id: 'm9', gmail_thread_id: 't2', from_email: 'y@example.test', received_at: '2027-01-06 10:00:00', kind: 'other_sender', status: 'needs_review', match_reason: 'x' });
    const body = (await overview()).body;
    expect(body.email).toMatchObject({ conversations_sent: 2, replied_conversations: 1, replies_detected: 1, replies_recorded: 0, pending_review: 2 });
    expect(body.totals).toMatchObject({ confirmed_replies: 1, pending_review: 2 });
    expect(body.funnel.stages.find((s) => s.key === 'confirmed_reply').count).toBe(1);
  });

  it('decision 3: replied then unsuccessful still counts; replied then "no response" does not', async () => {
    const j = await job();
    const c = await campaign(j);
    const declined = await sentConv(j, c, { replied: '2027-01-06 10:00:00', status: 'unsuccessful' });
    await event(declined.o, 'marked_unsuccessful', {}, '2027-01-07 10:00:00');
    const corrected = await sentConv(j, c, { replied: '2027-01-06 10:00:00', status: 'no_response' });
    await event(corrected.o, 'marked_no_response', {}, '2027-01-07 10:00:00');
    const via = await sentConv(j, c, { replied: '2027-01-06 10:00:00', status: 'unsuccessful' }); // replied → no response → unsuccessful
    await event(via.o, 'marked_no_response', {}, '2027-01-07 10:00:00');
    await event(via.o, 'marked_unsuccessful', {}, '2027-01-08 10:00:00');
    const neverReplied = await sentConv(j, c, { status: 'unsuccessful' });
    await event(neverReplied.o, 'marked_unsuccessful');
    expect((await overview()).body.email.replied_conversations).toBe(1);
  });

  it('reply rate: replied ÷ conversations first sent in range, hidden below 5', async () => {
    const j = await job();
    const c = await campaign(j);
    for (let i = 0; i < 4; i++) await sentConv(j, c, { replied: i === 0 ? '2027-01-06 10:00:00' : null });
    let e = (await overview()).body.email;
    expect(e).toMatchObject({ conversations_sent: 4, replied_conversations: 1, reply_rate: null, reply_rate_hidden: true });
    await sentConv(j, c);
    e = (await overview()).body.email;
    expect(e).toMatchObject({ conversations_sent: 5, reply_rate: 0.2, reply_rate_hidden: false });
    // a range before the first emails: nothing in the cohort
    e = (await overview('?from=2026-12-01&to=2026-12-31&tz=UTC')).body.email;
    expect(e).toMatchObject({ conversations_sent: 0, replied_conversations: 0, reply_rate: null });
  });

  it('time to first reply: median and mean from the first email; approximate times counted; negatives clamp to 0', async () => {
    const j = await job();
    const c = await campaign(j);
    await sentConv(j, c, { replied: '2027-01-05 12:00:00', source: 'gmail' }); // 2 h
    await sentConv(j, c, { replied: '2027-01-05 20:00:00', markedAt: '2027-01-07 09:00:00' }); // 10 h, you picked the day
    await sentConv(j, c, { replied: '2027-01-06 10:00:00' }); // 24 h, recorded at that moment (approximate)
    await sentConv(j, c, { replied: '2027-01-05 08:00:00', markedAt: '2027-01-05 11:00:00' }); // before the send (day slack): 0
    const t = (await overview()).body.email.time_to_first_reply;
    expect(t).toEqual({ median_hours: 6, mean_hours: 9, n: 4, approximate_n: 1 });
  });

  it('pure: rows with missing timestamps are left out of times, never out of counts', () => {
    const m = emailMetrics(
      [{ id: 1, channel: 'email', first_sent_at: '2027-01-05 10:00:00', replied: 1, replied_at: null, reply_source: 'outreach' }],
      [{ outreach_id: 1, status: 'sent', is_followup: 0, sent_at: '2027-01-05 10:00:00', created_at: '2027-01-05 10:00:00' }],
      resolveRange({})
    );
    expect(m).toMatchObject({ replied_conversations: 1, missing_reply_time: 1, time_to_first_reply: { n: 0, median_hours: null } });
  });
});

// ==================================================================================================== funnel
describe('M8.4 funnel and campaign scope', () => {
  it('stages: enrolled, approved now, email sent, confirmed reply; rejected excluded and counted', async () => {
    const j = await job();
    const c = await campaign(j);
    await sentConv(j, c, { replied: '2027-01-06 10:00:00' });
    await sentConv(j, c);
    await enrol(c, await contact(j, { review: 'approved' }), { state: 'draft_ready' }); // approved, never emailed
    await enrol(c, await contact(j, { review: 'pending' }), { state: 'discovered' });
    await enrol(c, await contact(j, { review: 'rejected' }), { state: 'closed' });
    await enrol(c, await contact(j, { review: 'approved' }), { state: 'not_interested' });
    const f = (await overview()).body.funnel;
    expect(f.stages.map((s) => [s.key, s.count])).toEqual([
      ['enrolled', 5],
      ['approved_now', 4],
      ['email_sent', 2],
      ['confirmed_reply', 1],
    ]);
    expect(f.stages[1].label).toBe('Approved now (current state)');
    expect(f).toMatchObject({ nested: true, rejected_excluded: 1, not_interested: 1, exceptions: { sent_not_currently_approved: 0, replied_without_sent_email: 0 } });
  });

  it('a contact moved back to pending after a send: the funnel says it is not nested', async () => {
    const j = await job();
    const c = await campaign(j);
    await sentConv(j, c, { review: 'pending' });
    const f = (await overview()).body.funnel;
    expect(f.stages.map((s) => s.count)).toEqual([1, 0, 1, 0]);
    expect(f).toMatchObject({ nested: false, exceptions: { sent_not_currently_approved: 1 } });
  });

  it('a draft is not a sent email; an approved contact is not a sent email', async () => {
    const j = await job();
    const c = await campaign(j);
    const k = await contact(j);
    await enrol(c, k, { state: 'draft_ready' });
    await conv(j, k, { status: 'approved', sent: null });
    const b = (await overview()).body;
    expect(b.funnel.stages.map((s) => s.count)).toEqual([1, 1, 0, 0]);
    expect(b.email.sent).toBe(0);
  });

  it('job_id narrows to that job’s campaign: emails to the job’s contacts outside the campaign are left out', async () => {
    const j = await job();
    const c = await campaign(j);
    await sentConv(j, c);
    await sentConv(j, null); // same job, not enrolled
    const other = await job();
    await sentConv(other, await campaign(other));
    expect((await overview()).body.email.sent).toBe(3);
    const scoped = (await overview(`?job_id=${j}`)).body;
    expect(scoped.email.sent).toBe(1);
    expect(scoped.campaigns).toMatchObject({ total: 1, active: 1 });
    expect(scoped.scope).toEqual({ job_id: j });
  });

  it('campaign counts: draft and active only; paused and completed are not tracked', async () => {
    await campaign(await job(), { status: 'draft' });
    await campaign(await job());
    await campaign(await job());
    const b = (await overview()).body;
    expect(b.campaigns).toEqual({ total: 3, draft: 1, active: 2, tracked_statuses: ['draft', 'active'] });
    expect(b.data_notes.not_tracked).toEqual(['opens', 'clicks', 'delivery', 'paused_campaigns', 'completed_campaigns']);
  });

  it('applications at interviewing or offer are reported separately with no attribution', async () => {
    const j = await job();
    await campaign(j);
    await db()('applications').insert({ job_id: j, status: 'interviewing' });
    const k = await job(); // no campaign: not counted
    await db()('applications').insert({ job_id: k, status: 'offer' });
    expect((await overview()).body.outcomes).toEqual({ not_interested: 0, applications_interviewing: 1, applications_offer: 0, attribution: 'unavailable' });
    expect((await overview()).body.funnel.stages.map((s) => s.key)).not.toContain('positive');
  });

  it('empty database and empty campaigns', async () => {
    const empty = (await overview()).body;
    expect(empty.totals).toEqual({ contacts_enrolled: 0, emails_sent: 0, confirmed_replies: 0, pending_review: 0 });
    expect(empty.email.reply_rate).toBeNull();
    expect(empty.funnel.nested).toBe(true);
    await campaign(await job(), { status: 'draft' });
    const rows = (await campaigns()).body.items;
    expect(rows[0]).toMatchObject({ enrolled: 0, emails_sent: 0, replied: 0, reply_rate: null, reply_rate_hidden: true, duration_days: null, followup_completion_rate: null });
  });

  it('LinkedIn conversations are counted apart (your own marks)', async () => {
    const j = await job();
    const c = await campaign(j);
    const k = await contact(j);
    await enrol(c, k);
    const o = await conv(j, k, { channel: 'linkedin', status: 'replied', sent: '2027-01-05 10:00:00', replied: '2027-01-06 10:00:00' });
    await event(o, 'marked_replied', { source: 'campaign' });
    const b = (await overview()).body;
    expect(b.linkedin).toEqual({ messages_sent: 1, replies_recorded: 1 });
    expect(b.email.conversations_sent).toBe(0);
    expect(b.totals.confirmed_replies).toBe(1);
  });
});

// ================================================================================================= follow-ups
describe('M8.4 follow-up figures', () => {
  it('statuses, closed by reply apart from skipped, overdue, completion rate and time to complete', async () => {
    const j = await job();
    const c = await campaign(j);
    const { o } = await sentConv(j, c);
    await followup(o, { status: 'sent', created: '2027-01-05 10:00:00', completed: '2027-01-07 10:00:00' }); // 48 h
    await followup(o, { status: 'completed', created: '2027-01-05 10:00:00', completed: '2027-01-06 10:00:00' }); // 24 h
    await followup(o, { status: 'skipped', completed: '2027-01-06 10:00:00', skipReason: 'Not needed' });
    await followup(o, { status: 'skipped', completed: '2027-01-06 10:00:00', skipReason: 'reply' });
    await followup(o, { status: 'pending', due: '2020-01-01 09:00:00' }); // overdue
    await followup(o, { status: 'drafted', due: '2099-01-01 09:00:00' });
    const rej = await sentConv(j, c, { review: 'rejected' });
    await followup(rej.o, { status: 'pending', due: '2020-01-01 09:00:00' }); // rejected: not open or overdue
    const f = (await overview()).body.followups;
    expect(f).toMatchObject({ scheduled: 7, sent: 1, completed: 1, skipped: 1, closed_by_reply: 1, open: 2, overdue: 1, completion_rate: null });
    expect(f.time_to_complete).toEqual({ median_hours: 36, mean_hours: 36, n: 2 });
  });

  it('a snoozed or rescheduled follow-up is still one follow-up', async () => {
    const j = await job();
    const { o } = await sentConv(j, await campaign(j));
    const id = await followup(o, { status: 'pending', due: '2099-01-01 09:00:00' });
    const before = (await overview()).body.followups;
    for (const due of ['2099-02-01 09:00:00', '2099-03-01 09:00:00']) await db()('followups').where({ id }).update({ due_at: due, due_date: due.slice(0, 10) });
    await event(o, 'followup_snoozed', { followup_id: id });
    await event(o, 'followup_rescheduled', { followup_id: id });
    expect((await overview()).body.followups).toEqual(before);
  });

  it('completion rate appears from 5 decided follow-ups', async () => {
    const j = await job();
    const { o } = await sentConv(j, await campaign(j));
    for (let i = 0; i < 4; i++) await followup(o, { status: 'sent', completed: '2027-01-07 10:00:00' });
    await followup(o, { status: 'skipped', completed: '2027-01-07 10:00:00', skipReason: 'x' });
    expect((await overview()).body.followups.completion_rate).toBe(0.8);
  });
});

// ================================================================================================= time zones
describe('M8.4 dates and time zones', () => {
  it('a day is your day: 20:00 UTC on the 5th is the 6th in Asia/Kolkata', async () => {
    const j = await job();
    await sentConv(j, await campaign(j), { sent: '2027-01-05 20:00:00' });
    expect((await overview('?from=2027-01-05&to=2027-01-05&tz=UTC')).body.email.sent).toBe(1);
    expect((await overview('?from=2027-01-05&to=2027-01-05&tz=Asia/Kolkata')).body.email.sent).toBe(0);
    expect((await overview('?from=2027-01-06&to=2027-01-06&tz=Asia/Kolkata')).body.email.sent).toBe(1);
    const t = (await trends('?from=2027-01-04&to=2027-01-07&tz=Asia/Kolkata')).body;
    expect(t.buckets.map((b) => [b.key, b.first_emails])).toEqual([['2027-01-04', 0], ['2027-01-05', 0], ['2027-01-06', 1], ['2027-01-07', 0]]);
    expect(t.range.tz).toBe('Asia/Kolkata');
  });

  it('range bounds are inclusive local days and DST-safe (America/Los_Angeles, 14 March 2027)', () => {
    const r = resolveRange({ from: '2027-03-14', to: '2027-03-14', tz: 'America/Los_Angeles' });
    expect(r.start).toBe('2027-03-14 08:00:00'); // PST midnight
    expect(r.end).toBe('2027-03-15 07:00:00'); // PDT midnight: a 23-hour day
    expect(resolveRange({ from: '2027-01-05', to: '2027-01-05', tz: 'Asia/Kolkata' })).toMatchObject({ start: '2027-01-04 18:30:00', end: '2027-01-05 18:30:00' });
    expect(bucketKey('2027-03-14 07:59:59', 'day', 'America/Los_Angeles')).toBe('2027-03-13');
  });

  it('weeks start on Monday; months by your calendar', async () => {
    expect(weekStart('2027-01-10')).toBe('2027-01-04'); // Sunday → Monday before
    expect(weekStart('2027-01-04')).toBe('2027-01-04');
    expect(weekStart('2027-01-01')).toBe('2026-12-28');
    const j = await job();
    const c = await campaign(j);
    await sentConv(j, c, { sent: '2027-01-03 12:00:00' }); // Sunday
    await sentConv(j, c, { sent: '2027-01-04 12:00:00', replied: '2027-02-01 03:00:00' }); // Monday; reply 1 Feb
    const w = (await trends('?from=2026-12-28&to=2027-01-10&interval=week&tz=UTC')).body;
    expect(w.week_starts).toBe('monday');
    expect(w.buckets.map((b) => [b.key, b.first_emails])).toEqual([['2026-12-28', 1], ['2027-01-04', 1]]);
    const m = (await trends('?from=2027-01-01&to=2027-02-28&interval=month&tz=UTC')).body;
    expect(m.buckets).toEqual([
      { key: '2027-01', first_emails: 2, followup_emails: 0, replies: 0, followups_done: 0 },
      { key: '2027-02', first_emails: 0, followup_emails: 0, replies: 1, followups_done: 0 },
    ]);
  });

  it('without a zone the server zone is used; invalid zones, dates, ranges and too many buckets are 400', async () => {
    expect((await trends()).body.range.tz).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect((await trends()).body.buckets).toHaveLength(30);
    for (const q of ['?tz=Mars/Base', '?from=2027-02-30', '?from=2027-01-05&to=2027-01-01', '?interval=year', '?from=2020-01-01&to=2027-01-01&interval=day', '?job_id=abc', '?extra=1']) {
      expect([q, (await trends(q)).status]).toEqual([q, 400]);
    }
    expect((await trends('?from=2020-01-01&to=2027-01-01&interval=week')).status).toBe(400);
    expect((await trends('?from=2020-01-01&to=2027-01-01&interval=month')).status).toBe(200);
    expect((await overview('?from=2027-01-05&to=2027-01-01')).body.error.code).toBe('BAD_RANGE');
  });
});

// =========================================================================================== campaign comparison
describe('M8.4 campaign comparison', () => {
  async function three() {
    const out = [];
    for (const [i, size] of [3, 6, 8].entries()) {
      const j = await job({ title: `Role ${i}` });
      const c = await campaign(j, { started: `2027-01-0${i + 1} 00:00:00` });
      for (let k = 0; k < size; k++) await sentConv(j, c, { replied: k < i + 1 ? '2027-01-10 10:00:00' : null });
      out.push(c);
    }
    return out;
  }

  it('one row per campaign with sizes, sent, replies and a rate only from 5 conversations', async () => {
    const [a, b, c] = await three();
    const r = (await campaigns('?sort=started_at&dir=asc')).body;
    expect(r.total).toBe(3);
    expect(r.items.map((x) => [x.campaign_id, x.enrolled, x.conversations_sent, x.replied, x.reply_rate])).toEqual([
      [a, 3, 3, 1, null],
      [b, 6, 6, 2, 2 / 6],
      [c, 8, 8, 3, 3 / 8],
    ]);
    expect(r.items[0]).toMatchObject({ reply_rate_hidden: true, job: { title: 'Role 0' }, status: 'active', duration_days: 9 });
  });

  it('sorts (hidden rates last) and pages with a cursor without gaps or repeats', async () => {
    const [a, b, c] = await three();
    expect((await campaigns('?sort=reply_rate&dir=desc')).body.items.map((x) => x.campaign_id)).toEqual([c, b, a]);
    const seen = [];
    let cursor = '';
    for (let i = 0; i < 5; i++) {
      const p = (await campaigns(`?sort=enrolled&dir=desc&limit=1${cursor ? `&cursor=${cursor}` : ''}`)).body;
      seen.push(...p.items.map((x) => x.campaign_id));
      if (!p.next_cursor) break;
      cursor = p.next_cursor;
    }
    expect(seen).toEqual([c, b, a]);
    expect((await campaigns('?cursor=nope')).status).toBe(400);
    expect((await campaigns('?sort=name')).status).toBe(400);
    expect((await campaigns('?limit=500')).status).toBe(400);
  });
});

// ================================================================================== security and read-only
describe('M8.4 security, field allowlists and read-only behaviour', () => {
  it('needs sign-in', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    for (const u of ['/api/analytics/overview', '/api/analytics/trends', '/api/analytics/campaigns']) expect([u, (await request(app).get(u)).status]).toEqual([u, 401]);
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    for (const u of ['/api/analytics/overview', '/api/analytics/trends', '/api/analytics/campaigns']) expect((await s.get(u)).status).toBe(200);
    expect((await s.post('/api/analytics/overview')).status).toBe(404); // read-only: no writes exist
  });

  it('responses carry counts, ids, job titles and company names only: no names, addresses, notes or Gmail ids', async () => {
    const j = await job({ title: 'Platform Engineer' });
    const c = await campaign(j);
    const { o } = await sentConv(j, c, { replied: '2027-01-06 10:00:00' });
    await db()('outreach').where({ id: o }).update({ subject: 'Secret subject', body: 'Secret body' });
    await event(o, 'marked_replied', { source: 'outreach', note: 'secret note' });
    await db()('email_replies').insert({ outreach_id: o, gmail_message_id: 'gm-secret', gmail_thread_id: 'gt-secret', from_email: 'leak@example.test', received_at: '2027-01-06 10:00:00', kind: 'reply', status: 'confirmed', match_reason: 'x' });
    const all = JSON.stringify([(await overview()).body, (await trends('?from=2027-01-01&to=2027-01-31&tz=UTC')).body, (await campaigns()).body]);
    expect(all).not.toMatch(/@example\.test|Person \d|Secret|secret|gm-|gt-|token/);
    const row = (await campaigns()).body.items[0];
    expect(Object.keys(row).sort()).toEqual(['campaign_id', 'company', 'conversations_sent', 'created_at', 'duration_days', 'emails_sent', 'enrolled', 'followup_completion_rate', 'followups_done', 'job', 'replied', 'reply_rate', 'reply_rate_hidden', 'started_at', 'status']);
    const ov = (await overview()).body;
    expect(Object.keys(ov).sort()).toEqual(['campaigns', 'data_notes', 'email', 'followups', 'funnel', 'linkedin', 'outcomes', 'range', 'scope', 'totals']);
  });

  it('changes nothing, calls no Google API and never runs the campaign sync', async () => {
    const j = await job();
    const c = await campaign(j);
    await sentConv(j, c, { replied: '2027-01-06 10:00:00' });
    const { o } = await sentConv(j, c);
    await followup(o, { status: 'pending', due: '2020-01-01 09:00:00' });
    const view = vi.spyOn(campaignService, 'view');
    const before = await snapshot();
    for (const q of ['', `?job_id=${j}`, '?from=2027-01-01&to=2027-01-31&tz=Asia/Kolkata']) await overview(q);
    await trends('?interval=month&from=2026-01-01&to=2027-12-31');
    await campaigns();
    expect(await snapshot()).toEqual(before);
    expect(view).not.toHaveBeenCalled(); // google throws on any call, so a Google request would have failed the requests
  });
});

// ============================================================================================ real records
describe('M8.4 with records written by the real send path', () => {
  it('a campaign email sent through the (fake) Gmail and a reply recorded on it', async () => {
    const g = fakeGoogle();
    __setGoogleFetch(g);
    await connectGmail();
    const a = await approvedEmail();
    expect((await send(a.o.id)).status).toBe(200);
    // the job had no campaign: overall figures count it, the funnel has nobody
    let b = (await overview()).body;
    expect(b.email).toMatchObject({ sent: 1, first_emails: 1, conversations_sent: 1 });
    expect(b.funnel.stages[0].count).toBe(0);
    expect((await api.post(`/api/outreach/${a.o.id}/status`).send({ status: 'replied', note: 'They answered' })).status).toBe(200);
    b = (await overview()).body;
    expect(b.email).toMatchObject({ replied_conversations: 1, replies_recorded: 1, replies_detected: 0 });
    expect(b.email.time_to_first_reply.approximate_n).toBe(1); // recorded without a day: dated when marked
    expect(b.followups.closed_by_reply).toBe(1);
    __setGoogleFetch(google);
    const before = g.state.sent.length;
    await overview();
    await campaigns();
    expect(g.state.sent.length).toBe(before);
  });
});

// ============================================================================================== performance
describe('M8.4 performance with a large synthetic dataset', () => {
  it('5,000 conversations and 20,000 email rows across 50 campaigns', async () => {
    const cid = await company('Perf Co');
    const jobs = [];
    for (let i = 0; i < 50; i++) jobs.push((await db()('jobs').insert({ company_id: cid, title: `Perf ${i}` }))[0]);
    const camps = [];
    for (const j of jobs) camps.push((await db()('campaigns').insert({ job_id: j, status: 'active', settings: '{}', started_at: '2027-01-01 00:00:00' }))[0]);
    const contacts = Array.from({ length: 5000 }, (_, i) => ({ company_id: cid, full_name: `P${i}`, normalized_name: `p${i}`, review_status: i % 17 === 0 ? 'rejected' : 'approved' }));
    for (let i = 0; i < contacts.length; i += 400) await db()('contacts').insert(contacts.slice(i, i + 400));
    const kIds = (await db()('contacts').where({ company_id: cid }).orderBy('id').pluck('id'));
    const cc = kIds.map((k, i) => ({ campaign_id: camps[i % 50], contact_id: k, state: 'email_sent', created_at: '2027-01-02 00:00:00' }));
    for (let i = 0; i < cc.length; i += 400) await db()('campaign_contacts').insert(cc.slice(i, i + 400));
    const day = (i) => `2027-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')} 10:00:00`;
    const outs = kIds.map((k, i) => ({ job_id: jobs[i % 50], contact_id: k, channel: 'email', message_type: 'recruiter_outreach', tone: 'professional', body: 'x', status: i % 5 === 0 ? 'replied' : 'sent', sent_at: day(i), replied_at: i % 5 === 0 ? day(i + 1) : null }));
    for (let i = 0; i < outs.length; i += 400) await db()('outreach').insert(outs.slice(i, i + 400));
    const oIds = await db()('outreach').orderBy('id').pluck('id');
    const emails = [];
    oIds.forEach((o, i) => {
      for (let r = 0; r < 4; r++) emails.push({ outreach_id: o, idempotency_key: `p-${o}-${r}`, to_email: 'x@example.test', body: 'x', status: r === 3 && i % 3 === 0 ? 'failed' : 'sent', sent_at: day(i + r), created_at: day(i + r) });
    });
    for (let i = 0; i < emails.length; i += 500) await db()('email_messages').insert(emails.slice(i, i + 500));
    const events = oIds.filter((_, i) => i % 5 === 0).map((o) => ({ outreach_id: o, event_type: 'marked_replied', payload: '{"source":"gmail"}', created_at: '2027-02-01 00:00:00' }));
    for (let i = 0; i < events.length; i += 500) await db()('outreach_events').insert(events.slice(i, i + 500));

    const timed = async (fn) => {
      const t = performance.now();
      const r = await fn();
      return { r, ms: performance.now() - t };
    };
    const o = await timed(() => overview('?tz=Asia/Kolkata'));
    const t = await timed(() => trends('?from=2027-01-01&to=2027-12-31&interval=week&tz=Asia/Kolkata'));
    const c = await timed(() => campaigns('?limit=100'));
    expect(o.r.status).toBe(200);
    expect(o.r.body.email.conversations_sent).toBe(5000);
    expect(o.r.body.email.replied_conversations).toBe(1000);
    expect(o.r.body.funnel.rejected_excluded).toBe(295);
    expect(c.r.body.items).toHaveLength(50);
    console.log(`[perf] overview ${o.ms.toFixed(0)} ms · trends ${t.ms.toFixed(0)} ms · campaigns ${c.ms.toFixed(0)} ms`);
    for (const x of [o, t, c]) expect(x.ms).toBeLessThan(1000);
  }, 120_000);
});
