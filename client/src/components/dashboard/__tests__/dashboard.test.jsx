import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import DashboardPage from '../../../pages/DashboardPage.jsx';
import { ToastProvider } from '../../../context/ToastContext.jsx';
import { outreachState, followupDue, filterOutreach, outreachCounts, OUTREACH_FILTERS, jobStage, jobContinueUrl, awaitingReply, repliedRows } from '../../../lib/dashboardFlow.js';

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();
const render = (path) =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <DashboardPage />
      </ToastProvider>
    </MemoryRouter>
  );

const TODAY = '2026-12-18';
const row = (o) => ({ id: 1, status: 'approved', last_send_status: null, next_followup_due: null, ...o });

describe('email outreach state', () => {
  it('derives each state from stored rows only', () => {
    expect(outreachState(row({ status: 'draft' }))).toBe('pending');
    expect(outreachState(row({ status: 'approved' }))).toBe('pending');
    expect(outreachState(row({ status: 'approved', last_send_status: 'failed' }))).toBe('failed');
    expect(outreachState(row({ status: 'approved', last_send_status: 'sending' }))).toBe('unknown');
    for (const s of ['sent', 'replied', 'no_response', 'unsuccessful']) expect(outreachState(row({ status: s, last_send_status: 'sent' }))).toBe(s);
  });

  it('a follow-up is due only for a sent email without a reply, on or after its due date', () => {
    expect(followupDue(row({ status: 'sent', next_followup_due: '2026-12-18' }), TODAY)).toBe(true);
    expect(followupDue(row({ status: 'no_response', next_followup_due: '2026-12-01' }), TODAY)).toBe(true);
    expect(followupDue(row({ status: 'sent', next_followup_due: '2026-12-19' }), TODAY)).toBe(false);
    expect(followupDue(row({ status: 'replied', next_followup_due: '2026-12-01' }), TODAY)).toBe(false);
    expect(followupDue(row({ status: 'sent' }), TODAY)).toBe(false);
  });

  it('has the requested filters and counts them', () => {
    expect(OUTREACH_FILTERS.map((f) => f.label)).toEqual(['All', 'Sent', 'Pending', 'Failed', 'Replied', 'No response', 'Follow-up due']);
    const rows = [
      row({ id: 1, status: 'draft' }),
      row({ id: 2, status: 'approved', last_send_status: 'failed' }),
      row({ id: 3, status: 'approved', last_send_status: 'sending' }),
      row({ id: 4, status: 'sent', next_followup_due: '2026-12-10' }),
      row({ id: 5, status: 'sent', next_followup_due: '2026-12-30' }),
      row({ id: 6, status: 'replied' }),
      row({ id: 7, status: 'no_response' }),
    ];
    expect(outreachCounts(rows, TODAY)).toEqual({ all: 7, sent: 2, pending: 1, failed: 2, replied: 1, no_response: 1, followup_due: 1 });
    expect(filterOutreach(rows, 'failed', TODAY).map((r) => r.id)).toEqual([2, 3]);
    expect(filterOutreach(rows, 'followup_due', TODAY).map((r) => r.id)).toEqual([4]);
    expect(filterOutreach(rows, 'nonsense', TODAY)).toHaveLength(7);
    expect(awaitingReply(rows).map((r) => r.id)).toEqual([4, 5, 7]);
    expect(repliedRows(rows).map((r) => r.id)).toEqual([6]);
  });
});

describe('job tracking', () => {
  const j = (o) => ({ id: 3, people: 0, drafts: 0, emails_sent: 0, replies: 0, followups_due: 0, ...o });
  it('summarises where each job stands', () => {
    expect(jobStage(j({})).label).toBe('Find people');
    expect(jobStage(j({ people: 4 })).label).toBe('Pick recipients');
    expect(jobStage(j({ people: 4, drafts: 2 })).label).toBe('Drafts to review');
    expect(jobStage(j({ people: 4, emails_sent: 2 })).label).toBe('Waiting for replies');
    expect(jobStage(j({ emails_sent: 2, followups_due: 1 })).label).toBe('Follow-up due');
    expect(jobStage(j({ emails_sent: 2, replies: 1, followups_due: 1 })).label).toBe('1 reply');
  });
  it('continues on Home at the right step', () => {
    expect(jobContinueUrl(j({}))).toBe('/?job=3');
    expect(jobContinueUrl(j({ drafts: 1 }))).toBe('/?job=3&step=drafts');
  });
});

describe('dashboard page', () => {
  it('each section starts with a loading skeleton — no placeholder or demo rows', () => {
    for (const [section, label] of [
      ['jobs', 'Loading jobs'],
      ['outreach', 'Loading emails'],
      ['followups', 'Loading follow-ups'],
      ['replies', 'Loading replies'],
      ['performance', 'Loading performance'],
    ]) {
      const html = render(`/dashboard?section=${section}`);
      expect(html).toContain(`aria-label="${label}"`);
      expect(text(html)).not.toContain('Not connected yet');
    }
  });

  it('the replies section renders (M8.3: the send-only / detection status is tested in components/replies)', () => {
    expect(text(render('/dashboard?section=replies'))).toContain("Who answered, and who you're still waiting on.");
  });

  it('the follow-ups section has the M8.2 sections: Overdue / Today / Upcoming / Completed / Skipped', () => {
    const t = text(render('/dashboard?section=followups'));
    for (const l of ['Overdue', 'Today', 'Upcoming', 'Completed', 'Skipped', 'Open the full list', 'Nothing is sent automatically']) expect(t).toContain(l);
  });
});
