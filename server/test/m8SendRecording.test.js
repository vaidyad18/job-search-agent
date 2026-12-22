/**
 * M8.1: recording sends exactly once. Gmail is a fake; the database is in memory. Gmail itself is not part of any
 * database transaction: after Gmail confirms a send, the email row, the outreach status, its "sent" event and the first
 * follow-up (or a follow-up's completion) are recorded in one transaction, all or nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { __setEmailSendingForTest } from '../src/services/gmail/sendingSwitch.js';
import { emailSendingEnabledFrom } from '../src/config/env.js';
import { followupRepository } from '../src/repositories/followupRepository.js';
import { outreachRepository } from '../src/repositories/outreachRepository.js';
import { fakeGoogle, connectGmail, approvedEmail, approvedFollowup, send, contactTimeline, RECIPIENT } from './timelineHelpers.js';

const db = () => getDb();
const rows = async (outreachId) => ({
  emails: await db()('email_messages').where({ outreach_id: outreachId }).orderBy('id').select('status', 'followup_id', 'gmail_message_id'),
  sentEvents: (await db()('outreach_events').where({ outreach_id: outreachId, event_type: 'sent' })).length,
  outreach: await db()('outreach').where({ id: outreachId }).first('status', 'sent_at'),
  followups: await db()('followups').where({ outreach_id: outreachId }).orderBy('id').select('status'),
});
const sendItems = async (contactId) => (await contactTimeline(contactId)).body.items.filter((i) => /email_(sent|send_failed|send_unknown)$/.test(i.type));

let google;
beforeEach(() => {
  google = fakeGoogle();
  __setGoogleFetch(google);
  gmailService.__resetCache();
});
afterEach(() => {
  __setEmailSendingForTest(null);
  vi.restoreAllMocks();
});

describe('M8.1 successful sends', () => {
  it('a confirmed send is recorded once: email row, outreach status, one "sent" event, the first follow-up, one timeline entry', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    expect((await send(o.id)).body.status).toBe('sent');
    const r = await rows(o.id);
    expect(r.emails).toEqual([{ status: 'sent', followup_id: null, gmail_message_id: 'gmail-msg-1' }]);
    expect(r.sentEvents).toBe(1);
    expect(r.outreach.status).toBe('sent');
    expect(r.followups).toEqual([{ status: 'pending' }]);
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['email_sent', 'sent']]);
  });

  it('a retry after success is refused, sends nothing and records nothing', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    await send(o.id);
    for (let i = 0; i < 3; i++) expect((await send(o.id)).body.error.code).toBe('ALREADY_SENT');
    expect(google.state.sent).toHaveLength(1);
    const r = await rows(o.id);
    expect(r.emails).toHaveLength(1);
    expect(r.sentEvents).toBe(1);
    expect(await sendItems(contact.id)).toHaveLength(1);
  });

  it('the database refuses a second "sent" event for one outreach', async () => {
    await connectGmail();
    const { o } = await approvedEmail();
    await send(o.id);
    await expect(outreachRepository.addEvent(o.id, 'sent', { gmail_message_id: 'x' })).rejects.toThrow(/UNIQUE/);
  });

  it('an email follow-up is completed in the same transaction as its send, and shown once', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    await send(o.id);
    const fid = await approvedFollowup(o.id);
    const res = await api.post(`/api/followups/${fid}/send`).send({ confirm_to: RECIPIENT });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('sent');
    expect((await db()('outreach_events').where({ outreach_id: o.id, event_type: 'followup_sent' })).length).toBe(1);
    expect((await sendItems(contact.id)).map((i) => i.type)).toEqual(['followup_email_sent', 'email_sent']);
    expect((await api.post(`/api/followups/${fid}/send`).send({ confirm_to: RECIPIENT })).status).toBe(400); // already sent
    expect(google.state.sent).toHaveLength(2);
  });
});

describe('M8.1 failed and uncertain sends', () => {
  it('a definite failure is recorded as failed and never marks the outreach sent; a retry is a new attempt', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    google.state.sendMode = 'error';
    expect((await send(o.id)).body.error.code).toBe('GMAIL_SEND_FAILED');
    let r = await rows(o.id);
    expect(r.emails.map((e) => e.status)).toEqual(['failed']);
    expect(r.outreach.status).toBe('approved');
    expect(r.sentEvents).toBe(0);
    expect(r.followups).toEqual([]);
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['email_send_failed', 'failed']]);

    google.state.sendMode = 'ok';
    expect((await send(o.id)).body.status).toBe('sent');
    r = await rows(o.id);
    expect(r.emails.map((e) => e.status)).toEqual(['failed', 'sent']);
    expect(r.sentEvents).toBe(1);
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['email_sent', 'sent'], ['email_send_failed', 'failed']]);
  });

  it('an unknown outcome stays unresolved, is never retried automatically, and your resolution is recorded once', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    google.state.sendMode = 'network';
    expect((await send(o.id)).body.error.code).toBe('GMAIL_SEND_UNKNOWN');
    google.state.sendMode = 'ok';
    expect((await send(o.id)).body.error.code).toBe('SEND_IN_PROGRESS');
    expect(google.state.sent).toHaveLength(0);
    let r = await rows(o.id);
    expect(r.emails.map((e) => e.status)).toEqual(['sending']);
    expect(r.outreach.status).toBe('approved');
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['email_send_unknown', 'needs_check']]);

    const emailId = (await db()('email_messages').where({ outreach_id: o.id }).first()).id;
    const res = await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'sent' });
    expect(res.status).toBe(200);
    r = await rows(o.id);
    expect(r.emails.map((e) => e.status)).toEqual(['sent']);
    expect(r.outreach.status).toBe('sent');
    expect(r.sentEvents).toBe(1);
    expect(r.followups).toEqual([{ status: 'pending' }]);
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['email_sent', 'confirmed_by_you']]);
    // Resolving again is refused; nothing changes.
    expect((await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'sent' })).status).toBe(404);
    expect((await rows(o.id)).sentEvents).toBe(1);
  });

  it('two simultaneous resolutions of one email record it once; the second finds nothing pending', async () => {
    await connectGmail();
    const { o } = await approvedEmail();
    google.state.sendMode = 'network';
    await send(o.id);
    const emailId = (await db()('email_messages').where({ outreach_id: o.id }).first()).id;
    const resolve = () => api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'sent' });
    const codes = (await Promise.all([resolve(), resolve()])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 404]);
    const r = await rows(o.id);
    expect(r.sentEvents).toBe(1);
    expect(r.followups).toHaveLength(1);
    expect((await db()('outreach_events').where({ outreach_id: o.id, event_type: 'send_resolved' })).length).toBe(1);
  });

  it('an unknown outcome resolved as not sent is shown as such, and the outreach can be sent again', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    google.state.sendMode = 'network';
    await send(o.id);
    const emailId = (await db()('email_messages').where({ outreach_id: o.id }).first()).id;
    await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'not_sent' });
    expect((await rows(o.id)).outreach.status).toBe('approved');
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['email_send_failed', 'marked_not_sent']]);
    google.state.sendMode = 'ok';
    expect((await send(o.id)).body.status).toBe('sent');
    expect((await sendItems(contact.id)).map((i) => i.outcome)).toEqual(['sent', 'marked_not_sent']);
  });
});

describe('M8.1 crash gap: recording after a confirmed Gmail send', () => {
  it('if recording fails, every database update rolls back, the send is left for you to check, and nothing is resent', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    const spy = vi.spyOn(followupRepository, 'create').mockRejectedValueOnce(new Error('disk I/O error (simulated)'));
    const res = await send(o.id);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('SEND_RECORDING_FAILED');
    expect(google.state.sent).toHaveLength(1); // Gmail did send it; that can't be undone
    let r = await rows(o.id);
    // Rolled back together: the row is still "sending" (Gmail's ids are kept on it for you), the outreach not sent, no event, no follow-up.
    expect(r.emails).toEqual([{ status: 'sending', followup_id: null, gmail_message_id: 'gmail-msg-1' }]);
    expect(r.outreach.status).toBe('approved');
    expect(r.sentEvents).toBe(0);
    expect(r.followups).toEqual([]);
    expect((await sendItems(contact.id)).map((i) => i.outcome)).toEqual(['needs_check']);
    // Never resent automatically or by a retry.
    expect((await send(o.id)).body.error.code).toBe('SEND_IN_PROGRESS');
    expect(google.state.sent).toHaveLength(1);
    // Gmail confirmed it, so it can't be marked "not sent" (that would release the key and allow a second send).
    const emailId = (await db()('email_messages').where({ outreach_id: o.id }).first()).id;
    const refused = await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'not_sent' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('GMAIL_CONFIRMED_SENT');
    expect((await send(o.id)).body.error.code).toBe('SEND_IN_PROGRESS');
    expect(google.state.sent).toHaveLength(1);
    expect((await db()('outreach_events').where({ outreach_id: o.id, event_type: 'send_resolved' })).length).toBe(0);
    // You resolve it once as sent; then everything is recorded together.
    expect((await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'sent' })).status).toBe(200);
    r = await rows(o.id);
    expect(r.outreach.status).toBe('sent');
    expect(r.sentEvents).toBe(1);
    expect(r.followups).toEqual([{ status: 'pending' }]);
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['email_sent', 'confirmed_by_you']]);
  });

  it('a failure while recording your resolution rolls it back too', async () => {
    await connectGmail();
    const { o } = await approvedEmail();
    google.state.sendMode = 'network';
    await send(o.id);
    const emailId = (await db()('email_messages').where({ outreach_id: o.id }).first()).id;
    vi.spyOn(followupRepository, 'create').mockRejectedValueOnce(new Error('disk I/O error (simulated)'));
    expect((await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'sent' })).status).toBe(500);
    const r = await rows(o.id);
    expect(r.emails.map((e) => e.status)).toEqual(['sending']);
    expect(r.outreach.status).toBe('approved');
    expect(r.sentEvents).toBe(0);
    expect((await db()('outreach_events').where({ outreach_id: o.id, event_type: 'send_resolved' })).length).toBe(0);
  });

  it('a follow-up whose send cannot be recorded stays approved, with its email left for you to check', async () => {
    await connectGmail();
    const { o, contact } = await approvedEmail();
    await send(o.id);
    const fid = await approvedFollowup(o.id);
    const real = followupRepository.update.bind(followupRepository);
    vi.spyOn(followupRepository, 'update').mockImplementation(async (id, data, d) => {
      if (data.status === 'sent') throw new Error('disk I/O error (simulated)');
      return real(id, data, d);
    });
    const res = await api.post(`/api/followups/${fid}/send`).send({ confirm_to: RECIPIENT });
    expect(res.body.error.code).toBe('SEND_RECORDING_FAILED');
    expect((await db()('followups').where({ id: fid }).first()).status).toBe('approved');
    expect((await db()('email_messages').where({ followup_id: fid }).first()).status).toBe('sending');
    expect((await db()('outreach_events').where({ outreach_id: o.id, event_type: 'followup_sent' })).length).toBe(0);
    vi.restoreAllMocks();
    // Resolved as sent: the follow-up is completed with it.
    const emailId = (await db()('email_messages').where({ followup_id: fid }).first()).id;
    expect((await api.post(`/api/outreach/${o.id}/emails/resolve`).send({ email_id: emailId, outcome: 'sent' })).status).toBe(200);
    expect((await db()('followups').where({ id: fid }).first()).status).toBe('sent');
    expect((await sendItems(contact.id)).map((i) => [i.type, i.outcome])).toEqual([['followup_email_sent', 'confirmed_by_you'], ['email_sent', 'sent']]);
  });
});

describe('M8.1 sending stays off by default', () => {
  it('EMAIL_SENDING unset means disabled; a refused send records nothing and reaches no Gmail', async () => {
    expect(emailSendingEnabledFrom(undefined)).toBe(false);
    expect(emailSendingEnabledFrom('')).toBe(false);
    __setEmailSendingForTest(false);
    await connectGmail();
    const { o, contact } = await approvedEmail();
    expect((await send(o.id)).body.error.code).toBe('EMAIL_SENDING_DISABLED');
    expect(google.state.sent).toHaveLength(0);
    expect((await rows(o.id)).emails).toEqual([]);
    expect(await sendItems(contact.id)).toEqual([]);
  });
});
