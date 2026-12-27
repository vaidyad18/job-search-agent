import fs from 'node:fs';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured } from '../src/integrations/search/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { detectAts } from '../src/integrations/ats/index.js';
import { match as oracleMatch, requisitionApiUrl, oracleRefsFromPage, normalizeRequisition } from '../src/integrations/ats/oracle.js';
import { extractJsonLdJob } from '../src/services/jobs/jsonld.js';
import { checkClaims } from '../src/services/outreach/guardrail.js';
import { buildFacts } from '../src/ai/prompts/outreach.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';
import { withHistory } from './profileHelpers.js';

const FIX = new URL('./fixtures/oracle/', import.meta.url);
const CUMMINS_HTML = fs.readFileSync(new URL('cummins-jobs-rendered.html', FIX), 'utf8');
const CUMMINS_LIVE_SHELL = fs.readFileSync(new URL('cummins-jobs-live-shell.html', FIX), 'utf8');
const REQ = JSON.parse(fs.readFileSync(new URL('requisition-2443207.json', FIX), 'utf8'));

const ORACLE_HOST = 'fa-espx-saasfaprod1.fa.ocs.oraclecloud.com';
const CUMMINS_URL = 'https://cummins.jobs/pune-ind/software-engineer/0BDB00F6E8D14C57A2ACD6CA65B816D4/job/?vs=1606&utm_source=LinkedIn.com-DE&utm_medium=Social+Media&utm_campaign=LinkedIn.com';
const ORACLE_JOB_URL = `https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1/job/2443207`;
const apiFor = (site, id = '2443207') => requisitionApiUrl({ host: ORACLE_HOST, siteNumber: site, jobId: id });

const json = (b, status = 200) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const html = (b, status = 200) => new Response(b, { status, headers: { 'content-type': 'text/html' } });

/** Fake network: exact URL → Response factory; robots.txt 404 (allowed) unless routed; anything else 404. Records URLs. */
function fakeNet(routes = {}, serp = () => []) {
  const urls = [];
  const queries = [];
  const fn = async (url, opts = {}) => {
    urls.push(url);
    if (url === 'https://google.serper.dev/search') {
      const { q } = JSON.parse(opts.body);
      queries.push(q);
      return json({ organic: serp(q) });
    }
    if (routes[url]) return routes[url]();
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
  fn.urls = urls;
  fn.queries = queries;
  return fn;
}

const CUMMINS_ROBOTS = 'User-agent: *\nDisallow: /*feed/\nDisallow: /*feeds/\nAllow: /\n'; // as served by cummins.jobs (2026-12-16)
const cumminsRoutes = (oracle = () => json(REQ)) => ({
  'https://cummins.jobs/robots.txt': () => new Response(CUMMINS_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
  [CUMMINS_URL]: () => html(CUMMINS_HTML),
  [apiFor('CX_1')]: oracle,
});

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeNet() });
  getAiProvider().configured = false; // rule-based extraction only: results come from structured data, not a model
});
afterEach(() => __setSearchConfigured(null));

