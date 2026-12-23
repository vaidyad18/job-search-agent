/**
 * M8.2 follow-up scheduling and reminders: exact due times (stored in UTC, shown in your time zone), the Overdue / Today
 * / Upcoming / Completed / Skipped sections, reschedule, snooze, complete, skip and reopen, no duplicate records or
 * timeline entries, links to contact / job / outreach, rejected and deleted contacts, sign-in and CSRF, no sensitive
 * fields, no automatic sending, and the migration. Synthetic data, fake Gmail, in-memory database.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp } from '../src/app.js';
import { getAiProvider } from '../src/ai/index.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { followupService } from '../src/services/followups/followupService.js';
import { dayBounds, dateToDueAt, isTimeZone, localDay, resolveDue, zonedToUtc, toDbTime } from '../src/services/followups/schedule.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';
import { fakeGoogle, connectGmail, approvedEmail, send, contactTimeline, RECIPIENT } from './timelineHelpers.js';

const db = () => getDb();
const LOCAL = 'http://localhost:5173';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ROW_KEYS = ['channel', 'closed_by_reply', 'company', 'completed_at', 'contact_id', 'contact_name', 'contact_rejected', 'due_at', 'id', 'job', 'kind', 'last_interaction_at', 'outreach_id', 'outreach_status', 'overdue', 'replied_at', 'sequence_no', 'status']; // M8.3 adds closed_by_reply, replied_at
const inHours = (h) => new Date(Date.now() + h * HOUR).toISOString();
const setDue = (id, when) => db()('followups').where({ id }).update({ due_at: toDbTime(when), due_date: when.toISOString().slice(0, 10) }); // as if time passed
const events = async (outreachId, type) => db()('outreach_events').where({ outreach_id: outreachId, event_type: type });
const section = (s, q = '') => api.get(`/api/followups?section=${s}&tz=UTC${q}`);
const summary = (q = '') => api.get(`/api/followups/summary?tz=UTC${q}`);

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

/** An email sent through the fake Gmail: its first follow-up is scheduled automatically. */
async function sentEmail(opts) {
  await connectGmail();
  const a = await approvedEmail(opts);
  expect((await send(a.o.id)).status).toBe(200);
  const fu = (await api.get(`/api/outreach/${a.o.id}`)).body.followups[0];
  return { ...a, fid: fu.id, fu };
}

/** A LinkedIn message you marked as sent (no Gmail): its first follow-up is scheduled automatically too. */
async function sentLinkedin(seed) {
  const { job, contact } = seed || (await seedOutreach());
  await api.patch(`/api/contacts/${contact.id}`).send({ linkedin_url: `https://www.linkedin.com/in/test-person-${contact.id}` });
  getAiProvider().enqueue({ subject: null, body: `Hi ${contact.full_name.split(' ')[0]}, I build Node.js APIs and saw the Backend Engineer role at Acme. Would love to connect. Jane`, claims: [] });
  const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'linkedin', message_type: 'linkedin_followup' });
  await api.post(`/api/outreach/${o.id}/approve`);
  expect((await api.post(`/api/outreach/${o.id}/status`).send({ status: 'sent' })).status).toBe(200);
  const fu = (await api.get(`/api/outreach/${o.id}`)).body.followups[0];
  return { job, contact, o, fid: fu.id, fu };
}

