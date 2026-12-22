import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { idParam } from '../schemas/common.js';
import { peopleRunControl } from '../services/discovery/peopleRunControl.js';

/** Background people-discovery runs (M7.2): progress and cancellation. Queued from POST /api/jobs/:id/people/runs. */
const router = Router();
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await peopleRunControl.get(req.valid.params.id)));
router.post('/:id/cancel', validate({ params: idParam }), async (req, res) => res.json(await peopleRunControl.cancel(req.valid.params.id)));
export default router;
