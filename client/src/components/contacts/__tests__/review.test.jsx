import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { MeasureSummary, MeasureDetails, RelevanceDetails } from '../Measures.jsx';
import PersonReviewRow from '../PersonReviewRow.jsx';
import { BulkActionBar, BulkResult } from '../BulkActions.jsx';
import { AcknowledgeDialog } from '../AcknowledgeDialog.jsx';
import { DuplicateComparison, PossibleDuplicates } from '../DuplicateReview.jsx';
import PeopleList from '../../home/PeopleList.jsx';

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const render = (el) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);
const noop = () => {};

/** A linked person as GET /api/jobs/:id/contacts returns them (M7.5). */
const person = (over = {}) => ({
  id: 1,
  rank: 1,
  full_name: 'Priya Rao',
  designation: 'Engineering Manager',
  role_level: 'engineering_manager',
  review_status: 'pending',
  selection: null,
  email: 'priya@acme.com',
  linkedin_url: 'https://linkedin.com/in/priya-rao',
  identity: { confidence: 85, level: 'strong', weak: false, reasons: [{ text: 'Name shown by a company page', points: 45 }, { text: 'Strong identifier: LinkedIn profile', points: 15 }] },
  employment: { status: 'current', confidence: 90, reasons: ['Seen on the company’s own page'], checked_at: '2026-12-20T10:00:00Z', user_marked: null },
  email_trust: { trust: 'public', email_status: 'public_unverified', sendable: false, block_reason: 'Email is not verified', deliverability: { status: 'deliverable', checked_at: '2026-12-19T10:00:00Z', affects_trust: false } },
  relevance: { score: 82, components: [{ key: 'role', label: 'Role', max: 40, points: 40, status: 'match', detail: 'Title matches a target role: Engineering Manager' }, { key: 'location', label: 'Location', max: 15, points: -5, status: 'mismatch', detail: 'Based in London, outside the target places' }], ai_included: false },
  relevance_score: 82,
  gating: { bulk_allowed: true, requires_acknowledgement: false, reasons: [], messages: [] },
  possible_duplicates: [],
  sources: [{ source_type: 'team_page', source_url: 'https://acme.com/team', evidence_snippet: 'Priya Rao, Engineering Manager' }],
  ...over,
});
const WEAK = { identity: { confidence: 25, level: 'weak', weak: true, reasons: [{ text: 'Name shown by a third-party page', points: 25 }] }, gating: { bulk_allowed: false, requires_acknowledgement: true, reasons: ['weak_identity'], messages: ['Weak identity: we may not have the right person'] } };
const row = (p, over = {}) => render(<PersonReviewRow person={p} company="Acme" jobTitle="Senior Backend Engineer" selected={false} onToggleSelect={noop} expanded={false} onToggleExpand={noop} onSelection={noop} onReview={noop} onMarkEmployment={noop} onUnlink={noop} loadContact={noop} {...over} />);