describe('Oracle HCM: URL detection', () => {
  it('matches public Candidate Experience job detail URLs only', () => {
    expect(oracleMatch(ORACLE_JOB_URL)).toEqual({ host: ORACLE_HOST, siteNumber: 'CX_1', jobId: '2443207', lang: 'en' });
    expect(oracleMatch(`${ORACLE_JOB_URL}/apply?utm_source=x#top`)).toMatchObject({ jobId: '2443207', siteNumber: 'CX_1' });
    expect(oracleMatch(`https://${ORACLE_HOST}/hcmUI/CandidateExperience/fr-FR/sites/CX_1006/requisitions/preview/12345`)).toMatchObject({ siteNumber: 'CX_1006', jobId: '12345', lang: 'fr-FR' });
    expect(detectAts(ORACLE_JOB_URL).adapter.name).toBe('oracle_hcm');

    for (const u of [
      `https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1/my-profile/sign-in`, // sign-in: never touched
      `https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1006/pages/7016`, // talent community page
      `https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1/jobs`, // search page, not a job
      `https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1/job/abc`, // non-numeric id
      `https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX%3B1/job/1`, // finder injection attempt in site number
      'https://oraclecloud.com.evil.example/hcmUI/CandidateExperience/en/sites/CX_1/job/1', // look-alike host
      'https://cummins.jobs/pune-ind/software-engineer/0BDB00F6E8D14C57A2ACD6CA65B816D4/job/',
    ])
      expect([u, oracleMatch(u)]).toEqual([u, null]);
  });

  it('builds the public requisition URL with an encoded finder and refuses non-Oracle hosts', () => {
    const u = new URL(apiFor('CX_1'));
    expect(u.hostname).toBe(ORACLE_HOST);
    expect(u.pathname).toBe('/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails');
    expect(u.searchParams.get('finder')).toBe('ById;Id="2443207",siteNumber=CX_1');
    expect(() => requisitionApiUrl({ host: 'internal.local', siteNumber: 'CX_1', jobId: '1' })).toThrow(/Invalid Oracle/);
    expect(() => requisitionApiUrl({ host: ORACLE_HOST, siteNumber: 'CX_1,Id=2', jobId: '1' })).toThrow(/Invalid Oracle/);
  });

  it('finds Oracle refs on a career page only from links and the requisition id the page itself shows', () => {
    const refs = oracleRefsFromPage(CUMMINS_HTML, '2443207');
    expect(refs.map((r) => r.siteNumber)).toEqual(['CX_1', 'CX_1006']);
    expect(oracleRefsFromPage(CUMMINS_HTML, null)).toEqual([]);
    expect(oracleRefsFromPage(CUMMINS_HTML, 'abc')).toEqual([]);
    expect(oracleRefsFromPage('<a href="https://evil.example/?u=oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1">x</a>', '1')).toEqual([]);
  });
});