// ================================================================================================ time zones
describe('M8.2 times: stored in UTC, worked out in your time zone', () => {
  it('converts local wall-clock times to UTC across zones and a DST change', () => {
    expect(isTimeZone('America/Los_Angeles')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone('')).toBe(false);
    // 09:00 local
    expect(zonedToUtc({ y: 2027, m: 1, d: 15, h: 9, mi: 0 }, 'America/Los_Angeles').toISOString()).toBe('2027-01-15T17:00:00.000Z'); // PST, UTC−8
    expect(zonedToUtc({ y: 2027, m: 7, d: 15, h: 9, mi: 0 }, 'America/Los_Angeles').toISOString()).toBe('2027-07-15T16:00:00.000Z'); // PDT, UTC−7
    expect(zonedToUtc({ y: 2027, m: 1, d: 15, h: 9, mi: 0 }, 'Asia/Kolkata').toISOString()).toBe('2027-01-15T03:30:00.000Z'); // +5:30
    expect(zonedToUtc({ y: 2027, m: 1, d: 15, h: 9, mi: 0 }, 'UTC').toISOString()).toBe('2027-01-15T09:00:00.000Z');
    // The day DST starts in the US (14 March 2027): midnight is still PST, the next midnight is PDT.
    const b = dayBounds('America/Los_Angeles', new Date('2027-03-14T12:00:00Z'));
    expect(b).toEqual({ now: '2027-03-14 12:00:00', todayStart: '2027-03-14 08:00:00', tomorrowStart: '2027-03-15 07:00:00' });
    expect(toDbTime(dateToDueAt('2027-03-14', 'Europe/London'))).toBe('2027-03-14 09:00:00');
    expect(toDbTime(dateToDueAt('2027-07-14', 'Europe/London'))).toBe('2027-07-14 08:00:00'); // BST
  });

  it('"today" depends on your time zone', () => {
    const at = new Date('2027-01-15T22:30:00Z');
    expect(localDay(at, 'UTC')).toBe('2027-01-15');
    expect(localDay(at, 'Asia/Kolkata')).toBe('2027-01-16'); // already 04:00 the next day
    expect(localDay(at, 'America/Los_Angeles')).toBe('2027-01-15');
    expect(dayBounds('Asia/Kolkata', at)).toMatchObject({ todayStart: '2027-01-15 18:30:00', tomorrowStart: '2027-01-16 18:30:00' });
  });

  it('validates times: past, too far ahead, nonsense', () => {
    const now = new Date('2027-01-15T12:00:00Z');
    expect(() => resolveDue({ dueAt: '2027-01-15T11:00:00Z', requireFuture: true, now })).toThrow(expect.objectContaining({ code: 'DUE_IN_PAST' }));
    expect(resolveDue({ dueAt: '2027-01-15T11:59:30Z', requireFuture: true, now }).due_at).toBe('2027-01-15 11:59:30'); // a few seconds of leeway
    expect(() => resolveDue({ dueAt: '2033-01-15T11:00:00Z', now })).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => resolveDue({ dueDate: '2027-01-14', tz: 'UTC', requireFuture: true, now })).toThrow(expect.objectContaining({ code: 'DUE_IN_PAST' }));
    expect(resolveDue({ dueDate: '2027-01-15', tz: 'UTC', requireFuture: true, now })).toEqual({ due_at: '2027-01-15 09:00:00', due_date: '2027-01-15' }); // today is fine (it shows as due)
    expect(resolveDue({ fallbackDays: 3, tz: 'UTC', now })).toEqual({ due_at: '2027-01-18 12:00:00', due_date: '2027-01-18' });
    // due_date is the day in your zone
    expect(resolveDue({ dueAt: '2027-01-15T20:00:00Z', tz: 'Asia/Kolkata', now }).due_date).toBe('2027-01-16');
  });

  it('the API refuses times without a zone, past times, unknown zones and bad dates', async () => {
    const { fid, o } = await sentEmail();
    for (const bad of [{ due_at: '2027-01-15T09:00' }, { due_at: '2027-01-15 09:00:00' }, { due_at: 'tomorrow' }, { due_at: '2027-02-30T09:00:00Z' }, { due_at: inHours(1), tz: 'Mars/Olympus' }, { due_date: '15/01/2027' }]) {
      const res = await api.patch(`/api/followups/${fid}`).send(bad);
      expect([JSON.stringify(bad), res.status, res.body.error.code]).toEqual([JSON.stringify(bad), 400, 'VALIDATION_ERROR']);
    }
    expect((await api.patch(`/api/followups/${fid}`).send({ due_at: inHours(-2) })).body.error.code).toBe('DUE_IN_PAST');
    expect((await section('overdue').query({ tz: 'Nowhere/Land' })).status).toBe(400);
    // Nothing changed, no event written
    expect(await events(o.id, 'followup_rescheduled')).toHaveLength(0);
  });
});

