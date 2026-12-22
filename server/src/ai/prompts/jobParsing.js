import { aiInputLimit } from '../index.js';
import { z } from 'zod';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, SENIORITY_LEVELS } from '../../db/enums.js';

export const JOB_PROMPT_VERSION = 'job-parse-v2';
const s = z.string().nullish().catch(null).transform((v) => (v && String(v).trim() ? String(v).trim() : null));
const num = z.coerce.number().min(0).nullish().catch(null).transform((v) => (v === undefined || Number.isNaN(v) ? null : v));
const list = z.array(z.any()).nullish().catch([]).transform((v) => (v || []).map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean));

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
  seniority_level: z.enum(SENIORITY_LEVELS).nullish().catch(null).transform((v) => v ?? null),
  job_category: s,
  salary_min: num,
  salary_max: num,
  salary_currency: s,
  salary_period: z.enum(['year', 'month', 'hour']).nullish().catch(null).transform((v) => v ?? null),
  required_skills: list,
  nice_to_have_skills: list,
  tech_stack: list,
  responsibilities: list,
  qualifications: list,
  education_requirements: list,
  key_requirements: list,
  benefits: list,
  application_url: s,
  hiring_contacts: z
    .array(z.object({ name: s, title: s, email: s, linkedin_url: s }))
    .nullish()
    .catch([])
    .transform((v) => v || []),
  inferred_fields: list, // fields the model classified rather than read from the text
  evidence: z.record(z.string(), z.any()).nullish().catch({}).transform((v) => v || {}), // field → short verbatim quote
});

export const JOB_SYSTEM = `You extract structured data from a job description (JD). You are an extractor, not a writer.
FACTUAL fields (title, company_name, location, department, employment_type, workplace_type, experience_*, salary_*, education_requirements, application_url, hiring_contacts):
- Fill ONLY if the JD states it. Otherwise null / []. Never guess salary, experience, location, company, contacts or URLs.
- For each factual field you fill, put a short verbatim quote from the JD in "evidence" (e.g. "evidence": {"salary_min": "$120k – $150k"}).
CLASSIFICATION fields (seniority_level, job_category) may be inferred from the title and requirements; list them in "inferred_fields" when not stated.
LISTS: responsibilities, qualifications (required), education_requirements, benefits — copy each bullet as written (trim bullet symbols).
key_requirements: the 3-6 most important requirements, phrased with the JD's own words.
required_skills / nice_to_have_skills / tech_stack: concrete technologies named in the JD (short names like "React", "PostgreSQL").
hiring_contacts: only people or emails explicitly given as contacts in the JD.
seniority_level ∈ ${SENIORITY_LEVELS.join(', ')}; employment_type ∈ ${EMPLOYMENT_TYPES.join(', ')}; workplace_type ∈ ${WORKPLACE_TYPES.join(', ')}.
job_category: one of backend, frontend, full_stack, mobile, data, machine_learning, devops, qa, security, software_engineering, other.
Salary numbers are plain numbers in full units (e.g. 120000, or 1800000 for 18 LPA).`;

export function buildJobPrompt({ text, known = {} }) {
  return `Known metadata from structured sources (trust these): ${JSON.stringify(known)}

Return ONE JSON object with keys: title, company_name, location, department, employment_type, workplace_type, experience_text, experience_min, experience_max, seniority_level, job_category, salary_min, salary_max, salary_currency, salary_period, required_skills, nice_to_have_skills, tech_stack, responsibilities, qualifications, education_requirements, key_requirements, benefits, application_url, hiring_contacts [{name,title,email,linkedin_url}], inferred_fields, evidence.

JOB DESCRIPTION:
"""
${text.slice(0, aiInputLimit(25000))}
"""`;
}
