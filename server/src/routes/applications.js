import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf } from '../schemas/common.js';
import { applicationListQuery, applicationUpdateSchema, interviewSchema } from '../schemas/jobs.js';
import { applicationService } from '../services/applications/applicationService.js';

const router = Router();
router.get('/', validate({ query: applicationListQuery }), async (req, res) => res.json(await applicationService.list(req.valid.query)));
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await applicationService.get(req.valid.params.id)));
router.patch('/:id', validate({ params: idParam, body: patchOf(applicationUpdateSchema) }), async (req, res) =>
  res.json(await applicationService.update(req.valid.params.id, req.valid.body))
);
router.post('/:id/interviews', validate({ params: idParam, body: interviewSchema }), async (req, res) =>
  res.status(201).json(await applicationService.addInterview(req.valid.params.id, req.valid.body))
);

export const interviewRoutes = Router();
interviewRoutes.patch('/:id', validate({ params: idParam, body: patchOf(interviewSchema) }), async (req, res) =>
  res.json(await applicationService.updateInterview(req.valid.params.id, req.valid.body))
);
interviewRoutes.delete('/:id', validate({ params: idParam }), async (req, res) => {
  await applicationService.deleteInterview(req.valid.params.id);
  res.status(204).end();
});
export default router;
