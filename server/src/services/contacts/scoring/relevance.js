import { containsPhrase } from '../../matching/scorer.js';
import { classifyLevel } from '../roles.js';
import { locationMatchesAny } from '../../discovery/targeting/extract.js';

/**
 * Job relevance (M7.5, 0–100): how useful this person is to contact about THIS job. Per job, from the job's targeting
 * (M7.4). Deterministic weighted components, like the M5 job match:
 *
 *   role      40  target-role phrase in their title 40 · same kind of role as a target 34 · otherwise by role
 *                 (hiring manager 38, EM / tech lead 32, director 26, senior engineer 24, engineer 18–20, SDE I 14,
 *                 technical recruiter 30, recruiter 18, talent acquisition 14–22, unclear 4) · a role this job's
 *                 targeting leaves out 0 · not stated 8
 *   team      20  works on a target team (title/department) 20 · a source mentions them with it 14 · target
 *                 department 10 · the job's broad function only 6 · not stated 6 (neutral) · a different team −5
 *   location  15  in a target place 15 · not stated 5 · location not used for this job 8 · elsewhere: 2 in
 *                 "signal" mode, −5 in "filter" mode
 *   seniority 15  how their level fits the job's level (table below); job level or theirs unknown 8 (neutral)
 *   skills    10  distinct required skills named in their title, department, notes or their sources: 4 each, max 10.
 *                 Generic words never count; a skill counts once however many sources repeat it.
 *
 * Never inputs: identity confidence, employment status, email trust or deliverability. Missing information gets a
 * neutral share, not zero; only explicit contradictions take points away. Rejected people score 0.
 * With your opt-in AI ranking (D6) the final score is 60% this score + 40% the AI's, and the AI part is listed as its
 * own component.
 */
export const RELEVANCE_VERSION = 1;
export const RELEVANCE_WEIGHTS = { role: 40, team: 20, location: 15, seniority: 15, skills: 10 };
const LABELS = { role: 'Role', team: 'Team', location: 'Location', seniority: 'Seniority fit', skills: 'Skill mentions', ai: 'AI ranking (your consent)' };

const LEVEL_POINTS = { hiring_manager: 38, engineering_manager: 32, tech_lead: 32, engineering_director: 26, senior_engineer: 24, engineer_ii: 20, engineer: 18, engineer_i: 14, recruiter: 18, talent_acquisition: 14, other: 4, executive: 14, hr: 10, sales_marketing: 0 };
const LEVEL_WORDS = {
  hiring_manager: 'Hiring manager',
  engineering_manager: 'Engineering manager',
  tech_lead: 'Technical lead',
  engineering_director: 'Engineering leadership',
  senior_engineer: 'Senior engineer',
  engineer_ii: 'Engineer (SDE II level)',
  engineer: 'Engineer',
  engineer_i: 'Engineer (SDE I level)',
  recruiter: 'Recruiter',
  talent_acquisition: 'Talent acquisition',
  other: 'Role unclear',
  executive: 'Executive',
  hr: 'HR',
  sales_marketing: 'Sales / marketing',
};
const TECH_RE = /\b(tech(nical)?|engineering|software|developer|it|product)\b/i;
const GENERIC_SKILLS = new Set(['communication', 'teamwork', 'collaboration', 'leadership', 'problem solving', 'problem-solving', 'ownership', 'english', 'agile', 'scrum', 'testing', 'design', 'software', 'engineering', 'coding', 'programming', 'development', 'management', 'computer science']);
const GENERIC_DEPARTMENTS = new Set(['engineering', 'technology', 'product', 'r&d', 'research and development', 'it', 'software']);