// ================================================================================================ creating and scheduling
describe('M8.2 scheduling', () => {
  it('a sent email schedules its first follow-up at an exact time, interval days later', async () => {
    const before = Date.now();
    const { fu, o } = await sentEmail();
    const { followup_interval_days } = (await api.get('/api/settings')).body;
    const due = new Date(`${fu.due_at.replace(' ', 'T')}Z`).getTime();
    expect(due - before).toBeGreaterThanOrEqual(followup_interval_days * DAY - 5000);
    expect(due - before).toBeLessThan(followup_interval_days * DAY + 60_000);
    expect(fu.due_date).toBe(new Date(due).toISOString().slice(0, 10));
    expect((await api.get(`/api/outreach/${o.id}`)).body.next_followup_at).toBe(fu.due_date);
    // Automatic scheduling (no event before M8.2) is not shown in your history.
    expect((await contactTimeline(o.contact_id)).body.items.map((i) => i.type)).not.toContain('followup_scheduled');
  });

  it('a LinkedIn message you marked as sent gets one too', async () => {
    const { fu } = await sentLinkedin();
    expect(fu.status).toBe('pending');
    expect(fu.due_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('you schedule one at a time you choose; one open follow-up per thread; no duplicates', async () => {
    const { o, fid } = await sentEmail();
    await api.post(`/api/followups/${fid}/mark`).send({ status: 'completed' });
    const when = inHours(30);
    let res = await api.post(`/api/outreach/${o.id}/followups`).send({ due_at: when, tz: 'Asia/Kolkata' });
    expect(res.status).toBe(201);
    let fus = res.body.followups;
    expect(fus.map((f) => [f.sequence_no, f.status])).toEqual([
      [1, 'completed'],
      [2, 'pending'],
    ]);
    expect(new Date(`${fus[1].due_at.replace(' ', 'T')}Z`).toISOString()).toBe(new Date(when).toISOString().replace(/\.\d{3}Z$/, '.000Z'));
    // Again (even at another time): the open one stays, nothing new
    res = await api.post(`/api/outreach/${o.id}/followups`).send({ due_at: inHours(50) });
    expect(res.body.followups).toHaveLength(2);
    expect(res.body.followups[1].due_at).toBe(fus[1].due_at);
    expect(await events(o.id, 'followup_scheduled')).toHaveLength(1);
    // Shown in the history as yours
    const tl = (await contactTimeline(o.contact_id)).body.items.filter((i) => i.type === 'followup_scheduled');
    expect(tl.map((i) => [i.label, i.outcome])).toEqual([['Follow-up scheduled', 'scheduled']]);
    // Never in the past
    await api.post(`/api/followups/${fus[1].id}/mark`).send({ status: 'skipped' });
    expect((await api.post(`/api/outreach/${o.id}/followups`).send({ due_at: inHours(-1) })).body.error.code).toBe('DUE_IN_PAST');
  });

  it('can’t schedule before the first message is sent', async () => {
    const { o } = await approvedEmail();
    const res = await api.post(`/api/outreach/${o.id}/followups`).send({ due_at: inHours(5) });
    expect(res.status).toBe(400);
    expect(await db()('followups').where({ outreach_id: o.id })).toHaveLength(0);
  });
});

// ================================================================================================ sections
describe('M8.2 sections: Overdue, Today, Upcoming, Completed, Skipped', () => {
  async function threeThreads() {
    const a = await sentEmail();
    const b = await sentLinkedin({ job: a.job, contact: a.contact });
    const { body: c2 } = await api.post('/api/contacts').send({ company_id: a.job.company_id, job_id: a.job.id, full_name: 'Omar Test', designation: 'Engineering Manager', email: 'omar@acme.com' });
    const c = await sentLinkedin({ job: a.job, contact: c2 });
    return { a, b, c };
  }

  it('puts each open follow-up in one section by your time zone, oldest overdue first', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-15T22:30:00Z') });
    const { a, b, c } = await threeThreads();
    await setDue(a.fid, new Date('2027-01-14T10:00:00Z')); // yesterday
    await setDue(b.fid, new Date('2027-01-15T20:00:00Z')); // earlier today (UTC); 01:30 tomorrow in Kolkata
    await setDue(c.fid, new Date('2027-01-15T23:30:00Z')); // later today (UTC); 05:00 tomorrow in Kolkata
    const ids = async (s, tz) => (await api.get(`/api/followups?section=${s}&tz=${tz}`)).body.items.map((i) => i.id);
    expect(await ids('overdue', 'UTC')).toEqual([a.fid, b.fid]); // b's time has passed
    expect(await ids('today', 'UTC')).toEqual([c.fid]);
    expect(await ids('upcoming', 'UTC')).toEqual([]);
    expect(await ids('overdue', 'Asia/Kolkata')).toEqual([a.fid, b.fid]);
    expect(await ids('today', 'Asia/Kolkata')).toEqual([c.fid]); // it's already the 16th there
    expect(await ids('today', 'America/Los_Angeles')).toEqual([c.fid]);
    vi.setSystemTime(new Date('2027-01-15T18:00:00Z'));
    expect(await ids('today', 'Asia/Kolkata')).toEqual([]); // 23:30 in Kolkata: b and c are tomorrow there
    expect(await ids('upcoming', 'Asia/Kolkata')).toEqual([b.fid, c.fid]);
    expect(await ids('today', 'UTC')).toEqual([b.fid, c.fid]);
    const counts = (await summary()).body;
    expect(counts).toEqual({ overdue: 1, today: 2, upcoming: 0, completed: 0, skipped: 0, due: 3 });
    expect((await api.get('/api/followups/summary?tz=Asia/Kolkata')).body).toMatchObject({ overdue: 1, today: 0, upcoming: 2, due: 1 });
  });

  it('done follow-ups: Completed (sent or completed) and Skipped, newest first', async () => {
    const { a, b, c } = await threeThreads();
    await api.post(`/api/followups/${a.fid}/mark`).send({ status: 'completed' });
    await api.post(`/api/followups/${b.fid}/mark`).send({ status: 'sent' });
    await api.post(`/api/followups/${c.fid}/mark`).send({ status: 'skipped', reason: 'Not a fit' });
    await db()('followups').where({ id: a.fid }).update({ completed_at: '2026-01-01 10:00:00' });
    expect((await section('completed')).body.items.map((i) => [i.id, i.status])).toEqual([
      [b.fid, 'sent'],
      [a.fid, 'completed'],
    ]);
    expect((await section('skipped')).body.items.map((i) => i.id)).toEqual([c.fid]);
    expect((await summary()).body).toMatchObject({ overdue: 0, today: 0, upcoming: 0, completed: 2, skipped: 1, due: 0 });
  });

  it('each row has the contact, company, job, time, channel, status and last interaction, and nothing sensitive', async () => {
    const { a } = await threeThreads();
    const row = (await section('upcoming')).body.items.find((i) => i.id === a.fid);
    expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
    expect(row).toMatchObject({ contact_name: 'Priya Sharma', company: 'Acme', job: { id: a.job.id, title: 'Backend Engineer' }, channel: 'email', kind: 'followup', status: 'pending', outreach_id: a.o.id, contact_id: a.contact.id, overdue: false });
    expect(row.due_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(row.last_interaction_at).toMatch(/Z$/);
    // Follow-up housekeeping (scheduling, skipping, reopening) doesn't count as an interaction with the person
    await db()('email_messages').where({ outreach_id: a.o.id }).update({ sent_at: '2026-06-01 10:00:00', created_at: '2026-06-01 10:00:00', updated_at: '2026-06-01 10:00:00' });
    await db()('outreach_events').where({ outreach_id: a.o.id }).update({ created_at: '2026-06-01 10:00:00' });
    await api.post(`/api/followups/${a.fid}/mark`).send({ status: 'skipped' });
    await api.post(`/api/followups/${a.fid}/reopen`).send({});
    expect((await section('upcoming')).body.items.find((i) => i.id === a.fid).last_interaction_at).toBe('2026-06-01T10:00:00Z');
    // No email body, subject, recipient, Gmail ids, draft or token in any section or the summary
    await api.patch(`/api/followups/${a.fid}`).send({ subject: 'SUBJECT-m82', body: 'BODY-m82 Hi Priya, following up on the role.' });
    const all = JSON.stringify(await Promise.all(['overdue', 'today', 'upcoming', 'completed', 'skipped', 'open'].map(async (s) => (await section(s)).body))) + JSON.stringify((await summary()).body);
    for (const secret of ['SUBJECT-m82', 'BODY-m82', RECIPIENT, 'gmail-msg', 'gmail-thr', 'rt-tl-secret', 'at-tl', 'dismissed_flags', 'skip_reason', '"body"', '"subject"']) expect(all).not.toContain(secret);
  });

  it('filters by contact, job and channel, and pages without repeats', async () => {
    const { a, c } = await threeThreads();
    expect((await section('open', `&contact_id=${c.contact.id}`)).body.items.map((i) => i.id)).toEqual([c.fid]);
    expect((await section('open', `&job_id=${a.job.id}`)).body.items).toHaveLength(3);
    expect((await section('open', '&channel=email')).body.items.map((i) => i.id)).toEqual([a.fid]);
    expect((await summary(`&contact_id=${a.contact.id}`)).body.upcoming).toBe(2);
    // Same due time for all: paging falls back to ids, in order, with nothing repeated or lost
    for (const f of [a, ...[c]]) await setDue(f.fid, new Date(Date.now() + 2 * DAY));
    const seen = [];
    let cursor = null;
    do {
      const res = await api.get('/api/followups').query({ section: 'upcoming', tz: 'UTC', limit: 1, ...(cursor ? { cursor } : {}) });
      expect(res.status).toBe(200);
      seen.push(...res.body.items.map((i) => i.id));
      cursor = res.body.next_cursor;
    } while (cursor);
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
    expect((await api.get('/api/followups?section=upcoming&cursor=not-a-cursor')).status).toBe(400);
    expect((await api.get('/api/followups?section=upcoming&limit=101')).status).toBe(400);
    // The older unpaged list is unchanged
    expect(Array.isArray((await api.get('/api/followups?status=open')).body)).toBe(true);
  });

  it('the dashboard count uses the same rule as the badge', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-15T18:00:00Z') });
    const { a, b, c } = await threeThreads();
    await setDue(a.fid, new Date('2027-01-14T10:00:00Z'));
    await setDue(b.fid, new Date('2027-01-15T20:00:00Z'));
    await setDue(c.fid, new Date('2027-01-17T10:00:00Z'));
    expect((await api.get('/api/dashboard/summary?tz=UTC')).body.stats.followupsDue).toBe(2);
    expect((await api.get('/api/dashboard/summary?tz=Asia/Kolkata')).body.stats.followupsDue).toBe(1); // b is tomorrow there
    expect((await api.get('/api/dashboard/summary?tz=Nowhere/Land')).status).toBe(400);
  });
});

// ================================================================================================ actions
describe('M8.2 actions: reschedule, snooze, complete, skip, reopen', () => {
  it('reschedule moves the same record; the same time again changes nothing', async () => {
    const { o, fid } = await sentEmail();
    const when = inHours(72);
    let res = await api.patch(`/api/followups/${fid}`).send({ due_at: when, tz: 'UTC' });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(fid);
    expect(`${res.body.due_at.replace(' ', 'T')}Z`).toBe(new Date(when).toISOString().replace(/\.\d{3}Z$/, 'Z'));
    await api.patch(`/api/followups/${fid}`).send({ due_at: when, tz: 'UTC' });
    expect(await events(o.id, 'followup_rescheduled')).toHaveLength(1);
    expect(await db()('followups').where({ outreach_id: o.id })).toHaveLength(1);
    expect((await api.get(`/api/outreach/${o.id}`)).body.next_followup_at).toBe(res.body.due_date);
    // An overdue one can be moved forward
    await setDue(fid, new Date(Date.now() - 3 * DAY));
    expect((await section('overdue')).body.items.map((i) => i.id)).toEqual([fid]);
    expect((await api.patch(`/api/followups/${fid}`).send({ due_at: inHours(2) })).status).toBe(200);
    expect((await section('overdue')).body.items).toEqual([]);
    // Recorded, not shown
    expect((await contactTimeline(o.contact_id)).body.items.map((i) => i.type)).not.toContain('followup_rescheduled');
  });

  it('snooze: 1 day, 3 days or a week from now (or from its due time if later), or until a time', async () => {
    const { o, fid } = await sentEmail();
    await setDue(fid, new Date(Date.now() - 2 * DAY)); // overdue: snooze counts from now
    let res = await api.post(`/api/followups/${fid}/snooze`).send({ days: 1, tz: 'UTC' });
    const due1 = new Date(`${res.body.due_at.replace(' ', 'T')}Z`).getTime();
    expect(Math.abs(due1 - (Date.now() + DAY))).toBeLessThan(5000);
    res = await api.post(`/api/followups/${fid}/snooze`).send({ days: 7 }); // upcoming: from its due time
    expect(new Date(`${res.body.due_at.replace(' ', 'T')}Z`).getTime() - due1).toBe(7 * DAY);
    res = await api.post(`/api/followups/${fid}/snooze`).send({ until: inHours(5) });
    expect(res.status).toBe(200);
    expect(await events(o.id, 'followup_snoozed')).toHaveLength(3);
    for (const bad of [{}, { days: 0 }, { days: 31 }, { days: 1, until: inHours(5) }, { until: inHours(-5) }]) expect((await api.post(`/api/followups/${fid}/snooze`).send(bad)).status).toBe(400);
    expect(await db()('followups').where({ outreach_id: o.id })).toHaveLength(1);
  });

  it('complete and skip are final until you reopen; repeating them changes nothing', async () => {
    const { o, fid } = await sentEmail();
    expect((await api.post(`/api/followups/${fid}/mark`).send({ status: 'completed' })).status).toBe(200);
    // Repeat, reschedule or snooze a completed one: refused, no extra records or entries
    expect((await api.post(`/api/followups/${fid}/mark`).send({ status: 'completed' })).status).toBe(409);
    expect((await api.post(`/api/followups/${fid}/mark`).send({ status: 'skipped' })).status).toBe(409);
    expect((await api.patch(`/api/followups/${fid}`).send({ due_at: inHours(5) })).status).toBe(409);
    expect((await api.post(`/api/followups/${fid}/snooze`).send({ days: 1 })).status).toBe(409);
    expect(await events(o.id, 'followup_completed')).toHaveLength(1);
    expect((await contactTimeline(o.contact_id)).body.items.filter((i) => i.type === 'followup_recorded')).toHaveLength(1);

    // Reopen: open again (needs approving again), one event, shown once; reopening again is refused
    let res = await api.post(`/api/followups/${fid}/reopen`).send({ due_at: inHours(24), tz: 'UTC' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: fid, status: 'pending', completed_at: null });
    expect((await api.post(`/api/followups/${fid}/reopen`).send({})).body.error.code).toBe('ALREADY_OPEN');
    expect((await api.get(`/api/outreach/${o.id}`)).body.next_followup_at).toBe(res.body.due_date);

    // Skip: recorded and shown once; it doesn't silently come back
    await api.post(`/api/followups/${fid}/mark`).send({ status: 'skipped', reason: 'They moved on' });
    expect((await api.post(`/api/followups/${fid}/mark`).send({ status: 'skipped' })).status).toBe(409);
    expect((await api.get(`/api/followups/${fid}`)).body.status).toBe('skipped');
    expect((await api.get(`/api/outreach/${o.id}`)).body.next_followup_at).toBeNull();
    const tl = (await contactTimeline(o.contact_id)).body.items.map((i) => i.type);
    expect(tl.filter((t) => t === 'followup_skipped')).toHaveLength(1);
    expect(tl.filter((t) => t === 'followup_reopened')).toHaveLength(1);
    // Skip reasons are not exposed in the timeline
    expect(JSON.stringify((await contactTimeline(o.contact_id)).body)).not.toContain('They moved on');
  });

  it('reopen keeps a written draft as a draft, and refuses sent follow-ups, closed conversations and a second open one', async () => {
    const { o, fid, job, contact } = await sentEmail();
    await api.patch(`/api/followups/${fid}`).send({ subject: 'Re: role', body: 'Hi Priya, following up on the Backend Engineer role.' });
    await api.post(`/api/followups/${fid}/mark`).send({ status: 'skipped' });
    expect((await api.post(`/api/followups/${fid}/reopen`).send({})).body.status).toBe('drafted');
    // Sent ones can't be reopened
    const li = await sentLinkedin({ job, contact });
    await api.post(`/api/followups/${li.fid}/mark`).send({ status: 'sent' });
    expect((await api.post(`/api/followups/${li.fid}/reopen`).send({})).body.error.code).toBe('FOLLOWUP_SENT');
    // A second open follow-up in the same thread is refused
    await api.post(`/api/followups/${fid}/mark`).send({ status: 'completed' });
    await api.post(`/api/outreach/${o.id}/followups`).send({ due_at: inHours(10) });
    expect((await api.post(`/api/followups/${fid}/reopen`).send({})).body.error.code).toBe('FOLLOWUP_OPEN');
    // A conversation that got a reply is closed
    const open2 = (await api.get(`/api/outreach/${o.id}`)).body.followups.find((f) => f.status === 'pending');
    await api.post(`/api/followups/${open2.id}/mark`).send({ status: 'skipped' });
    await api.post(`/api/outreach/${o.id}/status`).send({ status: 'replied' });
    expect((await api.post(`/api/followups/${open2.id}/reopen`).send({})).body.error.code).toBe('OUTREACH_CLOSED');
    expect((await api.post('/api/followups/99999/reopen').send({})).status).toBe(404);
  });

  it('a follow-up you skipped ends the campaign’s automatic follow-ups for that thread', async () => {
    await connectGmail();
    const { job, contact } = await seedOutreach();
    await api.patch(`/api/contacts/${contact.id}`).send({ linkedin_url: 'https://www.linkedin.com/in/priya-sharma-test' });
    getAiProvider().enqueue({ subject: null, body: 'Hi Priya, I build Node.js APIs and saw the Backend Engineer role at Acme. Would be glad to connect. Jane', claims: [] });
    getAiProvider().enqueue(goodDraft);
    await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [contact.id] });
    const row = (await api.post(`/api/jobs/${job.id}/campaign/approve-drafts`)).body.contacts[0];
    await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [row.email.id], confirm_recipients: [RECIPIENT] });
    const fus = () => db()('followups').where({ outreach_id: row.email.id }).orderBy('sequence_no');
    const [first] = await fus();
    expect(first.status).toBe('pending');
    await api.post(`/api/followups/${first.id}/mark`).send({ status: 'skipped' });
    await api.get(`/api/jobs/${job.id}/campaign`); // syncs the campaign
    await api.get(`/api/jobs/${job.id}/campaign`);
    expect((await fus()).map((f) => f.status)).toEqual(['skipped']);
    // You can still schedule one yourself
    expect((await api.post(`/api/outreach/${row.email.id}/followups`).send({ due_at: inHours(3) })).status).toBe(201);
    expect(google.state.sent).toHaveLength(1); // only the email you confirmed
  });
});

