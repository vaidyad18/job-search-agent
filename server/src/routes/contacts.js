import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf } from '../schemas/common.js';
import { contactCreateSchema, contactUpdateSchema, contactListQuery } from '../schemas/contacts.js';
import { REVIEW_STATUSES } from '../db/enums.js';
import { contactService } from '../services/contacts/contactService.js';

const router = Router();
router.get('/', validate({ query: contactListQuery }), async (req, res) => res.json(await contactService.list(req.valid.query)));
router.post('/', validate({ body: contactCreateSchema }), async (req, res) => res.status(201).json(await contactService.createManual(req.valid.body)));
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await contactService.get(req.valid.params.id)));
router.patch('/:id', validate({ params: idParam, body: patchOf(contactUpdateSchema) }), async (req, res) => res.json(await contactService.update(req.valid.params.id, req.valid.body)));
router.post('/:id/review', validate({ params: idParam, body: z.object({ review_status: z.enum(REVIEW_STATUSES) }) }), async (req, res) =>
  res.json(await contactService.update(req.valid.params.id, { review_status: req.valid.body.review_status }))
);
// ?forget=true: "Delete and forget" — removes the person's readable data and keeps only hashed identity keys so
// discovery won't bring them back (D9). Without it, deletion works as before.
const deleteQuery = z.object({ forget: z.enum(['true', 'false']).optional() });
router.delete('/:id', validate({ params: idParam, query: deleteQuery }), async (req, res) => {
  await contactService.remove(req.valid.params.id, { forget: req.valid.query.forget === 'true' });
  res.status(204).end();
});
export default router;
