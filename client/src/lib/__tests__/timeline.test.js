/**
 * M8.1 outreach history (client): display rules, page merging, and the card's loading, error, empty and list states,
 * rendered to static markup. Synthetic entries only; no network.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import InteractionTimeline, { TimelineView } from '../../components/contacts/InteractionTimeline.jsx';
import { groupByDay, mergePages, dayKey, dayLabel, outcomeDisplay, channelDisplay, iconFor, jobFilterOptions, noteText, TYPE_ICONS } from '../timeline.js';
import { timelineApi } from '../../api/timeline.js';
import { resolveChoices } from '../outreachFlow.js';

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const render = (props) => renderToStaticMarkup(h(MemoryRouter, null, h(TimelineView, props)));

const JOB_A = { id: 1, title: 'Backend Engineer', company: 'Acme' };
const JOB_B = { id: 2, title: 'Platform Engineer', company: 'Globex' };
const item = (id, type, label, occurred_at, extra = {}) => ({ id, type, label, occurred_at, channel: 'email', outcome: 'sent', job: JOB_A, campaign_id: null, outreach_id: 3, contact_id: 9, note: null, ...extra });
const ITEMS = [
  item('event-9', 'response_recorded', 'Reply recorded', '2026-12-10T15:00:00Z', { outcome: 'replied', note: 'Call booked for Friday.' }),
  item('email-4', 'email_sent', 'Email sent', '2026-12-10T09:00:00Z'),
  item('event-2', 'approved', 'Message approved', '2026-12-08T12:00:00Z', { outcome: 'approved' }),
  item('campaign-1', 'connection_accepted', 'Connection accepted', '2026-12-07T12:00:00Z', { channel: 'linkedin', outcome: 'accepted', job: JOB_B, outreach_id: null }),
];
const SUMMARY = [
  { job: JOB_A, channels: { email: 'replied' }, campaign_id: null, campaign_state: null, last_interaction: null },
  { job: JOB_B, channels: { linkedin: 'sent' }, campaign_id: 5, campaign_state: 'connection_pending', last_interaction: null },
];

describe('timeline display rules', () => {
  it('groups by local day, keeping newest-first order', () => {
    const groups = groupByDay(ITEMS);
    // Local-day grouping; with noon/afternoon UTC times the three dates stay distinct in any common time zone.
    expect(groups.map((g) => g.items.map((i) => i.id))).toEqual([['event-9', 'email-4'], ['event-2'], ['campaign-1']]);
    expect(groups.flatMap((g) => g.items)).toEqual(ITEMS);
    for (const g of groups) for (const i of g.items) expect(dayKey(i.occurred_at)).toBe(g.key);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
    expect(groupByDay([])).toEqual([]);
    expect(groupByDay(undefined)).toEqual([]);
  });

  it('labels today and yesterday, and other days by date', () => {
    const now = new Date(2026, 11, 10, 18, 0, 0);
    expect(dayLabel('2026-12-10', now)).toBe('Today');
    expect(dayLabel('2026-12-09', now)).toBe('Yesterday');
    expect(dayLabel('2026-12-01', now)).toMatch(/2026/);
    expect(dayLabel('unknown', now)).toBe('Unknown date');
    expect(dayKey('not a date')).toBe('unknown');
  });

  it('merges pages without repeating an entry', () => {
    const first = ITEMS.slice(0, 2);
    expect(mergePages(first, { items: ITEMS.slice(1) }).map((i) => i.id)).toEqual(ITEMS.map((i) => i.id));
    expect(mergePages(undefined, { items: first })).toEqual(first);
    expect(mergePages(first, null)).toEqual(first);
  });

  it('has an icon for every entry type and a fallback; outcome and channel badges; notes', () => {
    for (const t of Object.keys(TYPE_ICONS)) expect(iconFor(t)).toBeTruthy();
    expect(iconFor('something_new')).toBeTruthy();
    expect(outcomeDisplay('needs_check')).toEqual({ label: 'Needs your check', tone: 'amber' });
    expect(outcomeDisplay('failed').tone).toBe('red');
    expect(outcomeDisplay('brand_new')).toEqual({ label: 'brand new', tone: 'gray' });
    expect(outcomeDisplay(null)).toBeNull();
    expect(channelDisplay('linkedin').label).toBe('LinkedIn');
    expect(channelDisplay(null)).toBeNull();
    expect(noteText({ note: '  hi  ' })).toBe('hi');
    expect(noteText({ note: '   ' })).toBeNull();
    expect(noteText({ note: 42 })).toBeNull();
  });

  it('offers a job filter only when the contact has more than one job', () => {
    expect(jobFilterOptions(SUMMARY)).toEqual([JOB_A, JOB_B]);
    expect(jobFilterOptions(SUMMARY.slice(0, 1))).toEqual([]);
    expect(jobFilterOptions(undefined)).toEqual([]);
  });
});

describe('Outreach history card', () => {
  it('loading: skeleton, no list', () => {
    const html = render({ loading: true });
    expect(html).toContain('Loading outreach history');
    expect(text(html)).toContain('Outreach history');
    expect(html).not.toContain('Load more');
  });

  it('the container starts in the loading state without calling anything during render', () => {
    const calls = [];
    const api = { forContact: (...a) => (calls.push(a), new Promise(() => {})) };
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(InteractionTimeline, { contactId: 9, api })));
    expect(html).toContain('Loading outreach history');
    expect(calls).toEqual([]); // effects don't run in static rendering
  });

  it('error: a plain message and a retry button, never the raw error', () => {
    const html = render({ error: new Error('SQLITE_ERROR: no such table secret_stuff at /srv/app.js:12'), onRetry: () => {} });
    expect(text(html)).toContain('Couldn’t load the outreach history.');
    expect(text(html)).toContain('Try again');
    expect(html).not.toContain('SQLITE_ERROR');
    expect(html).not.toContain('/srv/app.js');
  });

  it('empty: explains what will appear, for all jobs or one', () => {
    expect(text(render({ items: [] }))).toContain('No outreach yet');
    expect(text(render({ items: [], jobId: '2' }))).toContain('Nothing recorded with this person for this job.');
  });

  it('list: day groups, labels, times, job links, channel and outcome badges, notes and summary', () => {
    const html = render({ items: ITEMS, summary: SUMMARY, now: new Date(2026, 11, 10, 18, 0, 0) });
    const t = text(html);
    for (const s of ['Reply recorded', 'Email sent', 'Message approved', 'Connection accepted', 'Replied', 'Sent', 'Approved', 'Accepted', 'LinkedIn', 'Email', '“Call booked for Friday.”', 'Backend Engineer at Acme', 'Platform Engineer at Globex', 'Campaign: connection pending', 'Email: Replied', 'LinkedIn: Sent', 'All jobs']) {
      expect([s, t.includes(s)]).toEqual([s, true]);
    }
    expect(html).toContain('href="/jobs/1"');
    expect(html).toContain('href="/jobs/2"');
    expect(html).toContain('dateTime="2026-12-10T15:00:00Z"');
    expect((html.match(/<h3/g) || []).length).toBe(groupByDay(ITEMS).length);
    expect(html).not.toContain('Load more');
    // newest first in the markup
    expect(t.indexOf('Reply recorded')).toBeLessThan(t.indexOf('Email sent'));
    expect(t.indexOf('Email sent')).toBeLessThan(t.indexOf('Connection accepted'));
  });

  it('shows "Load more" while there are more pages, and a retry message if loading more failed', () => {
    expect(render({ items: ITEMS, cursor: 'abc' })).toContain('Load more');
    const t = text(render({ items: ITEMS, cursor: 'abc', moreError: new Error('boom') }));
    expect(t).toContain('Couldn’t load more. Try again.');
    expect(t).not.toContain('boom');
  });

  it('never renders message content, even if a server sent extra fields', () => {
    const leaky = ITEMS.map((i) => ({ ...i, body: 'SECRET BODY Hi Priya', subject: 'SECRET SUBJECT line', to_email: 'priya@acme.example', gmail_message_id: 'gmail-123', error: 'raw provider error', payload: { claim: 'CLAIM TEXT' } }));
    const html = render({ items: leaky, summary: SUMMARY });
    for (const s of ['SECRET BODY', 'SECRET SUBJECT', 'priya@acme.example', 'gmail-123', 'raw provider error', 'CLAIM TEXT']) expect([s, html.includes(s)]).toEqual([s, false]);
  });

  it('the API client calls only the three read-only timeline paths', () => {
    expect(Object.keys(timelineApi).sort()).toEqual(['forCampaign', 'forContact', 'forJob']);
  });
});

describe('resolving an email with an unknown outcome (M8.1 review fix)', () => {
  it('offers only "It was sent" when Gmail returned a message id, so a sent email can never be sent again', () => {
    expect(resolveChoices({ status: 'sending', gmail_message_id: 'gmail-1' })).toEqual(['sent']);
    expect(resolveChoices({ status: 'sending', gmail_message_id: null })).toEqual(['sent', 'not_sent']);
    expect(resolveChoices({ status: 'sending' })).toEqual(['sent', 'not_sent']);
    expect(resolveChoices({ status: 'sent', gmail_message_id: 'gmail-1' })).toEqual([]);
    expect(resolveChoices({ status: 'failed' })).toEqual([]);
    expect(resolveChoices(null)).toEqual([]);
  });
});
