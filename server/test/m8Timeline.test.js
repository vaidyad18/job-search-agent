/**
 * M8.1 outreach timeline: a read model over outreach_events, email_messages and campaign_events. Covers contact, job
 * and campaign timelines; ordering and pagination; every mirrored pair shown once; cursors and ids; sign-in; that
 * nothing sensitive is returned; and the migration. Synthetic data, fake Gmail, in-memory database.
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
import { outreachRepository } from '../src/repositories/outreachRepository.js';
import { encodeCursor } from '../src/schemas/timeline.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';
import { fakeGoogle, connectGmail, approvedEmail, send, contactTimeline, RECIPIENT } from './timelineHelpers.js';

const db = () => getDb();
const LOCAL = 'http://localhost:5173';
const NOTE = { subject: null, body: 'Hi Priya, I build Node.js APIs and saw the Backend Engineer role at Acme. Would be glad to connect. Jane', claims: [] };
const REFERRAL = { subject: null, body: 'Thanks for connecting, Priya! I applied for the Backend Engineer role at Acme. I built REST APIs serving 10k daily users with Node.js. Would you be comfortable referring me? Jane', claims: [] };
const ITEM_KEYS = ['campaign_id', 'channel', 'contact_id', 'id', 'job', 'label', 'note', 'occurred_at', 'outcome', 'outreach_id', 'type'];
const types = (items) => items.map((i) => i.type);
const count = (items, type) => items.filter((i) => i.type === type).length;

/** All pages of a timeline URL (path with a "?"), following next_cursor. */
async function allPages(url, limit) {
  const out = [];
  let cursor = null;
  for (let n = 0; n < 200; n++) {
    const res = await api.get(`${url}${url.includes('?') ? '&' : '?'}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    expect(res.status).toBe(200);
    out.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) return out;
  }
  throw new Error('too many pages');
}

/** A campaign for one approved recruiter with LinkedIn and email drafts, both approved. */
async function campaignWithDrafts() {
  const { job, contact } = await seedOutreach();
  await api.patch(`/api/contacts/${contact.id}`).send({ linkedin_url: 'https://www.linkedin.com/in/priya-sharma-test' });
  getAiProvider().enqueue(NOTE);
  getAiProvider().enqueue(goodDraft);
  const prep = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [contact.id] });
  expect(prep.status).toBe(200);
  const approved = await api.post(`/api/jobs/${job.id}/campaign/approve-drafts`);
  const row = approved.body.contacts[0];
  return { job, contact, cc: row.id, lo: row.linkedin.id, eo: row.email.id, campaignId: approved.body.campaign.id };
}
const act = (cc, action, body = {}) => api.post(`/api/campaign-contacts/${cc}/action`).send({ action, ...body });

let google;
beforeEach(() => {
  google = fakeGoogle();
  __setGoogleFetch(google);
  gmailService.__resetCache();
});
afterEach(() => vi.restoreAllMocks());

// ==================================================================================================== timelines
describe('M8.1 contact, job and campaign timelines', () => {
  it('a contact’s history: newest first, with job, channel, outcome and ids, and a per-job summary', async () => {
    await connectGmail();
    const { job, contact, o } = await approvedEmail();
    await api.put(`/api/outreach/${o.id}/content`).send({ subject: goodDraft.subject, body: `${goodDraft.body}\n\nEdited.` });
    await api.post(`/api/outreach/${o.id}/approve`);
    await send(o.id);
    await api.post(`/api/outreach/${o.id}/status`).send({ status: 'replied', note: 'They replied on Monday; call booked.' });

    const res = await contactTimeline(contact.id);
    expect(res.status).toBe(200);
    expect(types(res.body.items)).toEqual(['response_recorded', 'email_sent', 'approved', 'draft_edited', 'approved', 'draft_created']);
    const [reply, sent] = res.body.items;
    expect(reply).toMatchObject({ label: 'Reply recorded', outcome: 'replied', channel: 'email', note: 'They replied on Monday; call booked.', contact_id: contact.id, outreach_id: o.id, campaign_id: null, job: { id: job.id, title: 'Backend Engineer', company: 'Acme' } });
    expect(sent).toMatchObject({ label: 'Email sent', outcome: 'sent', channel: 'email', note: null });
    expect(reply.occurred_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    for (const i of res.body.items) expect(Object.keys(i).sort()).toEqual(ITEM_KEYS);
    expect(res.body.summary).toEqual([{ job: { id: job.id, title: 'Backend Engineer', company: 'Acme' }, channels: { email: 'replied' }, campaign_id: null, campaign_state: null, last_interaction: { type: 'response_recorded', label: 'Reply recorded', occurred_at: reply.occurred_at, channel: 'email', outcome: 'replied' } }]);
    expect(res.body.next_cursor).toBeNull();
  });

  it('filters by job; job and campaign timelines include only their own interactions', async () => {
    const a = await campaignWithDrafts();
    // A second job for the same contact, outside any campaign.
    const { body: job2 } = await api.post('/api/jobs').send({ title: 'Platform Engineer', description: 'Build platform APIs with Node.js.', company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/77' });
    await api.post(`/api/jobs/${job2.id}/contacts`).send({ contact_id: a.contact.id });
    getAiProvider().enqueue(goodDraft);
    const { body: o2 } = await api.post('/api/outreach/generate').send({ job_id: job2.id, contact_id: a.contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    expect(o2.id).toBeTruthy();

    const all = (await contactTimeline(a.contact.id)).body;
    expect(new Set(all.items.map((i) => i.job.id))).toEqual(new Set([a.job.id, job2.id]));
    expect(all.summary.map((s) => s.job.id).sort()).toEqual([a.job.id, job2.id].sort());
    expect(all.summary.find((s) => s.job.id === a.job.id)).toMatchObject({ campaign_id: a.campaignId, campaign_state: 'draft_ready', channels: { linkedin: 'approved', email: 'approved' } });

    const only2 = (await contactTimeline(a.contact.id, `?job_id=${job2.id}`)).body.items;
    expect(only2.every((i) => i.job.id === job2.id)).toBe(true);
    expect(types(only2)).toEqual(['draft_created']);

    const jobTl = (await api.get(`/api/jobs/${a.job.id}/outreach-timeline`)).body;
    expect(jobTl.items.length).toBeGreaterThan(0);
    expect(jobTl.items.every((i) => i.job.id === a.job.id && i.campaign_id === a.campaignId)).toBe(true);
    expect((await api.get(`/api/jobs/${a.job.id}/outreach-timeline?contact_id=${a.contact.id}`)).body.items).toEqual(jobTl.items);

    const camp = (await api.get(`/api/jobs/${a.job.id}/campaign/timeline`)).body;
    expect(camp).toMatchObject({ job_id: a.job.id, campaign_id: a.campaignId });
    expect(camp.items).toEqual(jobTl.items);
    expect((await api.get(`/api/jobs/${job2.id}/campaign/timeline`)).body).toEqual({ job_id: job2.id, campaign_id: null, items: [], next_cursor: null });
  });
});

// ================================================================================================ ordering, pages
describe('M8.1 ordering and pagination', () => {
  async function seedMixed() {
    const a = await campaignWithDrafts();
    const T = ['2026-12-01 10:00:00', '2026-12-01 10:00:00', '2026-12-02 09:30:00', '2026-12-02 09:30:00', '2026-12-03 08:00:00'];
    // Same-second entries across all three sources, plus many draft edits.
    for (let i = 0; i < 30; i++) await db()('outreach_events').insert({ outreach_id: a.eo, event_type: 'edited', created_at: T[i % T.length] });
    for (const [i, status] of ['failed', 'failed', 'failed'].entries()) await db()('email_messages').insert({ outreach_id: a.eo, idempotency_key: `k-${i}`, to_email: RECIPIENT, body: 'x', status, created_at: T[i] });
    await db()('campaign_events').insert({ campaign_contact_id: a.cc, event: 'connection_accepted', created_at: T[2] });
    return a;
  }

  it('newest first; same-second entries by logical step, then source and id; pages have no gaps or repeats', async () => {
    const a = await seedMixed();
    const one = await allPages(`/api/contacts/${a.contact.id}/timeline`, 100);
    for (const limit of [1, 3, 7, 25]) expect(await allPages(`/api/contacts/${a.contact.id}/timeline`, limit)).toEqual(one);
    expect(new Set(one.map((i) => i.id)).size).toBe(one.length);
    const times = one.map((i) => i.occurred_at);
    expect([...times].sort().reverse()).toEqual(times);
    // On 2026-12-02 09:30: connection accepted (50) > email attempt (40) > edits (12).
    const sameSecond = one.filter((i) => i.occurred_at === '2026-12-02T09:30:00Z').map((i) => i.type);
    expect(sameSecond[0]).toBe('connection_accepted');
    expect(sameSecond[1]).toBe('email_send_failed');
    expect(sameSecond.slice(2).every((t) => t === 'draft_edited')).toBe(true);
  });

  it('defaults to 25 and allows at most 100', async () => {
    const a = await seedMixed();
    const res = await contactTimeline(a.contact.id);
    expect(res.body.items).toHaveLength(25);
    expect(res.body.next_cursor).toBeTruthy();
    expect((await contactTimeline(a.contact.id, '?limit=100')).body.next_cursor).toBeNull();
    for (const q of ['?limit=0', '?limit=101', '?limit=abc']) expect((await contactTimeline(a.contact.id, q)).status).toBe(400);
  });
});

// ====================================================================================================== mirrors
describe('M8.1 deduplication: every mirrored pair is shown once, from its owner', () => {
  it('LinkedIn: connection sent, connection accepted, referral sent and a reply recorded through the campaign', async () => {
    const a = await campaignWithDrafts();
    expect((await act(a.cc, 'connection_sent')).status).toBe(200);
    getAiProvider().enqueue(REFERRAL);
    expect((await act(a.cc, 'connection_accepted')).status).toBe(200);
    expect((await act(a.cc, 'referral_sent')).status).toBe(200);
    expect((await act(a.cc, 'replied', { note: 'Agreed to refer me.' })).status).toBe(200);

    // Both sides of each mirror really exist in the database.
    const ev = async (type) => db()('outreach_events').where({ outreach_id: a.lo, event_type: type }).select('payload');
    expect(await ev('marked_sent_manually')).toHaveLength(1);
    expect(await ev('followup_sent')).toHaveLength(1);
    expect((await ev('marked_replied')).map((r) => JSON.parse(r.payload).source)).toEqual(['campaign']);
    const ce = (await db()('campaign_events').where({ campaign_contact_id: a.cc }).pluck('event')).sort();
    expect(ce).toEqual(expect.arrayContaining(['connection_sent', 'connection_accepted', 'referral_drafted', 'referral_sent', 'replied', 'drafts_generated']));

    const items = await allPages(`/api/contacts/${a.contact.id}/timeline`, 100);
    expect(count(items, 'marked_sent')).toBe(1); // owner: outreach_events; campaign connection_sent hidden
    expect(items.find((i) => i.type === 'marked_sent')).toMatchObject({ label: 'Connection request sent', channel: 'linkedin' });
    expect(count(items, 'connection_accepted')).toBe(1);
    expect(count(items, 'followup_recorded')).toBe(1); // owner: outreach followup_sent; campaign referral_sent hidden
    expect(items.find((i) => i.type === 'followup_recorded')).toMatchObject({ label: 'Referral message sent', channel: 'linkedin' });
    expect(count(items, 'response_recorded')).toBe(1); // owner: campaign replied; tagged outreach marked_replied hidden
    expect(items.find((i) => i.type === 'response_recorded')).toMatchObject({ note: 'Agreed to refer me.', campaign_id: a.campaignId, outreach_id: null });
    expect(count(items, 'draft_created')).toBe(2); // drafts_generated hidden
    expect(types(items).slice(0, 4)).toEqual(['response_recorded', 'followup_recorded', 'connection_accepted', 'marked_sent']);
  });

  it('email sent through the campaign, then not interested and closed', async () => {
    await connectGmail();
    const a = await campaignWithDrafts();
    const start = await api.post(`/api/jobs/${a.job.id}/campaign/start`).send({ send_email_outreach_ids: [a.eo], confirm_recipients: [RECIPIENT] });
    expect(start.body.sends[0].status).toBe('sent');
    expect(await act(a.cc, 'not_interested', { note: 'Role filled internally.' })).toMatchObject({ status: 200 });
    expect((await act(a.cc, 'close')).status).toBe(200);
    expect((await db()('outreach_events').where({ outreach_id: a.eo, event_type: 'sent' })).length).toBe(1);
    expect((await db()('campaign_events').where({ campaign_contact_id: a.cc, event: 'email_sent' })).length).toBeGreaterThanOrEqual(1);
    expect((await db()('outreach_events').where({ outreach_id: a.eo, event_type: 'marked_unsuccessful' })).length).toBe(1);

    const items = await allPages(`/api/contacts/${a.contact.id}/timeline`, 100);
    expect(count(items, 'email_sent')).toBe(1); // owner: email_messages; outreach sent + campaign email_sent hidden
    expect(count(items, 'not_interested')).toBe(1); // owner: campaign; tagged marked_unsuccessful hidden
    expect(count(items, 'marked_unsuccessful')).toBe(0);
    expect(items.find((i) => i.type === 'not_interested').note).toBe('Role filled internally.');
    expect(count(items, 'closed')).toBe(1);
    expect(types(items).slice(0, 3)).toEqual(['closed', 'not_interested', 'email_sent']);
  });

  it('a reply you record on the message is shown once, not again when the campaign syncs it', async () => {
    await connectGmail();
    const a = await campaignWithDrafts();
    await api.post(`/api/jobs/${a.job.id}/campaign/start`).send({ send_email_outreach_ids: [a.eo], confirm_recipients: [RECIPIENT] });
    await api.post(`/api/outreach/${a.eo}/status`).send({ status: 'replied', note: 'Replied by email.' });
    await api.get(`/api/jobs/${a.job.id}/campaign`); // the campaign view syncs: reply_recorded
    expect((await db()('campaign_events').where({ campaign_contact_id: a.cc, event: 'reply_recorded' })).length).toBe(1);
    const items = await allPages(`/api/contacts/${a.contact.id}/timeline`, 100);
    expect(count(items, 'response_recorded')).toBe(1);
    expect(items.find((i) => i.type === 'response_recorded')).toMatchObject({ note: 'Replied by email.', outreach_id: a.eo, channel: 'email' });
  });

  it('a follow-up email: its email row is shown, the outreach followup_sent mirror is not', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    await send(o.id);
    const fid = (await api.get(`/api/outreach/${o.id}`)).body.followups[0].id;
    await api.patch(`/api/followups/${fid}`).send({ subject: 'Re: Backend Engineer role', body: 'Hi Priya, following up on the Backend Engineer role at Acme. Happy to share more about my Node.js work. Thanks, Jane' });
    await api.post(`/api/followups/${fid}/approve`);
    await api.post(`/api/followups/${fid}/send`).send({ confirm_to: RECIPIENT });
    const items = (await contactTimeline(contact.id)).body.items;
    expect(count(items, 'followup_email_sent')).toBe(1);
    expect(count(items, 'followup_recorded')).toBe(0);
  });

  it('records from before M8.1 (no source tag): related by contact, job and campaign, never by time', async () => {
    const a = await campaignWithDrafts();
    await db()('campaign_events').insert({ campaign_contact_id: a.cc, event: 'replied', note: 'Old reply' });
    await outreachRepository.addEvent(a.lo, 'marked_replied', null); // legacy mirror of the campaign reply → hidden
    await outreachRepository.addEvent(a.eo, 'marked_unsuccessful', { note: 'Old mark' }); // no campaign not_interested → shown
    await outreachRepository.addEvent(a.eo, 'marked_no_response', null); // never mirrored → shown
    const items = await allPages(`/api/contacts/${a.contact.id}/timeline`, 100);
    expect(count(items, 'response_recorded')).toBe(1);
    expect(items.find((i) => i.type === 'response_recorded').note).toBe('Old reply');
    expect(count(items, 'marked_unsuccessful')).toBe(1);
    expect(count(items, 'no_response_recorded')).toBe(1);
    // With the campaign's own not-interested event, the untagged mark becomes its mirror.
    await db()('campaign_events').insert({ campaign_contact_id: a.cc, event: 'not_interested' });
    const after = await allPages(`/api/contacts/${a.contact.id}/timeline`, 100);
    expect(count(after, 'marked_unsuccessful')).toBe(0);
    expect(count(after, 'not_interested')).toBe(1);
  });
});

// ============================================================================================ validation, auth
describe('M8.1 ids, cursors and sign-in', () => {
  it('unknown ids are 404, malformed ids and cursors are 400', async () => {
    const { job, contact } = await approvedEmail();
    expect((await contactTimeline(999)).status).toBe(404);
    expect((await contactTimeline(contact.id, '?job_id=999')).status).toBe(404);
    expect((await api.get('/api/jobs/999/outreach-timeline')).status).toBe(404);
    expect((await api.get(`/api/jobs/${job.id}/outreach-timeline?contact_id=999`)).status).toBe(404);
    expect((await api.get('/api/jobs/999/campaign/timeline')).status).toBe(404);
    expect((await api.get('/api/contacts/abc/timeline')).status).toBe(400);
    const bad = ['not!base64', Buffer.from('not json').toString('base64url'), encodeCursor({ t: 'yesterday', r: 1, s: 1, i: 1 }), encodeCursor({ t: '2026-12-01T10:00:00Z', r: 1, s: 1, i: 1 }), encodeCursor({ t: '2026-12-01 10:00:00.123', r: 1, s: 1, i: 1 }), encodeCursor({ t: '2026-12-01 10:00:00', r: 1, s: 9, i: 1 }), encodeCursor({ t: '2026-12-01 10:00:00', r: 1, s: 1, i: 1, x: "'; DROP TABLE contacts" }), 'x'.repeat(400)];
    for (const c of bad) expect([c.slice(0, 20), (await contactTimeline(contact.id, `?cursor=${c}`)).status]).toEqual([c.slice(0, 20), 400]);
    expect((await contactTimeline(contact.id, `?cursor=${encodeCursor({ t: '2026-12-01 10:00:00', r: 1, s: 1, i: 1 })}`)).status).toBe(200);
  });

  it('the database refuses interactions that point at missing records', async () => {
    await expect(db()('outreach_events').insert({ outreach_id: 9999, event_type: 'approved' })).rejects.toThrow(/FOREIGN KEY/);
    await expect(db()('email_messages').insert({ outreach_id: 9999, idempotency_key: 'k', to_email: 'a@example.test', body: 'x', status: 'sent' })).rejects.toThrow(/FOREIGN KEY/);
    await expect(db()('campaign_events').insert({ campaign_contact_id: 9999, event: 'close' })).rejects.toThrow(/FOREIGN KEY/);
  });

  it('every timeline needs sign-in', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    const { job, contact } = await approvedEmail();
    const urls = [`/api/contacts/${contact.id}/timeline`, `/api/jobs/${job.id}/outreach-timeline`, `/api/jobs/${job.id}/campaign/timeline`];
    for (const u of urls) expect([u, (await request(app).get(u)).status]).toEqual([u, 401]);
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    for (const u of urls) expect([u, (await s.get(u)).status]).toEqual([u, 200]);
    // Read-only: there is no write method on these paths.
    for (const u of urls) expect((await s.post(u).send({})).status).toBe(404);
  });
});

// ================================================================================================ sensitive data
describe('M8.1 never returns sensitive content', () => {
  it('no body, subject, recipient, error, Gmail id, claim text, AI instructions or token, in any timeline', async () => {
    await connectGmail();
    const a = await campaignWithDrafts();
    await outreachRepository.addEvent(a.eo, 'regenerated', { tone: 'warm', instructions: 'SECRET-INSTRUCTION-tl' });
    await outreachRepository.addEvent(a.eo, 'claim_dismissed', { claim: 'CLAIM-TEXT-tl' });
    await outreachRepository.addEvent(a.eo, 'followup_scheduled', { due_date: '2027-01-01' });
    google.state.sendMode = 'error';
    await api.post(`/api/jobs/${a.job.id}/campaign/start`).send({ send_email_outreach_ids: [a.eo], confirm_recipients: [RECIPIENT] });
    google.state.sendMode = 'ok';
    await api.post(`/api/jobs/${a.job.id}/campaign/start`).send({ send_email_outreach_ids: [a.eo], confirm_recipients: [RECIPIENT] });
    await api.post(`/api/outreach/${a.eo}/status`).send({ status: 'no_response', note: 'n'.repeat(500) });
    // The database does hold these values; the timelines must not.
    const rows = JSON.stringify(await db()('email_messages').select());
    expect(rows).toContain('token-tl-leak');
    expect(rows).toContain(goodDraft.subject);

    const bodies = [
      (await contactTimeline(a.contact.id, '?limit=100')).body,
      (await api.get(`/api/jobs/${a.job.id}/outreach-timeline?limit=100`)).body,
      (await api.get(`/api/jobs/${a.job.id}/campaign/timeline?limit=100`)).body,
    ];
    for (const b of bodies) {
      const s = JSON.stringify(b);
      for (const secret of [goodDraft.subject, goodDraft.body.slice(0, 40), NOTE.body.slice(0, 40), RECIPIENT, 'gmail-msg-', 'gmail-thr-', 'token-tl-leak', 'Backend Error', 'SECRET-INSTRUCTION-tl', 'CLAIM-TEXT-tl', 'at-tl-', 'rt-tl-secret', 'Sent to ', 'payload', 'idempotency']) {
        expect([secret, s.includes(secret)]).toEqual([secret, false]);
      }
      for (const i of b.items) expect(Object.keys(i).sort()).toEqual(ITEM_KEYS);
    }
    const items = bodies[0].items;
    expect(types(items)).toContain('draft_regenerated');
    expect(types(items)).not.toContain('claim_dismissed');
    expect(items.find((i) => i.type === 'no_response_recorded').note).toHaveLength(280); // capped
  });
});

// ==================================================================================================== migration
describe('M8.1 migration', () => {
  const NAME = '20261223000019_outreach_timeline.js';
  const indexNames = async () => (await db().raw("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('outreach_events_outreach_created','email_messages_outreach_created','campaign_events_cc_created','campaign_contacts_contact','outreach_events_one_sent_per_outreach')")).map((r) => r.name).sort();
  const snapshot = async () => ({
    events: await db()('outreach_events').orderBy('id').select(),
    emails: await db()('email_messages').orderBy('id').select(),
    campaignEvents: await db()('campaign_events').orderBy('id').select(),
    // reply_checked_at belongs to M8.3 (rolled back with it, below 019); every column that 019 saw must survive.
    outreach: (await db()('outreach').orderBy('id').select()).map(({ reply_checked_at: _r, ...o }) => o),
  });

  it('rolls back and re-applies with data present, keeping every record', async () => {
    await connectGmail();
    const a = await campaignWithDrafts();
    await api.post(`/api/jobs/${a.job.id}/campaign/start`).send({ send_email_outreach_ids: [a.eo], confirm_recipients: [RECIPIENT] });
    await act(a.cc, 'connection_sent');
    const before = await snapshot();
    const tl = (await contactTimeline(a.contact.id, '?limit=100')).body.items;
    expect(await indexNames()).toHaveLength(5);
    const downTo019 = async () => {
      while ((await db()('knex_migrations').where({ name: NAME })).length) await db().migrate.down();
    };
    for (let cycle = 0; cycle < 2; cycle++) {
      await downTo019();
      expect(await indexNames()).toEqual([]);
      expect(await snapshot()).toEqual(before);
      await db().migrate.latest();
      expect(await indexNames()).toHaveLength(5);
      expect(await snapshot()).toEqual(before);
    }
    expect((await contactTimeline(a.contact.id, '?limit=100')).body.items).toEqual(tl);
    expect((await db().raw('PRAGMA foreign_key_check')).length).toBe(0);
    expect((await db().raw('PRAGMA integrity_check'))[0].integrity_check).toBe('ok');
  });

  it('stops with a useful error, changing nothing, if an outreach already has two "sent" events', async () => {
    const { o } = await approvedEmail();
    while ((await db()('knex_migrations').where({ name: NAME })).length) await db().migrate.down();
    expect((await db()('knex_migrations').where({ name: NAME })).length).toBe(0);
    await outreachRepository.addEvent(o.id, 'sent', {});
    await outreachRepository.addEvent(o.id, 'sent', {});
    await expect(db().migrate.latest()).rejects.toThrow(new RegExp(`outreach ${o.id} \\(2 "sent" events\\).*Nothing was changed`));
    expect(await indexNames()).toEqual([]);
    expect((await db()('outreach_events').where({ outreach_id: o.id, event_type: 'sent' })).length).toBe(2);
    expect((await db()('knex_migrations').where({ name: NAME })).length).toBe(0);
    // Once resolved, it applies.
    const [extra] = await db()('outreach_events').where({ outreach_id: o.id, event_type: 'sent' }).orderBy('id', 'desc');
    await db()('outreach_events').where({ id: extra.id }).del();
    await db().migrate.latest();
    expect(await indexNames()).toHaveLength(5);
  });

  it('the timeline queries use the new indexes', async () => {
    const plan = async (sql) => (await db().raw(`EXPLAIN QUERY PLAN ${sql}`)).map((r) => r.detail).join(' | ');
    expect(await plan('SELECT * FROM outreach_events WHERE outreach_id = 1 ORDER BY created_at DESC')).toMatch(/outreach_events_outreach_created/);
    expect(await plan('SELECT * FROM email_messages WHERE outreach_id = 1 ORDER BY created_at DESC')).toMatch(/email_messages_outreach_created/);
    expect(await plan('SELECT * FROM campaign_events WHERE campaign_contact_id = 1 ORDER BY created_at DESC')).toMatch(/campaign_events_cc_created/);
    expect(await plan('SELECT * FROM campaign_contacts WHERE contact_id = 1')).toMatch(/campaign_contacts_contact/);
  });
});
