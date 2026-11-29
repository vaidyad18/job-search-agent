import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, optStr } from '../schemas/common.js';
import { CHANNELS, FOLLOWUP_STATUSES } from '../db/enums.js';
import { followupService } from '../services/followups/followupService.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const router = Router();
router.get(
  '/',
  validate({ query: z.object({ status: z.enum(['open', 'done', ...FOLLOWUP_STATUSES]).optional(), due: z.enum(['overdue', 'today', 'upcoming']).optional(), channel: z.enum(CHANNELS).optional() }) }),
  async (req, res) => {
    const { status, ...rest } = req.valid.query;
    const map = { open: ['pending', 'drafted', 'approved'], done: ['sent', 'completed', 'skipped'] };
    res.json(await followupService.list({ ...rest, status: map[status] || status }));
  }
);
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await followupService.get(req.valid.params.id)));
router.post('/:id/generate', validate({ params: idParam, body: z.object({ tone: optStr(20), instructions: optStr(500) }) }), async (req, res) =>
  res.json(await followupService.generate(req.valid.params.id, req.valid.body))
);
router.patch('/:id', validate({ params: idParam, body: z.object({ subject: optStr(300).optional(), body: z.string().trim().min(1).max(10000).optional(), due_date: date.optional() }) }), async (req, res) =>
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
export default router;