describe('Oracle HCM: extraction', () => {
  it('extracts a direct Oracle job URL from the public requisition API (External* fields only)', async () => {
    const net = fakeNet({ [apiFor('CX_1')]: () => json(REQ) });
    __setHttpTestDoubles({ fetch: net });
    const res = await api.post('/api/jobs/extract').send({ url: ORACLE_JOB_URL });
    expect(res.status).toBe(200);
    const d = res.body.draft;
    expect(d.title).toBe('Software Engineer');
    expect(d).toMatchObject({ location: 'Pune, Maharashtra, India', employment_type: 'full_time', workplace_type: 'onsite', job_url: ORACLE_JOB_URL, ats_job_id: '2443207' });
    expect(d.description).toMatch(/Key Responsibilities:/);
    expect(d.qualifications[0]).toMatch(/^Competencies: Security & Compliance Principles/);
    expect(d.qualifications.some((q) => /^Education, Licenses, Certifications:/.test(q))).toBe(true);
    // The tenant copied the qualifications text into ExternalResponsibilitiesStr — it must not be shown as responsibilities.
    expect(d.responsibilities.join(' ')).not.toMatch(/Competencies:/);
    expect(d.field_meta.title).toMatchObject({ status: 'explicit', source: 'oracle_hcm' });
    expect(d.field_meta.qualifications.source).toBe('oracle_hcm');
    // The API doesn't name the employer: company is left for the user, never guessed.
    expect(d.company.name).toBeNull();
    expect(d.field_meta.company_name.status).toBe('not_found');
    expect(res.body.warnings.join(' ')).toMatch(/Company name not found/);
    // Stored source_type stays within the existing enum (no migration); real provenance is kept.
    expect(d.source_type).toBe('html');
    expect(d.raw_extraction.source).toBe('oracle_hcm');
    expect(d.raw_extraction.steps[0]).toMatchObject({ step: 'ats_oracle_hcm', status: 'ok' });
    // Internal-only fields never leak into the draft.
    expect(JSON.stringify(res.body)).not.toMatch(/INTERNAL_ONLY_SENTINEL/);
    // Only the official API was called; the sign-in page was never requested.
    expect(net.urls.every((u) => !/sign-in/.test(u))).toBe(true);

    const saved = await api.post('/api/jobs').send({ ...d, company: { name: 'Example Employer' } });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ source_type: 'html', job_url: ORACLE_JOB_URL, title: 'Software Engineer' });
  });

  it('keeps missing fields empty instead of inventing them', () => {
    const job = normalizeRequisition({ Id: '7', Title: 'Data Analyst', ExternalDescriptionStr: '<p>Analyse sales data and build weekly dashboards for the operations team.</p>' }, { host: ORACLE_HOST, siteNumber: 'CX_1', jobId: '7' });
    expect(job).toMatchObject({ title: 'Data Analyst', company_name: null, location: null, department: null, employment_type: null, workplace_type: null, responsibilities_hint: [], qualifications_hint: [] });
    expect(job.description).toBe('Analyse sales data and build weekly dashboards for the operations team.');
    // Unknown schedule wording is not mapped to a guess.
    expect(normalizeRequisition({ Id: '7', Title: 'X', JobSchedule: 'Rotational' }, { host: ORACLE_HOST, siteNumber: 'CX_1', jobId: '7' }).employment_type).toBeNull();
  });

  it('returns a recoverable error with partial details when the Oracle API answers with an invalid payload', async () => {
    const shell = '<html><head><title>Careers</title></head><body><div id="app"></div><script src="app.js"></script></body></html>';
    for (const bad of [() => json('<html>not json</html>'), () => json({ unexpected: true }), () => json({ items: [] }), () => json({ message: 'boom' }, 500)]) {
      __setHttpTestDoubles({ fetch: fakeNet({ [apiFor('CX_1')]: bad, [ORACLE_JOB_URL]: () => html(shell) }) });
      const res = await api.post('/api/jobs/extract').send({ url: ORACLE_JOB_URL });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('PASTE_REQUIRED');
      expect(res.body.error.details.partial.job_url).toBe(ORACLE_JOB_URL);
      expect(res.body.error.details.steps[0].step).toBe('ats_oracle_hcm');
    }
  });

  it('handles network failures and a job that no longer exists', async () => {
    __setHttpTestDoubles({
      fetch: async (url) => {
        if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
        throw new TypeError('fetch failed: ECONNRESET');
      },
    });
    let res = await api.post('/api/jobs/extract').send({ url: ORACLE_JOB_URL });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/Could not fetch the page/);

    __setHttpTestDoubles({ fetch: fakeNet({}) }); // API 404 → closed/unknown job, page 404 too
    res = await api.post('/api/jobs/extract').send({ url: ORACLE_JOB_URL });
    expect(res.status).toBe(422);
  });

  it('enforces the SSRF guard for Oracle hosts', async () => {
    const net = fakeNet({ [apiFor('CX_1')]: () => json(REQ) });
    __setHttpTestDoubles({ resolve: async (h) => (h === ORACLE_HOST ? ['10.0.0.5'] : ['93.184.216.34']), fetch: net });
    const res = await api.post('/api/jobs/extract').send({ url: ORACLE_JOB_URL });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_URL');
    expect(net.urls.some((u) => u.includes(ORACLE_HOST))).toBe(false);
  });
});

