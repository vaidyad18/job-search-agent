import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import JobConfirm, { JobConfirmSkeleton } from '../JobConfirm.jsx';
import PeopleList from '../PeopleList.jsx';
import StepIndicator from '../StepIndicator.jsx';
import HomePage from '../../../pages/HomePage.jsx';
import { extractedJobPayload, basicJobPayload } from '../../../lib/addJobFlow.js';
import { defaultDiscoverySources, unavailableSources, rankPeople, emailInfo, confidenceLabel, peopleCounts, jdWordCount, initials, FLOW_STEPS, markSearchStarted, clearSearchMark, searchMaybeRunning, SEARCH_GRACE_MS } from '../../../lib/homeFlow.js';

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const render = (el, path = '/') => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>);
const noop = () => {};
const submitButton = (html) => html.match(/<button[^>]*type="submit"[^>]*>/)[0];

const META = {
  sources: [
    { type: 'job_posting', label: 'Job posting', available: true },
    { type: 'linkedin_search', label: 'LinkedIn profiles via web search', available: false },
    { type: 'team_page', label: 'Company team / about pages', available: true },
    { type: 'web_search', label: 'Conference talks (web search)', available: true },
    { type: 'email_search', label: 'Public professional emails', available: true },
  ],
  ai: { configured: false },
  email_lookup: { configured: true },
};

const person = (o) => ({ id: o.id, full_name: 'Person', designation: null, priority: 4, relevance_score: 0, excluded: false, email: null, email_status: 'none', sources: [], ...o });

describe('discovery from Home', () => {
  it('runs every available source except the broad web search, and lists the ones that cannot run', () => {
    expect(defaultDiscoverySources(META)).toEqual(['job_posting', 'team_page', 'email_search']);
    expect(unavailableSources(META).map((s) => s.type)).toEqual(['linkedin_search']);
    expect(defaultDiscoverySources(undefined)).toEqual([]);
  });

  it('orders people: managers / tech leads first, then by relevance; executives, HR and sales are hidden', () => {
    const { people, hidden } = rankPeople([
      person({ id: 1, full_name: 'Eng', priority: 2, relevance_score: 0.9 }),
      person({ id: 2, full_name: 'Manager', priority: 1, relevance_score: 0.4 }),
      person({ id: 3, full_name: 'CEO', priority: 9, excluded: true, relevance_score: 1 }),
      person({ id: 4, full_name: 'Lead', priority: 1, relevance_score: 0.8 }),
      person({ id: 5, full_name: 'Junior', priority: 3, relevance_score: 0.95 }),
    ]);
    expect(people.map((p) => p.id)).toEqual([4, 2, 1, 5]);
    expect(hidden).toBe(1);
  });

  it('describes emails as stored — no address is invented, only verified/confirmed ones count as verified', () => {
    expect(emailInfo(person({ id: 1, email_search_note: 'No public email found on the sources searched.' }))).toEqual({
      address: null,
      status: 'none',
      verified: false,
      note: 'No public email found on the sources searched.',
    });
    expect(emailInfo(person({ id: 1, email: 'a@acme.com', email_status: 'verified_public' })).verified).toBe(true);
    expect(emailInfo(person({ id: 1, email: 'a@acme.com', email_status: 'user_confirmed' })).verified).toBe(true);
    expect(emailInfo(person({ id: 1, email: 'a@acme.com', email_status: 'public_unverified' })).verified).toBe(false);
    expect(emailInfo(person({ id: 1, email: 'a@acme.com', email_status: 'inferred' })).verified).toBe(false);
    expect(peopleCounts([person({ id: 1, email: 'a@x.com', email_status: 'inferred' }), person({ id: 2, email: 'b@x.com', email_status: 'verified_public', linkedin_url: 'u' }), person({ id: 3 })])).toEqual({
      total: 3,
      withEmail: 2,
      verifiedEmail: 1,
      withLinkedIn: 1,
    });
  });

  it('small helpers', () => {
    expect([confidenceLabel(0.9), confidenceLabel(0.6), confidenceLabel(0.2), confidenceLabel(undefined)]).toEqual(['High', 'Medium', 'Low', null]);
    expect([jdWordCount(''), jdWordCount(null), jdWordCount('  build   great things ')]).toEqual([0, 0, 3]);
    expect([initials('Asha  Rao Kumar'), initials(''), initials('x')]).toEqual(['AR', '?', 'X']);
  });
});

