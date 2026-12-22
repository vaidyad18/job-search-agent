/**
 * M7.7 stale-approval warning ("Needs a check"): shown on the campaign, drafts and sending screens for people approved
 * before their identity or employment changed. It's a warning only. These tests check that it never changes what can
 * be sent.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import NeedsCheck from '../NeedsCheck.jsx';
import DraftCard from '../../home/DraftCard.jsx';
import { unsentDrafts, sendableDrafts } from '../../../lib/outreachFlow.js';

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const FORMER = { reasons: ['former'], messages: ['No longer works at the company'] };
const WEAK = { reasons: ['weak_identity', 'possibly_former'], messages: ['Weak identity: we are not sure this is the right person', 'May have left the company'] };

describe('NeedsCheck', () => {
  it('renders nothing when there is nothing to check', () => {
    expect(renderToStaticMarkup(<NeedsCheck check={null} />)).toBe('');
    expect(renderToStaticMarkup(<NeedsCheck check={undefined} compact />)).toBe('');
    expect(renderToStaticMarkup(<NeedsCheck check={{ reasons: [], messages: [] }} />)).toBe('');
  });

  it('explains every reason, and says that nothing is blocked', () => {
    const t = text(renderToStaticMarkup(<NeedsCheck check={WEAK} />));
    expect(t).toContain('Needs a check:');
    expect(t).toContain('Weak identity: we are not sure this is the right person; May have left the company');
    expect(t).toMatch(/changed after they were approved/);
    expect(t).toMatch(/nothing is blocked/);
    expect(renderToStaticMarkup(<NeedsCheck check={WEAK} />)).toContain('role="note"');
  });

  it('the compact badge keeps the reasons in its tooltip', () => {
    const html = renderToStaticMarkup(<NeedsCheck check={FORMER} compact />);
    expect(text(html)).toBe('Needs a check');
    expect(html).toContain('title="No longer works at the company. Check before you send; nothing is blocked."');
  });
});

describe('the warning on the drafts and send steps', () => {
  const view = {
    contacts: [
      { id: 1, contact_id: 11, full_name: 'Asha Rao', email_address: 'asha@acme.com', can_email: true, needs_check: FORMER, email: { id: 100, status: 'approved', subject: 's', body: 'b', open_claims: 0 } },
      { id: 2, contact_id: 12, full_name: 'Omar Haddad', email_address: 'omar@acme.com', can_email: true, needs_check: null, email: { id: 101, status: 'approved', subject: 's', body: 'b', open_claims: 0 } },
      { id: 3, contact_id: 13, full_name: 'Lee Wong', email_address: 'lee@acme.com', can_email: false, email_block_reason: 'Email is inferred from a pattern', needs_check: FORMER, email: { id: 102, status: 'approved', subject: 's', body: 'b', open_claims: 0 } },
    ],
  };

  it('carries the warning through, without changing which drafts can be sent', () => {
    const drafts = unsentDrafts(view);
    expect(drafts.map((d) => [d.outreach.id, d.needsCheck?.reasons ?? null])).toEqual([[100, ['former']], [101, null], [102, ['former']]]);
    // A flagged, sendable draft stays sendable (warning only); a flagged unsendable one stays unsendable.
    expect(sendableDrafts(drafts).map((d) => d.outreach.id)).toEqual([100, 101]);
    // Older responses without the field behave as before.
    expect(unsentDrafts({ contacts: [{ ...view.contacts[1], needs_check: undefined }] })[0].needsCheck).toBeNull();
  });

  it('the draft card shows the badge next to the name only when needed', () => {
    const [flagged, clear] = unsentDrafts(view);
    const html = renderToStaticMarkup(<MemoryRouter><DraftCard draft={flagged} /></MemoryRouter>);
    expect(text(html)).toContain('Asha Rao Needs a check');
    expect(text(renderToStaticMarkup(<MemoryRouter><DraftCard draft={clear} /></MemoryRouter>))).not.toContain('Needs a check');
  });
});
