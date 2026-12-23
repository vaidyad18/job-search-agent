import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam } from '../schemas/common.js';
import { cursorSchema } from '../schemas/timeline.js';
import { replySyncService } from '../services/replies/replySyncService.js';

/**
 * M8.3 reply detection. Reads only the threads of emails this app sent, as metadata, and only on request. Nothing here
 * sends, drafts or schedules anything. Writes need sign-in and the CSRF header like every other write.
 */
const id = z.coerce.number().int().positive();
const router = Router();
router.get('/sync-status', async (_req, res) => res.json(await replySyncService.status()));
router.post('/sync', validate({ body: z.object({ trigger: z.enum(['manual', 'on_open']).default('manual') }).strict() }), async (req, res) =>
  res.json(await replySyncService.sync(req.valid.body))
);
router.get(
  '/',
  validate({
    query: z.object({
      status: z.enum(['needs_review', 'confirmed', 'dismissed']).optional(),
      contact_id: id.optional(),
      outreach_id: id.optional(),
      cursor: cursorSchema.optional(),
      limit: z.coerce.number().int().min(1).max(100).default(25),
    }),
  }),
  async (req, res) => res.json(await replySyncService.list(req.valid.query))
);
router.post('/:id/confirm', validate({ params: idParam }), async (req, res) => res.json(await replySyncService.confirm(req.valid.params.id)));
router.post('/:id/dismiss', validate({ params: idParam }), async (req, res) => res.json(await replySyncService.dismiss(req.valid.params.id)));
export default router;