describe('a search interrupted by a reload', () => {
  const memStore = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  };
  it('is treated as possibly running only for a short time after it started, per job', () => {
    const store = memStore();
    expect(searchMaybeRunning(7, 1000, store)).toBe(null);
    markSearchStarted(7, 1000, store);
    expect(searchMaybeRunning(7, 1000 + 30_000, store)).toBe(1000);
    expect(searchMaybeRunning(8, 1000 + 30_000, store)).toBe(null);
    expect(searchMaybeRunning(7, 1000 + SEARCH_GRACE_MS + 1, store)).toBe(null);
    clearSearchMark(7, store);
    expect(searchMaybeRunning(7, 2000, store)).toBe(null);
  });
  it('does nothing without browser storage (server render)', () => {
    expect(() => markSearchStarted(1)).not.toThrow();
    expect(searchMaybeRunning(1)).toBe(null);
  });
});

describe('job payloads', () => {
  const draft = {
    title: 'Backend Engineer',
    company: { name: 'Acme', website: 'https://acme.com' },
    source_type: 'greenhouse',
    ats_job_id: '42',
    raw_extraction: { a: 1 },
    original_description: 'orig',
    hiring_contacts: [{ name: 'X' }],
  };

  it('keeps the extraction as-is and only takes company/role from the user', () => {
    const p = extractedJobPayload({ fields: { location: 'Pune' }, draft, company: ' Acme Corp ', title: ' Senior Backend Engineer ', meta: { m: 1 } });
    expect(p).toEqual({
      location: 'Pune',
      title: 'Senior Backend Engineer',
      company: { name: 'Acme Corp', website: 'https://acme.com' },
      source_type: 'greenhouse',
      ats_job_id: '42',
      raw_extraction: { a: 1 },
      original_description: 'orig',
      hiring_contacts: [{ name: 'X' }],
      field_meta: { m: 1 },
    });
  });

  it('without a JD, only what the user typed is saved', () => {
    const p = basicJobPayload({ company: 'Acme', title: 'SRE', url: 'https://acme.com/jobs/1', location: '' });
    expect(p).toMatchObject({ title: 'SRE', company: { name: 'Acme' }, job_url: 'https://acme.com/jobs/1', location: null, description: null, source_type: 'manual' });
  });
});

describe('job confirmation panel', () => {
  const result = {
    draft: { title: 'Backend Engineer', company: { name: 'Acme' }, location: 'Pune, India', workplace_type: 'hybrid', description: 'one two three four', required_skills: ['Go', 'Postgres'], nice_to_have_skills: ['Kafka'] },
    warnings: [],
    existing_job_id: null,
  };

  it('shows editable company and role, the details found, and a Find People button', () => {
    const html = render(<JobConfirm url="https://boards.greenhouse.io/acme/jobs/1" result={result} onBack={noop} onContinue={noop} />);
    expect(html).toMatch(/id="confirm-company"[^>]*value="Acme"/);
    expect(html).toMatch(/id="confirm-title"[^>]*value="Backend Engineer"/);
    const t = text(html);
    for (const s of ['boards.greenhouse.io', 'Pune, India', '4 words', 'Go', 'Postgres', 'Kafka', 'Find People']) expect(t).toContain(s);
    expect(submitButton(html)).not.toContain('disabled=""');
  });

  it('says so when there is no job description, without blocking', () => {
    const html = render(<JobConfirm url="https://x.com/j" result={{ ...result, draft: { ...result.draft, description: '' } }} onBack={noop} onContinue={noop} />);
    expect(text(html)).toContain("Not found — that's fine");
  });

  it('after a failed read, asks for company and role (prefilled only with what was found) and blocks until both are set', () => {
    const failure = { message: 'Could not resolve host', partial: { company_name: 'Acme', job_url: 'https://x.com/j' } };
    const html = render(<JobConfirm url="https://x.com/j" failure={failure} onBack={noop} onContinue={noop} />);
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain('Could not resolve host');
    expect(html).toMatch(/id="confirm-company"[^>]*value="Acme"/);
    expect(html).toMatch(/id="confirm-title"[^>]*value=""/);
    expect(html).toContain('id="confirm-location"');
    expect(submitButton(html)).toContain('disabled=""');
  });

  it('reuses a job saved before instead of creating a duplicate', () => {
    const html = render(<JobConfirm url="https://x.com/j" result={{ ...result, existing_job_id: 7 }} onBack={noop} onContinue={noop} />);
    expect(text(html)).toContain("You've saved this job before");
    expect(html).toMatch(/id="confirm-company"[^>]*disabled/);
  });

  it('shows a skeleton while reading the page', () => {
    const html = render(<JobConfirmSkeleton url="https://www.acme.com/careers/1" />);
    expect(html).toContain('aria-busy="true"');
    expect(text(html)).toContain('acme.com');
  });
});

