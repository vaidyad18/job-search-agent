import { describe, it, expect } from 'vitest';
import {
  identityDisplay,
  employmentDisplay,
  emailTrustDisplay,
  relevanceDisplay,
  relevanceRows,
  STATUS_FILTERS,
  statusFilter,
  byServerRank,
  toggleId,
  toggleAll,
  runBulk,
  setOneSelection,
  reviewOne,
  actionErrorMessage,
  compareDuplicates,
  BULK_MAX,
} from '../peopleReview.js';
import { describeSkips, SKIP_REASON_TEXT, withAcknowledgement } from '../contactReview.js';

const GATED = { code: 'ACKNOWLEDGEMENT_REQUIRED', status: 409, details: { reasons: ['weak_identity'], identity_confidence: 25, employment_status: 'unknown' } };

/** A fake contacts API that records calls and answers like the server. */
function fakeApi({ gated = new Set(), rejected = new Set(), fail = null } = {}) {
  const calls = [];
  const api = {
    calls,
    async setSelection(jobId, id, selection, { acknowledge = false } = {}) {
      calls.push(['setSelection', jobId, id, selection, acknowledge]);
      if (fail) throw fail;
      if (selection === 'shortlisted' && rejected.has(id)) throw { code: 'CONTACT_REJECTED', message: 'rejected' };
      if (selection === 'shortlisted' && gated.has(id) && !acknowledge) throw GATED;
      return { job_id: jobId, contact_id: id, selection };
    },
    async review(id, status, { acknowledge = false } = {}) {
      calls.push(['review', id, status, acknowledge]);
      if (status === 'approved' && gated.has(id) && !acknowledge) throw GATED;
      return { id, review_status: status };
    },
    async bulkSelection(jobId, ids, selection) {
      calls.push(['bulkSelection', jobId, ids, selection]);
      if (fail) throw fail;
      const skip = (id) => (selection === 'shortlisted' && (gated.has(id) || rejected.has(id)) ? [rejected.has(id) ? 'rejected' : 'weak_identity'] : null);
      return { selection, updated: ids.filter((id) => !skip(id)), skipped: ids.filter(skip).map((id) => ({ contact_id: id, reasons: skip(id) })) };
    },
    async bulkReview(jobId, ids, review_status) {
      calls.push(['bulkReview', jobId, ids, review_status]);
      const skip = (id) => (review_status === 'approved' && (gated.has(id) || rejected.has(id)) ? [rejected.has(id) ? 'rejected' : 'weak_identity'] : null);
      return { review_status, updated: ids.filter((id) => !skip(id)), skipped: ids.filter(skip).map((id) => ({ contact_id: id, reasons: skip(id) })) };
    },
  };
  return api;
}

describe('the four measures are shown separately', () => {
  it('identity: score and level, weak below 40, team inboxes and unscored people', () => {
    expect(identityDisplay({ confidence: 85, level: 'strong', weak: false })).toMatchObject({ text: '85 · Strong', tone: 'green', weak: false });
    expect(identityDisplay({ confidence: 40, level: 'moderate', weak: false })).toMatchObject({ text: '40 · Moderate', weak: false });
    expect(identityDisplay({ confidence: 39, level: 'weak', weak: true })).toMatchObject({ text: '39 · Weak', tone: 'red', weak: true });
    expect(identityDisplay({ confidence: null, level: 'not_applicable' })).toMatchObject({ text: 'Team inbox', weak: false });
    expect(identityDisplay(undefined)).toMatchObject({ text: 'Not scored yet', level: 'not_scored' });
  });

  it('employment: every status, its confidence and your mark', () => {
    expect(['current', 'possibly_former', 'former', 'unknown', 'nonsense'].map((s) => employmentDisplay({ status: s }).label)).toEqual(['Current', 'May have left', 'Left company', 'Unknown', 'Unknown']);
    expect(employmentDisplay({ status: 'former', confidence: 100, user_marked: 'former' })).toMatchObject({ tone: 'red', confidence: 100, userMarked: 'former' });
  });

  it('email trust and deliverability stay apart: a deliverable public address is still Public and not sendable', () => {
    const d = emailTrustDisplay({ trust: 'public', sendable: false, block_reason: 'Email is not verified', deliverability: { status: 'deliverable', checked_at: '2026-12-01', affects_trust: false } });
    expect(d.trust).toMatchObject({ label: 'Public', key: 'public' });
    expect(d.deliverability).toMatchObject({ label: 'Deliverable', status: 'deliverable' });
    expect(d.sendable).toBe(false);
    expect(d.blockReason).toBe('Email is not verified');
    expect(['user_confirmed', 'verified', 'public', 'inferred'].map((t) => emailTrustDisplay({ trust: t }).trust.label)).toEqual(['Confirmed by you', 'Verified', 'Public', 'Inferred']);
    expect(emailTrustDisplay({ trust: null })).toMatchObject({ trust: { label: 'No email' }, deliverability: { label: 'Not checked' } });
  });

  it('relevance: 0–100 score with a band, and each component with its explanation', () => {
    expect([relevanceDisplay({ score: 98 }), relevanceDisplay({ score: 40 }), relevanceDisplay({ score: 12.4 })].map((r) => `${r.score} ${r.label}`)).toEqual(['98 High', '40 Medium', '12 Low']);
    expect(relevanceDisplay({ score: null }).label).toBe('Not scored');
    const rows = relevanceRows({ components: [{ key: 'role', label: 'Role', max: 40, points: 40, status: 'match', detail: 'Title matches' }, { key: 'location', label: 'Location', max: 15, points: -5, status: 'mismatch', detail: 'Based in London' }] });
    expect(rows.map((r) => [r.key, r.points, r.tone, r.detail])).toEqual([['role', 40, 'green', 'Title matches'], ['location', -5, 'red', 'Based in London']]);
  });
});

