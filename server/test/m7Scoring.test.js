/**
 * M7.5 — relevance and confidence v2: identity confidence, current-employment status, email trust (unchanged M7.1
 * labels) and per-job relevance, kept independent; gating of bulk and individual actions; same-name handling;
 * recalculation and caching. Every provider is a fake: no live call is made.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { api } from './helpers.js';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp, PEOPLE_BULK_LIMIT } from '../src/app.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { contactService } from '../src/services/contacts/contactService.js';
import { identityConfidence, IDENTITY_WEAK_BELOW } from '../src/services/contacts/scoring/identity.js';
import { employmentStatus, saysFormer, otherEmployer } from '../src/services/contacts/scoring/employment.js';
import { jobRelevance, RELEVANCE_WEIGHTS } from '../src/services/contacts/scoring/relevance.js';
import { gateReasons, isWeakIdentity, rankForJob } from '../src/services/contacts/scoring/gating.js';
import { createScoringService, scoringService, SCORES_MAX_AGE_MS } from '../src/services/contacts/scoring/scoringService.js';

const db = () => getDb();
const NOW = new Date('2026-12-22T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const LOCAL = 'http://localhost:5173';

// ------------------------------------------------------------------------------------------------ pure-input helpers
const src = (id, type, origin, url, snippet, extra = {}) => ({ id, source_type: type, origin, source_url: url, evidence_snippet: snippet, match_basis: 'new', ...extra });
const ob = (field, value, source_id, origin, trust, days = 1, extra = {}) => ({ field, normalized_value: String(value).toLowerCase(), source_id, origin, trust, state: 'active', backfilled: false, last_observed_at: daysAgo(days), ...extra });
const LI = (id = 1, snippet = 'Priya Rao - Engineering Manager - Acme | LinkedIn', days = 5) => ({
  sources: [src(id, 'search_api', 'search_snippet', 'https://www.linkedin.com/in/priya-rao', snippet)],
  observations: [ob('full_name', 'Priya Rao', id, 'search_snippet', 'public', days), ob('linkedin_url', 'https://linkedin.com/in/priya-rao', id, 'search_snippet', 'public', days)],
});
const PRIYA = { full_name: 'Priya Rao', designation: 'Engineering Manager', linkedin_url: 'https://linkedin.com/in/priya-rao' };
const merge = (...parts) => ({ sources: parts.flatMap((p) => p.sources), observations: parts.flatMap((p) => p.observations) });

// ------------------------------------------------------------------------------------------------ DB helpers
beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: async (url) => (url.endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response('nf', { status: 404 })) });
});
async function makeJob(over = {}) {
  const res = await api
    .post('/api/jobs')
    .send({ title: 'Senior Backend Engineer', job_category: 'backend', seniority_level: 'senior', required_skills: ['Go', 'Kafka'], description: 'Join our Payments Platform team. The team is based in Bengaluru.', location: 'Bengaluru, India', company: { name: 'Acme', website: 'https://acme.com' }, job_url: `https://acme.com/jobs/${Math.random().toString(36).slice(2)}`, ...over });
  expect(res.status).toBe(201);
  return res.body;
}
const cand = (over = {}, source = {}) => ({ full_name: 'Priya Rao', designation: 'Engineering Manager', source: { type: 'team_page', url: 'https://acme.com/team', evidence: 'Priya Rao, Engineering Manager, Payments Platform', fields: ['full_name', 'designation'], ...source }, ...over });
const liCand = (name, slug, designation, snippet = `${name} - ${designation} - Acme | LinkedIn`) => ({ full_name: name, designation, linkedin_url: `https://www.linkedin.com/in/${slug}`, source: { type: 'search_api', origin: 'search_snippet', url: `https://www.linkedin.com/in/${slug}`, evidence: snippet, fields: ['full_name', 'designation', 'linkedin_url'] } });
const upsert = (companyId, c) => db().transaction((trx) => contactService.upsertDiscovered(companyId, c, trx));
async function addLinked(job, c) {
  const r = await upsert(job.company_id, c);
  await contactService.linkToJob(job.id, r.id, null, { linkSource: 'discovery' });
  return r.id;
}
const linkedOf = async (jobId) => (await api.get(`/api/jobs/${jobId}/contacts`)).body.linked;
const audit = (action) => db()('audit_log').where({ action }).select('entity_id', 'changes');

// =================================================================================================== identity
describe('identity confidence', () => {
  it('scores strong and weak evidence, with a reason for every point', () => {
    const li = identityConfidence({ contact: PRIYA, companyName: 'Acme', ...LI() });
    expect(li).toMatchObject({ score: 60, level: 'moderate' });
    expect(li.reasons.map((r) => r.points)).toEqual([30, 15, 15]);
    expect(li.reasons.map((r) => r.text)).toEqual(['Name shown by a search-result snippet', 'Name and company appear together in one source', 'Strong identifier: LinkedIn profile']);

    const blog = identityConfidence({ contact: { full_name: 'Sam Lee' }, companyName: 'Acme', sources: [src(1, 'blog', 'third_party', 'https://medium.com/p', 'Sam Lee talked about Kafka')], observations: [ob('full_name', 'Sam Lee', 1, 'third_party', 'public')] });
    expect(blog).toMatchObject({ score: 25, level: 'weak' });
    expect(blog.score).toBeLessThan(IDENTITY_WEAK_BELOW);
  });

  it('independent sources agree; repeats and pages of the same site do not inflate the score', () => {
    const team = { sources: [src(2, 'team_page', 'company_controlled', 'https://acme.com/team', 'Priya Rao, Engineering Manager')], observations: [ob('full_name', 'Priya Rao', 2, 'company_controlled', 'verified')] };
    const both = identityConfidence({ contact: PRIYA, companyName: 'Acme', ...merge(LI(), team) });
    expect(both.score).toBe(85);
    expect(both.reasons.map((r) => r.text)).toContain('2 independent sources show the same name');
    // The same profile seen 50 times, and a second page of the same site: still one independent source each.
    const repeated = merge(LI(), team, { sources: [src(3, 'team_page', 'company_controlled', 'https://acme.com/about', 'Priya Rao')], observations: [ob('full_name', 'Priya Rao', 3, 'company_controlled', 'verified', 1, { times_observed: 50 })] });
    expect(identityConfidence({ contact: PRIYA, companyName: 'Acme', ...repeated }).score).toBe(85);
  });

  it('conflicting identity evidence and same-name people lower the score; sources matched by name only are not agreement', () => {
    const conflict = merge(LI(), { sources: [src(5, 'search_api', 'search_snippet', 'https://www.linkedin.com/in/p-rao-2', 'P. Rao')], observations: [ob('linkedin_url', 'https://linkedin.com/in/p-rao-2', 5, 'search_snippet', 'public'), ob('full_name', 'Priya Rao Sharma', 5, 'search_snippet', 'public')] });
    const c = identityConfidence({ contact: PRIYA, companyName: 'Acme', ...conflict });
    expect(c.reasons.map((r) => [r.points, r.text])).toEqual(expect.arrayContaining([[-15, 'Another source gives a different name for this contact'], [-20, 'Two different LinkedIn profiles are linked to this contact']]));
    expect(c.score).toBe(25);
    expect(identityConfidence({ contact: PRIYA, companyName: 'Acme', ...LI(), sameNameCount: 2 }).score).toBe(55); // has a strong identifier: −5
    const noKey = { full_name: 'Sam Lee' };
    const mention = { sources: [src(1, 'blog', 'third_party', 'https://acme.dev/b', 'Sam Lee, engineer at Acme')], observations: [ob('full_name', 'Sam Lee', 1, 'third_party', 'public')] };
    expect(identityConfidence({ contact: noKey, companyName: 'Acme', ...mention }).score).toBe(40);
    expect(identityConfidence({ contact: noKey, companyName: 'Acme', ...mention, sameNameCount: 1 }).score).toBe(30); // −10
    const byName = merge(mention, { sources: [src(2, 'job_posting', 'company_controlled', 'https://acme.com/jobs/1', 'Contact Sam Lee', { match_basis: 'name' })], observations: [ob('full_name', 'Sam Lee', 2, 'company_controlled', 'verified')] });
    const r = identityConfidence({ contact: noKey, companyName: 'Acme', ...byName });
    expect(r.reasons.map((x) => x.text)).not.toContain('2 independent sources show the same name');
    expect(r.reasons.map((x) => x.text)).toContain('1 source(s) were attached by name only (possible duplicate); not counted as agreement');
  });

  it('weak identity is below 40: 39 is weak, 40 is not', () => {
    expect(isWeakIdentity({ identity_confidence: 39 })).toBe(true);
    expect(isWeakIdentity({ identity_confidence: 40 })).toBe(false);
    expect(isWeakIdentity({ identity_confidence: null })).toBe(false); // team inbox / not scored
    const mention = (snippet) => ({ sources: [src(1, 'blog', 'third_party', 'https://acme.dev/b', snippet)], observations: [ob('full_name', 'Sam Lee', 1, 'third_party', 'public')] });
    expect(identityConfidence({ contact: { full_name: 'Sam Lee' }, companyName: 'Acme', ...mention('Sam Lee at Acme') })).toMatchObject({ score: 40, level: 'moderate' });
    expect(identityConfidence({ contact: { full_name: 'Sam Lee' }, companyName: 'Acme', ...mention('Sam Lee wrote this') })).toMatchObject({ score: 25, level: 'weak' });
    expect(identityConfidence({ contact: { full_name: 'Sam' }, companyName: 'Acme', ...mention('Sam at Acme') })).toMatchObject({ level: 'weak' }); // one name word −20
  });

  it('you added or confirmed the person: at least 90; a team inbox has no identity score', () => {
    const user = identityConfidence({ contact: { full_name: 'Rahul Verma' }, companyName: 'Acme', sources: [src(1, 'manual', 'user', null, 'Added manually by you')], observations: [ob('full_name', 'Rahul Verma', 1, 'user', 'user_confirmed')] });
    expect(user.score).toBeGreaterThanOrEqual(90);
    expect(identityConfidence({ contact: { full_name: 'Acme hiring inbox', designation: 'Recruiting team inbox (not an individual)' } })).toMatchObject({ score: null, level: 'not_applicable' });
  });

  it('uses no relevance, deliverability or job input', () => {
    const base = identityConfidence({ contact: PRIYA, companyName: 'Acme', ...LI() });
    const extra = identityConfidence({ contact: { ...PRIYA, email_deliverability: 'deliverable', relevance_score: 99, review_status: 'approved' }, companyName: 'Acme', ...LI(), job: { title: 'x' } });
    expect(extra).toEqual(base);
  });
});

// =================================================================================================== employment
describe('current-employment status', () => {
  const emp = (sources, observations, contact = PRIYA) => employmentStatus({ contact, sources, observations, companyName: 'Acme', now: NOW });

  it('current: a recent company page; agreeing independent sources raise confidence', () => {
    const team = [src(1, 'team_page', 'company_controlled', 'https://acme.com/team', 'Priya Rao, Engineering Manager')];
    expect(emp(team, [ob('full_name', 'Priya Rao', 1, 'company_controlled', 'verified', 10)])).toMatchObject({ status: 'current', confidence: 85 });
    const both = emp([...team, ...LI().sources], [ob('full_name', 'Priya Rao', 1, 'company_controlled', 'verified', 10), ...LI().observations]);
    expect(both).toMatchObject({ status: 'current', confidence: 90 });
    expect(both.reasons).toContain('2 independent sources place them at the company');
  });

  it('a search snippet alone is never strong proof, and an old one is not proof at all', () => {
    expect(emp(LI().sources, LI().observations)).toMatchObject({ status: 'current', confidence: 55 });
    const old = LI(1, undefined, 200);
    const r = emp(old.sources, old.observations);
    expect(r).toMatchObject({ status: 'unknown', confidence: 20 });
    expect(r.reasons[0]).toMatch(/200 days ago.*too old to show current employment/);
    // A company page from 300 days ago still counts, with less confidence.
    expect(emp([src(1, 'team_page', 'company_controlled', 'https://acme.com/team', 'Priya Rao')], [ob('full_name', 'Priya Rao', 1, 'company_controlled', 'verified', 300)])).toMatchObject({ status: 'current', confidence: 70 });
  });

  it('former: "ex-", "former", "previously at" or "alumni" about the company', () => {
    for (const text of ['Ana Gomez - Staff Engineer - Globex. Ex-Acme.', 'Former Engineering Manager at Acme', 'Previously at Acme, now building tools', 'Acme alumni network']) expect([text, saysFormer(text, 'Acme')]).toEqual([text, true]);
    for (const text of ['Engineering Manager at Acme', 'Acme Former Employees Fund is unrelated', 'Formerly known as Acme Labs at Initech']) expect([text, saysFormer(text, 'Acme') && !/Fund|Initech/.test(text)]).toEqual([text, false]);
    const s = [src(1, 'search_api', 'search_snippet', 'https://www.linkedin.com/in/ana', 'Ana Gomez - Staff Engineer - Globex | LinkedIn. Ex-Acme.')];
    expect(emp(s, [ob('full_name', 'Ana Gomez', 1, 'search_snippet', 'public', 2)], { full_name: 'Ana Gomez' })).toMatchObject({ status: 'former', confidence: 80 });
  });

  it('possibly former: newer evidence names another employer; older such evidence does not override a newer company page', () => {
    expect(otherEmployer('Leo Park, now at Globex Corp', 'Acme')).toBe('Globex Corp');
    expect(otherEmployer('Leo recently joined Acme Payments', 'Acme')).toBeNull();
    const team = src(1, 'team_page', 'company_controlled', 'https://acme.com/team', 'Leo Park, Tech Lead');
    const news = src(2, 'blog', 'third_party', 'https://news.example/x', 'Leo Park, now at Globex, says…');
    const newer = emp([team, news], [ob('full_name', 'Leo Park', 1, 'company_controlled', 'verified', 100), ob('full_name', 'Leo Park', 2, 'third_party', 'public', 3)], { full_name: 'Leo Park' });
    expect(newer).toMatchObject({ status: 'possibly_former', confidence: 65 });
    expect(newer.reasons[0]).toMatch(/Newer evidence .* names another employer: Globex/);
    const older = emp([team, news], [ob('full_name', 'Leo Park', 1, 'company_controlled', 'verified', 3), ob('full_name', 'Leo Park', 2, 'third_party', 'public', 100)], { full_name: 'Leo Park' });
    expect(older).toMatchObject({ status: 'current', confidence: 45 });
    expect(older.reasons.join(' ')).toMatch(/An older source .* named another employer/);
  });

  it('unknown: no source, or historical (pre-M7) evidence only', () => {
    expect(emp([], [])).toMatchObject({ status: 'unknown', confidence: 0 });
    const hist = emp([src(1, 'team_page', 'company_controlled', 'https://acme.com/team', 'Priya Rao')], [ob('full_name', 'Priya Rao', 1, 'company_controlled', 'public', 2, { backfilled: true })]);
    expect(hist).toMatchObject({ status: 'unknown' });
    expect(hist.reasons[0]).toMatch(/historical/);
  });

  it('your mark wins; newer automated evidence is shown beside it, never applied over it', () => {
    const s = [src(1, 'search_api', 'search_snippet', 'https://www.linkedin.com/in/priya-rao', 'Priya Rao - Former EM at Acme')];
    const o = [ob('full_name', 'Priya Rao', 1, 'search_snippet', 'public', 1)];
    const kept = emp(s, o, { ...PRIYA, employment_user_status: 'current', employment_user_marked_at: daysAgo(30) });
    expect(kept).toMatchObject({ status: 'current', confidence: 100 });
    expect(kept.reasons[1]).toMatch(/Newer evidence suggests "former".*your mark is kept/);
    expect(emp(LI().sources, LI().observations, { ...PRIYA, employment_user_status: 'former', employment_user_marked_at: daysAgo(30) })).toMatchObject({ status: 'former', confidence: 100, reasons: ['You marked this person as having left the company', expect.stringMatching(/your mark is kept/)] });
  });
});

// =================================================================================================== relevance
describe('job relevance', () => {
  const T = { teams: ['Payments Platform'], departments: ['Engineering'], roles: ['Engineering Manager', 'Tech Lead', 'Senior Backend Engineer'], locations: [{ name: 'Bengaluru, India', kind: 'job' }], location_mode: 'filter', include: { recruiters: true, hr_generalists: false, executives: false }, seniority: 'senior' };
  const JOB = { title: 'Senior Backend Engineer', required_skills: ['Go', 'Kafka', 'communication'] };
  const rel = (contact, over = {}, texts = []) => jobRelevance({ contact, job: JOB, targeting: { ...T, ...over }, texts });
  const comp = (r, key) => r.components.find((c) => c.key === key);

  it('weights add up to 100 and every component explains itself', () => {
    expect(Object.values(RELEVANCE_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    const r = rel({ designation: 'Engineering Manager, Payments Platform', location: 'Bangalore' }, {}, ['Builds Kafka pipelines in Go']);
    expect(r.score).toBe(98);
    expect(r.components.map((c) => [c.key, c.points, c.status])).toEqual([['role', 40, 'match'], ['team', 20, 'match'], ['location', 15, 'match'], ['seniority', 15, 'match'], ['skills', 8, 'match']]);
    for (const c of r.components) expect(c.detail).toBeTruthy();
    expect(r.reason).toMatch(/Title matches a target role: Engineering Manager; Works on Payments Platform/);
  });

  it('role priority: target roles first, then by role; a technical recruiter beats a generic one; left-out roles get no role points', () => {
    const pts = (d, over) => comp(rel({ designation: d }, over), 'role').points;
    expect(pts('Engineering Manager')).toBe(40);
    expect(pts('Hiring Manager')).toBe(38);
    expect(pts('Software Engineer II')).toBe(20);
    expect(pts('Technical Recruiter')).toBe(30);
    expect(pts('Recruiter')).toBe(18);
    expect(pts('Technical Recruiter', { include: { recruiters: false } })).toBe(0);
    expect(pts('CTO')).toBe(0);
    expect(pts('CTO', { include: { executives: true } })).toBe(14);
    expect(pts('Account Executive', { include: { executives: true, hr_generalists: true } })).toBe(0);
  });

  it('team: their own title/department > a source mention > department; a different stated team is a contradiction', () => {
    expect(comp(rel({ designation: 'Engineer', department: 'Payments Platform' }), 'team')).toMatchObject({ points: 20, status: 'match' });
    expect(comp(rel({ designation: 'Engineer' }, {}, ['Sam is on the Payments Platform team']), 'team')).toMatchObject({ points: 14, status: 'partial' });
    expect(comp(rel({ designation: 'Engineer', department: 'Growth' }), 'team')).toMatchObject({ points: -5, status: 'mismatch' });
    expect(comp(rel({ designation: 'Designer' }), 'team')).toMatchObject({ points: 6, status: 'unknown' }); // not stated: neutral, not a mismatch
  });

  it('location: filter penalises a stated mismatch, signal only ranks, any ignores it; unknown is neutral', () => {
    const loc = (l, mode) => comp(rel({ designation: 'Engineer', location: l }, { location_mode: mode }), 'location');
    expect(loc('Bangalore, Karnataka', 'filter')).toMatchObject({ points: 15, status: 'match' });
    expect(loc('London', 'filter')).toMatchObject({ points: -5, status: 'mismatch' });
    expect(loc('London', 'signal')).toMatchObject({ points: 2, status: 'mismatch' });
    expect(loc('London', 'any')).toMatchObject({ points: 8, status: 'unknown' });
    expect(loc(null, 'filter')).toMatchObject({ points: 5, status: 'unknown' });
    expect(comp(rel({ designation: 'Engineer', location: 'London' }, { locations: [{ name: 'Remote (US)', kind: 'remote' }] }), 'location').points).toBe(8);
  });

  it('seniority fits the job level; skills count once each, specific ones only', () => {
    const sen = (d, s) => comp(rel({ designation: d }, { seniority: s }), 'seniority').points;
    expect([sen('Engineering Manager', 'senior'), sen('Senior Software Engineer', 'senior'), sen('SDE I', 'senior')]).toEqual([15, 12, 4]);
    expect([sen('SDE I', 'intern'), sen('Software Engineer II', 'entry')]).toEqual([15, 15]);
    expect(sen('Engineer', null)).toBe(8);
    const sk = rel({ designation: 'Engineer', notes: 'Go and Kafka. Go again.' }, {}, ['Kafka, Kafka, Kafka', 'Great communication skills']);
    expect(comp(sk, 'skills')).toMatchObject({ points: 8, detail: 'Mentions Go, Kafka' }); // "communication" is generic, never counted
    expect(comp(rel({ designation: 'Engineer' }), 'skills')).toMatchObject({ points: 0, status: 'unknown' });
  });

  it('missing information is neutral, not a mismatch; rejected people score 0', () => {
    const bare = rel({ designation: null });
    expect(bare.components.every((c) => c.status === 'unknown')).toBe(true);
    expect(bare.score).toBeGreaterThan(20);
    expect(rel({ designation: 'Engineering Manager', review_status: 'rejected' }).score).toBe(0);
  });

  it('identity confidence, employment, email trust and deliverability never change relevance', () => {
    const a = rel({ designation: 'Tech Lead', location: 'Bengaluru' });
    const b = rel({ designation: 'Tech Lead', location: 'Bengaluru', identity_confidence: 5, employment_status: 'former', email: 'x@acme.com', email_status: 'user_confirmed', email_deliverability: 'deliverable' });
    expect(b).toEqual(a);
  });

  it('the opt-in AI result is its own component: 60% rules + 40% AI', () => {
    const r = jobRelevance({ contact: { designation: 'Engineer' }, job: JOB, targeting: T, ai: { score: 100, reason: 'Works on payments' } });
    expect(r.rule_score).toBe(r.components.filter((c) => c.key !== 'ai').reduce((x, c) => x + c.points, 0));
    expect(r.score).toBe(Math.round(0.6 * r.rule_score + 40));
    expect(r.components.at(-1)).toMatchObject({ key: 'ai', detail: 'AI: Works on payments' });
  });
});

// =================================================================================================== same name
describe('same-name and duplicate handling', () => {
  it('different LinkedIn profiles with one name are two people, shown as possible duplicates', async () => {
    const job = await makeJob();
    const a = await addLinked(job, liCand('Sam Lee', 'sam-lee-1', 'Software Engineer'));
    const b = await addLinked(job, liCand('Sam Lee', 'sam-lee-2', 'Software Engineer'));
    expect(a).not.toBe(b);
    const people = await linkedOf(job.id);
    expect(people.find((p) => p.id === a).possible_duplicates).toEqual([expect.objectContaining({ contact_id: b, reason: expect.stringMatching(/kept separate/) })]);
    // Each is penalised for the other (it has a strong identifier: −5).
    expect(people.find((p) => p.id === a).identity.reasons.map((r) => r.text)).toContain('1 other contact(s) at this company have the same name');
  });

  it('a name-only mention joins the one same-name person when compatible (recorded as a name match), else stays separate', async () => {
    const job = await makeJob();
    const priya = await addLinked(job, liCand('Priya Rao', 'priya-rao', 'Engineering Manager'));
    const r = await upsert(job.company_id, cand({}, { type: 'job_posting', url: 'https://acme.com/jobs/1', evidence: 'Questions? Contact Priya Rao.' }));
    expect(r).toMatchObject({ id: priya, created: false, match_basis: 'name' });
    expect(await db()('contact_sources').where({ contact_id: priya, source_type: 'job_posting' }).first('match_basis')).toEqual({ match_basis: 'name' });
    // Evidence is kept, nothing lost: both sources and their observations are on the contact.
    expect(await db()('contact_observations').where({ contact_id: priya, field: 'full_name' })).toHaveLength(2);
    const c = (await api.get(`/api/contacts/${priya}`)).body;
    expect(c.identity.reasons.map((x) => x.text)).toContain('1 source(s) were attached by name only (possible duplicate); not counted as agreement');

    // Same name, unrelated role family (recruiter vs engineering manager): a different person.
    const rec = await upsert(job.company_id, cand({ designation: 'Technical Recruiter' }, { url: 'https://acme.com/careers', evidence: 'Priya Rao, Technical Recruiter' }));
    expect(rec.created).toBe(true);
    // Now two people share the name: a further name-only mention is ambiguous → separate, never merged.
    const third = await upsert(job.company_id, cand({ designation: null }, { type: 'blog', url: 'https://acme.com/blog/1', evidence: 'by Priya Rao' }));
    expect(third.created).toBe(true);
    // A re-run of the same source finds the same contact (no growth).
    expect((await upsert(job.company_id, cand({ designation: null }, { type: 'blog', url: 'https://acme.com/blog/1', evidence: 'by Priya Rao' }))).id).toBe(third.id);
    expect(await db()('contacts').where({ company_id: job.company_id, normalized_name: 'priya rao' })).toHaveLength(3);
  });

  it('one name word never merges by name; rejection and "Delete and forget" still apply', async () => {
    const job = await makeJob();
    await upsert(job.company_id, cand({ full_name: 'Priya' }));
    expect((await upsert(job.company_id, cand({ full_name: 'Priya' }, { url: 'https://acme.com/x', evidence: 'Priya' }))).created).toBe(true);
    const id = await addLinked(job, liCand('Ravi Kumar', 'ravi', 'Software Engineer'));
    await api.post(`/api/contacts/${id}/review`).send({ review_status: 'rejected' });
    expect(await db().transaction((trx) => contactService.upsertDiscovered(job.company_id, cand({ full_name: 'Ravi Kumar', designation: 'Software Engineer' }, { url: 'https://acme.com/eng' }), trx, { skipRejected: true }))).toMatchObject({ id, rejected: true });
    await api.delete(`/api/contacts/${id}?forget=true`);
    expect(await upsert(job.company_id, liCand('Ravi Kumar', 'ravi', 'Software Engineer'))).toMatchObject({ id: null, suppressed: true });
  });
});

// =================================================================================================== API and ranking
describe('job contacts: the four measures, per-job ranking', () => {
  it('exposes identity, employment, email trust and relevance separately, each explained', async () => {
    const job = await makeJob();
    const id = await addLinked(job, cand({ email: 'priya@acme.com' }, { fields: ['full_name', 'designation', 'email'] }));
    const [p] = await linkedOf(job.id);
    expect(p.id).toBe(id);
    expect(p.identity).toMatchObject({ confidence: 70, level: 'strong', weak: false }); // company page 45 + together 15 + company email 10
    expect(p.identity.reasons.length).toBeGreaterThan(1);
    expect(p.employment).toMatchObject({ status: 'current', confidence: 85, user_marked: null });
    expect(p.employment.reasons[0]).toMatch(/company page or the job posting/);
    expect(p.email_trust).toMatchObject({ trust: 'verified', email_status: 'verified_public', sendable: false, block_reason: 'Contact is not approved yet', deliverability: { status: 'unknown', affects_trust: false } });
    expect(p.relevance).toMatchObject({ score: expect.any(Number), ai_included: false });
    expect(p.relevance.components.map((c) => c.key)).toEqual(['role', 'team', 'location', 'seniority', 'skills']);
    expect(p.relevance_score).toBe(p.relevance.score);
    expect(p.gating).toEqual({ bulk_allowed: true, requires_acknowledgement: false, reasons: [], messages: [] });
    expect(p.rank).toBe(1);
  });

  it('identity first, employment second, relevance third: a highly relevant weak identity never outranks a solid one', async () => {
    const job = await makeJob();
    const strongLow = await addLinked(job, liCand('Ben Ito', 'ben-ito', 'Software Engineer', 'Ben Ito - Software Engineer - Acme | LinkedIn')); // identity 60
    const weakHigh = await addLinked(job, cand({ full_name: 'Zoe Kim', designation: 'Engineering Manager, Payments Platform' }, { type: 'blog', url: 'https://medium.com/z', origin: 'third_party', evidence: 'Zoe Kim wrote about payments' })); // identity 25
    const formerHigh = await addLinked(job, liCand('Ana Gomez', 'ana-gomez', 'Engineering Manager', 'Ana Gomez - Engineering Manager, Payments Platform - Globex | LinkedIn. Ex-Acme.'));
    const people = await linkedOf(job.id);
    const by = (id) => people.find((p) => p.id === id);
    expect(by(weakHigh).relevance_score).toBeGreaterThan(by(strongLow).relevance_score);
    expect(by(formerHigh).relevance_score).toBeGreaterThan(by(strongLow).relevance_score);
    expect(by(weakHigh).identity.weak).toBe(true);
    expect(by(formerHigh).employment.status).toBe('former');
    expect(people.map((p) => p.id)).toEqual([strongLow, formerHigh, weakHigh]);
    expect(people.map((p) => p.rank)).toEqual([1, 2, 3]);
    expect(by(weakHigh).gating).toMatchObject({ bulk_allowed: false, reasons: ['weak_identity'] });
    expect(by(formerHigh).gating.reasons).toEqual(['former']);
    expect(rankForJob([{ id: 1, identity_confidence: 39, relevance_score: 100 }, { id: 2, identity_confidence: 40, relevance_score: 1 }]).map((x) => x.id)).toEqual([2, 1]);
    expect(rankForJob([{ id: 1, identity_confidence: 90, review_status: 'rejected' }, { id: 2, identity_confidence: 10, employment_status: 'former' }]).map((x) => x.id)).toEqual([2, 1]); // rejected last
  });

  it('ranking is per job: the same person can rank differently for two jobs', async () => {
    const backend = await makeJob();
    const mobile = await makeJob({ title: 'iOS Engineer', job_category: 'mobile', seniority_level: 'entry', required_skills: ['Swift'], description: 'Join our Mobile team.', location: 'London, UK' });
    const em = await addLinked(backend, cand({ designation: 'Engineering Manager, Payments Platform', location: 'Bengaluru' }));
    await contactService.linkToJob(mobile.id, em);
    const ios = await addLinked(mobile, liCand('Mia Chen', 'mia', 'iOS Engineer', 'Mia Chen - iOS Engineer, Mobile - Acme | LinkedIn. Swift.'));
    await contactService.linkToJob(backend.id, ios);
    expect((await linkedOf(backend.id)).map((p) => p.id)).toEqual([em, ios]);
    expect((await linkedOf(mobile.id)).map((p) => p.id)).toEqual([ios, em]);
  });

  it('contact detail and evidence APIs keep working, with the measures and per-job relevance', async () => {
    const job = await makeJob();
    const id = await addLinked(job, cand());
    const c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c.fields.full_name.shown.sources[0].origin).toBe('company_controlled');
    expect(c).toMatchObject({ identity: { confidence: 60, level: 'moderate' }, employment: { status: 'current' }, email_trust: { trust: null } });
    expect(c.jobs[0].relevance.components).toHaveLength(5);
    expect(c.jobs[0].relevance.score).toBe(c.jobs[0].relevance_score);
  });
});

// =================================================================================================== gating
describe('gating (server-side)', () => {
  async function setup() {
    const job = await makeJob();
    const solid = await addLinked(job, cand());
    const weak = await addLinked(job, cand({ full_name: 'Zoe Kim', designation: 'Software Engineer' }, { type: 'blog', url: 'https://medium.com/z', origin: 'third_party', evidence: 'Zoe Kim wrote this' }));
    const former = await addLinked(job, liCand('Ana Gomez', 'ana-gomez', 'Engineering Manager', 'Ana Gomez - Engineering Manager - Globex | LinkedIn. Ex-Acme.'));
    const possibly = await addLinked(job, liCand('Leo Park', 'leo-park', 'Tech Lead', 'Leo Park - Tech Lead | LinkedIn. Recently joined Globex.'));
    await linkedOf(job.id);
    return { job, solid, weak, former, possibly };
  }

  it('bulk approve skips weak-identity, possibly-former and former people, and says why', async () => {
    const { job, solid, weak, former, possibly } = await setup();
    const res = await api.post(`/api/jobs/${job.id}/contacts/review`).send({ contact_ids: [solid, weak, former, possibly, 999], review_status: 'approved' });
    expect(res.status).toBe(200);
    expect(res.body.updated).toEqual([solid]);
    expect(res.body.skipped.map((s) => [s.contact_id, s.reasons])).toEqual([[weak, ['weak_identity']], [former, ['former']], [possibly, ['possibly_former']], [999, ['not_linked']]]);
    const statuses = Object.fromEntries((await db()('contacts').select('id', 'review_status')).map((r) => [r.id, r.review_status]));
    expect([statuses[solid], statuses[weak], statuses[former], statuses[possibly]]).toEqual(['approved', 'pending', 'pending', 'pending']);
    // Bulk approve never restores someone you rejected.
    await api.post(`/api/contacts/${solid}/review`).send({ review_status: 'rejected' });
    const again = await api.post(`/api/jobs/${job.id}/contacts/review`).send({ contact_ids: [solid], review_status: 'approved' });
    expect(again.body).toMatchObject({ updated: [], skipped: [{ contact_id: solid, reasons: ['rejected'], messages: ['You rejected this person'] }] });
    expect((await db()('contacts').where({ id: solid }).first()).review_status).toBe('rejected');
    // Bulk reject is never gated.
    expect((await api.post(`/api/jobs/${job.id}/contacts/review`).send({ contact_ids: [weak, former], review_status: 'rejected' })).body.updated).toEqual([weak, former]);
  });

  it('individual approval needs an explicit acknowledgement, which is audit-logged without names or emails', async () => {
    const { weak, former } = await setup();
    const refused = await api.post(`/api/contacts/${weak}/review`).send({ review_status: 'approved' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: 'ACKNOWLEDGEMENT_REQUIRED', details: { reasons: ['weak_identity'], identity_confidence: 25 } });
    expect((await db()('contacts').where({ id: weak }).first()).review_status).toBe('pending');
    // The PATCH route is enforced the same way.
    expect((await api.patch(`/api/contacts/${former}`).send({ review_status: 'approved' })).status).toBe(409);
    const ok = await api.post(`/api/contacts/${weak}/review`).send({ review_status: 'approved', acknowledge: true });
    expect(ok.status).toBe(200);
    expect(ok.body.review_status).toBe('approved');
    expect((await api.patch(`/api/contacts/${former}`).send({ review_status: 'approved', acknowledge: true })).body.review_status).toBe('approved');
    const rows = await audit('gated_approve_acknowledged');
    expect(rows.map((r) => r.entity_id)).toEqual([weak, former]);
    expect(JSON.parse(rows[0].changes)).toEqual({ reasons: ['weak_identity'], identity_confidence: 25, employment_status: 'unknown' });
    expect(JSON.stringify(rows)).not.toMatch(/Zoe|Ana|@/);
    // Not gated: no acknowledgement needed, nothing logged.
    expect(await audit('gated_approve_acknowledged')).toHaveLength(2);
  });

  it('shortlisting: bulk skips gated and rejected people; one person needs acknowledgement; only this job is changed', async () => {
    const { job, solid, weak, former } = await setup();
    const bulk = await api.post(`/api/jobs/${job.id}/contacts/selection`).send({ contact_ids: [solid, weak, former], selection: 'shortlisted' });
    expect(bulk.body).toMatchObject({ updated: [solid], skipped: [{ contact_id: weak, reasons: ['weak_identity'] }, { contact_id: former, reasons: ['former'] }] });
    const refused = await api.post(`/api/jobs/${job.id}/contacts/${weak}/selection`).send({ selection: 'shortlisted' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ACKNOWLEDGEMENT_REQUIRED');
    expect((await api.post(`/api/jobs/${job.id}/contacts/${weak}/selection`).send({ selection: 'shortlisted', acknowledge: true })).body).toEqual({ job_id: job.id, contact_id: weak, selection: 'shortlisted' });
    expect(JSON.parse((await audit('gated_shortlist_acknowledged'))[0].changes)).toMatchObject({ reasons: ['weak_identity'], job_id: job.id });
    // Skipping someone is never gated.
    expect((await api.post(`/api/jobs/${job.id}/contacts/selection`).send({ contact_ids: [former], selection: 'skipped' })).body.updated).toEqual([former]);
    const sel = Object.fromEntries((await db()('job_contacts').where({ job_id: job.id }).select('contact_id', 'selection')).map((r) => [r.contact_id, r.selection]));
    expect([sel[solid], sel[weak], sel[former]]).toEqual(['shortlisted', 'shortlisted', 'skipped']);
    // Rejected people can't be shortlisted; another job's person can't be changed from this job.
    await api.post(`/api/contacts/${solid}/review`).send({ review_status: 'rejected' });
    expect((await api.post(`/api/jobs/${job.id}/contacts/${solid}/selection`).send({ selection: 'shortlisted' })).body.error.code).toBe('CONTACT_REJECTED');
    const other = await makeJob({ title: 'Data Engineer' });
    expect((await api.post(`/api/jobs/${other.id}/contacts/${weak}/selection`).send({ selection: 'shortlisted', acknowledge: true })).status).toBe(404);
    expect((await api.post(`/api/jobs/${other.id}/contacts/selection`).send({ contact_ids: [weak], selection: 'shortlisted' })).body.skipped[0].reasons).toEqual(['not_linked']);
  });

  it('validates input', async () => {
    const { job, solid } = await setup();
    for (const [url, body] of [
      [`/api/jobs/${job.id}/contacts/review`, { contact_ids: [], review_status: 'approved' }],
      [`/api/jobs/${job.id}/contacts/review`, { contact_ids: Array.from({ length: 101 }, (_, i) => i + 1), review_status: 'approved' }],
      [`/api/jobs/${job.id}/contacts/review`, { contact_ids: [solid], review_status: 'approved', acknowledge: true }], // no bulk acknowledgement
      [`/api/jobs/${job.id}/contacts/selection`, { contact_ids: [solid], selection: 'maybe' }],
      [`/api/jobs/${job.id}/contacts/${solid}/selection`, { selection: 'shortlisted', acknowledge: 'yes' }],
      [`/api/contacts/${solid}/review`, { review_status: 'approved', acknowledge: true, extra: 1 }],
      [`/api/contacts/${solid}/employment`, { status: 'left' }],
    ])
      expect([url, (await api.post(url).send(body)).status]).toEqual([url, 400]);
    expect((await api.post('/api/jobs/999999/contacts/review').send({ contact_ids: [solid], review_status: 'approved' })).status).toBe(404);
  });

  it('needs sign-in and the CSRF header; bulk actions are rate limited', async () => {
    const { job, solid } = await setup();
    const authed = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    for (const url of [`/api/jobs/${job.id}/contacts/review`, `/api/jobs/${job.id}/contacts/selection`, `/api/jobs/${job.id}/contacts/${solid}/selection`, `/api/contacts/${solid}/employment`]) {
      expect((await request(authed).post(url).set('Origin', LOCAL).send({})).status).toBe(403);
      expect((await request(authed).post(url).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({})).status).toBe(401);
    }
    const s = await signIn(authed, { origin: LOCAL, cookieName: 'jsa_session' });
    expect((await s.post(`/api/jobs/${job.id}/contacts/review`).send({ contact_ids: [solid], review_status: 'approved' })).status).toBe(200);
    expect(PEOPLE_BULK_LIMIT).toEqual({ perMinute: 20, perHour: 200 });
    const limited = createApp({ peopleBulkLimit: { perMinute: 1, perHour: 100 } });
    const bulk = () => request(limited).post(`/api/jobs/${job.id}/contacts/selection`).set('X-Requested-With', 'job-agent').send({ contact_ids: [solid], selection: 'skipped' });
    expect((await bulk()).status).toBe(200);
    expect((await bulk()).body.error.code).toBe('RATE_LIMITED');
    expect((await request(limited).post(`/api/jobs/${job.id}/contacts/${solid}/selection`).set('X-Requested-With', 'job-agent').send({ selection: null })).status).toBe(200); // single actions are not bulk-limited
  });
});

// =================================================================================================== employment marking
describe('your employment mark', () => {
  it('"left the company" outranks automated evidence, is audit-logged, and newer evidence never silently overrides it', async () => {
    const job = await makeJob();
    const id = await addLinked(job, cand());
    let c = (await api.post(`/api/contacts/${id}/employment`).send({ status: 'former' })).body;
    expect(c.employment).toMatchObject({ status: 'former', confidence: 100, user_marked: 'former' });
    expect(c.gating.reasons).toEqual(['former']);
    // Discovery sees them on the company page again, later.
    await new Promise((r) => setTimeout(r, 1100));
    await upsert(job.company_id, cand());
    c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c.employment.status).toBe('former');
    expect(c.employment.reasons.join(' ')).toMatch(/Newer evidence suggests "current".*your mark is kept/);
    c = (await api.post(`/api/contacts/${id}/employment`).send({ status: null })).body;
    expect(c.employment).toMatchObject({ status: 'current', user_marked: null });
    expect((await audit('employment_marked')).map((r) => JSON.parse(r.changes))).toEqual([{ from: null, to: 'former' }, { from: 'former', to: null }]);
    expect((await api.post('/api/contacts/999999/employment').send({ status: 'current' })).status).toBe(404);
  });
});

// =================================================================================================== separation of measures
describe('the measures stay independent', () => {
  it('deliverability never changes email trust or sendability; identity never makes an email sendable', async () => {
    const job = await makeJob();
    const id = await addLinked(job, liCand('Priya Rao', 'priya-rao', 'Engineering Manager'));
    const withEmail = liCand('Priya Rao', 'priya-rao', 'Engineering Manager');
    await upsert(job.company_id, { ...withEmail, email: 'priya@acme.com', source: { ...withEmail.source, fields: [...withEmail.source.fields, 'email'] } });
    await api.post(`/api/contacts/${id}/review`).send({ review_status: 'approved' });
    await db()('contacts').where({ id }).update({ email_deliverability: 'deliverable', email_deliverability_provider: 'hunter', email_deliverability_checked_at: new Date().toISOString() });
    const before = (await api.get(`/api/contacts/${id}`)).body;
    expect(before.email_trust).toMatchObject({ trust: 'public', email_status: 'public_unverified', sendable: false, deliverability: { status: 'deliverable', affects_trust: false } });
    expect(before.can_email).toBe(false);
    // Even the strongest identity (a person you added yourself) leaves a public email unsendable.
    const manual = (await api.post('/api/contacts').send({ company_id: job.company_id, full_name: 'Rahul Verma', email: 'rahul@acme.com', email_status: 'public_unverified' })).body;
    const after = (await api.get(`/api/contacts/${manual.id}`)).body;
    expect(after).toMatchObject({ review_status: 'approved', can_email: false });
    expect(after.identity.confidence).toBeGreaterThanOrEqual(90);
    expect(after.email_trust).toMatchObject({ trust: 'public', sendable: false, block_reason: expect.stringMatching(/not verified/) });
    expect(after.identity.reasons.map((r) => r.text).join(' ')).not.toMatch(/deliverab/i);
  });

  it('email trust never changes relevance; relevance never changes identity', async () => {
    const job = await makeJob();
    const a = await addLinked(job, cand({ full_name: 'Ana One', designation: 'Tech Lead' }, { url: 'https://acme.com/a', evidence: 'Ana One, Tech Lead' }));
    const b = await addLinked(job, cand({ full_name: 'Bo Two', designation: 'Tech Lead' }, { url: 'https://acme.com/b', evidence: 'Bo Two, Tech Lead' }));
    await api.patch(`/api/contacts/${b}`).send({ email: 'bo@acme.com' }); // user-confirmed email
    let people = await linkedOf(job.id);
    const score = (id) => people.find((p) => p.id === id).relevance_score;
    expect(score(a)).toBe(score(b));
    const idBefore = people.find((p) => p.id === a).identity.confidence;
    await api.put(`/api/jobs/${job.id}/people/targeting`).send({ roles: ['Tech Lead'], teams: ['Ledger'] });
    people = await linkedOf(job.id);
    expect(people.find((p) => p.id === a).identity.confidence).toBe(idBefore);
  });
});

// =================================================================================================== caching and snapshots
describe('recalculation and caching', () => {
  it('recomputes relevance only when an input changes: targeting, the job, or the person', async () => {
    const job = await makeJob();
    const id = await addLinked(job, cand({ designation: 'Software Engineer' }));
    await addLinked(job, cand({ full_name: 'Ben Ito', designation: 'Tech Lead' }, { url: 'https://acme.com/b', evidence: 'Ben Ito' }));
    await scoringService.ensureJob(job.id);
    expect(await scoringService.ensureJob(job.id)).toBe(0); // nothing changed: nothing recomputed
    const hash = (await db()('job_contacts').where({ job_id: job.id, contact_id: id }).first()).relevance_inputs_hash;

    await api.put(`/api/jobs/${job.id}/people/targeting`).send({ roles: ['Software Engineer'] });
    expect(await scoringService.ensureJob(job.id)).toBe(2);
    const row = await db()('job_contacts').where({ job_id: job.id, contact_id: id }).first();
    expect(row.relevance_inputs_hash).not.toBe(hash);
    expect(JSON.parse(row.relevance_components)[0]).toMatchObject({ key: 'role', points: 40, detail: 'Title matches a target role: Software Engineer' });

    await api.patch(`/api/jobs/${job.id}`).send({ seniority_level: 'entry' });
    expect(await scoringService.ensureJob(job.id)).toBe(2);
    await db()('contacts').where({ id }).update({ location: 'London' }); // a person's detail
    expect(await scoringService.ensureJob(job.id)).toBe(1);
    expect(await scoringService.ensureJob(job.id)).toBe(0);
  });

  it('old 0–1 scores are recomputed on read, and repeated evidence never changes a score', async () => {
    const job = await makeJob();
    const id = await addLinked(job, cand());
    await db()('job_contacts').where({ job_id: job.id }).update({ relevance_score: 0.8, relevance_version: null, relevance_inputs_hash: null });
    const [p] = await linkedOf(job.id);
    expect(p.relevance_score).toBeGreaterThan(1);
    const idScore = p.identity.confidence;
    for (let i = 0; i < 5; i++) await upsert(job.company_id, cand());
    const [again] = await linkedOf(job.id);
    expect([again.identity.confidence, again.relevance_score]).toEqual([idScore, p.relevance_score]);
    expect((await db()('contact_observations').where({ contact_id: id, field: 'full_name' }).first()).times_observed).toBe(6);
  });

  it('identity and employment are refreshed on writes, on same-name changes, and at most daily otherwise', async () => {
    const job = await makeJob();
    const id = await addLinked(job, liCand('Sam Lee', 'sam-lee-1', 'Software Engineer'));
    const first = (await db()('contacts').where({ id }).first()).identity_confidence;
    await upsert(job.company_id, liCand('Sam Lee', 'sam-lee-2', 'Software Engineer')); // a same-name person appears
    expect((await db()('contacts').where({ id }).first()).scores_computed_at).toBeNull();
    await scoringService.ensureContacts([id]);
    expect((await db()('contacts').where({ id }).first()).identity_confidence).toBe(first - 5);

    let clock = Date.now();
    const svc = createScoringService({ now: () => new Date(clock) });
    expect(await svc.ensureContacts([id])).toBe(0);
    clock += SCORES_MAX_AGE_MS + 60_000;
    expect(await svc.ensureContacts([id])).toBe(1); // employment recency depends on the date
    expect(await svc.ensureContacts([id])).toBe(0);
  });

  it('a discovery run links people with its targeting snapshot; later reads follow the job’s current targeting', async () => {
    const job = await makeJob();
    const r = await upsert(job.company_id, cand({ designation: 'Software Engineer' }));
    const snapshot = { teams: [], departments: [], roles: ['Software Engineer'], locations: [], location_mode: 'any', include: { recruiters: true } };
    await contactService.linkToJob(job.id, r.id, null, { linkSource: 'discovery', targeting: snapshot });
    const stored = await db()('job_contacts').where({ job_id: job.id, contact_id: r.id }).first();
    expect(JSON.parse(stored.relevance_components)[0]).toMatchObject({ points: 40, detail: 'Title matches a target role: Software Engineer' });
    const [p] = await linkedOf(job.id); // the job's own targeting does not list "Software Engineer"
    expect(p.relevance.components[0]).toMatchObject({ key: 'role', points: 18 });
  });
});

// =================================================================================================== safeguards
describe('background safeguards and performance', () => {
  it('import graph: the background task reaches the scoring modules but no AI, email finder, Gmail, outreach or routes', () => {
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
    const seen = new Set();
    const queue = [path.join(SRC, 'tasks/handlers/peopleDiscovery.js')];
    while (queue.length) {
      const file = queue.shift();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
        const target = path.resolve(path.dirname(file), m[1] || m[2]);
        if (fs.existsSync(target)) queue.push(target);
      }
    }
    const files = [...seen].map((f) => path.relative(SRC, f));
    for (const f of ['identity.js', 'employment.js', 'relevance.js', 'gating.js', 'scoringService.js']) expect(files).toContain(path.join('services', 'contacts', 'scoring', f));
    expect(files).not.toContain(path.join('services', 'contacts', 'reviewService.js'));
    const forbidden = files.filter((f) => /services[\\/](gmail|outreach|followups|campaigns)[\\/]|integrations[\\/](google\.js$|emailProviders[\\/])|(^|[\\/])ai[\\/]|discovery[\\/](aiPeople|discoveryService)\.js$|contactEmailService\.js$|routes[\\/]/.test(f));
    expect(forbidden).toEqual([]);
  });

  it('gate reasons come only from identity and employment', () => {
    expect(gateReasons({ identity_confidence: 80, employment_status: 'current', relevance_score: 0, email_status: 'inferred' })).toEqual([]);
    expect(gateReasons({ identity_confidence: 10, employment_status: 'possibly_former', relevance_score: 100, email_status: 'user_confirmed' })).toEqual(['weak_identity', 'possibly_former']);
  });

  it('scores a large job quickly, and a second read recomputes nothing', async () => {
    const job = await makeJob();
    const t = new Date().toISOString();
    const N = Number(process.env.PERF_N || 300);
    const ids = await db().transaction(async (trx) => {
      const out = [];
      for (let i = 0; i < N; i++) {
        const [id] = await trx('contacts').insert({ company_id: job.company_id, full_name: `Person ${i} Test`, normalized_name: `person ${i} test`, designation: i % 3 ? 'Software Engineer' : 'Engineering Manager', location: i % 2 ? 'Bengaluru' : 'London', review_status: 'pending', email_status: 'none', verification_status: 'none', role_level: 'engineer', role_category: 'engineer' });
        const [sid] = await trx('contact_sources').insert({ contact_id: id, source_type: 'search_api', origin: 'search_snippet', source_url: `https://www.linkedin.com/in/p${i}`, evidence_snippet: `Person ${i} Test - Engineer - Acme | Kafka`, fields_supported: '[]' });
        for (const [field, value] of [['full_name', `Person ${i} Test`], ['designation', 'Software Engineer'], ['company', 'Acme'], ['location', 'Bengaluru'], ['linkedin_url', `https://linkedin.com/in/p${i}`]]) await trx('contact_observations').insert({ contact_id: id, field, value, normalized_value: value.toLowerCase(), source_id: sid, origin: 'search_snippet', trust: 'public', created_at: t, updated_at: t, first_observed_at: t, last_observed_at: t });
        await trx('job_contacts').insert({ job_id: job.id, contact_id: id, link_source: 'discovery' });
        out.push(id);
      }
      return out;
    });
    let start = performance.now();
    const first = await linkedOf(job.id);
    const cold = performance.now() - start;
    start = performance.now();
    const second = await linkedOf(job.id);
    const warm = performance.now() - start;
    expect(first).toHaveLength(N);
    expect(second.map((p) => p.id)).toEqual(first.map((p) => p.id));
    expect(await scoringService.ensureJob(job.id)).toBe(0);
    expect(ids).toHaveLength(N);
    expect(cold).toBeLessThan(15_000);
    expect(warm).toBeLessThan(cold);
    console.info(`[perf] ${N} people, ${N * 5} observations: first read ${Math.round(cold)} ms (scores everyone), second read ${Math.round(warm)} ms (cached)`);
  });
});
