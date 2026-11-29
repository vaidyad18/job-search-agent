import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf } from '../schemas/common.js';
import { jobCreateSchema, jobExtractSchema, jobFieldsSchema, jobListQuery } from '../schemas/jobs.js';
import { jobService } from '../services/jobs/jobService.js';
import { applicationService } from '../services/applications/applicationService.js';

const router = Router();
router.post('/extract', validate({ body: jobExtractSchema }), async (req, res) => res.json(await jobService.extract(req.valid.body)));
router.get('/', validate({ query: jobListQuery }), async (req, res) => res.json(await jobService.list(req.valid.query)));
router.post('/', validate({ body: jobCreateSchema }), async (req, res) => res.status(201).json(await jobService.create(req.valid.body)));
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await jobService.get(req.valid.params.id)));
router.get('/:id/application', validate({ params: idParam }), async (req, res) => res.json(await applicationService.getByJob(req.valid.params.id)));
router.patch('/:id', validate({ params: idParam, body: patchOf(jobFieldsSchema) }), async (req, res) => res.json(await jobService.update(req.valid.params.id, req.valid.body)));
router.delete('/:id', validate({ params: idParam }), async (req, res) => {
  await jobService.remove(req.valid.params.id);
  res.status(204).end();
});
export default router;
