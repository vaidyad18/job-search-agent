import { describe, it, expect } from 'vitest';
import { parseDbDate, humanize } from '../format.js';
import { suggestType, optionLabel, APPLICATION_STATUSES, MESSAGE_TYPES } from '../constants.js';
import { toFormValue, fromFormValue } from '../../components/shared/FormFields.jsx';
import { aiRankAvailability } from '../homeFlow.js';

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