describe('Cummins regression: browser-rendered .jobs markup (JSON-LD + Oracle links)', () => {
  it('extracts the posting from the page JSON-LD and the matching public Oracle requisition', async () => {
    const net = fakeNet(cumminsRoutes());
    __setHttpTestDoubles({ fetch: net });
    const res = await api.post('/api/jobs/extract').send({ url: CUMMINS_URL });
    expect(res.status).toBe(200);
    const d = res.body.draft;
    expect(d.title).toBe('Software Engineer');
    expect(d.company.name).toBe('Cummins Inc.');
    expect(d.location).toBe('Pune, IND');
    expect(d.job_url).toBe(CUMMINS_URL); // the URL the user gave is preserved as-is
    expect(d.description).toMatch(/^Job Summary:/);
    expect(d.description).toMatch(/Key Responsibilities:/);
    expect(d.department).toBeNull(); // was "[object Object]" (O*NET CategoryCode objects)
    expect(d.workplace_type).toBe('onsite');
    expect(d.qualifications.length).toBeGreaterThan(2);
    expect(d.responsibilities.length).toBeGreaterThan(2);
    expect(d.experience_text || d.qualifications.join(' ')).toMatch(/Experience/);
    // Provenance per field
    expect(d.field_meta.title.source).toBe('jsonld');
    expect(d.field_meta.company_name.source).toBe('jsonld');
    expect(d.field_meta.workplace_type.source).toBe('oracle_hcm');
    expect(d.field_meta.qualifications.source).toBe('oracle_hcm');
    // The two sources disagree on employment type: kept from the page, flagged with low confidence, surfaced to the user.
    expect(d.employment_type).toBe('internship');
    expect(d.field_meta.employment_type.confidence).toBeLessThan(0.5);
    expect(res.body.warnings.join(' ')).toMatch(/Sources disagree on employment type: internship \(job page\) vs full time \(Oracle HCM\)/);
    expect(d.source_type).toBe('jsonld');
    expect(d.raw_extraction.steps.map((s) => `${s.step}:${s.status}`)).toEqual(['jsonld:ok', 'ats_oracle_hcm:ok', 'ai_structuring:skipped']);
    expect(JSON.stringify(res.body)).not.toMatch(/INTERNAL_ONLY_SENTINEL/);
    // robots.txt was consulted; the apply redirect and Oracle sign-in pages were never requested.
    expect(net.urls).toContain('https://cummins.jobs/robots.txt');
    expect(net.urls.some((u) => /jobsyn|sign-in|pages\/7016/.test(u))).toBe(false);

    const { company, ...draft } = d;
    const saved = await api.post('/api/jobs').send({ ...draft, company });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ title: 'Software Engineer', company_name: 'Cummins Inc.', source_type: 'jsonld' });
  });

  it('still extracts from JSON-LD when the Oracle API is unreachable or the requisition does not match', async () => {
    __setHttpTestDoubles({ fetch: fakeNet(cumminsRoutes(() => json({ message: 'denied' }, 403))) });
    let res = await api.post('/api/jobs/extract').send({ url: CUMMINS_URL });
    expect(res.status).toBe(200);
    expect(res.body.draft).toMatchObject({ title: 'Software Engineer', company: { name: 'Cummins Inc.' } });
    expect(res.body.draft.field_meta.workplace_type.source).not.toBe('oracle_hcm');
    expect(res.body.draft.qualifications.join(' ')).not.toMatch(/^Competencies: Security/);
    expect(res.body.draft.raw_extraction.steps.find((s) => s.step === 'ats_oracle_hcm').status).toBe('error');

    const other = { ...REQ, items: [{ ...REQ.items[0], Title: 'Accountant' }] };
    __setHttpTestDoubles({ fetch: fakeNet(cumminsRoutes(() => json(other))) });
    res = await api.post('/api/jobs/extract').send({ url: CUMMINS_URL });
    expect(res.status).toBe(200);
    expect(res.body.draft.field_meta.workplace_type.source).not.toBe('oracle_hcm');
    expect(res.body.draft.raw_extraction.steps.filter((s) => s.step === 'ats_oracle_hcm').every((s) => s.status === 'not_found')).toBe(true);
  });

  it('JSON-LD: CategoryCode objects never become "[object Object]"', () => {
    const ld = extractJsonLdJob(CUMMINS_HTML, CUMMINS_URL);
    expect(ld.department).toBeNull();
    expect(ld.raw.identifier).toBe('2443207');
  });
});

