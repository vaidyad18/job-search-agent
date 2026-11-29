import { z } from 'zod';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from '../../db/enums.js';

export const JOB_PROMPT_VERSION = 'job-parse-v1';
const s = z.string().nullish().transform((v) => (v && v.trim() ? v.trim() : null));
const num = z.coerce.number().min(0).max(50).nullish().transform((v) => (v === undefined || Number.isNaN(v) ? null : v));

export const jobParseOutput = z.object({
  title: s,
  company_name: s,
  location: s,
  department: s,
  employment_type: z.enum(EMPLOYMENT_TYPES).nullish().catch(null).transform((v) => v ?? null),
  workplace_type: z.enum(WORKPLACE_TYPES).nullish().catch(null).transform((v) => v ?? null),
  experience_text: s,
  experience_min: num,
  experience_max: num,
  required_skills: z.array(z.string()).nullish().transform((v) => v || []),
  nice_to_have_skills: z.array(z.string()).nullish().transform((v) => v || []),
});

export const JOB_SYSTEM = `You extract structured data from job descriptions. Only report what the text states.
- Never guess a company name, location or salary that is not in the text; use null.
- required_skills: concrete technical skills/tools stated as required. nice_to_have_skills: those stated as preferred/bonus.
- Use the skill names as written in the text (short form, e.g. "React", "PostgreSQL").
- employment_type ∈ ${EMPLOYMENT_TYPES.join(', ')}; workplace_type ∈ ${WORKPLACE_TYPES.join(', ')}; null if not stated.
- experience_min/max are years as numbers; experience_text is the exact phrase.`;

export function buildJobPrompt({ text, known = {} }) {
  return `Known metadata (may be empty): ${JSON.stringify(known)}

Return JSON: {"title","company_name","location","department","employment_type","workplace_type","experience_text","experience_min","experience_max","required_skills":[],"nice_to_have_skills":[]}

JOB DESCRIPTION:
"""
${text.slice(0, 25000)}
"""`;
}