describe('list order, filters and selection', () => {
  const people = [
    { id: 1, rank: 2, review_status: 'pending', selection: 'shortlisted' },
    { id: 2, rank: 1, review_status: 'rejected' },
    { id: 3, rank: 3, review_status: 'approved', gating: { requires_acknowledgement: true } },
    { id: 4, review_status: 'pending' },
  ];

  it('keeps the server rank, and rejected people always last', () => {
    expect(byServerRank(people).map((p) => p.id)).toEqual([1, 3, 4, 2]);
  });

  it('filters by review status, shortlist and “needs a check”', () => {
    const ids = (key) => people.filter(statusFilter(key).test).map((p) => p.id);
    expect(STATUS_FILTERS.map((f) => f.key)).toEqual(['all', 'shortlisted', 'pending', 'approved', 'check', 'rejected']);
    expect([ids('all'), ids('shortlisted'), ids('pending'), ids('check'), ids('rejected')]).toEqual([[1, 2, 3, 4], [1], [1, 4], [3], [2]]);
    expect(statusFilter('nope').key).toBe('all');
  });

  it('toggles one person or everyone shown', () => {
    expect([...toggleId(new Set([1]), 2)]).toEqual([1, 2]);
    expect([...toggleId(new Set([1, 2]), 1)]).toEqual([2]);
    expect([...toggleAll(new Set([9]), [1, 2])].sort()).toEqual([1, 2, 9]);
    expect([...toggleAll(new Set([1, 2, 9]), [1, 2])]).toEqual([9]);
    expect([...toggleAll(new Set(), [])]).toEqual([]);
  });
});

describe('individual actions', () => {
  it('shortlists and unshortlists one person', async () => {
    const api = fakeApi();
    expect(await setOneSelection(api, 7, { id: 1, full_name: 'Priya Rao' }, 'shortlisted', () => true)).toMatchObject({ selection: 'shortlisted' });
    expect(await setOneSelection(api, 7, { id: 1, full_name: 'Priya Rao' }, null, () => true)).toMatchObject({ selection: null });
    expect(api.calls).toEqual([
      ['setSelection', 7, 1, 'shortlisted', false],
      ['setSelection', 7, 1, null, false],
    ]);
  });

  it('a gated person: the server refuses, you are asked with its exact reasons, and only a yes retries with acknowledgement', async () => {
    const api = fakeApi({ gated: new Set([5]) });
    const asked = [];
    const no = async (q, ctx) => (asked.push(ctx), false);
    expect(await setOneSelection(api, 7, { id: 5, full_name: 'Zoe Kim' }, 'shortlisted', no)).toBeNull();
    expect(asked[0]).toMatchObject({ name: 'Zoe Kim', action: 'shortlist', error: { details: { reasons: ['weak_identity'], identity_confidence: 25 } } });
    expect(api.calls).toEqual([['setSelection', 7, 5, 'shortlisted', false]]);
    expect(await setOneSelection(api, 7, { id: 5, full_name: 'Zoe Kim' }, 'shortlisted', async () => true)).toMatchObject({ selection: 'shortlisted' });
    expect(api.calls.slice(1)).toEqual([
      ['setSelection', 7, 5, 'shortlisted', false],
      ['setSelection', 7, 5, 'shortlisted', true],
    ]);
    // Approval is gated the same way; rejecting or restoring is not.
    expect(await reviewOne(api, { id: 5, full_name: 'Zoe Kim' }, 'approved', () => false)).toBeNull();
    expect(await reviewOne(api, { id: 5, full_name: 'Zoe Kim' }, 'rejected', () => false)).toMatchObject({ review_status: 'rejected' });
    expect(await reviewOne(api, { id: 5, full_name: 'Zoe Kim' }, 'pending', () => false)).toMatchObject({ review_status: 'pending' });
  });

  it('server errors reach you in clear words; a rejected person is never shortlisted from the client', async () => {
    const api = fakeApi({ rejected: new Set([3]) });
    const err = await setOneSelection(api, 7, { id: 3, full_name: 'Ravi' }, 'shortlisted', () => true).catch((e) => e);
    expect(actionErrorMessage(err)).toBe('You rejected this person. Restore them before shortlisting.');
    expect(actionErrorMessage({ code: 'RATE_LIMITED' })).toMatch(/Wait a minute/);
    expect(actionErrorMessage({ code: 'VALIDATION_ERROR', message: 'Invalid input' })).toBe('Invalid input');
    expect(actionErrorMessage({})).toBe('Something went wrong');
    const confirmAsked = [];
    await withAcknowledgement(async () => Promise.reject({ code: 'NETWORK_ERROR', message: 'Cannot reach the server' }), { confirm: () => confirmAsked.push(1) }).catch(() => {});
    expect(confirmAsked).toEqual([]);
  });
});

