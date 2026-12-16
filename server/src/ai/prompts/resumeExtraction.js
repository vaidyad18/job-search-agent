import { aiInputLimit } from '../index.js';
import { z } from 'zod';

export const RESUME_PROMPT_VERSION = 'resume-extract-v1';

const s = z.string().nullish().transform((v) => (v && v.trim() ? v.trim() : null));
const list = z.array(z.string()).nullish().transform((v) => (v || []).map((x) => String(x).trim()).filter(Boolean));

/** Lenient schema for model output; cleaned into profileImportSchema shape by the service. */
export const resumeExtractionOutput = z.object({
  basics: z
    .object({ full_name: s, headline: s, summary: s, location: s, years_of_experience: z.number().nullish() })
    .nullish()
    .transform((v) => v || {}),
  skills: z.array(z.object({ name: z.string(), category: s })).nullish().transform((v) => v || []),
  experiences: z
    .array(z.object({ type: z.enum(['work', 'internship']).nullish(), company: s, title: s, location: s, start_date: s, end_date: s, bullets: list, technologies: list }))
    .nullish()
    .transform((v) => v || []),
  projects: z
    .array(z.object({ name: s, description: s, technologies: list, bullets: list, url: s, repo_url: s }))
    .nullish()
    .transform((v) => v || []),
  education: z
    .array(z.object({ institution: s, degree: s, field: s, start_date: s, end_date: s, grade: s }))
    .nullish()
    .transform((v) => v || []),
  achievements: z
    .array(z.object({ title: s, description: s, date: s, url: s }))
    .nullish()
    .transform((v) => v || []),
});

export const RESUME_SYSTEM = `You convert resume text into structured JSON. You are an extractor, not a writer.
Rules:
- Copy facts exactly as written. Never invent, embellish, infer or summarise beyond the text.
- If a field is not present in the text, use null (or an empty array).
- Keep bullet points verbatim (you may trim leading symbols).
- Dates: use "YYYY-MM" when month and year are given, "YYYY" when only the year is given, null for "Present"/current end dates.
- "type" is "internship" only if the role is explicitly an internship.
- Skills: list each distinct technical skill once; category is one of "language", "framework", "database", "cloud", "tool", "other".
- Contact details have been redacted; do not try to reconstruct them.`;

export function buildResumePrompt(resumeText) {
  return `Extract the resume below into JSON with exactly this shape:
{
  "basics": { "full_name": string|null, "headline": string|null, "summary": string|null, "location": string|null, "years_of_experience": number|null },
  "skills": [{ "name": string, "category": string|null }],
  "experiences": [{ "type": "work"|"internship", "company": string, "title": string, "location": string|null, "start_date": string|null, "end_date": string|null, "bullets": string[], "technologies": string[] }],
  "projects": [{ "name": string, "description": string|null, "technologies": string[], "bullets": string[], "url": string|null, "repo_url": string|null }],
  "education": [{ "institution": string, "degree": string|null, "field": string|null, "start_date": string|null, "end_date": string|null, "grade": string|null }],
  "achievements": [{ "title": string, "description": string|null, "date": string|null, "url": string|null }]
}

RESUME TEXT:
"""
${resumeText.slice(0, aiInputLimit(30000))}
"""`;
}
