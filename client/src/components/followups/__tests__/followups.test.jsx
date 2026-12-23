/**
 * M8.2 follow-up reminders (client): local date and time handling, the board's sections and states, rows and their
 * actions, the contact card, and that nothing here sends. Rendered to static markup (no DOM).
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { ToastProvider } from '../../../context/ToastContext.jsx';
import { FollowupBoardView, FollowupRow } from '../FollowupBoard.jsx';
import { ContactFollowupsView, followupChoices } from '../ContactFollowups.jsx';
import { SECTIONS, browserTimeZone, defaultDue, dueCount, formatDue, fromLocalInputs, kindLabel, mergeFollowups, relativeDue, scheduleError, sectionOrDefault, toLocalInputs } from '../../../lib/followups.js';

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();
const wrap = (el) => renderToStaticMarkup(
  <MemoryRouter>
    <ToastProvider>{el}</ToastProvider>
  </MemoryRouter>
);
const NOW = new Date('2027-01-15T12:00:00Z');
const row = (over = {}) => ({
  id: 1,
  outreach_id: 10,
  contact_id: 5,
  contact_name: 'Priya Sharma',
  contact_rejected: false,
  company: 'Acme',
  job: { id: 3, title: 'Backend Engineer' },
  channel: 'email',
  kind: 'followup',
  sequence_no: 1,
  status: 'pending',
  outreach_status: 'sent',
  due_at: '2027-01-14T09:00:00Z',
  overdue: true,
  completed_at: null,
  last_interaction_at: '2027-01-10T09:00:00Z',
  ...over,
});

describe('M8.2 local dates and times', () => {
  it('round-trips the local date and time inputs through UTC', () => {
    const d = new Date(2027, 0, 15, 9, 30); // local
    const inputs = toLocalInputs(d);
    expect(inputs).toEqual({ date: '2027-01-15', time: '09:30' });
    expect(fromLocalInputs(inputs.date, inputs.time)).toBe(d.toISOString());
    expect(fromLocalInputs('2027-01-15', '')).toBeNull();
    expect(fromLocalInputs('15/01/2027', '09:30')).toBeNull();
    expect(toLocalInputs('nonsense')).toEqual({ date: '', time: '' });
  });

  it('refuses past or missing times', () => {
    expect(scheduleError(null, NOW)).toMatch(/Choose a date/);
    expect(scheduleError('2027-01-15T11:00:00Z', NOW)).toMatch(/future/);
    expect(scheduleError('2027-01-15T11:59:30Z', NOW)).toBeNull(); // a little leeway
    expect(scheduleError('2027-01-16T09:00:00Z', NOW)).toBeNull();
  });

  it('defaults to tomorrow at 09:00 local', () => {
    const d = defaultDue(new Date(2027, 0, 15, 22, 0));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2027, 0, 16, 9, 0]);
  });

  it('describes due times relative to now', () => {
    expect(relativeDue('2027-01-12T12:00:00Z', NOW)).toBe('3 days overdue');
    expect(relativeDue('2027-01-15T14:00:00Z', NOW)).toBe('due in 2 hours');
    expect(relativeDue('2027-01-15T12:01:00Z', NOW)).toBe('due in 1 minute');
    expect(relativeDue('2027-01-16T12:00:00Z', NOW)).toBe('due in 1 day');
    expect(relativeDue('2027-01-15T12:59:56Z', NOW)).toBe('due in 1 hour'); // not "60 minutes"
    expect(relativeDue('2027-01-16T11:50:00Z', NOW)).toBe('due in 1 day');
    expect(relativeDue('2027-01-15T22:00:00Z', NOW)).toBe('due in 10 hours');
    expect(formatDue(null)).toBe('—');
    expect(formatDue('2027-01-15T12:00:00Z')).not.toBe('—');
    expect(typeof browserTimeZone()).toBe('string');
  });

  it('counts, sections, labels and merging', () => {
    expect(dueCount({ overdue: 2, today: 3, upcoming: 9 })).toBe(5);
    expect(dueCount(null)).toBe(0);
    expect(SECTIONS.map((s) => s.label)).toEqual(['Overdue', 'Today', 'Upcoming', 'Completed', 'Skipped']);
    expect(sectionOrDefault('skipped')).toBe('skipped');
    expect(sectionOrDefault('<script>')).toBe('overdue');
    expect(kindLabel(row())).toBe('Follow-up #1 · Email');
    expect(kindLabel(row({ kind: 'referral', channel: 'linkedin' }))).toBe('Referral message · LinkedIn');
    expect(mergeFollowups([row({ id: 1 }), row({ id: 2 })], { items: [row({ id: 2 }), row({ id: 3 })] }).map((f) => f.id)).toEqual([1, 2, 3]);
  });
});

describe('M8.2 follow-up board', () => {
  const counts = { overdue: 2, today: 1, upcoming: 4, completed: 7, skipped: 1, due: 3 };

  it('shows the five sections with counts', () => {
    const t = text(wrap(<FollowupBoardView section="overdue" counts={counts} items={[row()]} />));
    expect(t).toMatch(/Overdue 2 Today 1 Upcoming 4 Completed 7 Skipped 1/);
  });

  it('loading, error and empty states', () => {
    expect(wrap(<FollowupBoardView loading />)).toContain('Loading follow-ups');
    expect(text(wrap(<FollowupBoardView error={new Error('boom SECRET')} onRetry={() => {}} />))).toContain('Couldn’t load your follow-ups');
    expect(text(wrap(<FollowupBoardView error={new Error('boom SECRET')} onRetry={() => {}} />))).not.toContain('SECRET');
    expect(text(wrap(<FollowupBoardView section="upcoming" items={[]} />))).toContain('Nothing scheduled yet');
    expect(text(wrap(<FollowupBoardView section="skipped" items={[]} />))).toContain('No skipped follow-ups');
  });

  it('an overdue row: contact, company, job, time, channel, status, last interaction and its actions, highlighted', () => {
    const html = wrap(<FollowupRow f={row()} section="overdue" now={NOW} />);
    const t = text(html);
    for (const s of ['Priya Sharma', 'Acme', 'Backend Engineer', 'Follow-up #1 · Email', 'To write', '1 day overdue', 'Last interaction:', 'Open', 'Complete', 'Snooze', '1 day', '3 days', '1 week', 'Reschedule', 'Skip', 'History', 'Job']) expect(t).toContain(s);
    expect(html).toContain('bg-red-50');
    expect(html).toContain('href="/contacts/5"');
    expect(html).toContain('href="/contacts/5#outreach-history"');
    expect(html).toContain('href="/jobs/3"');
    expect(t).not.toContain('Reopen');
    expect(t).not.toMatch(/\bSend\b/); // sending stays in the editor, after you confirm
  });

  it('done rows can be reopened (not sent ones), with no open actions', () => {
    const skipped = text(wrap(<FollowupRow f={row({ status: 'skipped', overdue: false, completed_at: '2027-01-13T10:00:00Z' })} section="skipped" />));
    expect(skipped).toContain('Reopen');
    expect(skipped).not.toContain('Snooze');
    expect(skipped).not.toContain('Complete');
    const sent = text(wrap(<FollowupRow f={row({ status: 'sent', overdue: false })} section="completed" />));
    expect(sent).not.toContain('Reopen');
    expect(sent).toContain('Sent');
  });

  it('rejected contacts are marked; Load more appears only with another page', () => {
    expect(text(wrap(<FollowupRow f={row({ contact_rejected: true })} section="overdue" now={NOW} />))).toContain('Contact rejected');
    expect(text(wrap(<FollowupBoardView items={[row()]} cursor="abc" />))).toContain('Load more');
    expect(text(wrap(<FollowupBoardView items={[row()]} cursor={null} />))).not.toContain('Load more');
    expect(text(wrap(<FollowupBoardView items={[row()]} cursor="abc" moreError={new Error('x')} />))).toContain('Couldn’t load more');
  });
});

describe('M8.2 contact page card', () => {
  it('lists conversations you can follow up (sent or waiting)', () => {
    const list = [
      { id: 1, status: 'sent', channel: 'email', job_title: 'Backend Engineer' },
      { id: 2, status: 'draft', channel: 'linkedin', job_title: 'Platform' },
      { id: 3, status: 'no_response', channel: 'linkedin', job_title: 'SRE' },
      { id: 4, status: 'replied', channel: 'email', job_title: 'Infra' },
    ];
    expect(followupChoices(list)).toEqual([
      { value: '1', label: 'Backend Engineer · Email' },
      { value: '3', label: 'SRE · LinkedIn' },
    ]);
  });

  it('shows the next follow-up, the others, a schedule shortcut and a link to all', () => {
    const items = [row(), row({ id: 2, job: { id: 4, title: 'Platform Engineer' }, overdue: false, due_at: '2027-01-20T09:00:00Z', channel: 'linkedin' })];
    const html = wrap(<ContactFollowupsView items={items} choices={[{ value: '10', label: 'x' }]} contactId={5} now={NOW} />);
    const t = text(html);
    for (const s of ['Follow-ups', 'Next', 'Backend Engineer', 'Platform Engineer', 'Schedule', 'All follow-ups with this person', 'Nothing is sent automatically']) expect(t).toContain(s);
    expect(t.indexOf('Backend Engineer')).toBeLessThan(t.indexOf('Platform Engineer'));
    expect(html).toContain('href="/followups?contact_id=5&amp;section=completed"');
    expect(html).toContain('href="/followups?contact_id=5&amp;open=1"');
  });

  it('empty, not-yet-contacted and rejected states', () => {
    expect(text(wrap(<ContactFollowupsView items={[]} choices={[{ value: '1', label: 'x' }]} contactId={5} />))).toContain('No follow-up scheduled');
    const none = wrap(<ContactFollowupsView items={[]} choices={[]} contactId={5} />);
    expect(text(none)).toContain('once you’ve sent this person a message');
    expect(none).toMatch(/<button[^>]*disabled[^>]*>.*Schedule/s);
    const rejected = wrap(<ContactFollowupsView items={[row()]} choices={[{ value: '1', label: 'x' }]} contactId={5} rejected now={NOW} />);
    expect(text(rejected)).toContain('left out of your reminders');
    expect(rejected).toMatch(/<button[^>]*disabled[^>]*title="Restore this contact first"/);
  });
});