describe('bulk actions', () => {
  it('bulk shortlist sends everyone you ticked; the server skips gated and rejected people and says why', async () => {
    const api = fakeApi({ gated: new Set([2]), rejected: new Set([3]) });
    const res = await runBulk(api, 7, 'shortlist', [1, 2, 3]);
    expect(api.calls).toEqual([['bulkSelection', 7, [1, 2, 3], 'shortlisted']]);
    expect(res).toMatchObject({ updated: [1], message: '1 person shortlisted, 2 skipped' });
    const byId = new Map([[1, { full_name: 'Priya' }], [2, { full_name: 'Zoe Kim' }], [3, { full_name: 'Ravi' }]]);
    expect(describeSkips(res.skipped, byId)).toEqual([
      { contact_id: 2, name: 'Zoe Kim', reasons: ['weak identity'] },
      { contact_id: 3, name: 'Ravi', reasons: ['you rejected them'] },
    ]);
  });

  it('bulk approve, reject, skip and clear call the existing endpoints', async () => {
    const api = fakeApi({ gated: new Set([2]) });
    expect((await runBulk(api, 7, 'approve', [1, 2])).message).toBe('1 person approved, 1 skipped');
    expect((await runBulk(api, 7, 'reject', [1, 2])).message).toBe('2 people rejected');
    expect((await runBulk(api, 7, 'skip', [1, 2])).message).toBe('2 people marked as skipped');
    expect((await runBulk(api, 7, 'clear', [1])).message).toBe('1 person cleared');
    expect(api.calls.map((c) => [c[0], c[3]])).toEqual([['bulkReview', 'approved'], ['bulkReview', 'rejected'], ['bulkSelection', 'skipped'], ['bulkSelection', null]]);
  });

  it('every skip reason has words; nothing is sent for an empty or oversized selection; errors propagate', async () => {
    expect(Object.keys(SKIP_REASON_TEXT).sort()).toEqual(['former', 'not_linked', 'possibly_former', 'rejected', 'weak_identity']);
    expect(describeSkips([{ contact_id: 9, reasons: ['possibly_former', 'not_linked'] }])).toEqual([{ contact_id: 9, name: '#9', reasons: ['may have left the company', 'not one of this job’s people'] }]);
    const api = fakeApi();
    expect((await runBulk(api, 7, 'shortlist', [])).message).toBe('Nobody selected');
    await expect(runBulk(api, 7, 'shortlist', Array.from({ length: BULK_MAX + 1 }, (_, i) => i))).rejects.toThrow(/up to 100/);
    expect(api.calls).toEqual([]);
    await expect(runBulk(fakeApi({ fail: { code: 'RATE_LIMITED', message: 'Too many' } }), 7, 'shortlist', [1])).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(runBulk(api, 7, 'delete', [1])).rejects.toThrow(/Unknown action/);
  });
});

describe('possible duplicates', () => {
  const base = { id: 1, full_name: 'Sam Lee', designation: 'Software Engineer', location: 'Bengaluru', sources: [{ source_url: 'https://acme.com/team' }] };

  it('different LinkedIn profiles: a conflict, most likely two people', () => {
    const cmp = compareDuplicates({ ...base, linkedin_url: 'https://www.linkedin.com/in/sam-lee-1' }, { ...base, id: 2, linkedin_url: 'https://linkedin.com/in/sam-lee-2/', location: 'London', sources: [] });
    expect(cmp.conflicts.map((s) => s.key)).toEqual(['linkedin_url', 'location']);
    expect(cmp.matches.map((s) => s.key)).toEqual(['designation']);
    expect(cmp.verdict).toMatch(/two different people/);
    expect(cmp.sharedSources).toEqual([]);
  });

  it('only the name matches: ambiguous; a shared identifier: maybe one person (never merged)', () => {
    const nameOnly = compareDuplicates({ ...base, designation: null, location: null }, { id: 2, full_name: 'Sam Lee', sources: [{ source_url: 'https://acme.com/team/' }] });
    expect(nameOnly.signals.every((s) => s.status === 'missing')).toBe(true);
    expect(nameOnly.verdict).toMatch(/isn’t enough evidence/);
    expect(nameOnly.sharedSources).toEqual(['acme.com/team']);
    const shared = compareDuplicates({ ...base, email: 'Sam@Acme.com' }, { ...base, id: 2, email: 'sam@acme.com' });
    expect(shared.matches.map((s) => s.key)).toContain('email');
    expect(shared.verdict).toMatch(/may be the same person.*Nothing is merged/);
  });
});
