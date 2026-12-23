import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { bucketLabel, countTicks, funnelWidths, hoursText, labelEvery, pct, rangeQuery, rangeText, rateText, RANGES } from '../../../lib/analytics.js';
import { ColumnChart, FunnelBars, Legend, StatTile } from '../charts.jsx';
import { Figures, funnelNote } from '../PerformanceSection.jsx';
import CampaignPerformanceStrip from '../CampaignPerformanceStrip.jsx';

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const wrap = (el) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);

const OVERVIEW = {
  range: { from: '2027-01-01', to: '2027-01-30', tz: 'Asia/Kolkata' },
  scope: { job_id: null },
  campaigns: { total: 2, draft: 1, active: 1, tracked_statuses: ['draft', 'active'] },
  totals: { contacts_enrolled: 8, emails_sent: 9, confirmed_replies: 2, pending_review: 1 },
  funnel: {
    stages: [
      { key: 'enrolled', label: 'Enrolled', count: 8 },
      { key: 'approved_now', label: 'Approved now (current state)', count: 7 },
      { key: 'email_sent', label: 'Email sent', count: 6 },
      { key: 'confirmed_reply', label: 'Confirmed reply', count: 2 },
    ],
    nested: true,
    exceptions: { sent_not_currently_approved: 0, replied_without_sent_email: 0 },
    rejected_excluded: 1,
    not_interested: 1,
  },
  email: {
    sent: 9, first_emails: 6, followup_emails: 3, failed_attempts: 1, not_delivered: 0, needs_check: 0, conversations_sent: 6, replied_conversations: 2,
    reply_rate: 2 / 6, reply_rate_hidden: false, replies_detected: 1, replies_recorded: 1, time_to_first_reply: { median_hours: 30, mean_hours: 30, n: 2, approximate_n: 1 }, missing_reply_time: 0, pending_review: 1,
  },
  linkedin: { messages_sent: 0, replies_recorded: 0 },
  followups: { scheduled: 4, sent: 2, completed: 1, skipped: 1, closed_by_reply: 1, open: 1, overdue: 0, completion_rate: null, time_to_complete: { median_hours: 20, mean_hours: 20, n: 3 } },
  outcomes: { not_interested: 1, applications_interviewing: 1, applications_offer: 0, attribution: 'unavailable' },
  data_notes: { not_tracked: ['opens', 'clicks', 'delivery', 'paused_campaigns', 'completed_campaigns'] },
};
const BUCKETS = [
  { key: '2027-01-04', first_emails: 2, followup_emails: 1, replies: 0, followups_done: 0 },
  { key: '2027-01-11', first_emails: 0, followup_emails: 0, replies: 1, followups_done: 1 },
];

describe('M8.4 analytics helpers', () => {
  it('ranges: local dates in your zone; all time has no start and charts the last 12 months', () => {
    const now = new Date(2027, 0, 30, 12);
    const r = rangeQuery('30d', now);
    expect(r.figures).toMatchObject({ from: '2027-01-01', to: '2027-01-30' });
    expect(r.trend).toMatchObject({ from: '2027-01-01', interval: 'day' });
    const all = rangeQuery('all', now);
    expect(all.figures.from).toBeUndefined();
    expect(all.trend).toMatchObject({ from: '2026-01-31', to: '2027-01-30', interval: 'month' });
    expect(rangeQuery('90d', now).trend.interval).toBe('week');
    expect(RANGES.map((x) => x.id)).toEqual(['30d', '90d', '12m', 'all']);
    expect(rangeText({ from: '2027-01-01', to: '2027-01-30', tz: 'Asia/Kolkata' })).toBe('1 Jan 2027 – 30 Jan 2027 · Asia/Kolkata');
    expect(rangeText({ from: null, to: '2027-01-30' })).toBe('All time, to 30 Jan 2027');
  });

  it('rates hidden below 5, percentages and durations', () => {
    expect(rateText(null, true)).toBe('Needs 5+');
    expect(rateText(0.25, false)).toBe('25%');
    expect(pct(1 / 3)).toBe('33.3%');
    expect(pct(null)).toBe('—');
    expect([hoursText(null), hoursText(0.4), hoursText(30), hoursText(72)]).toEqual(['—', '< 1 h', '30 h', '3 d']);
  });

  it('bucket labels, nice integer ticks, sparse labels and funnel widths', () => {
    expect(bucketLabel('2027-01-04', 'week', { long: true })).toBe('Week of 4 Jan 2027');
    expect(bucketLabel('2027-01', 'month')).toBe('Jan 27');
    expect(bucketLabel('2027-02', 'month', { long: true })).toBe('Feb 2027');
    expect(countTicks(0)).toEqual({ top: 4, ticks: [0, 2, 4] });
    expect(countTicks(7)).toEqual({ top: 8, ticks: [0, 2, 4, 6, 8] });
    expect(countTicks(3).ticks.every(Number.isInteger)).toBe(true);
    expect([labelEvery(7), labelEvery(30), labelEvery(53)]).toEqual([1, 4, 7]);
    expect(funnelWidths([{ count: 8 }, { count: 2 }])).toEqual([1, 0.25]);
    expect(funnelWidths([{ count: 0 }, { count: 0 }])).toEqual([0, 0]);
  });
});

