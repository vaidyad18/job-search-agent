import { Router } from 'express';
import { getDb } from '../db/connection.js';
import { integrationStatus } from '../config/env.js';
import { aiHealth } from '../ai/index.js';
import settingsRoutes from './settings.js';
import dashboardRoutes from './dashboard.js';
import profileRoutes from './profile.js';
import jobRoutes from './jobs.js';
import contactRoutes from './contacts.js';
import outreachRoutes from './outreach.js';
import gmailRoutes from './gmail.js';
import followupRoutes from './followups.js';
import replyRoutes from './replies.js';
import analyticsRoutes from './analytics.js';
import { jobCampaignRoutes, campaignContactRoutes } from './campaigns.js';
import { discoveryService } from '../services/discovery/discoveryService.js';
import companyRoutes from './companies.js';
import applicationRoutes, { interviewRoutes } from './applications.js';
import taskRoutes from './tasks.js';
import jobFeedRoutes from './jobFeed.js';
import jobDiscoveryRoutes from './jobDiscovery.js';
import peopleRunRoutes from './peopleRuns.js';

const router = Router();

router.get('/health', async (_req, res) => {
  await getDb().raw('select 1');
  res.json({ status: 'ok', time: new Date().toISOString() });
});

router.get('/integrations/status', (_req, res) => res.json(integrationStatus()));
// AI provider reachability and model availability (no secrets; no generation request is made).
router.get('/system/ai/health', async (_req, res) => res.json(await aiHealth()));

router.use('/settings', settingsRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/profile', profileRoutes);
router.use('/jobs/:id/campaign', jobCampaignRoutes);
router.use('/jobs', jobRoutes);
router.use('/campaign-contacts', campaignContactRoutes);
router.use('/contacts', contactRoutes);
router.use('/outreach', outreachRoutes);
router.use('/gmail', gmailRoutes);
router.use('/followups', followupRoutes);
router.use('/replies', replyRoutes); // M8.3
router.use('/analytics', analyticsRoutes); // M8.4 (read-only)
router.get('/discovery/sources', async (_req, res) => res.json(await discoveryService.sourcesWithConsent()));
router.use('/companies', companyRoutes);
router.use('/applications', applicationRoutes);
router.use('/interviews', interviewRoutes);
router.use('/tasks', taskRoutes);
router.use('/job-feed', jobFeedRoutes);
router.use('/job-discovery', jobDiscoveryRoutes);
router.use('/people-runs', peopleRunRoutes);

export default router;
