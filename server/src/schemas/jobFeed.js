import { z } from 'zod';
import { optStr } from './common.js';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from '../db/enums.js';

export const FEED_VIEWS = ['active', 'new', 'saved', 'dismissed', 'all'];
export const FEED_SINCE_DAYS = [1, 3, 7, 14, 30, 90];

export const jobFeedQuery = z.object({
  view: z.enum(FEED_VIEWS).default('active'),
  search: optStr(200),
  location: optStr(200),
  workplace_type: z.enum(WORKPLACE_TYPES).optional(),
  employment_type: z.enum(EMPLOYMENT_TYPES).optional(),
  since_days: z.coerce
    .number()
    .int()
    .refine((v) => FEED_SINCE_DAYS.includes(v), `Use one of ${FEED_SINCE_DAYS.join(', ')}`)
    .optional(),
  // newest (default) | oldest | relevance (score, slightly favouring fresh jobs) | score (highest match score)
  sort: z.enum(['newest', 'oldest', 'relevance', 'score']).default('newest'),
  min_score: z.coerce.number().int().min(0).max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  page_size: z.coerce.number().int().min(1).max(50).default(20),
});
