import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf } from '../schemas/common.js';
import { jobCreateSchema, jobExtractSchema, jobFetchSchema, jobFieldsSchema, jobListQuery, jobDescriptionSchema } from '../schemas/jobs.js';
import { jobService } from '../services/jobs/jobService.js';
import { applicationService } from '../services/applications/applicationService.js';
import { contactService } from '../services/contacts/contactService.js';
import { discoveryService } from '../services/discovery/discoveryService.js';
import { discoverSchema, linkContactSchema } from '../schemas/contacts.js';
import { z } from 'zod';

const router = Router();
router.post('/fetch-description', validate({ body: jobFetchSchema }), async (req, res) => res.json(await jobService.fetchDescription(req.valid.body.url)));
router.post('/extract', validate({ body: jobExtractSchema }), async (req, res) => res.json(await jobService.extract(req.valid.body)));
router.get('/', validate({ query: jobListQuery }), async (req, res) => res.json(await jobService.list(req.valid.query)));
router.post('/', validate({ body: jobCreateSchema }), async (req, res) => res.status(201).json(await jobService.create(req.valid.body)));
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await jobService.get(req.valid.params.id)));
router.get('/:id/application', validate({ params: idParam }), async (req, res) => res.json(await applicationService.getByJob(req.valid.params.id)));
router.patch('/:id', validate({ params: idParam, body: patchOf(jobFieldsSchema) }), async (req, res) => res.json(await jobService.update(req.valid.params.id, req.valid.body)));
router.post('/:id/description', validate({ params: idParam, body: jobDescriptionSchema }), async (req, res) => res.json(await jobService.addDescription(req.valid.params.id, req.valid.body)));
router.delete('/:id', validate({ params: idParam }), async (req, res) => {
  await jobService.remove(req.valid.params.id);
  res.status(204).end();
});
router.get('/:id/contacts', validate({ params: idParam }), async (req, res) => res.json(await contactService.forJob(req.valid.params.id)));
router.post('/:id/contacts', validate({ params: idParam, body: linkContactSchema }), async (req, res) => {
  await contactService.linkToJob(req.valid.params.id, req.valid.body.contact_id);
  res.json(await contactService.forJob(req.valid.params.id));
});
router.delete('/:id/contacts/:contactId', validate({ params: idParam.extend({ contactId: z.coerce.number().int().positive() }) }), async (req, res) => {
  await contactService.unlinkFromJob(req.valid.params.id, req.valid.params.contactId);
  res.status(204).end();
});
router.post('/:id/discover', validate({ params: idParam, body: discoverSchema }), async (req, res) =>
  res.json(await discoveryService.discoverForJob(req.valid.params.id, req.valid.body))
);
export default router;
