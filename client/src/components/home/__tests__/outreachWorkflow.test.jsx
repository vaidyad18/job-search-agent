import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import PeopleList from '../PeopleList.jsx';
import DraftCard from '../DraftCard.jsx';
import HomePage from '../../../pages/HomePage.jsx';
import {
  recipientState,
  filterPeople,
  selectableIds,
  unsentDrafts,
  sendableDrafts,
  remainingToday,
  sendBlocker,
  jobStepOrDefault,
  flowStepFor,
  MAX_BATCH,
} from '../../../lib/outreachFlow.js';

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const render = (el, path = '/') => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>);
const person = (o) => ({ id: 1, full_name: 'P', designation: null, role_level: 'engineer', priority: 2, review_status: 'pending', email: null, email_status: 'none', sources: [], ...o });

describe('who can be emailed', () => {
  it('only verified or user-confirmed addresses are selectable', () => {
    expect(recipientState(person({ email: 'a@x.com', email_status: 'verified_public' }))).toMatchObject({ selectable: true });
    expect(recipientState(person({ email: 'a@x.com', email_status: 'user_confirmed' }))).toMatchObject({ selectable: true });
    expect(recipientState(person({ email: 'a@x.com', email_status: 'public_unverified' }))).toMatchObject({ selectable: false, kind: 'unverified', canConfirm: true });
    expect(recipientState(person({ email: 'a@x.com', email_status: 'inferred' }))).toMatchObject({ selectable: false, kind: 'inferred' });
    expect(recipientState(person({ email: 'a@x.com', email_status: 'inferred' })).canConfirm).toBeFalsy();
    expect(recipientState(person({}))).toMatchObject({ selectable: false, kind: 'no_email' });
  });

  it('never offers someone already emailed about this job, or a rejected contact', () => {
    const p = person({ email: 'a@x.com', email_status: 'verified_public' });
    for (const status of ['sent', 'replied', 'no_response', 'unsuccessful']) expect(recipientState(p, { email: { status } })).toMatchObject({ selectable: false, kind: 'emailed' });
    expect(recipientState(p, { email: { status: 'draft' } }).selectable).toBe(true);
    expect(recipientState({ ...p, review_status: 'rejected' })).toMatchObject({ selectable: false, kind: 'rejected' });
  });

  it('filters by role group, email availability and search text', () => {
    const people = [
      person({ id: 1, full_name: 'Asha', role_level: 'engineering_manager', email: 'asha@x.com' }),
      person({ id: 2, full_name: 'Ben', role_level: 'engineer', designation: 'Backend Engineer' }),
      person({ id: 3, full_name: 'Cy', role_level: 'recruiter', email: 'cy@x.com' }),
    ];
    expect(filterPeople(people, { role: 'leads' }).map((p) => p.id)).toEqual([1]);
    expect(filterPeople(people, { role: 'engineers' }).map((p) => p.id)).toEqual([2]);
    expect(filterPeople(people, { role: 'recruiters' }).map((p) => p.id)).toEqual([3]);
    expect(filterPeople(people, { hasEmail: true }).map((p) => p.id)).toEqual([1, 3]);
    expect(filterPeople(people, { query: 'backend' }).map((p) => p.id)).toEqual([2]);
    expect(filterPeople(people, { query: 'CY@X' }).map((p) => p.id)).toEqual([3]);
    expect(selectableIds([...people, person({ id: 4, email: 'd@x.com', email_status: 'verified_public' })], (p) => recipientState(p))).toEqual([4]);
  });
});

describe('people list with selection', () => {
  const sel = (over = {}) => ({ isSelected: () => false, toggle: () => {}, stateOf: (p) => recipientState(p, over[p.id]), onConfirmEmail: () => {}, confirmingId: null });

  it('disables the checkbox for anyone without an eligible email, and explains why', () => {
    const html = render(
      <PeopleList
        company="Acme"
        people={[
          person({ id: 1, full_name: 'Eligible One', email: 'one@acme.com', email_status: 'verified_public' }),
          person({ id: 2, full_name: 'Guessed Two', email: 'two@acme.com', email_status: 'inferred' }),
          person({ id: 3, full_name: 'Listed Three', email: 'three@acme.com', email_status: 'public_unverified' }),
          person({ id: 4, full_name: 'None Four', email_search_note: 'No public email found.' }),
        ]}
        selection={sel()}
      />
    );
    const box = (name) => html.match(new RegExp(`<input[^>]*aria-label="Select ${name}"[^>]*>`))[0];
    expect(box('Eligible One')).not.toContain('disabled=""');
    for (const n of ['Guessed Two', 'Listed Three', 'None Four']) expect(box(n)).toContain('disabled=""');
    const t = text(html);
    expect(t).toContain('Guessed from a pattern — never used for sending');
    expect(t).toContain('I checked this address'); // only for the publicly listed one
    expect((t.match(/I checked this address/g) || []).length).toBe(1);
  });

  it('marks people already emailed about this job', () => {
    const html = render(<PeopleList company="Acme" people={[person({ id: 9, full_name: 'Done', email: 'd@acme.com', email_status: 'verified_public' })]} selection={sel({ 9: { email: { status: 'sent' } } })} />);
    expect(text(html)).toContain('Already emailed about this job');
    expect(html).toMatch(/aria-label="Select Done"[^>]*disabled=""|disabled=""[^>]*aria-label="Select Done"/);
  });

  it('without selection it stays read-only (no checkboxes)', () => {
    const html = render(<PeopleList company="Acme" people={[person({ id: 1, full_name: 'A', email: 'a@acme.com', email_status: 'verified_public' })]} />);
    expect(html).not.toContain('type="checkbox"');
  });
});