describe('four independent measures', () => {
  it('the summary shows identity, employment, email trust and relevance, each labelled', () => {
    const t = text(render(<MeasureSummary person={person()} relevance={person().relevance} />));
    expect(t).toBe('Identity 85 · Strong Employment Current Email Public Relevance 82 · High');
  });

  it('details explain each one; deliverability is shown apart from trust and never as sendable', () => {
    const html = render(<MeasureDetails person={person()} relevance={person().relevance} jobTitle="Backend" onMarkEmployment={noop} />);
    const t = text(html);
    expect(t).toMatch(/Identity confidence .* 85 · Strong Name shown by a company page \+45 Strong identifier: LinkedIn profile \+15/);
    expect(t).toMatch(/Employment .* Current · 90% Seen on the company’s own page Last checked/);
    expect(t).toMatch(/Email trust .* Public priya@acme.com Can’t be emailed: Email is not verified Deliverability \(separate from trust\): Deliverable/);
    expect(t).not.toMatch(/Can be emailed/);
    expect(t).toMatch(/Relevance to Backend .* 82 \/ 100 Role Title matches a target role: Engineering Manager 40\/40 Location Based in London, outside the target places -5\/15/);
    expect(html).toContain('title="Whether a mailbox accepts mail'); // tooltip explains deliverability
  });

  it('weak identity is called out; a team inbox has no identity score', () => {
    expect(text(render(<MeasureDetails person={person(WEAK)} />))).toMatch(/25 · Weak Weak identity \(below 40\): we may not have the right person/);
    expect(text(render(<MeasureSummary person={person({ identity: { confidence: null, level: 'not_applicable', weak: false, reasons: [] } })} />))).toMatch(/Identity Team inbox/);
  });

  it('employment marking: your mark, and the buttons to change or clear it', () => {
    const marked = person({ employment: { status: 'former', confidence: 100, reasons: ['You marked this person as having left the company'], checked_at: '2026-12-20', user_marked: 'former', user_marked_at: '2026-12-20' } });
    const t = text(render(<MeasureDetails person={marked} onMarkEmployment={noop} />));
    expect(t).toMatch(/Left company · 100%/);
    expect(t).toMatch(/You marked this/);
    expect(t).toContain('Still works here');
    expect(t).toContain('Clear my mark');
    expect(t).not.toContain('Left the company Clear');
    expect(text(render(<MeasureSummary person={marked} />))).toContain('Employment Left company (you)');
    expect(text(render(<MeasureDetails person={person()} />))).not.toContain('Still works here'); // no handler, no buttons
  });

  it('relevance for each job in the contact detail', () => {
    expect(text(render(<RelevanceDetails relevance={{ score: null, components: [] }} />))).toMatch(/Not scored No breakdown yet/);
  });
});

