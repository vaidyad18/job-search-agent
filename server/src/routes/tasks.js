import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam } from '../schemas/common.js';
import { taskService } from '../services/tasks/taskService.js';

const STATUSES = ['pending', 'running', 'succeeded', 'failed', 'cancelled'];
const router = Router();

router.get('/summary', async (_req, res) => res.json(await taskService.summary()));
router.get('/types', (_req, res) => res.json(taskService.types()));
router.get(
  '/',
  validate({
    query: z.object({
      status: z.enum(STATUSES).optional(),
      type: z.string().regex(/^[a-z0-9_]{2,60}$/).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
    }),
  }),
  async (req, res) => res.json(await taskService.list(req.valid.query))
);
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await taskService.get(req.valid.params.id)));
router.post(
  '/',
  validate({
    body: z.object({
      type: z.string().regex(/^[a-z0-9_]{2,60}$/),
      payload: z.record(z.string(), z.unknown()).optional(),
      delay_seconds: z.number().int().min(0).max(7 * 86_400).optional(),
      run_at: z.string().datetime().optional(),
    }),
  }),
  async (req, res) => res.status(201).json(await taskService.enqueue(req.valid.body))
);
router.post('/:id/cancel', validate({ params: idParam }), async (req, res) => res.json(await taskService.cancel(req.valid.params.id)));
router.post('/:id/retry', validate({ params: idParam }), async (req, res) => res.json(await taskService.retry(req.valid.params.id)));
export default router;
