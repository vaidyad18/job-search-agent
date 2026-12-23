import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { scoreJob, titleSimilarity, titleInUnrelatedFamily, jobSkills, canonicalSkill, statedExperience, locationMatches, qualityOf, DEFAULT_WEIGHTS } from '../src/services/matching/scorer.js';
import { jobFeedService } from '../src/services/jobs/jobFeedService.js';
import { settingsRepository } from '../src/repositories/settingsRepository.js';
import { matchService, prefsHash } from '../src/services/matching/matchService.js';
import { descriptionSimilarity, locationsCompatible } from '../src/services/jobDiscovery/duplicates.js';
import { createJobDiscoveryService } from '../src/services/jobDiscovery/jobDiscoveryService.js';
import { discoveryPreferences } from '../src/services/jobDiscovery/preferences.js';
import { matchJob } from '../src/services/jobDiscovery/matching.js';

const db = () => getDb();
let clock;
const svc = () => createJobDiscoveryService({ now: () => new Date(clock), pauseMs: 0 });

// A realistic, long-enough job description (duplicate detection needs ≥ 40 words to compare).
const JD = (extra = '') =>
  `${extra} You will design, build and operate the backend services behind our payments platform. Our stack is Node.js, Express and MySQL on AWS, ` +
  'with Kafka for events. You will own APIs end to end, from design reviews to on-call, work closely with product and mobile teams, mentor engineers, ' +
  'improve reliability and observability, and help us scale to millions of transactions a day across several markets in Asia.';

function boards(routes) {
  __setHttpTestDoubles({
    resolve: async () => ['93.184.216.34'],
    fetch: async (url) => {
      const body = routes[String(url)];
      return body ? new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 404 });
    },
  });
}
const GH_URL = (b) => `https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`;
const LEVER_URL = (c) => `https://api.lever.co/v0/postings/${c}?mode=json`;
const gh = (id, title, location, content, extra = {}) => ({ id, title, absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`, location: { name: location }, content, ...extra });
const lever = (id, text, location, descriptionPlain, extra = {}) => ({ id, text, hostedUrl: `https://jobs.lever.co/acme/${id}`, categories: { location }, descriptionPlain, ...extra });
const LID = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
  clock = new Date('2026-12-21T10:00:00.000Z').getTime();
  boards({});
});