/** The person's own level bucket, and the job's. */
const PERSON_BUCKET = { hiring_manager: 'lead', engineering_manager: 'lead', tech_lead: 'lead', engineering_director: 'director', senior_engineer: 'senior', engineer_ii: 'peer', engineer: 'peer', engineer_i: 'junior' };
function jobBucket(seniority) {
  const s = String(seniority || '').toLowerCase();
  if (!s) return null;
  if (/manager|director|head|vp/.test(s)) return 'manager';
  if (/senior|staff|principal|lead/.test(s)) return 'senior';
  if (/intern|entry|junior|graduate|associate/.test(s)) return 'junior';
  if (/mid/.test(s)) return 'mid';
  return null;
}
const SENIORITY_TABLE = {
  manager: { director: 15, lead: 15, senior: 8, peer: 5, junior: 3 },
  senior: { lead: 15, director: 12, senior: 12, peer: 8, junior: 4 },
  mid: { lead: 13, director: 8, senior: 15, peer: 15, junior: 10 },
  // Managers and leads just above senior engineers: they hire or refer. A peer on the very team still beats a manager elsewhere.
  junior: { lead: 14, director: 6, senior: 12, peer: 15, junior: 15 },
};
const SENIORITY_WHY = {
  lead: 'leads or manages the team this level reports into',
  director: 'leadership above the team',
  senior: 'a senior engineer',
  peer: 'a peer-level engineer',
  junior: 'an early-career engineer',
};

/** Is this role left out by the job's targeting (M7.4 include toggles; sales/marketing always)? */
function leftOut(level, include = {}) {
  if (level === 'sales_marketing') return 'Sales and marketing roles are not targeted';
  if (level === 'executive' && !include.executives) return 'Executives are not included in this job’s targeting';
  if (level === 'hr' && !include.hr_generalists) return 'HR generalists are not included in this job’s targeting';
  if ((level === 'recruiter' || level === 'talent_acquisition') && include.recruiters === false) return 'Recruiters are turned off in this job’s targeting';
  return null;
}

/**
 * @param contact    { designation, department, location, notes, review_status }
 * @param job        { title, seniority_level, required_skills, department, job_category }
 * @param targeting  effective targeting or a run snapshot: { teams, departments, roles, locations, location_mode, include, seniority }
 * @param texts      evidence snippets of this person's sources (each counted once)
 * @param ai         { score: 0..100, reason } from the opt-in AI ranking, or null
 * Returns { score, rule_score, components: [{ key, label, max, points, status, detail }], reason }.
 */
