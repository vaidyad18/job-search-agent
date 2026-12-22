import { z } from 'zod';
import { optStr, optUrl, strList } from './common.js';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, JOB_SOURCE_TYPES, APPLICATION_STATUSES, SENIORITY_LEVELS, SALARY_PERIODS, FIELD_STATUSES } from '../db/enums.js';

const years = z.number().min(0).max(50).nullish().transform((v) => v ?? null);

export const companyInputSchema = z.object({
  name: z.string().trim().min(1, 'Company name is required').max(200),
  website: optUrl(),
});

export const jobFieldsSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(300),
  description: optStr(60000),
  required_skills: strList(100, 100),
  nice_to_have_skills: strList(100, 100),
  experience_text: optStr(300),
  experience_min: years,
  experience_max: years,
  location: optStr(300),
  employment_type: z.enum(EMPLOYMENT_TYPES).nullish().transform((v) => v ?? null),
  workplace_type: z.enum(WORKPLACE_TYPES).nullish().transform((v) => v ?? null),
  department: optStr(200),
  job_url: optUrl(),
  application_url: optUrl(),
  original_description: optStr(60000),
  responsibilities: strList(40, 1000),
  qualifications: strList(40, 1000),
  education_requirements: strList(10, 500),
  tech_stack: strList(100, 100),
  key_requirements: strList(15, 500),
  benefits: strList(40, 500),
  hiring_contacts: z
    .array(z.object({ name: optStr(200), title: optStr(200), email: optStr(320), linkedin_url: optStr(500) }))
    .max(20)
    .default([]),
  seniority_level: z.enum(SENIORITY_LEVELS).nullish().transform((v) => v ?? null),
  job_category: optStr(50),
  salary_min: z.number().min(0).nullish().transform((v) => v ?? null),
  salary_max: z.number().min(0).nullish().transform((v) => v ?? null),
  salary_currency: optStr(8),
  salary_period: z.enum(SALARY_PERIODS).nullish().transform((v) => v ?? null),
  field_meta: z
    .record(z.string(), z.object({ status: z.enum(FIELD_STATUSES), confidence: z.number().min(0).max(1), source: z.string().nullish() }))
    .nullish()
    .transform((v) => v ?? null),
});

export const jobCreateSchema = jobFieldsSchema.extend({
  company: companyInputSchema,
  source_type: z.enum(JOB_SOURCE_TYPES).default('manual'),
  ats_job_id: optStr(100),
  raw_extraction: z.any().optional(),
});

export const jobExtractSchema = z
  .object({ url: optUrl(), text: optStr(60000), company_name: optStr(200), title: optStr(300) })
  .refine((v) => v.url || (v.text && v.text.length >= 50), 'Provide a job URL or paste at least 50 characters of the job description');

/** Add the JD later to a job saved with basic details. */
export const jobDescriptionSchema = z.object({ description: z.string().trim().min(50, 'Paste the full job description (at least 50 characters)').max(60000) });

export const jobFetchSchema = z.object({ url: z.string().trim().url().max(2000) });

export const jobListQuery = z.object({
  search: optStr(200),
  status: z.enum(APPLICATION_STATUSES).optional(),
  company_id: z.coerce.number().int().positive().optional(),
  // "true": only tracked jobs (with an application), i.e. not untracked Job Feed entries.
  tracked: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
});

export const companyUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  website: optUrl(),
  linkedin_url: optUrl().refine((v) => v === null || /linkedin\.com\/company\//i.test(v), 'Must be a linkedin.com/company/ URL'),
  github_org: optStr(100).refine((v) => v === null || /^[A-Za-z0-9-]+$/.test(v), 'GitHub org name only (letters, digits, hyphens)'),
  description: optStr(5000),
  industry: optStr(200),
  size: optStr(50),
  hq_location: optStr(200),
});

export const applicationUpdateSchema = z.object({
  status: z.enum(APPLICATION_STATUSES),
  applied_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullish().transform((v) => v ?? null),
  notes: optStr(10000),
  status_note: optStr(500),
});

export const applicationListQuery = z.object({
  status: z.enum(APPLICATION_STATUSES).optional(),
  search: optStr(200),
});

export const interviewSchema = z.object({
  scheduled_at: z.string().min(1).refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date/time'),
  round: optStr(100),
  kind: optStr(50),
  notes: optStr(5000),
});
