import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf } from '../schemas/common.js';
import { jobCreateSchema, jobExtractSchema, jobFetchSchema, jobFieldsSchema, jobListQuery, jobDescriptionSchema } from '../schemas/jobs.js';
import { jobService } from '../services/jobs/jobService.js';
import { applicationService } from '../services/applications/applicationService.js';
import { contactService } from '../services/contacts/contactService.js';
import { discoveryService } from '../services/discovery/discoveryService.js';
import { peopleRunControl } from '../services/discovery/peopleRunControl.js';
import { discoverSchema, linkContactSchema, peopleRunSchema, peopleRunListQuery, bulkReviewSchema, bulkSelectionSchema, selectionSchema } from '../schemas/contacts.js';
import { reviewService } from '../services/contacts/reviewService.js';
import { z } from 'zod';
import { targetingService } from '../services/discovery/targeting/targetingService.js';
import { timelineService } from '../services/timeline/timelineService.js';
import { jobTimelineQuery } from '../schemas/timeline.js';
import { targetingUpdateSchema } from '../schemas/targeting.js';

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
// M7.5: bulk review and the per-job shortlist. Bulk approve/shortlist skip gated people; one person needs acknowledge.
router.post('/:id/contacts/review', validate({ params: idParam, body: bulkReviewSchema }), async (req, res) => res.json(await reviewService.bulkReview(req.valid.params.id, req.valid.body)));
router.post('/:id/contacts/selection', validate({ params: idParam, body: bulkSelectionSchema }), async (req, res) => res.json(await reviewService.bulkSelection(req.valid.params.id, req.valid.body)));
router.post('/:id/contacts/:contactId/selection', validate({ params: idParam.extend({ contactId: z.coerce.number().int().positive() }), body: selectionSchema }), async (req, res) =>
  res.json(await reviewService.setSelection(req.valid.params.id, req.valid.params.contactId, req.valid.body))
);
router.delete('/:id/contacts/:contactId', validate({ params: idParam.extend({ contactId: z.coerce.number().int().positive() }) }), async (req, res) => {
  await contactService.unlinkFromJob(req.valid.params.id, req.valid.params.contactId);
  res.status(204).end();
});
// Compatibility: interactive discovery in the request (see discoveryService.discoverForJob).
router.post('/:id/discover', validate({ params: idParam, body: discoverSchema }), async (req, res) =>
  res.json(await discoveryService.discoverForJob(req.valid.params.id, req.valid.body))
);
// Background people discovery (M7.2): queued, runs in the task runner; 409 if the job already has an active run.
router.post('/:id/people/runs', validate({ params: idParam, body: peopleRunSchema }), async (req, res) => res.status(202).json(await peopleRunControl.start(req.valid.params.id, req.valid.body)));
router.get('/:id/people/runs', validate({ params: idParam, query: peopleRunListQuery }), async (req, res) => res.json(await peopleRunControl.list(req.valid.params.id, req.valid.query)));
// People targeting (M7.4): suggestions (with evidence) and your edits, kept separate. PUT changes only what you send.
// M8.1: read-only outreach history for a job (optionally one contact).
router.get('/:id/outreach-timeline', validate({ params: idParam, query: jobTimelineQuery }), async (req, res) => res.json(await timelineService.forJob(req.valid.params.id, req.valid.query)));
router.get('/:id/people/targeting', validate({ params: idParam }), async (req, res) => res.json(await targetingService.get(req.valid.params.id)));
router.put('/:id/people/targeting', validate({ params: idParam, body: targetingUpdateSchema }), async (req, res) => res.json(await targetingService.update(req.valid.params.id, req.valid.body)));
export default router;
