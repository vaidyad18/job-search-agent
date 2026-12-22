import { z } from 'zod';
import { optStr, optUrl } from './common.js';
import { ROLE_CATEGORIES, VERIFICATION_STATUSES, REVIEW_STATUSES, CONTACT_EMAIL_STATUSES } from '../db/enums.js';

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
  location: optStr(200),
  notes: optStr(5000),
});

export const contactCreateSchema = contactFieldsSchema.extend({
  company_id: z.number().int().positive(),
  job_id: z.number().int().positive().optional(),
  source_url: optUrl(),
  force: z.boolean().default(false), // create even if a same-name contact exists
  email_status: z.enum(['user_confirmed', 'public_unverified']).optional(), // what you know about an email you typed
});

export const contactUpdateSchema = contactFieldsSchema.extend({
  verification_status: z.enum(VERIFICATION_STATUSES),
  review_status: z.enum(REVIEW_STATUSES),
  email_status: z.enum(CONTACT_EMAIL_STATUSES),
  acknowledge: z.boolean(), // M7.5: needed to approve a gated person (weak identity, possibly former, former)
});

// M7.5 review, shortlist and employment actions.
export const reviewSchema = z.object({ review_status: z.enum(REVIEW_STATUSES), acknowledge: z.boolean().default(false) }).strict();
const contactIds = z.array(z.number().int().positive()).min(1).max(100);
export const bulkReviewSchema = z.object({ contact_ids: contactIds, review_status: z.enum(REVIEW_STATUSES) }).strict();
export const SELECTIONS = ['shortlisted', 'skipped'];
export const selectionSchema = z.object({ selection: z.enum(SELECTIONS).nullable(), acknowledge: z.boolean().default(false) }).strict();
export const bulkSelectionSchema = z.object({ contact_ids: contactIds, selection: z.enum(SELECTIONS).nullable() }).strict();
export const employmentMarkSchema = z.object({ status: z.enum(['current', 'former']).nullable() }).strict();

export const contactListQuery = z.object({
  company_id: z.coerce.number().int().positive().optional(),
  review_status: z.enum(REVIEW_STATUSES).optional(),
  search: optStr(200),
});

export const DISCOVERY_SOURCE_KEYS = ['job_posting', 'linkedin_search', 'team_page', 'blog', 'github', 'web_search', 'email_search'];
export const discoverSchema = z.object({
  sources: z.array(z.enum(DISCOVERY_SOURCE_KEYS)).min(1).default(['job_posting', 'linkedin_search', 'team_page', 'blog', 'github', 'email_search']),
  include_excluded: z.boolean().default(false), // CEOs, CTOs, founders, HR, sales/marketing
  email_lookup: z.boolean().default(false), // M7.3: accepted for old clients; email finders are a per-contact action now
  ai_rank: z.boolean().default(false), // D6: off by default; also needs the ai_contact_consent setting
});

/**
 * Background people discovery (M7.2). Strict: email_lookup (Hunter/Tomba) and ai_rank are not accepted here — the
 * background task never calls an email finder or an AI.
 */
export const peopleRunSchema = z
  .object({
    sources: z.array(z.enum(DISCOVERY_SOURCE_KEYS)).min(1).max(DISCOVERY_SOURCE_KEYS.length).default(['job_posting', 'linkedin_search', 'team_page', 'blog', 'github', 'email_search']),
    include_excluded: z.boolean().default(false),
  })
  .strict();
export const peopleRunListQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });

export const linkContactSchema = z.object({ contact_id: z.number().int().positive() });