// ---------------------------------------------------------------------------------------------------------------
describe('related titles and synonyms', () => {
  it('matches equivalent and related titles, with the reason', () => {
    const cases = [
      ['Backend Developer', 'Backend Engineer', 1],
      ['Backend Developer', 'Node.js Developer', 0.85],
      ['Backend Developer', 'NodeJS Engineer', 0.85],
      ['Software Engineer', 'SDE II', 1],
      ['Software Engineer', 'Software Developer', 1],
      ['Software Engineer', 'Sr. Software Development Engineer', 1],
      ['React Developer', 'Frontend Engineer', 0.85],
      ['React Developer', 'UI Developer', 0.85],
      ['Data Engineer', 'PySpark Developer', 0.85],
      ['Data Engineer', 'Spark Developer', 0.85],
      ['Software Engineer', 'Senior Backend Engineer', 0.6],
      ['Full Stack Developer', 'MERN Stack Developer', 0.85],
    ];
    for (const [target, title, score] of cases) expect(titleSimilarity(target, title)?.score, `${target} ~ ${title}`).toBe(score);
    expect(titleSimilarity('Backend Developer', 'Node.js Developer').reason).toBe('Related title: “Node.js Developer” is backend engineering, like “Backend Developer”');
  });

  it('does not relate different roles', () => {
    for (const [target, title] of [
      ['Backend Engineer', 'Frontend Engineer'],
      ['Data Engineer', 'Data Scientist'],
      ['Backend Engineer', 'Account Executive'],
      ['Go Developer', 'Google Ads Specialist'],
      ['Software Engineer', 'Product Manager'],
    ]) expect(titleSimilarity(target, title), `${target} ~ ${title}`).toBeNull();
  });

  it('never gives title credit across unrelated role families (false-positive regressions)', () => {
    const unrelated = [
      // sibling specialisations
      ['Backend Engineer', 'Senior Frontend Engineer'],
      ['React Developer', 'React Native Developer'], // frontend vs mobile
      ['Java Developer', 'JavaScript Developer'], // backend vs frontend, despite the shared prefix
      // different disciplines that share words
      ['Data Engineer', 'Data Scientist'],
      ['Data Engineer', 'Data Analyst'],
      ['Data Engineer', 'Data Entry Operator'], // only the generic word "data" in common
      ['Data Scientist', 'Data Platform Engineer'],
      ['Security Engineer', 'Software Engineer in Test'],
      ['Product Manager', 'Product Designer'],
      ['Software Engineer', 'Sales Engineer'],
      ['Software Engineer', 'QA Engineer'],
      ['Machine Learning Engineer', 'Backend Engineer'],
      ['Platform Engineer', 'Product Owner'],
    ];
    for (const [target, title] of unrelated) {
      expect(titleSimilarity(target, title), `${target} ~ ${title}`).toBeNull();
      const r = scoreJob({ title, description: `We are hiring a ${title}.` }, { keywords: [target] });
      expect(r.components[0], `${target} ~ ${title}`).toMatchObject({ key: 'title', value: 0, status: 'mismatch' });
    }
    // Related titles still pass.
    expect(titleSimilarity('Backend Developer', 'Node.js Developer')?.score).toBe(0.85);
    expect(titleSimilarity('Software Engineer', 'Senior Backend Engineer')?.score).toBe(0.6);
    expect(titleSimilarity('Platform Engineer', 'Data Platform Engineer')?.score).toBeGreaterThan(0);
  });

  it('a description that mentions a target role never rescues a title from an unrelated family', () => {
    const prefs = { keywords: ['Backend Engineer'] };
    const scientist = scoreJob({ title: 'Data Scientist', description: 'You will partner with our backend engineer team.' }, prefs);
    expect(scientist.components[0]).toMatchObject({ value: 0, status: 'mismatch' });
    expect(scientist.reasons).toEqual([]);
    expect(titleInUnrelatedFamily(['Backend Engineer'], 'Data Scientist')).toBe(true);
    // A title of no known family may still be credited from the description.
    const mts = scoreJob({ title: 'Member of Technical Staff', description: 'You will work as a backend engineer on our APIs.' }, prefs);
    expect(mts.components[0]).toMatchObject({ value: 0.4, status: 'partial', detail: 'Description mentions “Backend Engineer”' });
    expect(titleInUnrelatedFamily(['Backend Engineer'], 'Member of Technical Staff')).toBe(false);
    // A target with no known family never makes anything "unrelated".
    expect(titleInUnrelatedFamily(['postgres'], 'Data Scientist')).toBe(false);
  });
});

describe('skills', () => {
  it('finds skills stated in the posting, through aliases, without inventing any', () => {
    const s = jobSkills({ title: 'Backend Engineer', description: 'We use NodeJS, Postgres and k8s. Experience with Apache Spark is a plus.' });
    expect([...s.values()]).toEqual(expect.arrayContaining(['Node.js', 'PostgreSQL', 'Kubernetes', 'Spark']));
    expect([...jobSkills({ title: 'Backend Engineer', description: 'Each node in the cluster…' }).values()]).not.toContain('Node.js'); // "node" alone is ambiguous
    expect([...jobSkills({ title: 'Backend Engineer', description: null }).values()]).toEqual([]);
    expect(canonicalSkill('nodejs')).toBe('Node.js');
    expect(canonicalSkill('Some Niche Tool')).toBe('Some Niche Tool');
  });

  it('scores skill overlap, lists missing skills, penalises avoided skills, and treats unlisted skills as unknown', () => {
    const job = { title: 'Backend Engineer', description: 'Node.js, Express and MySQL. Some PHP maintenance.' };
    const r = scoreJob(job, { preferred_skills: ['nodejs', 'Express', 'MySQL', 'Kafka'] });
    expect(r.matched_skills).toEqual(['Node.js', 'Express', 'MySQL']);
    expect(r.missing_skills).toEqual(['Kafka']);
    expect(r.reasons).toContain('Skills match Node.js, Express and MySQL');
    expect(r.score).toBe(75);
    const avoid = scoreJob(job, { preferred_skills: ['nodejs', 'Express', 'MySQL', 'Kafka'], avoid_skills: ['PHP'] });
    expect(avoid.score).toBe(65);
    expect(avoid.mismatches).toContain('Mentions PHP (a skill you want to avoid)');
    expect(avoid.gate).toBeNull(); // avoided skills never reject on their own
    const none = scoreJob({ title: 'Backend Engineer', description: 'Great culture and benefits.' }, { preferred_skills: ['Rust'] });
    expect(none).toMatchObject({ score: 0, mismatches: ['None of your preferred skills are mentioned'] });
    const unlisted = scoreJob({ title: 'Backend Engineer' }, { preferred_skills: ['Rust'] });
    expect(unlisted).toMatchObject({ score: 50, gaps: ['Skills not listed in the posting'], matched_skills: [], missing_skills: [] });
  });
});