// ================================================================================================ contacts
describe('M8.2 contacts: rejected people and deleted records', () => {
  it('rejected contacts drop out of reminders and counts, and can’t get new follow-ups or reopens', async () => {
    const { contact, fid, o } = await sentEmail();
    await api.post(`/api/followups/${fid}/mark`).send({ status: 'skipped' });
    await api.post(`/api/followups/${fid}/reopen`).send({});
    expect((await summary()).body.upcoming).toBe(1);
    await db()('contacts').where({ id: contact.id }).update({ review_status: 'rejected' });
    expect((await summary()).body).toMatchObject({ upcoming: 0, due: 0 });
    expect((await section('upcoming')).body.items).toEqual([]);
    expect((await api.get('/api/dashboard/summary?tz=UTC')).body.stats.followupsDue).toBe(0);
    // The contact page still lists them, marked
    expect((await section('open', `&contact_id=${contact.id}`)).body.items.map((i) => [i.id, i.contact_rejected])).toEqual([[fid, true]]);
    await api.post(`/api/followups/${fid}/mark`).send({ status: 'skipped' });
    expect((await api.post(`/api/followups/${fid}/reopen`).send({})).body.error.code).toBe('CONTACT_REJECTED');
    expect((await api.post(`/api/outreach/${o.id}/followups`).send({ due_at: inHours(4) })).body.error.code).toBe('CONTACT_REJECTED');
  });

  it('deleting a contact removes their follow-ups; nothing brings them back', async () => {
    // (A contact with sent emails can't be deleted, only rejected: covered above.)
    const { contact, o } = await sentLinkedin();
    expect((await api.delete(`/api/contacts/${contact.id}`)).status).toBeLessThan(300);
    expect(await db()('followups').where({ outreach_id: o.id })).toHaveLength(0);
    expect((await summary()).body).toMatchObject({ overdue: 0, today: 0, upcoming: 0, completed: 0, skipped: 0 });
    expect((await api.post(`/api/outreach/${o.id}/followups`).send({ due_at: inHours(4) })).status).toBe(404);
  });
});

