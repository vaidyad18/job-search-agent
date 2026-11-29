import { Router } from 'express';
import { getDb } from '../db/connection.js';
import { integrationStatus } from '../config/env.js';
import settingsRoutes from './settings.js';
import dashboardRoutes from './dashboard.js';
import profileRoutes from './profile.js';

const router = Router();

router.get('/health', async (_req, res) => {
  await getDb().raw('select 1');
  res.json({ status: 'ok', time: new Date().toISOString() });
});

router.get('/integrations/status', (_req, res) => res.json(integrationStatus()));

router.use('/settings', settingsRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/profile', profileRoutes);

export default router;
