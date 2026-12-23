import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, optStr } from '../schemas/common.js';
import { CHANNELS, MESSAGE_TYPES, OUTREACH_STATUSES } from '../db/enums.js';
import { TONES } from '../ai/prompts/outreach.js';
import { outreachService } from '../services/outreach/outreachService.js';
import { sendService } from '../services/gmail/sendService.js';
import { followupService } from '../services/followups/followupService.js';
import { dueAt, timeZone } from '../schemas/followups.js';

const router = Router();
const listQuery = z.object({
  status: z.enum(OUTREACH_STATUSES).optional(),
  channel: z.enum(CHANNELS).optional(),
  job_id: z.coerce.number().int().positive().optional(),
  contact_id: z.coerce.number().int().positive().optional(),
  company_id: z.coerce.number().int().positive().optional(),
  search: optStr(200),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
const generateSchema = z.object({
  job_id: z.number().int().positive(),
  contact_id: z.number().int().positive(),
  channel: z.enum(CHANNELS),
  message_type: z.enum(MESSAGE_TYPES.filter((t) => t !== 'followup')),
  tone: z.enum(TONES).default('professional'),
  instructions: optStr(500),
});

router.get('/', validate({ query: listQuery }), async (req, res) => res.json(await outreachService.list(req.valid.query)));
router.post('/generate', validate({ body: generateSchema }), async (req, res) => res.status(201).json(await outreachService.generate(req.valid.body)));
router.get('/:id', validate({ params: idParam }), async (req, res) => res.json(await outreachService.get(req.valid.params.id)));
router.post('/:id/regenerate', validate({ params: idParam, body: z.object({ tone: z.enum(TONES).optional(), instructions: optStr(500) }) }), async (req, res) =>
  res.json(await outreachService.regenerate(req.valid.params.id, req.valid.body))
);
router.put('/:id/content', validate({ params: idParam, body: z.object({ subject: optStr(300), body: z.string().trim().min(1).max(10000) }) }), async (req, res) =>
  res.json(await outreachService.edit(req.valid.params.id, req.valid.body))
);
router.post('/:id/versions/:versionId/restore', validate({ params: idParam.extend({ versionId: z.coerce.number().int().positive() }) }), async (req, res) =>
  res.json(await outreachService.restoreVersion(req.valid.params.id, req.valid.params.versionId))
);
router.post('/:id/claims/:claimId/dismiss', validate({ params: idParam.extend({ claimId: z.coerce.number().int().positive() }) }), async (req, res) =>
  res.json(await outreachService.dismissClaim(req.valid.params.id, req.valid.params.claimId))
);
router.post('/:id/approve', validate({ params: idParam }), async (req, res) => res.json(await outreachService.approve(req.valid.params.id)));
router.post('/:id/send', validate({ params: idParam, body: z.object({ confirm_to: z.string().trim().min(3) }) }), async (req, res) => {
  await sendService.sendOutreach(req.valid.params.id, req.valid.body);
  res.json(await outreachService.get(req.valid.params.id));
});
router.post('/:id/emails/resolve', validate({ params: idParam, body: z.object({ email_id: z.number().int().positive(), outcome: z.enum(['sent', 'not_sent']) }) }), async (req, res) => {
  await sendService.resolveUnknown(req.valid.params.id, req.valid.body);
  res.json(await outreachService.get(req.valid.params.id));
});
// M8.3: replied_at (optional, ISO with a zone) is when the reply arrived, if not just now.
router.post('/:id/status', validate({ params: idParam, body: z.object({ status: z.enum(['sent', 'replied', 'no_response', 'unsuccessful']), note: optStr(500), replied_at: dueAt.optional() }) }), async (req, res) =>
  res.json(await outreachService.setStatus(req.valid.params.id, req.valid.body))
);
router.post('/:id/followups', validate({ params: idParam, body: z.object({ due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), due_at: dueAt.optional(), tz: timeZone.optional() }) }), async (req, res) => {
  // Your own scheduling (M8.2: shown in the outreach history; must be in the future).
  await followupService.schedule(req.valid.params.id, { ...req.valid.body, source: 'you' });
  res.status(201).json(await outreachService.get(req.valid.params.id));
});
router.delete('/:id', validate({ params: idParam }), async (req, res) => {
  await outreachService.remove(req.valid.params.id);
  res.status(204).end();
});
export default router;
