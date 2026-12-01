import { ROLE_REASON, SOURCE_CONFIDENCE, ROLE_LEVELS, classifyLevel } from './roles.js';

const STOP = new Set(['and', 'the', 'for', 'with', 'team', 'senior', 'engineer', 'engineering', 'software', 'manager', 'lead', 'developer', 'sde', 'staff']);
const tokens = (s) => new Set(String(s || '').toLowerCase().split(/[^a-z0-9+#.]+/).filter((t) => t.length > 2 && !STOP.has(t)));
const BASE = { 1: 0.8, 2: 0.6, 3: 0.45, 4: 0.2, 9: 0.05 };
const SENIOR_JOB = ['senior', 'staff', 'principal', 'lead', 'manager', 'director'];
const ENTRY_JOB = ['intern', 'entry'];

/**
 * Deterministic relevance (0..1) + readable reason. Signals: role priority, team/department match,
 * seniority match, hiring responsibility, skill overlap, source reliability (confidence).
 */
export function scoreContact(contact, job, sources = []) {
  const level = contact.role_level || classifyLevel(contact.designation);
  const info = ROLE_LEVELS[level] || ROLE_LEVELS.other;
  const reasons = [ROLE_REASON[level] || ROLE_REASON.other];
  let score = BASE[info.priority] ?? 0.2;

  const contactText = `${contact.designation || ''} ${contact.department || ''}`;
  const ct = tokens(contactText);
  const jobTeam = tokens(`${job.department || ''} ${job.title || ''} ${(job.job_category || '').replace(/_/g, ' ')}`);
  const overlap = [...jobTeam].filter((t) => ct.has(t));
  if (overlap.length) {
    score += 0.12;
    reasons.push(`same area as the role (${overlap.slice(0, 3).join(', ')})`);
  }
  const lower = `${contactText} ${contact.notes || ''}`.toLowerCase();
  const skillHits = (job.required_skills || []).filter((s) => lower.includes(String(s).toLowerCase()));
  if (skillHits.length) {
    score += Math.min(0.1, skillHits.length * 0.04);
    reasons.push(`mentions ${skillHits.slice(0, 3).join(', ')}`);
  }
  if (/hiring/.test(lower) || level === 'hiring_manager') {
    score += 0.05;
    reasons.push('has hiring responsibility');
  }
  const js = job.seniority_level;
  if (js && SENIOR_JOB.includes(js) && ['engineering_manager', 'tech_lead', 'hiring_manager'].includes(level)) score += 0.04;
  if (js && ENTRY_JOB.includes(js) && ['engineer_i', 'engineer_ii', 'engineer'].includes(level)) {
    score += 0.06;
    reasons.push('peer level for this role');
  }
  if (level === 'recruiter' && /tech|engineer|software|developer/.test(lower)) {
    score += 0.08;
    reasons.push('focuses on technical hiring');
  }
  const confidence = sources.length ? Math.max(...sources.map((s) => SOURCE_CONFIDENCE[s.source_type] ?? 0.5)) : 0.3;
  score *= 0.85 + 0.15 * confidence; // less reliable sources rank slightly lower
  if (contact.review_status === 'rejected') score = 0;
  return { relevance_score: Math.round(Math.min(1, score) * 100) / 100, confidence_score: confidence, relevance_reason: reasons.join('; ') };
}
