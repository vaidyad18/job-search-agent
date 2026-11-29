import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf, optStr } from '../schemas/common.js';
import { companyUpdateSchema } from '../schemas/jobs.js';
import { companyService } from '../services/companies/companyService.js';

const router = Router();
router.get('/', validate({ query: z.object({ search: optStr(200) }) }), async (req, res) => res.json(await companyService.list(req.valid.query)));
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await companyService.get(req.valid.params.id)));
router.patch('/:id', validate({ params: idParam, body: patchOf(companyUpdateSchema) }), async (req, res) =>
  res.json(await companyService.update(req.valid.params.id, req.valid.body))
);
export default router;
