import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, optStr } from '../schemas/common.js';
import { CHANNELS, FOLLOWUP_STATUSES } from '../db/enums.js';
import { followupService } from '../services/followups/followupService.js';
import { cursorSchema } from '../schemas/timeline.js';
import { dueAt, timeZone } from '../schemas/followups.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const id = z.coerce.number().int().positive();
const SECTIONS = ['overdue', 'today', 'upcoming', 'completed', 'skipped', 'open'];

const router = Router();
// M8.2: with `section`, one page of that section ({ section, items, next_cursor }, listed fields only). Without it, the
// older unpaged list (status / due filters) is unchanged.
router.get(
  '/',
  validate({
    query: z.object({
      status: z.enum(['open', 'done', ...FOLLOWUP_STATUSES]).optional(),
      due: z.enum(['overdue', 'today', 'upcoming']).optional(),
      channel: z.enum(CHANNELS).optional(),
      section: z.enum(SECTIONS).optional(),
      contact_id: id.optional(),
      job_id: id.optional(),
      tz: timeZone.optional(),
      cursor: cursorSchema.optional(),
      limit: z.coerce.number().int().min(1).max(100).default(25),
    }),
  }),
  async (req, res) => {
    const { status, section, contact_id, job_id, tz, cursor, limit, ...rest } = req.valid.query;
    if (section) return res.json(await followupService.section({ section, tz, contact_id, job_id, channel: rest.channel, cursor, limit }));
    const map = { open: ['pending', 'drafted', 'approved'], done: ['sent', 'completed', 'skipped'] };
    res.json(await followupService.list({ ...rest, status: map[status] || status }));
  }
);
router.get('/summary', validate({ query: z.object({ tz: timeZone.optional(), contact_id: id.optional(), job_id: id.optional() }) }), async (req, res) =>
  res.json(await followupService.summary(req.valid.query))
);
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await followupService.get(req.valid.params.id)));
router.post('/:id/generate', validate({ params: idParam, body: z.object({ tone: optStr(20), instructions: optStr(500) }) }), async (req, res) =>
  res.json(await followupService.generate(req.valid.params.id, req.valid.body))
);
router.patch('/:id', validate({ params: idParam, body: z.object({ subject: optStr(300).optional(), body: z.string().trim().min(1).max(10000).optional(), due_date: date.optional(), due_at: dueAt.optional(), tz: timeZone.optional() }) }), async (req, res) =>
  res.json(await followupService.edit(req.valid.params.id, req.valid.body))
);
router.post('/:id/flags/dismiss', validate({ params: idParam, body: z.object({ text: z.string().min(1).max(1000) }) }), async (req, res) =>
  res.json(await followupService.dismissFlag(req.valid.params.id, req.valid.body.text))
);
router.post('/:id/approve', validate({ params: idParam }), async (req, res) => res.json(await followupService.approve(req.valid.params.id)));
router.post('/:id/send', validate({ params: idParam, body: z.object({ confirm_to: z.string().min(3) }) }), async (req, res) => res.json(await followupService.send(req.valid.params.id, req.valid.body)));
router.post('/:id/mark', validate({ params: idParam, body: z.object({ status: z.enum(['sent', 'completed', 'skipped']), reason: optStr(300) }) }), async (req, res) =>
  res.json(await followupService.markDone(req.valid.params.id, req.valid.body.status, req.valid.body))
);
// M8.2: remind me later (moves the same follow-up; nothing is sent).
router.post(
  '/:id/snooze',
  validate({ params: idParam, body: z.object({ days: z.number().int().min(1).max(30).optional(), until: dueAt.optional(), tz: timeZone.optional() }).refine((b) => !!b.days !== !!b.until, 'Give either days or until') }),
  async (req, res) => res.json(await followupService.snooze(req.valid.params.id, req.valid.body))
);
router.post('/:id/reopen', validate({ params: idParam, body: z.object({ due_at: dueAt.optional(), tz: timeZone.optional() }) }), async (req, res) =>
  res.json(await followupService.reopen(req.valid.params.id, req.valid.body))
);
export default router;
