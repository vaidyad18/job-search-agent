/**
 * M8.3 replies (client): reply helpers, the reply-detection status (off with send-only permission, on, errors), the
 * consent explainer (what metadata allows and what it never reads), the review list, the contact card, follow-up labels
 * and timeline entries. Rendered to static markup (no DOM, no network).
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { ToastProvider } from '../../../context/ToastContext.jsx';
import { ReplyDetectionView } from '../ReplyDetectionPanel.jsx';
import { EnableReplyDetectionText, READS, NEVER } from '../EnableReplyDetectionDialog.jsx';
import { ReplyReviewView } from '../ReplyReviewList.jsx';
import { ContactRepliesView, contactConversations } from '../ContactReplies.jsx';
import { closedByReply, detectionState, followupStatusLabel, gmailThreadUrl, replyDayError, replyReceivedIso, syncErrorText, localToday } from '../../../lib/replies.js';
import { iconFor, outcomeDisplay } from '../../../lib/timeline.js';

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const wrap = (el) => renderToStaticMarkup(
  <MemoryRouter>
    <ToastProvider>{el}</ToastProvider>
  </MemoryRouter>
);
const SEND_ONLY = { connected: true, can_read_replies: false, account_email: 'me@example.test' };
const READS_ON = { connected: true, can_read_replies: true, account_email: 'me@example.test' };
const okSync = { available: true, last_run: { status: 'ok', error_code: null }, last_success_at: '2027-01-15T10:00:00Z', pending_review: 0 };

describe('M8.3 reply helpers', () => {
  it('links to a Gmail thread only for a real thread id', () => {
    expect(gmailThreadUrl('18c2f0a9b1d2e3f4')).toBe('https://mail.google.com/mail/u/#all/18c2f0a9b1d2e3f4');
    expect(gmailThreadUrl('18c2f0a9b1d2e3f4', 'me@example.test')).toBe('https://mail.google.com/mail/u/?authuser=me%40example.test#all/18c2f0a9b1d2e3f4');
    for (const bad of [null, '', 'gmail-thr-1', 'javascript:alert(1)', '12345', 'x'.repeat(40)]) expect(gmailThreadUrl(bad)).toBeNull();
  });
  it('turns the reply day into a time: now for today, midday otherwise; refuses future days', () => {
    const now = new Date(2027, 0, 15, 16, 30);
    expect(replyReceivedIso(localToday(now), now)).toBe(now.toISOString());
    expect(replyReceivedIso('2027-01-10', now)).toBe(new Date(2027, 0, 10, 12, 0).toISOString());
    expect(replyReceivedIso('soon', now)).toBeNull();
    expect(replyDayError('2027-01-16', now)).toMatch(/future/);
    expect(replyDayError('', now)).toMatch(/Choose/);
    expect(replyDayError('2027-01-15', now)).toBeNull();
  });
  it('a follow-up closed by a reply reads "Closed by reply", not "Skipped"', () => {
    expect(followupStatusLabel({ status: 'skipped', closed_by_reply: true })).toBe('Closed by reply');
    expect(followupStatusLabel({ status: 'skipped', skip_reason: 'reply' })).toBe('Closed by reply');
    expect(followupStatusLabel({ status: 'skipped', skip_reason: 'Not needed' })).toBe('Skipped');
    expect(followupStatusLabel({ status: 'pending' })).toBe('To write');
    expect(closedByReply({ status: 'completed', closed_by_reply: false })).toBe(false);
  });
  it('detection states and safe error text', () => {
    expect(detectionState({ connected: false }).key).toBe('not_connected');
    expect(detectionState(SEND_ONLY).key).toBe('off');
    expect(detectionState(READS_ON, null).key).toBe('never');
    expect(detectionState(READS_ON, okSync).key).toBe('ok');
    expect(detectionState(READS_ON, { last_run: { status: 'failed' } }).key).toBe('error');
    expect(syncErrorText('GMAIL_RATE_LIMITED')).toMatch(/slow down/);
    expect(syncErrorText('SOMETHING_NEW')).toBe('The check failed.');
    expect(syncErrorText(null)).toBeNull();
  });
});

describe('M8.3 reply-detection status', () => {
  it('send-only permission: says detection is off, replies are recorded by you, and offers to enable it', () => {
    const t = text(wrap(<ReplyDetectionView gmail={SEND_ONLY} sync={null} />));
    expect(t).toContain('Automatic reply detection is off.');
    expect(t).toContain('permission to send only, so record replies yourself');
    expect(t).toContain('Enable reply detection');
    expect(t).not.toContain('Check for replies');
  });
  it('not connected: no enable or check buttons', () => {
    const t = text(wrap(<ReplyDetectionView gmail={{ connected: false }} />));
    expect(t).toContain('Connect Gmail in Settings');
    expect(t).not.toMatch(/Enable reply detection|Check for replies/);
  });
  it('on: last check, the scope of what is checked, and Check for replies', () => {
    const t = text(wrap(<ReplyDetectionView gmail={READS_ON} sync={okSync} />));
    expect(t).toContain('Reply detection is on.');
    expect(t).toContain('Last checked');
    expect(t).toContain('Only the threads of emails you sent are checked; nothing is ever sent.');
    expect(t).toContain('Check for replies');
  });
  it('a failed check shows friendly text for its code, never Gmail’s message', () => {
    const t = text(wrap(<ReplyDetectionView gmail={READS_ON} sync={{ ...okSync, last_run: { status: 'failed', error_code: 'GMAIL_RECONNECT_REQUIRED' } }} />));
    expect(t).toContain('Google needs you to reconnect Gmail.');
  });
});

describe('M8.3 consent explainer', () => {
  it('explains what metadata allows, what is read and what is never read or done', () => {
    const t = text(renderToStaticMarkup(<EnableReplyDetectionText />));
    for (const line of [...READS, ...NEVER]) expect(t).toContain(text(line));
    expect(t).toMatch(/Message text, previews \(snippets\) or attachments/);
    expect(t).toMatch(/Subject lines: the permission would allow them, but the app never asks Gmail for them/);
    expect(t).toMatch(/only the threads this app started/);
    expect(t).toMatch(/a reply never triggers an email, a draft or an AI request/);
    expect(t).toMatch(/sending keeps working either way/);
    expect(t).toMatch(/Nothing runs in the background/);
    expect(t).not.toMatch(/readonly|full access/i);
  });
});

describe('M8.3 review list', () => {
  const item = { id: 7, outreach_id: 10, contact_id: 5, contact_name: 'Priya Sharma', company: 'Acme', job: { id: 3, title: 'Backend Engineer' }, kind: 'auto_reply', status: 'needs_review', from_email: 'priya@acme.com', received_at: '2027-01-15T09:00:00Z', gmail_thread_id: '18c2f0a9b1d2e3f4' };
  it('shows kind, sender, job and the two decisions; nothing when empty', () => {
    const t = text(wrap(<ReplyReviewView items={[item]} accountEmail="me@example.test" />));
    expect(t).toContain('Needs your review (1)');
    expect(t).toContain('Automatic reply (e.g. out of office)');
    expect(t).toContain('From priya@acme.com');
    expect(t).toContain('Backend Engineer at Acme');
    expect(t).toContain('It’s their reply');
    expect(t).toContain('Not a reply');
    expect(t).toContain('Open in Gmail');
    expect(t).toContain('They don’t count as replies unless you confirm.');
    expect(renderToStaticMarkup(<MemoryRouter><ReplyReviewView items={[]} /></MemoryRouter>)).toBe('');
  });
});

describe('M8.3 contact replies card', () => {
  const o = (over) => ({ id: 1, job_title: 'Backend Engineer', channel: 'email', status: 'sent', sent_at: '2027-01-10 09:00:00', replied_at: null, gmail_thread_id: '18c2f0a9b1d2e3f4', ...over });
  it('lists sent conversations, replied first; drafts are left out', () => {
    const rows = contactConversations([o({ id: 1 }), o({ id: 2, status: 'replied', replied_at: '2027-01-12 10:00:00' }), o({ id: 3, status: 'draft' })]);
    expect(rows.map((r) => r.id)).toEqual([2, 1]);
  });
  it('shows replied and waiting states, Record reply only while waiting, Open in Gmail with a thread', () => {
    const t = text(wrap(<ContactRepliesView items={contactConversations([o({ id: 1 }), o({ id: 2, status: 'replied', replied_at: '2027-01-12 10:00:00', channel: 'linkedin', gmail_thread_id: null })])} />));
    expect(t).toMatch(/Replied/);
    expect(t).toContain('Waiting for a reply');
    expect((t.match(/Record reply/g) || []).length).toBe(1);
    expect((t.match(/Open in Gmail/g) || []).length).toBe(1);
  });
  it('empty and error states', () => {
    expect(text(wrap(<ContactRepliesView items={[]} />))).toContain('Nothing sent to this person yet.');
    expect(text(wrap(<ContactRepliesView error={new Error('x')} />))).toContain('Couldn’t load replies.');
  });
});

describe('M8.3 timeline entries', () => {
  it('detected replies and messages to review have icons and outcome badges', () => {
    expect(iconFor('reply_received')).toBe(iconFor('response_recorded'));
    expect(iconFor('reply_needs_review')).not.toBe(iconFor('unknown_type'));
    expect(outcomeDisplay('needs_review')).toEqual({ label: 'Needs your review', tone: 'amber' });
  });
});