describe('Cummins regression: the exact URL as a plain HTTP client receives it', () => {
  it('runs the Oracle bridge and explains why it cannot match (JavaScript-only page shell)', async () => {
    const net = fakeNet({ 'https://cummins.jobs/robots.txt': () => new Response(CUMMINS_ROBOTS), [CUMMINS_URL]: () => html(CUMMINS_LIVE_SHELL) });
    __setHttpTestDoubles({ fetch: net });
    const res = await api.post('/api/jobs/extract').send({ url: CUMMINS_URL });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PASTE_REQUIRED');
    expect(res.body.error.message).toMatch(/loaded by JavaScript in the browser/);
    const steps = res.body.error.details.steps;
    expect(steps.map((x) => `${x.step}:${x.status}`)).toEqual(['jsonld:not_found', 'html:weak', 'page_rendering:requires_javascript', 'oracle_bridge:not_found']);
    expect(steps.find((x) => x.step === 'oracle_bridge').note).toMatch(/no Oracle HCM link or requisition ID/);
    // The site's own <title> ("Jobs | Cummins") is not offered as the job title; only the URL the user gave is kept.
    expect(res.body.error.details.partial).toEqual({ job_url: CUMMINS_URL });
    // Nothing is looked up on Oracle without a link and requisition ID from the page — no hardcoded mapping.
    expect(net.urls.some((u) => u.includes('oraclecloud.com'))).toBe(false);
    expect(net.urls).toEqual(['https://cummins.jobs/robots.txt', CUMMINS_URL]);
  });

  it('bridges a plain HTML page (no JSON-LD) that shows an Oracle link and a labelled requisition ID', async () => {
    const page = `<html><head><title>Careers</title></head><body><main><h1>Software Engineer</h1><p>ReqID: 2443207</p>
      <a href="https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1/my-profile/sign-in">Already applied?</a></main></body></html>`;
    const net = fakeNet({ 'https://careers.example.org/jobs/abc': () => html(page), [apiFor('CX_1')]: () => json(REQ) });
    __setHttpTestDoubles({ fetch: net });
    const res = await api.post('/api/jobs/extract').send({ url: 'https://careers.example.org/jobs/abc' });
    expect(res.status).toBe(200);
    const d = res.body.draft;
    expect(d.raw_extraction.steps.map((x) => `${x.step}:${x.status}`)).toEqual(['jsonld:not_found', 'html:weak', 'ats_oracle_hcm:ok', 'ai_structuring:skipped']);
    expect(d.description).toMatch(/Key Responsibilities:/);
    expect(d.field_meta.workplace_type.source).toBe('oracle_hcm');
    expect(d.field_meta.qualifications.source).toBe('oracle_hcm');
    expect(JSON.stringify(res.body)).not.toMatch(/INTERNAL_ONLY_SENTINEL/);
    expect(net.urls.some((u) => /sign-in/.test(u))).toBe(false); // the link only identifies the site; it is never opened
  });

  it('explains a bridge failure when the page links to Oracle but shows no requisition ID', async () => {
    const page = `<html><body><h1>Software Engineer</h1><a href="https://${ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1/my-profile/sign-in">x</a></body></html>`;
    __setHttpTestDoubles({ fetch: fakeNet({ 'https://careers.example.org/jobs/def': () => html(page) }) });
    const res = await api.post('/api/jobs/extract').send({ url: 'https://careers.example.org/jobs/def' });
    expect(res.status).toBe(422);
    expect(res.body.error.details.steps.find((x) => x.step === 'oracle_bridge').note).toMatch(/no requisition ID/);
  });
});