describe('location, work mode and experience', () => {
  it('understands place aliases and regions, and remote roles', () => {
    expect(locationMatches('Gurgaon, Haryana', 'Delhi NCR')).toBe(true);
    expect(locationMatches('Noida', 'Delhi NCR')).toBe(true);
    expect(locationMatches('Bangalore', 'Bengaluru')).toBe(true);
    expect(locationMatches('Pune', 'Delhi NCR')).toBe(false);
    const remote = scoreJob({ title: 'x', location: 'Remote - India' }, { locations: ['Pune'], workplace_types: ['remote'] });
    expect(remote.reasons).toEqual(['Remote role (you accept remote work)', 'Work mode matches Remote']);
    const onsite = { title: 'x', location: 'Pune', workplace_type: 'onsite' };
    expect(scoreJob(onsite, { workplace_types: ['remote'] })).toMatchObject({ gate: null, score: 0, mismatches: ['On-site work is not one of your work modes'] });
    expect(scoreJob(onsite, { workplace_types: ['remote'], strict: { work_mode: true } }).gate).toBe('On-site work is not one of your work modes');
  });

  it('compares experience only when the posting states it', () => {
    const prefs = { experience_min: 3, experience_max: 5 };
    expect(scoreJob({ title: 'x', description: 'Requires 4+ years of experience.' }, prefs).components[0]).toMatchObject({ status: 'match', detail: 'Experience fits: asks for 4+ years (you: 3–5 years)' });
    expect(scoreJob({ title: 'x', description: 'Requires 6+ years.' }, prefs).components[0]).toMatchObject({ status: 'partial', value: 0.5 });
    expect(scoreJob({ title: 'x', description: 'Requires 8-10 years.' }, prefs).components[0]).toMatchObject({ status: 'mismatch', value: 0, detail: 'Asks for 8–10 years; you set 3–5 years' });
    expect(scoreJob({ title: 'x', description: '0-2 years.' }, prefs).mismatches).toEqual(['Role is for 0–2 years; you set 3–5 years']);
    const unstated = scoreJob({ title: 'Senior Engineer', description: 'Join our team.' }, prefs);
    expect(unstated).toMatchObject({ score: 50, gaps: ['Experience requirement not stated'] }); // "Senior" is not turned into years
    expect(statedExperience({ title: 'Senior Engineer', description: 'Join our team.' })).toBeNull();
    expect(statedExperience({ experience_min: 2, experience_max: 4 })).toMatchObject({ min: 2, max: 4 });
  });
});

