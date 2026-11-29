import { z } from 'zod';
import { optStr, optUrl } from './common.js';
import { ROLE_CATEGORIES, VERIFICATION_STATUSES, REVIEW_STATUSES, CONTACT_SOURCE_TYPES } from '../db/enums.js';

const email = optStr(320).refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Invalid email');
const linkedin = optUrl().refine((v) => v === null || /linkedin\.com\/in\/[^/?#]+/i.test(v), 'Must be a public profile URL like https://www.linkedin.com/in/username');

export const contactFieldsSchema = z.object({
  full_name: z.string().trim().min(2, 'Name is required').max(200),
  designation: optStr(200),
  department: optStr(200),
  role_category: z.enum(ROLE_CATEGORIES).optional(),
  linkedin_url: linkedin,
  email,
  github_username: optStr(100),
  notes: optStr(5000),
});

export const contactCreateSchema = contactFieldsSchema.extend({
  company_id: z.number().int().positive(),
  job_id: z.number().int().positive().optional(),
  source_url: optUrl(),
  force: z.boolean().default(false), // create even if a same-name contact exists
});

export const contactUpdateSchema = contactFieldsSchema.extend({
  verification_status: z.enum(VERIFICATION_STATUSES),
  review_status: z.enum(REVIEW_STATUSES),
});

export const contactListQuery = z.object({
  company_id: z.coerce.number().int().positive().optional(),
  review_status: z.enum(REVIEW_STATUSES).optional(),
  search: optStr(200),
});

export const discoverSchema = z.object({
  sources: z.array(z.enum(CONTACT_SOURCE_TYPES.filter((s) => !['manual', 'search_api'].includes(s)))).min(1).default(['job_posting', 'team_page', 'github']),
});

export const linkContactSchema = z.object({ contact_id: z.number().int().positive() });