describe('people list', () => {
  const people = [
    person({
      id: 1,
      full_name: 'Asha Rao',
      designation: 'Engineering Manager',
      role_level: 'engineering_manager',
      priority: 1,
      relevance_score: 82, // 0–100 since M7.5
      confidence_score: 0.9,
      relevance_reason: 'Engineering manager — likely owns hiring',
      linkedin_url: 'https://www.linkedin.com/in/asha',
      email: 'asha@acme.com',
      email_status: 'verified_public',
      sources: [{ source_type: 'team_page', source_url: 'https://acme.com/team' }],
    }),
    person({ id: 2, full_name: 'Ben Ito', designation: 'Software Engineer', role_level: 'engineer', priority: 2, relevance_score: 0.5, email_search_note: 'No public email found on the sources searched.' }),
  ];

  it('shows name, designation, company, LinkedIn, email + status, source, relevance and confidence', () => {
    const html = render(<PeopleList people={people} company="Acme" />);
    const t = text(html);
    for (const s of ['Asha Rao', 'Engineering Manager · Acme', 'Engineering manager', 'asha@acme.com', 'Verified', 'Team page', '82%', 'High source confidence', 'likely owns hiring']) expect(t).toContain(s);
    expect(html).toContain('href="https://www.linkedin.com/in/asha"');
    expect(html).toMatch(/href="https:\/\/www\.linkedin\.com\/in\/asha"[^>]*rel="noopener noreferrer"/);
  });

  it('never shows an address for someone without one — it explains why instead', () => {
    const html = render(<PeopleList people={[people[1]]} company="Acme" />);
    expect(text(html)).toContain('No public email found on the sources searched.');
    expect(html).not.toMatch(/[\w.]+@[\w.]+/);
    expect(html).not.toContain('mailto:');
  });
});

describe('Home workflow shell', () => {
  it('has four steps and marks the current one', () => {
    expect(FLOW_STEPS.map((s) => s.id)).toEqual(['job', 'people', 'select', 'send']);
    const html = renderToStaticMarkup(<StepIndicator current="people" />);
    expect((html.match(/aria-current="step"/g) || []).length).toBe(1);
    expect(html).toMatch(/aria-current="step"[\s\S]*Find people/);
  });

  it('opens a saved job from the URL (?job=) without the hero and without starting discovery', () => {
    const html = render(<HomePage />, '/?job=12');
    expect(text(html)).not.toContain('Find your next referral.');
    expect(html).toContain('aria-label="Loading people"');
    expect(text(html)).not.toContain('Searching public sources');
    expect(html).toContain('aria-current="step"');
  });

  it('shows the hero when no job is open', () => {
    expect(text(render(<HomePage />, '/'))).toContain('Find your next referral.');
  });
});
