import { describe, it, expect } from 'vitest';
import { parseDbDate, humanize } from '../format.js';
import { suggestType, optionLabel, APPLICATION_STATUSES, MESSAGE_TYPES } from '../constants.js';
import { toFormValue, fromFormValue } from '../../components/shared/FormFields.jsx';
import { aiRankAvailability } from '../homeFlow.js';
import { usageSummary, usagePercent, providerBadge, emailProviderChoices, DELIVERABILITY } from '../providers.js';

describe('format', () => {
  it('parses SQLite UTC timestamps and local dates', () => {
    expect(parseDbDate('2026-01-02 03:04:05').toISOString()).toBe('2026-01-02T03:04:05.000Z');
    const d = parseDbDate('2026-03-15');
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 2, 15]); // local calendar date, no TZ shift
    expect(parseDbDate(null)).toBeNull();
  });
  it('humanizes enum values', () => expect(humanize('no_response')).toBe('No response'));
});

describe('constants', () => {
  it('suggests a message type from role and channel', () => {
    expect(suggestType('recruiter', 'email')).toBe('recruiter_outreach');
    expect(suggestType('engineering_manager', 'email')).toBe('hiring_manager');
    expect(suggestType('engineer', 'email')).toBe('referral_request');
    expect(suggestType('recruiter', 'linkedin')).toBe('linkedin_connection');
  });
  it('every suggested type is valid for its channel', () => {
    for (const role of ['recruiter', 'engineer', 'hiring_manager'])
      for (const ch of ['email', 'linkedin']) expect(MESSAGE_TYPES.find((t) => t.value === suggestType(role, ch)).channels).toContain(ch);
  });
  it('labels statuses', () => expect(optionLabel(APPLICATION_STATUSES, 'recruiter_contacted')).toBe('Recruiter Contacted'));
});

describe('form value conversion', () => {
  it('round-trips lines, tags, numbers and empty strings', () => {
    expect(fromFormValue({ type: 'lines' }, toFormValue({ type: 'lines' }, ['a', 'b']))).toEqual(['a', 'b']);
    expect(fromFormValue({ type: 'tags' }, ' React, , Node.js ')).toEqual(['React', 'Node.js']);
    expect(fromFormValue({ type: 'number' }, '')).toBeNull();
    expect(fromFormValue({ type: 'number' }, '2.5')).toBe(2.5);
    expect(fromFormValue({ type: 'text' }, '')).toBeNull();
  });
});

describe('AI contact ranking availability (M7.1, D6)', () => {
  it('is off unless AI is configured and you allowed AI processing of contact data', () => {
    expect(aiRankAvailability(undefined)).toEqual({ available: false, reason: 'AI not configured' });
    expect(aiRankAvailability({ ai: { configured: false, contact_consent: true } }).available).toBe(false);
    expect(aiRankAvailability({ ai: { configured: true, contact_consent: false } })).toEqual({ available: false, reason: 'Off: allow AI processing of contact data in Settings first' });
    expect(aiRankAvailability({ ai: { configured: true } }).available).toBe(false); // older server: no consent field → off
    expect(aiRankAvailability({ ai: { configured: true, contact_consent: true } })).toEqual({ available: true, reason: null });
  });
});

