import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { timeZone } from '../schemas/followups.js';
import { analyticsService, SORT_KEYS } from '../services/analytics/analyticsService.js';

/**
 * M8.4 campaign analytics. Read-only: GET only, computed from stored records on each request. Nothing here sends,
 * schedules, syncs a campaign or calls Gmail. Responses carry counts, rates, ids, job titles and company names only.
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'Not a real date');
const range = { from: day.optional(), to: day.optional(), tz: timeZone.optional() };
const jobId = z.coerce.number().int().positive().optional();
const cursor = z.string().max(500).transform((s, ctx) => {
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    const ok = z.object({ v: z.union([z.string().max(40), z.number()]), i: z.number().int().positive() }).strict().safeParse(v);
    if (ok.success) return ok.data;
  } catch {
    /* fall through */
  }
  ctx.addIssue({ code: 'custom', message: 'Invalid cursor' });
  return z.NEVER;
});

const router = Router();
router.get('/overview', validate({ query: z.object({ ...range, job_id: jobId }).strict() }), async (req, res) => res.json(await analyticsService.overview(req.valid.query)));
router.get('/trends', validate({ query: z.object({ ...range, job_id: jobId, interval: z.enum(['day', 'week', 'month']).default('day') }).strict() }), async (req, res) =>
  res.json(await analyticsService.trends(req.valid.query))
);
router.get(
  '/campaigns',
  validate({ query: z.object({ ...range, sort: z.enum(SORT_KEYS).default('started_at'), dir: z.enum(['asc', 'desc']).default('desc'), cursor: cursor.optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }).strict() }),
  async (req, res) => res.json(await analyticsService.campaigns(req.valid.query))
);
export default router;
