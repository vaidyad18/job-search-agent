import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { optStr } from '../schemas/common.js';
import { APPLICATION_STATUSES, OUTREACH_STATUSES, CHANNELS } from '../db/enums.js';
import { dashboardService } from '../services/dashboard/dashboardService.js';
import { timeZone } from '../schemas/followups.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const query = z.object({
  company_id: z.coerce.number().int().positive().optional(),
  search: optStr(200),
  application_status: z.enum(APPLICATION_STATUSES).optional(),
  outreach_status: z.enum(OUTREACH_STATUSES).optional(),
  channel: z.enum(CHANNELS).optional(),
  from: date.optional(),
  to: date.optional(),
  tz: timeZone.optional(), // M8.2: your time zone, for "follow-ups due today"
});

const router = Router();
router.get('/summary', validate({ query }), async (req, res) => res.json(await dashboardService.summary(req.valid.query)));
router.get('/jobs', async (_req, res) => res.json(await dashboardService.jobs()));
router.get('/outreach', async (_req, res) => res.json(await dashboardService.emailOutreach()));
export default router;