describe('JD-optional jobs', () => {
  it('saves a job from company + title only, without inventing skills or requirements', async () => {
    const res = await api.post('/api/jobs').send({ title: 'Senior Backend Engineer', company: { name: 'Acme' } });
    expect(res.status).toBe(201);
    const j = res.body;
    expect(j).toMatchObject({ title: 'Senior Backend Engineer', company_name: 'Acme', description: null, required_skills: [], qualifications: [], responsibilities: [] });
    // Classified from the title only, marked as inferred so the UI shows it as a guess
    expect(j).toMatchObject({ seniority_level: 'senior', job_category: 'backend' });
    expect(j.field_meta.job_category).toMatchObject({ status: 'inferred', source: 'title' });
  });

  it('saves a job with company + title + URL + location but no JD', async () => {
    const res = await api.post('/api/jobs').send({ title: 'Software Engineer', company: { name: 'Cummins Inc.' }, job_url: CUMMINS_URL, location: 'Pune' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ job_url: CUMMINS_URL, location: 'Pune', description: null });
    // the same URL is still de-duplicated
    const dup = await api.post('/api/jobs').send({ title: 'Software Engineer', company: { name: 'Cummins Inc.' }, job_url: CUMMINS_URL });
    expect(dup.status).toBe(409);
  });

  it('returns partial details on extraction failure so the job can be saved with basic details', async () => {
    const page = '<html><head><title>Platform Engineer | Initech Careers</title></head><body><div id="root"></div></body></html>';
    __setHttpTestDoubles({ fetch: fakeNet({ 'https://careers.initech.example/jobs/9': () => html(page) }) });
    const res = await api.post('/api/jobs/extract').send({ url: 'https://careers.initech.example/jobs/9' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PASTE_REQUIRED');
    expect(res.body.error.details.partial).toMatchObject({ job_url: 'https://careers.initech.example/jobs/9' });
  });

  it('adds a JD later: fills empty and title-inferred fields, keeps what the user entered', async () => {
    const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', company: { name: 'Acme' }, location: 'Remote (India)' });
    expect(job.job_category).toBe('backend');
    const jd = 'About the role\nWe are hiring a Backend Engineer to build payment APIs.\n\nRequirements:\n- 3+ years of experience with Go and PostgreSQL\n- Experience running services on Kubernetes\n\nLocation: Bengaluru, India';
    let res = await api.post(`/api/jobs/${job.id}/description`).send({ description: jd });
    expect(res.status).toBe(200);
    const j = res.body.job;
    expect(j.description).toBe(jd);
    expect(j.original_description).toBe(jd);
    expect(j.title).toBe('Backend Engineer');
    expect(j.location).toBe('Remote (India)'); // user-entered value kept
    expect(j.required_skills).toEqual(expect.arrayContaining(['Go', 'PostgreSQL', 'Kubernetes']));
    expect(j.experience_min).toBe(3);
    expect(j.field_meta.required_skills.source).toBe('jd_keywords');

    res = await api.post(`/api/jobs/${job.id}/description`).send({ description: 'too short' });
    expect(res.status).toBe(400);
  });
});

describe('discovery without a JD', () => {
  it('searches by company and role, prioritising managers, leads and recruiters', async () => {
    __setSearchConfigured(true);
    const serp = (q) => {
      if (q.includes('"Engineering Manager"')) return [withHistory({ title: 'Asha Iyer - Engineering Manager - Acme | LinkedIn', link: 'https://www.linkedin.com/in/asha-iyer', snippet: 'Engineering Manager at Acme' })];
      if (q.includes('"Technical Recruiter"')) return [withHistory({ title: 'Neha Rao - Technical Recruiter - Acme | LinkedIn', link: 'https://www.linkedin.com/in/neha-rao', snippet: 'Technical Recruiter at Acme, hiring software engineers' })];
      return [];
    };
    const net = fakeNet({}, serp);
    __setHttpTestDoubles({ fetch: net });
    const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', company: { name: 'Acme', website: 'https://acme.com' } });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['job_posting', 'linkedin_search'], ai_rank: false });
    expect(res.status).toBe(200);
    const jp = res.body.results.find((r) => r.source === 'job_posting');
    expect(jp).toMatchObject({ status: 'ok', found: 0 });
    expect(jp.notes[0]).toMatch(/No job description saved/);
    expect(net.queries.slice(0, 5)).toContain('site:linkedin.com/in "Technical Recruiter" "Acme"');
    const names = res.body.contacts.linked.map((c) => c.full_name);
    expect(names).toEqual(expect.arrayContaining(['Asha Iyer', 'Neha Rao']));
    // No skill-based reasons are invented when the job has no skills.
    for (const c of res.body.contacts.linked) expect(c.relevance_reason).not.toMatch(/mentions/);
  });
});

describe('outreach without a JD', () => {
  async function seedNoJd() {
    const { contact } = await seedOutreach();
    const { body: job } = await api.post('/api/jobs').send({ title: 'Platform Engineer', company: { name: 'Acme' }, job_url: 'https://acme.com/jobs/77' });
    await api.post(`/api/jobs/${job.id}/contacts`).send({ contact_id: contact.id });
    return { job, contact };
  }

  it('writes a generic but personal referral request from profile + role + company only', async () => {
    const { job, contact } = await seedNoJd();
    const ai = getAiProvider();
    ai.enqueue({
      subject: 'Platform Engineer role at Acme',
      body: 'Hi Priya,\n\nI am interested in the Platform Engineer opening at Acme. During my internship at Globex I built REST APIs serving 10k daily users with Node.js.\n\nWould you be open to referring me, or pointing me to the right person?\n\nThanks,\nJane',
      claims: [{ text: 'Internship at Globex building REST APIs', source: 'profile', ref: 'P3' }],
    });
    const res = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'referral_request' });
    expect(res.status).toBe(201);
    const prompt = ai.calls[0].prompt;
    expect(prompt).toMatch(/JOB \(J\) — only the company, role and link are known; there is NO job description/);
    expect(prompt).toMatch(/NO JOB DESCRIPTION IS AVAILABLE/);
    expect(prompt).not.toMatch(/Description excerpt/);
    expect(prompt).toMatch(/CANDIDATE \(P\) — from the candidate's own profile/);
    expect(res.body.status).toBe('draft');
    expect(res.body.open_claims).toBe(0);
    // Never sent automatically
    expect(res.body.sent_at ?? null).toBeNull();
  });

  it('flags claims about unknown requirements and blocks approval', async () => {
    const { job, contact } = await seedNoJd();
    getAiProvider().enqueue({
      subject: 'Platform Engineer at Acme',
      body: 'Hi Priya,\n\nMy Node.js work matches your requirements for the Platform Engineer role, and I have deep Kubernetes experience. I am a perfect fit.\n\nThanks,\nJane',
      claims: [],
    });
    let res = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'referral_request' });
    expect(res.status).toBe(201);
    const flagged = res.body.claims.filter((c) => c.status === 'unsupported').map((c) => c.claim_text).join(' | ');
    expect(flagged).toMatch(/no job description is saved/);
    expect(flagged).toMatch(/Kubernetes, which isn't in your profile/);
    res = await api.post(`/api/outreach/${res.body.id}/approve`);
    expect(res.body.error.code).toBe('UNSUPPORTED_CLAIMS');
  });

  it('only flags requirement references when the JD is missing', () => {
    const profile = { basics: { full_name: 'Jane' }, skills: [], experiences: [], projects: [], education: [], achievements: [] };
    const base = { company_name: 'Acme', title: 'Engineer', required_skills: [], nice_to_have_skills: [] };
    const contact = { full_name: 'Priya' };
    const body = 'Hi Priya, my experience matches the requirements listed in the job description. Jane';
    const noJd = checkClaims({ body, facts: buildFacts({ profile, job: base, contact }) });
    expect(noJd.some((c) => c.status === 'unsupported' && /no job description/.test(c.claim_text))).toBe(true);
    const withJd = checkClaims({ body, facts: buildFacts({ profile, job: { ...base, description: 'Build and operate the payments platform; on-call rotation; Go services.' }, contact }) });
    expect(withJd.some((c) => /no job description/.test(c.claim_text))).toBe(false);
  });

  it('uses the JD once it is added', async () => {
    const { job, contact } = await seedNoJd();
    await api.post(`/api/jobs/${job.id}/description`).send({ description: 'We need a Platform Engineer to run our Node.js services on Kubernetes and improve deploys.' });
    const ai = getAiProvider();
    ai.enqueue(goodDraft);
    const res = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    expect(res.status).toBe(201);
    expect(ai.calls[0].prompt).toMatch(/Description excerpt: We need a Platform Engineer/);
    expect(ai.calls[0].prompt).not.toMatch(/NO JOB DESCRIPTION IS AVAILABLE/);
  });

  it('campaign prepare works without a JD and reports it', async () => {
    const { job, contact } = await seedNoJd();
    getAiProvider().enqueue(goodDraft);
    const res = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [contact.id], channels: { email: true, linkedin: false } });
    expect(res.status).toBe(200);
    expect(res.body.jd_missing).toBe(true);
    expect(res.body.prepared[0].email).toBe('drafted');
  });
});
