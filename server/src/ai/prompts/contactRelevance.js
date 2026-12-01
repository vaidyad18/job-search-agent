import { z } from 'zod';

export const relevanceOutput = z.object({
  contacts: z
    .array(z.object({ id: z.coerce.number().int(), relevance: z.coerce.number().min(0).max(1).catch(0), reason: z.string().catch('').transform((s) => s.slice(0, 240)) }))
    .nullish()
    .transform((v) => v || []),
});

export const RELEVANCE_SYSTEM = `You rank people at a company by how useful they are to contact about ONE specific job opening.
Prefer: the engineering manager / tech lead of the team that owns the role, then senior engineers on that team, then other engineers in the same area.
Down-rank: executives, people in unrelated departments, and anyone whose details don't suggest they work on this kind of system.
Use ONLY the given designations, departments and evidence snippets. Do not assume facts that aren't shown.
Reply with JSON: {"contacts":[{"id":number,"relevance":0..1,"reason":"one short sentence citing the evidence"}]}`;

export function buildRelevancePrompt(job, contacts) {
  const j = { title: job.title, department: job.department, category: job.job_category, seniority: job.seniority_level, skills: (job.required_skills || []).slice(0, 12), location: job.location };
  const cs = contacts.map((c) => ({ id: c.id, designation: c.designation, department: c.department, location: c.location, evidence: (c.evidence || '').slice(0, 220) }));
  return `JOB: ${JSON.stringify(j)}\n\nPEOPLE:\n${JSON.stringify(cs)}`;
}
