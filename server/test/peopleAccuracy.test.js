/**
 * People discovery accuracy: a person is added only when their own work history shows a current, dated job at exactly the
 * target company. Wrong companies, past jobs, posts, ambiguous titles and missing evidence are refused with a reason.
 * Synthetic people only; every provider is a fake (no network).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDb } from '../src/db/connection.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchProvider } from '../src/integrations/search/index.js';
import { hunter } from '../src/integrations/emailProviders/hunter.js';
import { tomba } from '../src/integrations/emailProviders/tomba.js';
import { __setProviderKeysForTest } from '../src/services/providers/catalog.js';
import { profileEvidence, readProfileEvidence, sameCompany } from '../src/services/contacts/profileEvidence.js';
import { employmentStatus } from '../src/services/contacts/scoring/employment.js';
import { jobRelevance } from '../src/services/contacts/scoring/relevance.js';
import { classifyLevel } from '../src/services/contacts/roles.js';
import { contactService } from '../src/services/contacts/contactService.js';
import { profileQueries } from '../src/services/discovery/targeting/queries.js';
import { parseDates, parseExperience, parseProfile, mainCompanyPage } from '../src/services/discovery/profileParser.js';
import { assessProfile, mergeVerdicts, prioritize, searchCountry } from '../src/services/discovery/sources/linkedinSearch.js';
import { api } from './helpers.js';
import { bulletProfile, headingProfile } from './profileHelpers.js';

const APNA = { name: 'Apna', domain: 'apna.co' };
const URL_ = 'https://www.linkedin.com/in/test-person';
const assess = (content, { title = URL_, company = APNA, snippet = '', ...opts } = {}) => assessProfile({ title, url: URL_, snippet, content }, company, { job: { title: 'Associate Software Engineer' }, ...opts });
const reason = (...a) => assess(...a)?.reason;
const NOW_JOB = ['Senior Software Engineer', 'apna', 'Aug 2025 to present'];

beforeEach(() => __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: async () => new Response('', { status: 404 }) }));
afterEach(() => {
  __setHttpTestDoubles({ fetch: null, resolve: null });
  __setSearchProvider(null);
  __setProviderKeysForTest(null);
});

describe('accepts a current job at the company', () => {
  it('reads both profile layouts, even when the result title is only a web address', () => {
    const a = assess(bulletProfile('Asha Test', [NOW_JOB, ['SDE 2', 'Globex', 'Jan 2020 to Jul 2025']], { headline: 'Building things', location: 'Thane, Maharashtra, India' })).candidate;
    expect(a).toMatchObject({ full_name: 'Asha Test', designation: 'Senior Software Engineer', linkedin_url: URL_, location: 'Thane, Maharashtra, India' });
    expect(a.evidence).toBe('Current job on LinkedIn: Asha Test — Senior Software Engineer at apna (Aug 2025 – Present)');
    expect(a.notes).toMatch(/^Matched because their LinkedIn work history lists a current job at apna: Senior Software Engineer, since Aug 2025\. Senior engineer/);

    const b = assess(headingProfile('Ravi Test', [['Engineering Manager', 'apna', 'Aug 2025 - Present', 'apnahq'], ['SDE 3', 'Globex', 'Aug 2024 - Apr 2025']]), { title: 'Ravi Test - Engineering Manager - apna | LinkedIn' }).candidate;
    expect(b).toMatchObject({ full_name: 'Ravi Test', designation: 'Engineering Manager', location: 'Bengaluru, Karnataka, India', company_page: 'linkedin.com/company/apnahq' });
    expect(b.evidence).toMatch(/\(Aug 2025 – Present\) · Company page: linkedin\.com\/company\/apnahq$/);
  });

  it('takes the role from the current job, not from an older one or the headline', () => {
    const c = assess(bulletProfile('Asha Test', [['Lead Software Engineer', 'apna', 'Apr 2025 to present'], ['Senior Software Engineer', 'apna', 'Sep 2023 to Mar 2025']], { headline: 'Senior Software Engineer' })).candidate;
    expect(c.designation).toBe('Lead Software Engineer');
  });

  it('accepts someone who left and came back, and a side role elsewhere', () => {
    expect(assess(bulletProfile('Asha Test', [NOW_JOB, ['SDE', 'Globex', 'Jan 2024 to Jul 2025'], ['SDE', 'apna', 'Jan 2021 to Dec 2023']])).candidate).toBeTruthy();
    expect(assess(bulletProfile('Asha Test', [['Mentor', 'Code Club', 'Jan 2026 to present'], NOW_JOB])).candidate).toBeTruthy();
    expect(assess(bulletProfile('Asha Test', [['Founder', 'Tiny Shop', 'May 2020 to present'], NOW_JOB])).candidate).toBeTruthy(); // older than the job
  });
});

describe('wrong company', () => {
  it('a liked post, activity or "About" mention is not employment', () => {
    const text = `${bulletProfile('Asha Test', [['Technical Lead - I', 'Sirius Test', 'Jan 2023 to present']])}\n\n## Activity\nLiked by Asha Test: Celebrating #APNA DAY# with the apna team\n- **Speaker** at apna (Jan 2026 to present)`;
    expect(reason(text, { title: 'Asha Test - Technical Lead - I at Sirius Test | LinkedIn', snippet: 'Apna apna apna' })).toBe('other_company');
  });

  it('companies with a similar name are different companies', () => {
    for (const other of ['Apna Mart', 'Apna Technologies & Solutions', 'Apna Technologies & Solutions (ApnaTech)', 'ApnaTime', 'Test Apna Tech Pvt Ltd', 'Apna Channel']) {
      expect([other, reason(bulletProfile('Asha Test', [['Technical Lead', other, 'Apr 2025 to present']]))]).toEqual([other, 'other_company']);
      expect([other, sameCompany(other, APNA)]).toEqual([other, false]);
    }
    for (const same of ['apna', 'Apna', 'Apna Pvt. Ltd.', 'apna.co', 'Apna (apna.co)', 'APNA Private Limited']) expect([same, sameCompany(same, APNA)]).toEqual([same, true]);
    expect(sameCompany('Nicola', { name: 'Ola' })).toBe(false);
    expect(sameCompany('', APNA)).toBe(false);
    expect(sameCompany('Inc', { name: '' })).toBe(false);
  });

  it('a different company with the same name is told apart by its company page, only when one is clearly the usual one', () => {
    const a = 'linkedin.com/company/apnahq';
    const b = 'linkedin.com/company/apna-foods';
    expect(mainCompanyPage([a, a, a, b])).toBe(a);
    expect(mainCompanyPage([a, a, b])).toBeNull();
    expect(mainCompanyPage([a, a, a, null, 'linkedin.com/company/12345'])).toBeNull();
  });
});

describe('historical employment', () => {
  it('refuses past jobs', () => {
    expect(reason(bulletProfile('Asha Test', [['Engineering Manager', 'Bloom Test', 'Jul 2026 to present'], ['Engineering Manager', 'apna', 'Apr 2025 to Jul 2026']], { headline: 'EM | ex-Apna' }))).toBe('past_job');
    expect(reason(headingProfile('Asha Test', [['Engineering Manager', 'apna', 'Apr 2021 - Mar 2022', 'apnahq']]))).toBe('past_job');
  });

  it('refuses an old "present" entry when a newer job elsewhere is also current', () => {
    expect(reason(bulletProfile('Asha Test', [['Software Engineer', 'Globex', 'Jan 2026 to present'], ['Senior Software Engineer', 'apna', 'Aug 2023 to present']]))).toBe('newer_job_elsewhere');
    expect(reason(bulletProfile('Asha Test', [['Software Engineer', 'Globex', 'N/A - Present'], ['Senior Software Engineer', 'apna', 'Aug 2023 to present']]))).toBe('newer_job_elsewhere');
  });

  it('refuses when the headline names another current employer; "ex-" and past employers there do not count', () => {
    const jobs = [NOW_JOB, ['SDE', 'Rapid Test', 'Jan 2020 to Jul 2025']];
    expect(reason(bulletProfile('Asha Test', jobs, { headline: 'Technical Lead @ PocketTest' }))).toBe('headline_conflict');
    for (const headline of ['Senior Software Engineer @ Apna | 7 years', 'Engineer | ex-Rapid Test, SigTest', 'Software Engineer at Rapid Test', 'Building quality at Scale', 'Engineer | Former Lead at Initech']) {
      expect([headline, !!assess(bulletProfile('Asha Test', jobs, { headline })).candidate]).toEqual([headline, true]);
    }
  });
});

describe('several copies of one profile', () => {
  it('a copy showing they left beats one showing a current job, in either order; a copy without details does not', () => {
    const current = { candidate: { full_name: 'Asha Test' } };
    for (const r of ['past_job', 'newer_job_elsewhere', 'headline_conflict', 'other_company']) {
      expect(mergeVerdicts(current, { reason: r }).reason).toBe(r);
      expect(mergeVerdicts({ reason: r }, current).reason).toBe(r);
    }
    for (const r of ['no_history', 'undated', 'no_name']) {
      expect(mergeVerdicts({ reason: r }, current)).toBe(current);
      expect(mergeVerdicts(current, { reason: r })).toBe(current);
    }
    expect(mergeVerdicts(undefined, current)).toBe(current);
  });
});

describe('ambiguous titles', () => {
  it('a bare "Team Lead" counts only when the profile says it is a technical role', () => {
    const lead = (opts) => assess(bulletProfile('Asha Test', [['Team Lead', 'apna', 'Jan 2025 to present']], opts));
    expect(lead({}).reason).toBe('role_not_relevant');
    expect(lead({ headline: 'IT Recruitment Consultant | Team Lead at APNA' }).reason).toBe('role_not_relevant');
    expect(lead({ headline: 'Team Lead, customer support' }).reason).toBe('role_not_relevant');
    expect(lead({ headline: 'Android and backend', seniority: 'Manager, Engineering and Technical' }).candidate).toBeTruthy();
  });

  it('business and non-software roles are left out for an engineering job, unless you target them or ask for everyone', () => {
    const as = (title, opts) => assess(bulletProfile('Asha Test', [[title, 'apna', 'Jan 2025 to present']]), opts);
    for (const t of ['Business Manager', 'Manager', 'Operations Manager', 'Maintenance Engineer', 'Product Manager']) expect([t, as(t).reason]).toEqual([t, 'role_not_relevant']);
    expect(as('Product Manager', { targeting: { roles: ['Product Manager'] } }).candidate).toBeTruthy();
    expect(as('Operations Manager', { keepAllRoles: true }).candidate).toBeTruthy();
    expect(as('Product Manager', { job: { title: 'Product Designer' } }).candidate).toBeTruthy();
  });

  it('recruiters are recruiters, whatever department the title names', () => {
    for (const t of ['HR Recruiter', 'Human Resources Recruiter', 'Team Lead Recruitment', 'IT Recruitment Consultant', 'Technical Recruiter']) expect([t, classifyLevel(t)]).toEqual([t, 'recruiter']);
    expect(classifyLevel('Assistant Manager - Talent Acquisition')).toBe('talent_acquisition');
    expect(classifyLevel('HR Business Partner')).toBe('hr');
    expect(classifyLevel('Engineering Leader')).toBe('tech_lead');
    expect(classifyLevel('Lead Data Engineer')).toBe('tech_lead');
    expect(classifyLevel('CTO')).toBe('executive');
  });
});

describe('missing evidence', () => {
  it('a headline or title alone, no history, or an unreadable name is refused', () => {
    expect(reason(null, { title: 'Asha Test - Team Lead at APNA | LinkedIn', snippet: 'Engineering Manager at Apna' })).toBe('no_history');
    expect(reason('# Asha Test\n**Engineering Manager at apna**\n\n## Experience\nN/A\n\n## Education\nN/A')).toBe('no_history');
    expect(reason(bulletProfile('Asha', [NOW_JOB]))).toBe('no_name');
    expect(reason('', { title: URL_ })).toBe('no_name');
    expect(assessProfile({ title: 'Apna | LinkedIn', url: 'https://www.linkedin.com/company/apnahq', snippet: '', content: null }, APNA)).toBeNull();
  });

  it('a job without a start date cannot be confirmed', () => {
    expect(reason(headingProfile('Asha Test', [['Senior Engineering Manager', 'apna', 'N/A - Present', 'apnahq']]))).toBe('undated');
    expect(reason(bulletProfile('Asha Test', [['Technical Team Lead', 'apna', null]]))).toBe('undated');
  });

  it('reads dates and never takes a company from inside a job description', () => {
    expect(parseDates('Aug 2025 to present')).toMatchObject({ start: { text: 'Aug 2025' }, current: true });
    expect(parseDates('February 2025 - Present · Bengaluru')).toMatchObject({ start: { text: 'February 2025' }, current: true });
    expect(parseDates('2019 – 2021')).toMatchObject({ start: { value: 2019 * 12 }, current: false });
    expect(parseDates('ApnaTech')).toBeNull();
    expect(parseExperience('## Experience\n### Consultant\nGlobex\nJan 2024 - Present\nWorked with [apna](https://www.linkedin.com/company/apnahq)')).toEqual([]);
    expect(parseExperience('no sections here')).toEqual([]);
    expect(parseExperience('## Experience\n### SDE 3 **[Globex](https://www.linkedin.com/company/globex?trk=x)**\nAug 2024 - Apr 2025\n')).toMatchObject([{ title: 'SDE 3', company: 'Globex', company_page: 'linkedin.com/company/globex', current: false }]);
    expect(parseProfile({ title: 'x', url: 'https://example.com', snippet: '' })).toBeNull();
  });
});

describe('employment score', () => {
  const NOW = new Date('2026-12-26T12:00:00Z');
  const src = (id, evidence_snippet, extra = {}) => ({ id, source_type: 'search_api', origin: 'search_snippet', source_url: URL_, evidence_snippet, retrieved_at: NOW.toISOString(), ...extra });
  const score = (...sources) => employmentStatus({ contact: { full_name: 'Asha Test' }, sources, companyName: 'Apna', now: NOW });
  const line = profileEvidence({ name: 'Asha Test', title: 'Senior Software Engineer', company: 'apna', start: 'Aug 2025' });

  it('a dated current job scores above a mention, below a company page, and says why', () => {
    const r = score(src(1, line));
    expect(r).toMatchObject({ status: 'current', confidence: 75 });
    expect(r.reasons[0]).toMatch(/work history lists a current job there: Senior Software Engineer at apna \(Aug 2025 – Present\).*can be out of date/);
    expect(score(src(1, 'Asha Test - Engineer at Apna'))).toMatchObject({ status: 'current', confidence: 55 });
  });

  it('it replaces an older snippet of the same profile, and becomes unknown when not seen for half a year', () => {
    expect(score(src(1, 'Asha Test, formerly at Apna', { retrieved_at: '2026-01-01T00:00:00Z' }), src(2, line))).toMatchObject({ status: 'current', confidence: 75 });
    expect(score(src(1, line, { retrieved_at: '2026-03-01T00:00:00Z' }))).toMatchObject({ status: 'unknown', confidence: 20 });
  });

  it('a work-history line for another company is not evidence, and only a search result can carry one', () => {
    expect(score(src(1, profileEvidence({ name: 'Asha Test', title: 'SDE', company: 'Globex', start: 'Aug 2025' }))).status).toBe('unknown');
    expect(score(src(1, line, { origin: 'third_party', source_type: 'blog', source_url: 'https://x.test/a' })).confidence).toBe(55);
    expect(readProfileEvidence(line)).toEqual({ name: 'Asha Test', title: 'Senior Software Engineer', company: 'apna', dates: 'Aug 2025 – Present', company_page: null });
    expect(readProfileEvidence('Search: "Engineering Manager" "Apna" → Asha Test')).toBeNull();
  });
});

describe('who comes first for a junior engineering job', () => {
  it('managers and leads, then senior engineers, then peers; technical recruiters above generic ones', () => {
    const job = { title: 'Associate Software Engineer', seniority_level: 'entry' };
    const s = (designation) => jobRelevance({ contact: { designation }, job, targeting: { roles: ['Engineering Manager', 'Tech Lead', 'Senior Software Engineer'] } }).score;
    expect(s('Engineering Manager')).toBeGreaterThan(s('Senior Software Engineer'));
    expect(s('Tech Lead')).toBeGreaterThan(s('Senior Software Engineer'));
    expect(s('Senior Software Engineer')).toBeGreaterThan(s('Software Engineer'));
    expect(s('Technical Recruiter')).toBeGreaterThan(s('Software Engineer'));
    expect(s('Technical Recruiter')).toBeGreaterThan(s('Talent Acquisition Executive'));
  });

  it('a large group never crowds out the others', () => {
    const many = (level, n) => Array.from({ length: n }, (_, i) => ({ level, id: `${level}${i}` }));
    const first = prioritize([...many('engineer', 5), ...many('senior_engineer', 30), ...many('recruiter', 9), ...many('engineering_manager', 3)]);
    expect(first.slice(0, 3).every((p) => p.level === 'engineering_manager')).toBe(true);
    expect(first.slice(0, 16).filter((p) => p.level === 'recruiter')).toHaveLength(5);
    expect(first).toHaveLength(47);
  });
});

describe('searches', () => {
  it('about six plain-language searches with the website, recruiters early; a place only in filter mode', () => {
    const qs = profileQueries(APNA, null);
    expect(qs).toHaveLength(6);
    expect(qs.slice(0, 3)).toEqual(['site:linkedin.com/in Engineering Manager at Apna (apna.co)', 'site:linkedin.com/in Talent Acquisition at Apna (apna.co)', 'site:linkedin.com/in Engineering Lead at Apna (apna.co)']);
    const t = { teams: ['Payments'], roles: ['Engineering Manager'], locations: [{ name: 'Pune, India', kind: 'job' }], location_mode: 'filter', include: { recruiters: false } };
    const targeted = profileQueries({ name: 'Acme' }, t);
    expect(targeted[0]).toBe('site:linkedin.com/in Engineering Manager at Acme, Payments, Pune');
    expect(targeted.join(' ')).not.toMatch(/Recruiter|Talent/);
    expect(searchCountry({}, t)).toBe('india');
    expect(searchCountry({ location: 'Bengaluru' }, null)).toBeNull();
    expect(searchCountry({ location: 'Pune, India' }, null)).toBe('india');
  });

  it('end to end with Tavily: profiles only, full text, evidence without the query, source link and reasons kept', async () => {
    __setSearchProvider('tavily');
    __setProviderKeysForTest({ tavily: true });
    const bodies = [];
    const row = (slug, content, title = `https://www.linkedin.com/in/${slug}`) => ({ title, url: `https://www.linkedin.com/in/${slug}`, content: 'Apna', raw_content: content });
    __setHttpTestDoubles({
      fetch: async (url, opts) => {
        if (!String(url).startsWith('https://api.tavily.com')) return new Response('', { status: 404 });
        bodies.push(JSON.parse(opts.body));
        const results = [
          row('good-em', bulletProfile('Meera Test', [['Engineering Manager', 'apna', 'Jan 2024 to present']])),
          row('good-em-second', bulletProfile('Meera Test', [['Engineering Manager', 'apna', 'Jan 2024 to present']])),
          row('good-hr', bulletProfile('Kiran Test', [['HR Recruiter', 'apna', 'Jan 2025 to present']])),
          row('wrong', bulletProfile('Wrong Test', [['Technical Lead - I', 'Sirius Test', 'Jan 2023 to present']]), 'Wrong Test - Technical Lead - I at Sirius Test'),
          row('left', bulletProfile('Left Test', [['SDE 2', 'apna', 'Jan 2020 to Jan 2023']])),
        ];
        return new Response(JSON.stringify({ results, usage: { credits: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const job = (await api.post('/api/jobs').send({ title: 'Associate Software Engineer', company: { name: 'Apna', website: 'https://apna.co' } })).body;
    const run = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(run.status).toBe(200);
    expect(bodies.length).toBeLessThanOrEqual(7);
    expect(bodies.every((b) => b.include_domains[0] === 'linkedin.com/in' && b.include_raw_content === true && b.search_depth === 'basic' && b.max_results === 20)).toBe(true);
    const people = await getDb()('contacts').orderBy('full_name');
    expect(people.map((p) => [p.full_name, p.designation, p.employment_status, p.employment_confidence])).toEqual([['Kiran Test', 'HR Recruiter', 'current', 75], ['Meera Test', 'Engineering Manager', 'current', 75]]);
    expect(people.every((p) => p.email === null)).toBe(true); // no address is ever made up
    const sources = await getDb()('contact_sources');
    expect(sources.map((s) => s.source_url).sort()).toEqual(['https://www.linkedin.com/in/good-em', 'https://www.linkedin.com/in/good-hr']);
    for (const s of sources) expect(s.evidence_snippet).toMatch(/^Current job on LinkedIn: /);
    const notes = JSON.stringify(run.body);
    expect(notes).toContain('2 of 5 profile(s) list a current job at Apna in a relevant role');
    expect(notes).toContain('3 profile(s) not added: 1 a second profile of someone already found (same name, job and start date); 1 work history does not list this company; 1 worked there in the past, not now');
  });

  it('finding a known person again keeps their earlier evidence row unchanged and adds the new one once', async () => {
    const [companyId] = await getDb()('companies').insert({ name: 'Apna', normalized_name: 'apna', domain: 'apna.co' });
    const base = { full_name: 'Asha Test', designation: 'Senior Software Engineer', linkedin_url: URL_ };
    const source = (evidence) => ({ type: 'search_api', origin: 'search_snippet', url: URL_, evidence, fields: ['full_name', 'designation', 'linkedin_url'] });
    const old = 'Search: "Senior Software Engineer" "Apna" → Asha Test - Senior Software Engineer';
    const { id } = await contactService.upsertDiscovered(companyId, { ...base, source: source(old) });
    // Contacts saved before this change keep the score they had.
    expect(await getDb()('contacts').where({ id }).first()).toMatchObject({ employment_status: 'current', employment_confidence: 55 });
    const line = profileEvidence({ name: 'Asha Test', title: 'Senior Software Engineer', company: 'apna', start: 'Aug 2025' });
    for (let i = 0; i < 2; i++) expect((await contactService.upsertDiscovered(companyId, { ...base, source: source(line) })).id).toBe(id);
    expect((await getDb()('contact_sources').where({ contact_id: id }).orderBy('id')).map((s) => s.evidence_snippet)).toEqual([old, line]);
    expect((await getDb()('contacts').where({ id }).first()).employment_confidence).toBe(75);
  });
});

describe('Hunter and Tomba: included verification and costs', () => {
  const reply = (body) => __setHttpTestDoubles({ fetch: async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }) });
  const ask = { domain: 'acme.com', firstName: 'Asha', lastName: 'Test' };

  it('Hunter: a found email keeps its included verification', async () => {
    reply({ data: { email: 'a.test@acme.com', sources: [], verification: { status: 'accept_all' } } });
    expect(await hunter.findEmail(ask)).toMatchObject({ email_status: 'inferred', verification: { result: 'risky', provider_status: 'accept_all' } });
    reply({ data: { email: 'a.test@acme.com', verification: { status: null } } });
    expect((await hunter.findEmail(ask)).verification).toBeNull();
  });

  it('Tomba: no charge for an unknown address or a disposable check', async () => {
    reply({ data: { email: 'a.test@acme.com', verification: { status: 'unknown' } } });
    const r = await tomba.findEmail(ask);
    expect([tomba.findCost(r), r.verification]).toEqual([0, null]);
    reply({ data: { email: 'a.test@acme.com', verification: { status: 'valid' } } });
    const ok = await tomba.findEmail(ask);
    expect([tomba.findCost(ok), ok.verification.result]).toEqual([1, 'deliverable']);
    reply({ data: { email: { status: 'disposable' } } });
    const d = await tomba.verifyEmail('a@acme.com');
    expect([d.result, tomba.verifyCost(d)]).toEqual(['risky', 0]);
  });
});