describe('drafts and sending', () => {
  const view = {
    contacts: [
      { id: 10, contact_id: 1, full_name: 'A', email_address: 'a@acme.com', can_email: true, email: { id: 100, status: 'approved', subject: 'S', body: 'B', open_claims: 0 } },
      { id: 11, contact_id: 2, full_name: 'B', email_address: 'b@acme.com', can_email: true, email: { id: 101, status: 'draft', subject: 'S', body: 'B', open_claims: 0 } },
      { id: 12, contact_id: 3, full_name: 'C', email_address: 'c@acme.com', can_email: true, email: { id: 102, status: 'sent', subject: 'S', body: 'B', open_claims: 0 } },
      { id: 13, contact_id: 4, full_name: 'D', email_address: 'd@acme.com', can_email: false, email_block_reason: 'Email is inferred', email: { id: 103, status: 'approved', subject: 'S', body: 'B', open_claims: 0 } },
      { id: 14, contact_id: 5, full_name: 'E', email_address: 'e@acme.com', can_email: true, email: { id: 104, status: 'approved', subject: 'S', body: 'B', open_claims: 2 } },
      { id: 15, contact_id: 6, full_name: 'F', linkedin: { id: 105, status: 'draft' }, email: null },
    ],
  };

  it('reviews every unsent email draft; LinkedIn notes and sent emails are left out', () => {
    expect(unsentDrafts(view).map((d) => d.outreach.id)).toEqual([100, 101, 103, 104]);
  });

  it('offers only approved, eligible drafts without open flags for sending', () => {
    expect(sendableDrafts(unsentDrafts(view)).map((d) => d.outreach.id)).toEqual([100]);
  });

  it('respects Gmail connection and the daily limit', () => {
    const gmail = { connected: true, daily_limit: 10, sent_today: 8 };
    expect(remainingToday(gmail)).toBe(2);
    expect(remainingToday(null)).toBeNull();
    expect(sendBlocker({ gmail: { connected: false }, count: 1 })).toMatch(/Connect Gmail/);
    expect(sendBlocker({ gmail, count: 0 })).toMatch(/Select at least one/);
    expect(sendBlocker({ gmail, count: 3 })).toMatch(/Only 2 more emails/);
    expect(sendBlocker({ gmail: { ...gmail, sent_today: 10 }, count: 1 })).toMatch(/Daily limit reached/);
    expect(sendBlocker({ gmail, count: 2 })).toBeNull();
    // the server's EMAIL_SENDING switch (deployment testing) blocks sending; servers that don't report it don't block
    expect(sendBlocker({ gmail: { ...gmail, sending_enabled: false }, count: 1 })).toMatch(/turned off on this server/);
    expect(sendBlocker({ gmail: { ...gmail, sending_enabled: true }, count: 2 })).toBeNull();
  });

  it('step routing', () => {
    expect([jobStepOrDefault(null), jobStepOrDefault('drafts'), jobStepOrDefault('send'), jobStepOrDefault('x')]).toEqual(['people', 'drafts', 'send', 'people']);
    expect([flowStepFor('people'), flowStepFor('drafts'), flowStepFor('send')]).toEqual(['people', 'send', 'send']);
    expect(MAX_BATCH).toBe(15);
  });

  it('a draft card shows recipient, editable subject and body, and cannot be approved before it has loaded', () => {
    const html = renderToStaticMarkup(<DraftCard draft={{ name: 'Asha Rao', to: 'asha@acme.com', designation: 'EM', canEmail: true, outreach: { id: 7, status: 'draft', subject: 'Referral for Backend Engineer', body: 'Hi Asha' } }} />);
    expect(text(html)).toContain('To: asha@acme.com');
    expect(html).toMatch(/id="subject-7"[^>]*value="Referral for Backend Engineer"/);
    expect(html).toContain('Hi Asha</textarea>');
    const approve = html.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*Approve<\/button>/)[0];
    expect(approve).toContain('disabled=""');
    expect(text(html)).not.toMatch(/\bSend\b/);
  });

  it('a draft whose recipient is not eligible says it cannot be sent', () => {
    const html = renderToStaticMarkup(<DraftCard draft={{ name: 'D', to: 'd@acme.com', canEmail: false, blockReason: 'Email is inferred from a pattern', outreach: { id: 8, status: 'draft', subject: 's', body: 'b' } }} />);
    expect(text(html)).toContain("Can't be sent: Email is inferred from a pattern");
  });

  it('Home opens the drafts and send steps from the URL', () => {
    expect(render(<HomePage />, '/?job=3&step=drafts')).toContain('aria-label="Loading drafts"');
    const send = render(<HomePage />, '/?job=3&step=send');
    expect(send).toContain('animate-pulse');
    expect(text(send)).not.toContain('Find your next referral.');
  });
});
