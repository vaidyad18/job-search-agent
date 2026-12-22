import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, optStr } from '../schemas/common.js';
import { TONES } from '../ai/prompts/outreach.js';
import { timelineService } from '../services/timeline/timelineService.js';
import { campaignTimelineQuery } from '../schemas/timeline.js';
import { campaignService } from '../services/campaigns/campaignService.js';

export const jobCampaignRoutes = Router({ mergeParams: true });
const jobParam = z.object({ id: z.coerce.number().int().positive() });
jobCampaignRoutes.get('/', validate({ params: jobParam }), async (req, res) => res.json(await campaignService.view(req.valid.params.id)));
// M8.1: read-only interaction history of the job's campaign.
jobCampaignRoutes.get('/timeline', validate({ params: jobParam, query: campaignTimelineQuery }), async (req, res) => res.json(await timelineService.forCampaign(req.valid.params.id, req.valid.query)));
jobCampaignRoutes.post(
  '/prepare',
  validate({ params: jobParam, body: z.object({ contact_ids: z.array(z.number().int().positive()).max(50).optional(), channels: z.object({ linkedin: z.boolean(), email: z.boolean() }).optional(), tone: z.enum(TONES).optional() }) }),
  async (req, res) => res.json(await campaignService.prepare(req.valid.params.id, req.valid.body))
);
jobCampaignRoutes.post('/approve-drafts', validate({ params: jobParam }), async (req, res) => res.json(await campaignService.approveDrafts(req.valid.params.id)));
jobCampaignRoutes.post(
  '/start',
  validate({ params: jobParam, body: z.object({ send_email_outreach_ids: z.array(z.number().int().positive()).max(100).default([]), confirm_recipients: z.array(z.string().email()).max(100).default([]) }) }),
  async (req, res) => res.json(await campaignService.start(req.valid.params.id, req.valid.body))
);

export const campaignContactRoutes = Router();
campaignContactRoutes.post(
  '/:id/action',
  validate({ params: idParam, body: z.object({ action: z.enum(['connection_sent', 'connection_accepted', 'prepare_referral', 'referral_sent', 'replied', 'not_interested', 'close']), note: optStr(500) }) }),
  async (req, res) => res.json(await campaignService.action(req.valid.params.id, req.valid.body))
);
campaignContactRoutes.post('/:id/send-email', validate({ params: idParam, body: z.object({ confirm_to: z.string().trim().email() }) }), async (req, res) =>
  res.json(await campaignService.sendEmail(req.valid.params.id, req.valid.body))
);
