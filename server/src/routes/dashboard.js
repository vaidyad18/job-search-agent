import { Router } from 'express';
import { dashboardService } from '../services/dashboard/dashboardService.js';

const router = Router();
router.get('/summary', async (_req, res) => res.json(await dashboardService.summary()));
export default router;