describe('relevance score', () => {
  const job = { title: 'Senior Backend Engineer', description: 'APIs with Node.js, Express and MySQL. 3-5 years experience.', location: 'Gurugram, Haryana', workplace_type: 'hybrid', employment_type: null };
  const prefs = { keywords: ['Backend Developer'], preferred_skills: ['nodejs', 'Express', 'MySQL', 'Kafka'], locations: ['Delhi NCR'], workplace_types: ['hybrid'], employment_types: ['full_time'], experience_min: 3, experience_max: 6 };

  it('weights every component and explains it', () => {
    const r = scoreJob(job, prefs);
    // title 35×1 + skills 25×0.75 + location 15×1 + work mode 10×1 + employment 5×0.5 (unknown) + experience 10×1 = 91.25
    expect(r.score).toBe(91);
    expect(r.quality).toBe('strong');
    expect(r.coverage).toBe(0.95);
    expect(r.components.map((c) => [c.key, c.status, c.points, c.max])).toEqual([
      ['title', 'match', 35, 35],
      ['skills', 'match', 19, 25],
      ['location', 'match', 15, 15],
      ['work_mode', 'match', 10, 10],
      ['employment', 'unknown', 3, 5],
      ['experience', 'match', 10, 10],
    ]);
    expect(r.reasons).toEqual(['Title matches “Backend Developer”', 'Skills match Node.js, Express and MySQL', 'Location matches Delhi NCR', 'Work mode matches Hybrid', 'Experience fits: asks for 3–5 years (you: 3–6 years)']);
    expect(r.gaps).toEqual(['Employment type not stated']);
    expect(r.mismatches).toEqual([]);
  });

  it('only counts components the user set, and honours custom weights', () => {
    expect(scoreJob(job, { keywords: ['Backend Developer'] }).score).toBe(100);
    expect(scoreJob(job, {}).score).toBeNull(); // nothing to compare against
    expect(scoreJob(job, {}).quality).toBe('unscored');
    const titleOnly = scoreJob(job, { ...prefs, weights: { ...DEFAULT_WEIGHTS, skills: 0, location: 0, work_mode: 0, employment: 0, experience: 0 } });
    expect(titleOnly.score).toBe(100);
  });

  it('gives incomplete postings a qualified score instead of zero', () => {
    const sparse = scoreJob({ title: 'Backend Engineer' }, prefs);
    // title 35 + every other component unknown (half credit): 35 + 32.5 = 67.5 → 68, judged on 35% of the weight
    expect(sparse.score).toBe(68);
    expect(sparse.coverage).toBe(0.35);
    expect(sparse.quality).toBe('good_limited');
    expect(sparse.gaps).toEqual(['Skills not listed in the posting', 'Location not stated', 'Work mode not stated', 'Employment type not stated', 'Experience requirement not stated']);
    expect(qualityOf(85, 1)).toBe('strong');
    expect(qualityOf(30, 0.2)).toBe('weak_limited');
  });

  it('never presents a sparse posting as confidently as a detailed one', () => {
    const detailed = scoreJob(job, prefs);
    const sparse = scoreJob({ title: job.title }, prefs);
    expect(sparse.score).toBeLessThan(detailed.score);
    expect(sparse.coverage).toBeLessThan(detailed.coverage);
    // A limited score is never labelled "strong", even if the numbers were high.
    expect(qualityOf(95, 0.4)).toBe('good_limited');
    expect(qualityOf(95, 0.6)).toBe('good'); // "strong" needs ≥ 75% of the weight known
    expect(qualityOf(95, 0.75)).toBe('strong');
    // Even a perfect title with every other detail missing stays below "strong" (half credit is capped by design).
    for (const weights of [DEFAULT_WEIGHTS, { ...DEFAULT_WEIGHTS, title: 100 }, { ...DEFAULT_WEIGHTS, title: 1 }]) {
      const r = scoreJob({ title: 'Backend Engineer' }, { ...prefs, weights });
      if (r.coverage < 0.5) expect(r.quality, JSON.stringify(weights)).toMatch(/_limited$/);
      expect(r.quality).not.toBe('strong');
    }
  });

  it('never invents reasons', () => {
    const r = scoreJob({ title: 'Backend Engineer', description: 'Build APIs.' }, prefs);
    for (const reason of r.reasons) expect(reason).toMatch(/Backend|Build/);
    expect(r.reasons).toEqual(['Title matches “Backend Developer”']);
    expect(r.matched_skills).toEqual([]);
  });

  it('discovery keeps mismatching jobs by default, excludes them only when required, and applies the minimum score', () => {
    expect(matchJob(job, prefs).matched).toBe(true);
    expect(matchJob(job, { ...prefs, min_score: 95 })).toMatchObject({ matched: false, mismatch: 'Relevance 91 is below your minimum of 95' });
    const sales = { ...job, title: 'Account Executive', description: 'Sales.' };
    const soft = matchJob(sales, prefs);
    expect(soft).toMatchObject({ matched: true, mismatch: null });
    expect(soft.match.score).toBeLessThan(matchJob(job, prefs).match.score);
    expect(soft.match.components.find((c) => c.key === 'title')).toMatchObject({ value: 0, status: 'mismatch' });
    expect(matchJob(sales, { ...prefs, strict: { title: true } })).toMatchObject({ matched: false, mismatch: expect.stringMatching(/None of your titles/) });
    expect(matchJob(sales, { ...prefs, min_score: 50 }).matched).toBe(false); // the minimum score still filters
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('stored scores, recalculation and relevance sorting', () => {
  async function seed() {
    const mk = async (title, description, extra = {}) => (await api.post('/api/job-feed').send({ company: { name: 'Acme' }, title, description, ...extra })).body;
    const a = await mk('Account Executive', 'Sell our product to enterprises in India.', { location: 'Mumbai' });
    const b = await mk('Backend Engineer', 'Node.js and MySQL services. 3-5 years.', { location: 'Bengaluru' });
    const c = await mk('Frontend Engineer', 'React and TypeScript.', { location: 'Pune' });
    return { a, b, c };
  }

  it('sorts by highest score and by relevance, keeping filters, tabs and pagination', async () => {
    const { a, b, c } = await seed();
    await api.put('/api/job-discovery/preferences').send({ keywords: ['Backend Developer', 'Software Engineer'], preferred_skills: ['Node.js', 'MySQL'] });
    const byScore = await api.get('/api/job-feed?sort=score');
    expect(byScore.body.items.map((i) => i.id)).toEqual([b.id, c.id, a.id]);
    expect(byScore.body.items[0].match).toMatchObject({ score: 100, quality: 'strong', matched_skills: ['Node.js', 'MySQL'] });
    expect(byScore.body.items[1].match.score).toBe(35); // related category (0.6×35 = 21) + no matching skills (0×25): 21/60
    expect((await api.get('/api/job-feed?sort=relevance')).body.items[0].id).toBe(b.id);
    expect((await api.get('/api/job-feed?sort=newest')).body.items.map((i) => i.id)).toEqual([c.id, b.id, a.id]);
    expect((await api.get('/api/job-feed?sort=oldest')).body.items[0].id).toBe(a.id);
    const page = await api.get('/api/job-feed?sort=score&page_size=1&page=2');
    expect(page.body).toMatchObject({ total: 3, pages: 3 });
    expect(page.body.items[0].id).toBe(c.id);
    expect((await api.get('/api/job-feed?sort=score&min_score=50')).body.items.map((i) => i.id)).toEqual([b.id]);
    await api.post(`/api/job-feed/${b.id}/dismiss`);
    expect((await api.get('/api/job-feed?sort=score&view=dismissed')).body.items.map((i) => i.id)).toEqual([b.id]);
    expect((await api.get('/api/job-feed?sort=score')).body.items.map((i) => i.id)).toEqual([c.id, a.id]);
    expect((await api.get('/api/job-feed?sort=best')).status).toBe(400);
  });

  it('does not rescore unchanged jobs, and rescores after preference or job changes', async () => {
    const { b } = await seed();
    await api.get('/api/job-feed');
    expect(await matchService.refreshStale()).toBe(0); // all fresh
    const before = await db()('job_matches').where({ job_id: b.id }).first();
    expect(before.prefs_hash).toBe(prefsHash(await discoveryPreferences.get()));
    expect(before.score).toBeNull(); // no preferences yet

    // Preferences that affect scoring → every job is stale and rescored.
    await api.put('/api/job-discovery/preferences').send({ keywords: ['Backend Engineer'] });
    expect(await matchService.refreshStale()).toBe(3);
    expect((await db()('job_matches').where({ job_id: b.id }).first()).score).toBe(100);
    // Settings that do not affect scores → nothing to do.
    await api.put('/api/job-discovery/preferences').send({ scheduled_enabled: true, interval_hours: 24, min_score: 10 });
    expect(await matchService.refreshStale()).toBe(0);
    // Feed actions do not invalidate; editing the job does.
    await api.post(`/api/job-feed/${b.id}/save`);
    expect(await matchService.refreshStale()).toBe(0);
    await api.patch(`/api/jobs/${b.id}`).send({ title: 'Office Manager' });
    expect(await matchService.refreshStale()).toBe(1);
    const res = await api.get(`/api/job-feed/${b.id}/match`);
    expect(res.body).toMatchObject({ job_id: b.id, match: { score: 0, mismatches: ['“Office Manager” is not related to your target roles'] } });
    expect((await api.get('/api/job-feed/9999/match')).status).toBe(404);
  });

  it('"Most relevant" applies a separate recency adjustment; "Highest match score" and stored scores ignore time', async () => {
    await api.put('/api/job-discovery/preferences').send({ keywords: ['Backend Engineer'], preferred_skills: ['Node.js', 'MySQL'], weights: { skills: 5 } });
    const mk = async (title, description) => (await api.post('/api/job-feed').send({ company: { name: 'Acme' }, title, description })).body;
    const old = await mk('Backend Engineer', 'Node.js and MySQL.'); // (35 + 5) / 40 = 100
    const fresh = await mk('Backend Engineer', 'Node.js services.'); // (35 + 2.5) / 40 = 93.75 → 94
    const now = new Date('2026-12-21T12:00:00.000Z');
    await db()('jobs').where({ id: old.id }).update({ created_at: '2026-11-01 12:00:00' }); // 50 days before `now`
    await db()('jobs').where({ id: fresh.id }).update({ created_at: '2026-12-21 12:00:00' }); // 0 days
    const list = (sort, at = now) => jobFeedService.list({ sort }, { now: at });

    const relevant = await list('relevance');
    expect(relevant.items.map((i) => i.id)).toEqual([fresh.id, old.id]); // 94 − 0 ranks above 100 − 10
    expect(relevant.items.find((i) => i.id === old.id).ranking).toEqual({ match_score: 100, age_adjustment: 10, ranking_score: 90 });
    expect(relevant.items.find((i) => i.id === fresh.id).ranking).toEqual({ match_score: 94, age_adjustment: 0, ranking_score: 94 });
    const byScore = await list('score');
    expect(byScore.items.map((i) => i.id)).toEqual([old.id, fresh.id]); // raw score only
    expect(byScore.items.every((i) => i.ranking === undefined)).toBe(true);
    expect((await list('newest')).items.every((i) => i.ranking === undefined)).toBe(true);

    // 9 days on: the adjustment grows with age (3 days per point, capped at 10); stored scores and scored_at do not change.
    const stored = await db()('job_matches').orderBy('job_id');
    const later = await list('relevance', new Date('2026-12-30T12:00:00.000Z'));
    expect(later.items.find((i) => i.id === fresh.id).ranking).toEqual({ match_score: 94, age_adjustment: 3, ranking_score: 91 });
    expect(later.items.find((i) => i.id === old.id).ranking.age_adjustment).toBe(10);
    expect(await db()('job_matches').orderBy('job_id')).toEqual(stored);
    expect(later.items.map((i) => i.id)).toEqual([fresh.id, old.id]); // 91 > 90
    expect(later.items.map((i) => i.match.score)).toEqual(relevant.items.map((i) => i.match.score));
  });

  it('strict ("required") preferences are opt-in per preference, and reading never rewrites saved preferences', async () => {
    // Preferences saved before this option existed read with every preference soft, and GET does not write them back.
    await settingsRepository.setMany({ job_discovery: { keywords: ['Backend'], locations: ['Pune'] } });
    const raw = async () => JSON.stringify(await settingsRepository.get('job_discovery'));
    const before = await raw();
    expect((await api.get('/api/job-discovery/preferences')).body).toMatchObject({ keywords: ['Backend'], locations: ['Pune'], strict: { title: false, location: false, work_mode: false, employment: false } });
    expect(await raw()).toBe(before);
    // Turning one on keeps the others as they were.
    const put = await api.put('/api/job-discovery/preferences').send({ strict: { location: true } });
    expect(put.body.strict).toEqual({ title: false, location: true, work_mode: false, employment: false });
    expect((await api.put('/api/job-discovery/preferences').send({ strict: { work_mode: true } })).body.strict).toEqual({ title: false, location: true, work_mode: true, employment: false });
    expect(put.body).toMatchObject({ keywords: ['Backend'], locations: ['Pune'] });
    // Strict settings change what discovery keeps, not the score: no rescoring needed.
    await api.get('/api/job-feed');
    await api.put('/api/job-discovery/preferences').send({ strict: { title: true } });
    expect(await matchService.refreshStale()).toBe(0);
  });

  it('validates the new preferences', async () => {
    const ok = await api.put('/api/job-discovery/preferences').send({ preferred_skills: ['Node.js'], avoid_skills: ['PHP'], experience_min: 2, experience_max: 5, min_score: 40, weights: { skills: 40 } });
    expect(ok.body).toMatchObject({ preferred_skills: ['Node.js'], avoid_skills: ['PHP'], experience_min: 2, experience_max: 5, min_score: 40, weights: { title: 35, skills: 40 } });
    for (const bad of [{ min_score: 101 }, { experience_min: -1 }, { weights: { title: 'x' } }, { weights: { other: 5 } }, { experience_min: 6 }, { weights: { title: 0, skills: 0, location: 0, work_mode: 0, employment: 0, experience: 0 } }]) {
      const r = await api.put('/api/job-discovery/preferences').send(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect((await api.put('/api/job-discovery/preferences').send({ experience_min: null, experience_max: null })).body).toMatchObject({ experience_min: null, experience_max: null });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('cross-source duplicate detection', () => {
  it('compares descriptions and locations conservatively', () => {
    expect(descriptionSimilarity(JD(), JD('Apply today.'))).toBeGreaterThan(0.9);
    expect(descriptionSimilarity('Short text.', 'Short text.')).toBeNull(); // too short to judge
    expect(descriptionSimilarity(JD(), 'A completely different role about designing marketing campaigns for consumer brands across many channels, measuring results, running experiments, writing copy, managing agencies, budgets and timelines, and reporting to the head of growth every week with clear recommendations and next steps for the team and for leadership.')).toBeLessThan(0.1);
    expect(locationsCompatible('Bengaluru', 'Bengaluru, India')).toBe(true);
    expect(locationsCompatible('Bangalore', 'Bengaluru, Karnataka')).toBe(true);
    expect(locationsCompatible('Bengaluru', 'Pune')).toBe(false);
    expect(locationsCompatible(null, 'Pune')).toBe(false);
  });

  async function twoBoards(ghJobs, leverJobs) {
    boards({ [GH_URL('acme')]: { jobs: ghJobs }, [LEVER_URL('acme')]: leverJobs });
    const s1 = await svc().addSource({ platform: 'greenhouse', board: 'acme', company_name: 'Acme' });
    const s2 = await svc().addSource({ platform: 'lever', board: 'acme', company_name: 'Acme Inc.' });
    const r1 = await svc().runSource(s1.id);
    const r2 = await svc().runSource(s2.id);
    return { s1, s2, r1, r2 };
  }
  const jobCount = async () => Number((await db()('jobs').count({ n: '*' }).first()).n);

  it('merges the same opening listed on Greenhouse and Lever into one job', async () => {
    const { r1, r2 } = await twoBoards([gh(1, 'Senior Backend Engineer', 'Bengaluru, India', JD())], [lever(LID(1), 'Senior Backend Engineer', 'Bengaluru', JD('Apply today.'))]);
    expect(r1.jobs_new).toBe(1);
    expect(r2).toMatchObject({ jobs_new: 0, jobs_updated: 1 });
    expect(await jobCount()).toBe(1);
    const postings = await db()('job_source_postings').orderBy('id');
    expect(postings.map((p) => p.link_reason)).toEqual(['created', 'similar']);
    const feed = await api.get('/api/job-feed');
    expect(feed.body.items[0].discovery.found_on.map((f) => [f.platform_label, f.link_reason])).toEqual([['Greenhouse', 'created'], ['Lever', 'similar']]);
    // Re-running both boards stays idempotent.
    await svc().runSource(postings[0].source_id);
    await svc().runSource(postings[1].source_id);
    expect(await jobCount()).toBe(1);
  });

  it('keeps distinct openings apart when anything is uncertain', async () => {
    const cases = [
      ['different level', [gh(1, 'Senior Backend Engineer', 'Bengaluru', JD())], [lever(LID(1), 'Backend Engineer', 'Bengaluru', JD())]],
      ['different city', [gh(1, 'Backend Engineer', 'Bengaluru', JD())], [lever(LID(1), 'Backend Engineer', 'Pune', JD())]],
      ['location missing on one', [gh(1, 'Backend Engineer', 'Bengaluru', JD())], [lever(LID(1), 'Backend Engineer', null, JD())]],
      ['description missing', [gh(1, 'Backend Engineer', 'Bengaluru', JD())], [lever(LID(1), 'Backend Engineer', 'Bengaluru', '')]],
      ['different description', [gh(1, 'Backend Engineer', 'Bengaluru', JD())], [lever(LID(1), 'Backend Engineer', 'Bengaluru', JD().replace(/payments platform.*$/, 'search and recommendations platform. Our stack is Go, gRPC and Cassandra on GCP with Pub/Sub. You will own ranking services, experiment pipelines, relevance tuning and indexing, and partner with data science on models that serve personalised results to every user of our marketplace.'))]],
    ];
    for (const [name, g, l] of cases) {
      await db()('job_source_postings').del();
      await db()('job_source_runs').del();
      await db()('job_sources').del();
      await db()('jobs').del();
      await twoBoards(g, l);
      expect(await jobCount(), name).toBe(2);
    }
  });

  it('never merges two postings of the same board, and does not guess between look-alikes', async () => {
    // Two identical requisitions on one board are two openings.
    await twoBoards([gh(1, 'Backend Engineer', 'Bengaluru', JD()), gh(2, 'Backend Engineer', 'Bengaluru', JD())], []);
    expect(await jobCount()).toBe(2);
    // A Lever posting that looks like both: ambiguous → kept as its own job.
    boards({ [LEVER_URL('acme-careers')]: [lever(LID(1), 'Backend Engineer', 'Bengaluru', JD())] });
    const s = await svc().addSource({ platform: 'lever', board: 'acme-careers', company_name: 'Acme' });
    await svc().runSource(s.id);
    expect(await jobCount()).toBe(3);
  });

  it('linking a duplicate preserves tracked, saved and dismissed jobs', async () => {
    const tracked = (await api.post('/api/jobs').send({ company: { name: 'Acme' }, title: 'Senior Backend Engineer', description: JD(), location: 'Bengaluru, India', job_url: 'https://acme.com/careers/1' })).body;
    const saved = (await api.post('/api/job-feed').send({ company: { name: 'Acme' }, title: 'Data Engineer', description: JD('Data team.'), location: 'Pune', job_url: 'https://acme.com/careers/2' })).body;
    await api.post(`/api/job-feed/${saved.id}/save`);
    const dismissed = (await api.post('/api/job-feed').send({ company: { name: 'Acme' }, title: 'Frontend Engineer', description: JD('Web team.'), location: 'Pune', job_url: 'https://acme.com/careers/3' })).body;
    await api.post(`/api/job-feed/${dismissed.id}/dismiss`);
    await twoBoards(
      [gh(1, 'Senior Backend Engineer', 'Bengaluru', JD()), gh(2, 'Data Engineer', 'Pune', JD('Data team.')), gh(3, 'Frontend Engineer', 'Pune, India', JD('Web team.'))],
      []
    );
    expect(await jobCount()).toBe(3);
    const rows = Object.fromEntries((await db()('jobs').select('id', 'feed_status', 'job_url')).map((r) => [r.id, r]));
    expect(rows[tracked.id]).toMatchObject({ feed_status: 'saved', job_url: 'https://acme.com/careers/1' });
    expect(rows[saved.id].feed_status).toBe('saved');
    expect(rows[dismissed.id].feed_status).toBe('dismissed');
    expect(await db()('applications').where({ job_id: tracked.id }).first()).toBeTruthy();
    expect((await db()('job_source_postings').select('link_reason')).map((p) => p.link_reason)).toEqual(['similar', 'similar', 'similar']);
  });
});

describe('migration', () => {
  it('is reversible and keeps jobs and discovery data', async () => {
    await api.post('/api/job-feed').send({ company: { name: 'Acme' }, title: 'Backend Engineer' });
    await api.get('/api/job-feed');
    expect(Number((await db()('job_matches').count({ n: '*' }).first()).n)).toBe(1);
    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down(); // M7.4 (people targeting)
    await db().migrate.down(); // M7.3 (provider usage)
    await db().migrate.down(); // M7.2 (people runs)
    await db().migrate.down(); // M7.1 (contact evidence)
    await db().migrate.down(); // M5 (job matching)
    expect(await db().schema.hasTable('job_matches')).toBe(false);
    expect(await db().schema.hasColumn('job_source_postings', 'link_reason')).toBe(false);
    expect(await db().schema.hasTable('job_source_postings')).toBe(true);
    expect(Number((await db()('jobs').count({ n: '*' }).first()).n)).toBe(1);
    await db().migrate.latest();
    expect(await db().schema.hasTable('job_matches')).toBe(true);
  });
});
