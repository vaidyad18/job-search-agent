import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf } from '../schemas/common.js';
import { contactCreateSchema, contactUpdateSchema, contactListQuery, reviewSchema, employmentMarkSchema } from '../schemas/contacts.js';
import { reviewService } from '../services/contacts/reviewService.js';
import { timelineService } from '../services/timeline/timelineService.js';
import { contactTimelineQuery } from '../schemas/timeline.js';
import { contactService } from '../services/contacts/contactService.js';
import { contactEmailService } from '../services/contacts/contactEmailService.js';
import { EMAIL_PROVIDER_NAMES } from '../services/providers/catalog.js';

const router = Router();
router.get('/', validate({ query: contactListQuery }), async (req, res) => res.json(await contactService.list(req.valid.query)));
router.post('/', validate({ body: contactCreateSchema }), async (req, res) => res.status(201).json(await contactService.createManual(req.valid.body)));
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await contactService.get(req.valid.params.id)));
// M8.1: read-only outreach history (no message bodies, subjects, recipients or errors).
router.get('/:id/timeline', validate({ params: idParam, query: contactTimelineQuery }), async (req, res) => res.json(await timelineService.forContact(req.valid.params.id, req.valid.query)));
router.patch('/:id', validate({ params: idParam, body: patchOf(contactUpdateSchema) }), async (req, res) => res.json(await contactService.update(req.valid.params.id, req.valid.body)));
// M7.5: approving a gated person (weak identity, possibly former, former) needs acknowledge: true (audit-logged).
router.post('/:id/review', validate({ params: idParam, body: reviewSchema }), async (req, res) => res.json(await reviewService.review(req.valid.params.id, req.valid.body)));
// Your employment mark ('current' | 'former' | null to clear); it always wins over automated evidence.
router.post('/:id/employment', validate({ params: idParam, body: employmentMarkSchema }), async (req, res) => res.json(await reviewService.markEmployment(req.valid.params.id, req.valid.body)));
// ?forget=true: "Delete and forget" — removes the person's readable data and keeps only hashed identity keys so
// discovery won't bring them back (D9). Without it, deletion works as before.
const deleteQuery = z.object({ forget: z.enum(['true', 'false']).optional() });
router.delete('/:id', validate({ params: idParam, query: deleteQuery }), async (req, res) => {
  await contactService.remove(req.valid.params.id, { forget: req.valid.query.forget === 'true' });
  res.status(204).end();
});

// M7.3 per-contact provider actions (Hunter/Tomba). GET returns exactly what would be sent (no network, no charge);
// POST runs it after you confirm. Rate limited in app.js; each needs the provider's key, consent and budget.
const providerQuery = z.object({ provider: z.enum(EMAIL_PROVIDER_NAMES) });
const providerBody = z.object({ provider: z.enum(EMAIL_PROVIDER_NAMES), confirm: z.literal(true) }).strict();
router.get('/:id/find-email', validate({ params: idParam, query: providerQuery }), async (req, res) => res.json(await contactEmailService.preview(req.valid.params.id, req.valid.query.provider, 'find_email')));
router.post('/:id/find-email', validate({ params: idParam, body: providerBody }), async (req, res) => res.json(await contactEmailService.findEmail(req.valid.params.id, req.valid.body)));
router.get('/:id/check-deliverability', validate({ params: idParam, query: providerQuery }), async (req, res) =>
  res.json(await contactEmailService.preview(req.valid.params.id, req.valid.query.provider, 'verify_email'))
);
router.post('/:id/check-deliverability', validate({ params: idParam, body: providerBody }), async (req, res) => res.json(await contactEmailService.checkDeliverability(req.valid.params.id, req.valid.body)));
export default router;