describe('M8.4 charts', () => {
  it('stacked columns: one SVG with an accessible name, a legend for two series and a table with every value', () => {
    const html = renderToStaticMarkup(<ColumnChart title="Emails sent" buckets={BUCKETS} series={[{ key: 'first_emails', label: 'First emails', slot: 1 }, { key: 'followup_emails', label: 'Follow-up emails', slot: 2 }]} interval="week" />);
    expect(html.match(/<svg/g)).toHaveLength(1);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Legend"');
    expect(html).toContain('Week of 4 Jan 2027: 2 first emails, 1 follow-up emails');
    expect(text(html)).toContain('Week (from Monday) First emails Follow-up emails Week of 4 Jan 2027 2 1 Week of 11 Jan 2027 0 0');
    expect(html.match(/<path /g)).toHaveLength(2); // empty values draw nothing
  });

  it('one series has no legend; an empty period says so', () => {
    const html = renderToStaticMarkup(<ColumnChart title="Replies" buckets={BUCKETS.map((b) => ({ ...b, replies: 0 }))} series={[{ key: 'replies', label: 'Replies', slot: 1 }]} interval="day" />);
    expect(html).not.toContain('aria-label="Legend"');
    expect(text(html)).toContain('Nothing in this period');
    expect(renderToStaticMarkup(<Legend series={[{ key: 'a', label: 'A', slot: 1 }]} />)).toBe('');
  });

  it('funnel bars print each count; stat tiles print value and hint', () => {
    const t = text(renderToStaticMarkup(<FunnelBars stages={OVERVIEW.funnel.stages} note="n" />));
    expect(t).toContain('Enrolled 8 Approved now (current state) 7 Email sent 6 Confirmed reply 2 n');
    expect(text(renderToStaticMarkup(<StatTile label="L" value={3} hint="h" />))).toBe('L 3 h');
  });
});

describe('M8.4 Performance tab', () => {
  it('shows the figures, the current-state approval caveat, unattributed outcomes and what is not tracked', () => {
    const t = text(wrap(<Figures o={OVERVIEW} trends={{ data: { interval: 'week', buckets: BUCKETS } }} range="30d" />));
    expect(t).toContain('1 Jan 2027 – 30 Jan 2027 · Asia/Kolkata');
    expect(t).toContain('Emails sent 9 6 first · 3 follow-up');
    expect(t).toContain('Confirmed replies 2 1 awaiting your review (not counted)');
    expect(t).toContain('Reply rate 33.3% 2 of 6 people emailed');
    expect(t).toContain('“Approved now” is each person’s current review state: the app keeps no approval history.');
    expect(t).toContain('1 rejected left out.');
    expect(t).toContain('1 reply time is approximate');
    expect(t).toContain('can’t tell whether the campaign led to the interview or offer');
    expect(t).toContain('Not tracked: opens, clicks, delivery, paused or completed campaigns.');
    expect(t).toContain('Completion rate Needs 5+');
    expect(t).not.toMatch(/open rate|click rate|delivered rate/i);
  });

  it('a small sample hides the rate; a not-nested funnel says so', () => {
    const small = { ...OVERVIEW, email: { ...OVERVIEW.email, reply_rate: null, reply_rate_hidden: true, conversations_sent: 3 } };
    expect(text(wrap(<Figures o={small} trends={{}} range="30d" />))).toContain('Reply rate Needs 5+ 3 emailed so far');
    expect(funnelNote({ ...OVERVIEW.funnel, nested: false, exceptions: { sent_not_currently_approved: 2 } })).toContain('2 emailed people are no longer approved, so the stages are not strict subsets.');
    expect(funnelNote(OVERVIEW.funnel)).not.toContain('not strict subsets');
  });

  it('empty state for a new account', () => {
    const none = { ...OVERVIEW, campaigns: { ...OVERVIEW.campaigns, total: 0 }, email: { ...OVERVIEW.email, sent: 0 } };
    expect(text(wrap(<Figures o={none} trends={{}} range="30d" />))).toContain('No campaigns or sent emails yet.');
  });

  it('the campaign strip renders nothing until its figures load (the campaign page never waits on it)', () => {
    expect(wrap(<CampaignPerformanceStrip jobId={1} />)).toBe('');
  });
});
