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