// ================================================================================================ never sends
describe('M8.2 never sends anything by itself', () => {
  it('a due or overdue follow-up, its listing, summary and every action make no Gmail call', async () => {
    const { o, fid } = await sentEmail();
    await api.patch(`/api/followups/${fid}`).send({ subject: 'Re: role', body: 'Hi Priya, following up on the Backend Engineer role.' });
    await api.post(`/api/followups/${fid}/approve`);
    await setDue(fid, new Date(Date.now() - 5 * DAY)); // long overdue and approved
    const calls = google.state.sent.length;
    const spy = vi.spyOn(followupService, 'send');
    await section('overdue');
    await summary();
    await api.get('/api/dashboard/summary?tz=UTC');
    await api.get(`/api/contacts/${o.contact_id}/timeline`);
    await api.post(`/api/followups/${fid}/snooze`).send({ days: 1 });
    await api.patch(`/api/followups/${fid}`).send({ due_at: inHours(1) });
    await api.post(`/api/followups/${fid}/mark`).send({ status: 'completed' });
    await api.post(`/api/followups/${fid}/reopen`).send({});
    expect(google.state.sent.length).toBe(calls);
    expect(spy).not.toHaveBeenCalled();
    expect(await db()('email_messages').where({ outreach_id: o.id })).toHaveLength(1); // the first email only
  });
});

