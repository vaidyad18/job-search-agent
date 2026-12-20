import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { idParam } from '../schemas/common.js';
import { jobCreateSchema } from '../schemas/jobs.js';
import { jobFeedQuery } from '../schemas/jobFeed.js';
import { jobFeedService } from '../services/jobs/jobFeedService.js';

/**
 * Job Feed. Reading one job, editing, URL extraction and deletion reuse /api/jobs (GET/PATCH/DELETE /api/jobs/:id,
 * POST /api/jobs/extract); these routes add the feed listing, adding to the feed and the feed actions.
 */
const router = Router();
router.get('/', validate({ query: jobFeedQuery }), async (req, res) => res.json(await jobFeedService.list(req.valid.query)));
router.post('/', validate({ body: jobCreateSchema }), async (req, res) => res.status(201).json(await jobFeedService.add(req.valid.body)));
// M5: the job's relevance score and full explanation against the current discovery preferences.
router.get('/:id/match', validate({ params: idParam }), async (req, res) => res.json(await jobFeedService.match(req.valid.params.id)));
for (const action of ['save', 'unsave', 'dismiss', 'restore', 'track']) {
  router.post(`/:id/${action}`, validate({ params: idParam }), async (req, res) => res.json(await jobFeedService[action](req.valid.params.id)));
}
export default router;
