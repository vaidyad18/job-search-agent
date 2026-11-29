import { ROLE_WEIGHT, ROLE_REASON, SOURCE_CONFIDENCE } from './roles.js';

const tokens = (s) =>
  new Set(
    String(s || '')
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .filter((t) => t.length > 2 && !['and', 'the', 'for', 'with', 'team', 'senior', 'engineer', 'engineering', 'software', 'manager', 'lead'].includes(t))
  );

/**
 * Deterministic relevance score (0..1) and a human-readable reason.
 * Inputs: contact {role_category, designation, department, notes}, job {title, department, required_skills}, sources [{source_type}].
 */
export function scoreContact(contact, job, sources = []) {
  const reasons = [ROLE_REASON[contact.role_category] || ROLE_REASON.other];
  let score = ROLE_WEIGHT[contact.role_category] ?? 0.2;

  const contactText = `${contact.designation || ''} ${contact.department || ''}`;
  const contactTokens = tokens(contactText);
  const jobTeam = tokens(`${job.department || ''} ${job.title || ''}`);
  const teamOverlap = [...jobTeam].filter((t) => contactTokens.has(t));
  if (teamOverlap.length) {
    score += 0.1;
    reasons.push(`works in an area matching the job (${teamOverlap.slice(0, 3).join(', ')})`);
  }
  const lowerText = `${contactText} ${contact.notes || ''}`.toLowerCase();
  const skillHits = (job.required_skills || []).filter((s) => lowerText.includes(String(s).toLowerCase()));
  if (skillHits.length) {
    score += Math.min(0.15, skillHits.length * 0.05);
    reasons.push(`profile mentions ${skillHits.slice(0, 3).join(', ')}`);
  }
  if (contact.role_category === 'recruiter' && /tech|engineer|software|developer/.test(lowerText)) {
    score += 0.1;
    reasons.push('focuses on technical hiring');
  }
  if (contact.review_status === 'rejected') score = 0;

  const confidence = sources.length ? Math.max(...sources.map((s) => SOURCE_CONFIDENCE[s.source_type] ?? 0.5)) : 0.3;
  return { relevance_score: Math.round(Math.min(1, score) * 100) / 100, confidence_score: confidence, relevance_reason: reasons.join('; ') };
}