describe('a person in the review list', () => {
  it('shows who they are, their status, rank and the actions', () => {
    const t = text(row(person()));
    expect(t).toMatch(/^#1 Priya Rao Needs review Engineering Manager · Acme · Engineering manager/);
    expect(t).toMatch(/Shortlist Approve Reject$/);
  });

  it('shortlisted: offers removing from the shortlist; approved: no Approve button', () => {
    const t = text(row(person({ selection: 'shortlisted', review_status: 'approved' })));
    expect(t).toContain('Approved Shortlisted');
    expect(t).toContain('Remove from shortlist');
    expect(t).not.toMatch(/\bApprove\b/);
  });

  it('a rejected person can only be restored: no Shortlist or Approve', () => {
    const t = text(row(person({ review_status: 'rejected' })));
    expect(t).toContain('Restore');
    expect(t).not.toMatch(/Shortlist|Approve|Reject\b/);
  });

  it('a gated person shows why before you act', () => {
    expect(text(row(person(WEAK)))).toContain('Needs a check before approving or shortlisting: Weak identity: we may not have the right person');
  });

  it('a running action shows a spinner and disables the others', () => {
    const html = row(person(), { busy: 'shortlist' });
    expect(html).toContain('animate-spin');
    expect((html.match(/disabled=""/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it('expanded: measures, sources with evidence and possible duplicates', () => {
    const dup = person({ possible_duplicates: [{ contact_id: 2, full_name: 'Priya Rao', designation: 'Technical Recruiter', reason: 'Same name at this company; kept separate (no shared LinkedIn, email or GitHub)' }] });
    const t = text(row(dup, { expanded: true }));
    expect(t).toContain('Possible duplicate');
    expect(t).toMatch(/Sources Team page https:\/\/acme.com\/team “Priya Rao, Engineering Manager”/);
    expect(t).toMatch(/Priya Rao · Technical Recruiter — Same name at this company; kept separate .* Compare/);
  });

  it('stacks on small screens and keeps the measures in columns from md up', () => {
    const html = render(<MeasureDetails person={person()} relevance={person().relevance} />);
    expect(html).toContain('grid gap-3 md:grid-cols-2');
    expect(row(person())).toContain('flex flex-wrap');
  });
});

describe('bulk actions', () => {
  it('the bar appears only when people are ticked and offers every action', () => {
    expect(render(<BulkActionBar count={0} onAction={noop} />)).toBe('');
    expect(text(render(<BulkActionBar count={3} onAction={noop} onClear={noop} />))).toBe('3 selected Clear selection Shortlist Skip Clear shortlist Approve Reject');
    expect(text(render(<BulkActionBar count={101} onAction={noop} onClear={noop} />))).toContain('up to 100 at a time');
  });

  it('the result lists each skipped person with the server’s reason', () => {
    const byId = new Map([[2, { full_name: 'Zoe Kim' }], [3, { full_name: 'Ana Gomez' }]]);
    const t = text(render(<BulkResult result={{ message: '1 person shortlisted, 2 skipped', updated: [1], skipped: [{ contact_id: 2, reasons: ['weak_identity'] }, { contact_id: 3, reasons: ['former'] }] }} byId={byId} onDismiss={noop} />));
    expect(t).toBe('1 person shortlisted, 2 skipped Dismiss Skipped — open each one to review it individually: Zoe Kim : weak identity Ana Gomez : left the company');
  });
});

describe('acknowledgement', () => {
  it('shows the exact reasons and scores, and needs the box ticked', () => {
    const html = render(<AcknowledgeDialog request={{ name: 'Zoe Kim', action: 'shortlist', error: { details: { reasons: ['weak_identity', 'possibly_former'], identity_confidence: 25, employment_status: 'possibly_former' } } }} onAnswer={noop} />);
    const t = text(html);
    expect(t).toMatch(/^Shortlist Zoe Kim\?/);
    expect(t).toContain('Weak identity. We may not have matched the right person');
    expect(t).toContain('May have left the company. Newer evidence names another employer.');
    expect(t).toContain('Identity confidence: 25 (weak, below 40) · Employment: may have left');
    expect(t).toContain('This is recorded in the audit log');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Shortlist anyway<\/button>/);
    expect(render(<AcknowledgeDialog request={null} onAnswer={noop} />)).toBe('');
  });
});

describe('possible duplicates', () => {
  it('compares two same-name records: matching and conflicting signals and each one’s evidence', () => {
    const a = person();
    const b = person({ id: 2, designation: 'Technical Recruiter', linkedin_url: 'https://linkedin.com/in/priya-rao-2', email: null, identity: { confidence: 30, level: 'weak', weak: true }, sources: [{ source_type: 'blog', source_url: 'https://medium.com/x', evidence_snippet: 'by Priya Rao' }] });
    const t = text(render(<DuplicateComparison a={a} b={b} />));
    expect(t).toMatch(/Flagged because both are named “Priya Rao” at this company and no identifier links them\. Different LinkedIn or GitHub accounts/);
    expect(t).toMatch(/Identity confidence 85 · Strong 30 · Weak/);
    expect(t).toMatch(/LinkedIn profile \/in\/priya-rao \/in\/priya-rao-2 Conflict/);
    expect(t).toMatch(/Email priya@acme.com — Not on both/);
    expect(t).toMatch(/Role Engineering Manager Technical Recruiter Conflict/);
    expect(t).toContain('“by Priya Rao”');
    expect(t).toContain('Nothing is merged or deleted automatically');
  });

  it('nothing is shown for a person without possible duplicates', () => {
    expect(render(<PossibleDuplicates person={person()} load={noop} />)).toBe('');
  });
});

describe('Home people list', () => {
  it('marks people who need a check, and shows nothing extra for others', () => {
    const t = text(render(<PeopleList people={[person(WEAK), person({ id: 2, full_name: 'Ben Ito' })]} company="Acme" />));
    expect(t.match(/Needs a check/g)).toHaveLength(1);
  });
});