// ================================================================================================ sign-in and CSRF
describe('M8.2 needs sign-in, and writes need the CSRF header', () => {
  it('401 without a session; 403 for writes without the header', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    const { fid, o } = await sentEmail();
    const reads = ['/api/followups/summary', '/api/followups?section=overdue'];
    for (const u of reads) expect([u, (await request(app).get(u)).status]).toEqual([u, 401]);
    for (const [u, b] of [[`/api/followups/${fid}/snooze`, { days: 1 }], [`/api/followups/${fid}/reopen`, {}], [`/api/outreach/${o.id}/followups`, { due_at: inHours(2) }]]) {
      expect([401, 403]).toContain((await request(app).post(u).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send(b)).status);
    }
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    for (const u of reads) expect((await s.get(u)).status).toBe(200);
    // Signed in, but without the CSRF header: refused before anything changes
    expect(s.cookie).toBeTruthy();
    const res = await request(app).post(`/api/followups/${fid}/snooze`).set('Cookie', s.cookie).set('Origin', LOCAL).send({ days: 1 });
    expect(res.status).toBe(403);
    expect(await events(o.id, 'followup_snoozed')).toHaveLength(0);
    expect((await s.post(`/api/followups/${fid}/snooze`).send({ days: 1 })).status).toBe(200);
  });
});

// ================================================================================================ migration
describe('M8.2 migration', () => {
  const NAME = '20261224000020_followup_due_at.js';
  it('backfills 09:00 server time on the due date, rolls back and re-applies keeping every record', async () => {
    const { fid, o } = await sentEmail();
    await db()('followups').where({ id: fid }).update({ due_date: '2027-02-03', due_at: null });
    while ((await db()('knex_migrations').where({ name: NAME })).length) await db().migrate.down(); // later migrations first
    expect((await db()('knex_migrations').where({ name: NAME })).length).toBe(0);
    expect(Object.keys((await db()('followups').where({ id: fid }).first()) || {})).not.toContain('due_at');
    await db().migrate.latest();
    const f = await db()('followups').where({ id: fid }).first();
    expect(f.due_at).toBe('2027-02-03 09:00:00'); // tests run in UTC
    expect(f.due_date).toBe('2027-02-03');
    expect(f.outreach_id).toBe(o.id);
    const idx = await db().raw("SELECT name FROM sqlite_master WHERE type='index' AND name='followups_status_due_at'");
    expect(idx).toHaveLength(1);
  });
});