describe('paid providers (M7.3)', () => {
  const hunter = { name: 'hunter', label: 'Hunter.io', kind: 'email', unit: 'credits', key_configured: true, consent: true, available: true, blocked_reason: null, usage: { budget: 50, used: 10, reserved: 1, remaining: 39, resets_at: '2027-01-01T00:00:00.000Z' }, actions: { find_email: { cost: 1, available: true }, verify_email: { cost: 0.5, available: false, message: 'Budget used up' } } };
  it('summarises usage, remaining credits and the UTC reset date', () => {
    expect(usageSummary(hunter)).toMatch(/^11 of 50 credits used · 39 left · resets (1 Jan|Jan 1) \(UTC\)$/); // locale decides the date order
    expect(usageSummary({ unit: 'queries', usage: { budget: null, used: 3.5, reserved: 0 } })).toBe('3.5 queries used this month · no limit set');
    expect(usagePercent(hunter)).toBe(22);
    expect(usagePercent({ usage: { budget: 0, used: 0, reserved: 0 } })).toBe(100);
    expect(usagePercent({ usage: { budget: null, used: 1 } })).toBeNull();
  });
  it('explains why a provider is blocked', () => {
    expect(providerBadge(hunter)).toEqual({ tone: 'green', label: 'Available' });
    expect(providerBadge({ available: false, blocked_reason: 'no_consent' }).label).toBe('Off');
    expect(providerBadge({ available: false, blocked_reason: 'budget_exhausted' }).label).toBe('Budget used up');
    expect(providerBadge({ available: false, blocked_reason: 'no_key' }).label).toBe('No API key');
  });
  it('lists email providers per action and never a key', () => {
    const tavily = { name: 'tavily', kind: 'search', available: true };
    expect(emailProviderChoices([hunter, tavily], 'verify_email')).toEqual([{ name: 'hunter', label: 'Hunter.io', available: false, message: 'Budget used up' }]);
    expect(emailProviderChoices([hunter], 'find_email')[0].available).toBe(true);
    expect(DELIVERABILITY.deliverable.hint).toMatch(/does not make the email sendable/);
  });
});

describe('M7.5 gating on the client', async () => {
  const { withAcknowledgement, acknowledgementQuestion, needsAcknowledgement, skippedSummary } = await import('../contactReview.js');
  const { rankPeople } = await import('../homeFlow.js');
  const gated = { code: 'ACKNOWLEDGEMENT_REQUIRED', details: { reasons: ['weak_identity', 'possibly_former'] } };

  it('asks you before an acknowledged approval, and retries only if you agree', async () => {
    const calls = [];
    const call = async ({ acknowledge }) => {
      calls.push(acknowledge);
      if (!acknowledge) throw gated;
      return { ok: true };
    };
    expect(await withAcknowledgement(call, { name: 'Sam Lee', confirm: () => false })).toBeNull();
    expect(calls).toEqual([false]);
    let asked = '';
    expect(await withAcknowledgement(call, { name: 'Sam Lee', confirm: (q) => ((asked = q), true) })).toEqual({ ok: true });
    expect(calls).toEqual([false, false, true]);
    expect(asked).toMatch(/Sam Lee.*weak identity.*may no longer work at the company/s);
    expect(asked).toMatch(/recorded/);
  });

  it('never asks or retries for other errors, and passes a normal approval straight through', async () => {
    const confirmed = [];
    await expect(withAcknowledgement(async () => Promise.reject({ code: 'NOT_FOUND' }), { confirm: () => confirmed.push(1) })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await withAcknowledgement(async () => 'done', { confirm: () => confirmed.push(1) })).toBe('done');
    expect(confirmed).toEqual([]);
    expect(needsAcknowledgement(gated)).toBe(true);
    expect(acknowledgementQuestion({ code: 'ACKNOWLEDGEMENT_REQUIRED', details: { reasons: ['former'] } }, { action: 'shortlist' })).toMatch(/^Check before you shortlist this person: they no longer work at the company\.[\s\S]*Shortlist anyway\?/);
  });

  it('summarises people a bulk action skipped', () => {
    expect(skippedSummary([])).toBeNull();
    expect(skippedSummary([{ contact_id: 2, reasons: ['former'] }, { contact_id: 9, reasons: ['weak_identity', 'possibly_former'] }], new Map([[2, { full_name: 'Ana Gomez' }]]))).toBe(
      'Skipped 2 — check them one at a time: Ana Gomez (left the company); #9 (weak identity, may have left the company)'
    );
  });

  it('keeps the server order (identity, then employment, then relevance) when it is given', () => {
    const p = (id, rank, priority, relevance_score) => ({ id, rank, priority, relevance_score, full_name: `P${id}`, excluded: false });
    expect(rankPeople([p(1, 3, 1, 99), p(2, 1, 4, 10), p(3, 2, 2, 50)]).people.map((x) => x.id)).toEqual([2, 3, 1]);
    expect(rankPeople([p(1, null, 2, 90), p(2, null, 1, 10)]).people.map((x) => x.id)).toEqual([2, 1]); // no rank: role priority
  });
});