export function jobRelevance({ contact, job = {}, targeting = null, texts = [], ai = null }) {
  const t = targeting || {};
  const include = { recruiters: true, hr_generalists: false, executives: false, ...(t.include || {}) };
  const components = [];
  const add = (key, points, status, detail) => components.push({ key, label: LABELS[key], max: RELEVANCE_WEIGHTS[key] ?? null, points, status, detail });
  const designation = contact.designation || '';
  const level = classifyLevel(designation);
  const own = [designation, contact.department || ''].join(' · ');
  const sourceText = [...new Set(texts.filter(Boolean).map((x) => String(x)))].join('\n');

  // Role
  const out = leftOut(level, include);
  if (!designation.trim()) add('role', 8, 'unknown', 'Role not stated');
  else if (out) add('role', 0, 'mismatch', out);
  else {
    const roles = t.roles || [];
    const exact = roles.find((r) => containsPhrase(designation, r));
    const sameKind = !exact && roles.find((r) => !['other', 'engineer'].includes(classifyLevel(r)) && classifyLevel(r) === level);
    if (exact) add('role', 40, 'match', `Title matches a target role: ${exact}`);
    else if (sameKind) add('role', 34, 'match', `${LEVEL_WORDS[level]}, the same kind of role as the target “${sameKind}”`);
    else if (level === 'recruiter' || level === 'talent_acquisition') {
      const tech = TECH_RE.test(designation);
      const pts = level === 'recruiter' ? (tech ? 30 : 18) : tech ? 22 : 14;
      add('role', pts, tech ? 'match' : 'partial', tech ? `${LEVEL_WORDS[level]} focused on technical hiring` : `${LEVEL_WORDS[level]} (not stated to be technical)`);
    } else add('role', LEVEL_POINTS[level] ?? 4, level === 'other' ? 'unknown' : 'partial', LEVEL_WORDS[level] || 'Role unclear');
  }

  // Team / department
  const teams = t.teams || [];
  const depts = (t.departments || []).filter((d) => !GENERIC_DEPARTMENTS.has(String(d).toLowerCase()));
  const broad = (t.departments || []).filter((d) => GENERIC_DEPARTMENTS.has(String(d).toLowerCase()));
  const teamOwn = teams.find((x) => containsPhrase(own, x));
  const teamSrc = !teamOwn && teams.find((x) => containsPhrase(sourceText, x));
  const deptOwn = depts.find((x) => containsPhrase(own, x) || containsPhrase(sourceText, x));
  const broadOwn = broad.find((x) => containsPhrase(own, x)) || (broad.length && ['hiring_manager', 'engineering_manager', 'tech_lead', 'engineering_director', 'senior_engineer', 'engineer_ii', 'engineer', 'engineer_i'].includes(level) && /^engineering$/i.test(broad[0]) ? broad[0] : null);
  if (!teams.length && !depts.length && !broad.length) add('team', 6, 'unknown', 'No team or department targeted for this job');
  else if (teamOwn) add('team', 20, 'match', `Works on ${teamOwn}`);
  else if (teamSrc) add('team', 14, 'partial', `A source mentions them with ${teamSrc}`);
  else if (deptOwn) add('team', 10, 'partial', `In the ${deptOwn} department`);
  else if (contact.department && (teams.length || depts.length) && !broad.some((x) => containsPhrase(contact.department, x))) add('team', -5, 'mismatch', `States a different team or department (${contact.department})`);
  else if (broadOwn) add('team', 6, 'partial', `${broadOwn}, the job’s broad function`);
  else add('team', 6, 'unknown', 'Team not stated');

  // Location
  const places = (t.locations || []).filter((l) => l.kind !== 'remote');
  const mode = t.location_mode || 'any';
  if (mode === 'any' || !places.length) add('location', 8, 'unknown', mode === 'any' ? 'Location is not used for this job' : 'Only remote targets: location is not used');
  else if (!contact.location) add('location', 5, 'unknown', 'Location not stated');
  else if (locationMatchesAny(contact.location, places)) add('location', 15, 'match', `In a target location (${contact.location})`);
  else if (mode === 'filter') add('location', -5, 'mismatch', `Outside the target locations (${contact.location})`);
  else add('location', 2, 'mismatch', `Outside the target locations (${contact.location}); a ranking signal only for this job`);

  // Seniority
  const jb = jobBucket(t.seniority || job.seniority_level);
  const pb = PERSON_BUCKET[level];
  if (!jb) add('seniority', 8, 'unknown', 'The job’s level is not stated');
  else if (!pb) add('seniority', 8, 'unknown', 'Not an engineering level (neutral)');
  else {
    const pts = SENIORITY_TABLE[jb][pb];
    add('seniority', pts, pts >= 12 ? 'match' : 'partial', `For a ${jb === 'mid' ? 'mid-level' : jb}-level job: ${SENIORITY_WHY[pb]}`);
  }

  // Skills (distinct, specific, from their own details and sources)
  const wanted = [...new Set((job.required_skills || []).map((s) => String(s).trim()).filter((s) => s.length >= 2 && !GENERIC_SKILLS.has(s.toLowerCase())))];
  const hay = `${own}\n${contact.notes || ''}\n${sourceText}`;
  const hits = wanted.filter((s) => containsPhrase(hay, s));
  if (!wanted.length) add('skills', 0, 'unknown', 'The job lists no specific skills');
  else if (hits.length) add('skills', Math.min(10, hits.length * 4), 'match', `Mentions ${hits.slice(0, 4).join(', ')}`);
  else add('skills', 0, 'unknown', 'No required skill mentioned in their details');

  let rule = Math.max(0, Math.min(100, components.reduce((a, c) => a + c.points, 0)));
  if (contact.review_status === 'rejected') {
    components.push({ key: 'rejected', label: 'Rejected', max: null, points: -rule, status: 'mismatch', detail: 'You rejected this person' });
    rule = 0;
  }
  let score = rule;
  if (ai && Number.isFinite(ai.score) && contact.review_status !== 'rejected') {
    score = Math.round(0.6 * rule + 0.4 * Math.max(0, Math.min(100, ai.score)));
    components.push({ key: 'ai', label: LABELS.ai, max: null, points: score - rule, status: 'partial', detail: ai.reason ? `AI: ${ai.reason}` : 'Re-ranked by the AI (60% rules, 40% AI)' });
  }
  const reason = components
    .filter((c) => c.status === 'match' || c.status === 'mismatch' || c.key === 'ai')
    .map((c) => c.detail)
    .join('; ');
  return { score: Math.round(score), rule_score: Math.round(rule), components, reason: reason || components[0].detail };
}
