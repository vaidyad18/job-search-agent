import { Router } from 'express';
import { env } from '../config/env.js';
import { gmailService } from '../services/gmail/gmailService.js';
import { logger } from '../config/logger.js';

const router = Router();
router.get('/status', async (_req, res) => res.json(await gmailService.status()));
router.post('/oauth/start', async (_req, res) => res.json(await gmailService.startAuth()));
// Google redirects the browser here (GET). We never expose tokens — just redirect back to the UI.
router.get('/oauth/callback', async (req, res) => {
  const back = new URL('/settings', env.CLIENT_ORIGIN);
  try {
    await gmailService.handleCallback({ code: req.query.code, state: req.query.state, error: req.query.error });
    back.searchParams.set('gmail', 'connected');
  } catch (err) {
    logger.warn({ code: err.code }, 'Gmail OAuth callback failed');
    back.searchParams.set('gmail', 'error');
    back.searchParams.set('reason', String(err.message).slice(0, 200));
  }
  res.redirect(back.toString());
});
router.post('/disconnect', async (_req, res) => {
  await gmailService.disconnect();
  res.status(204).end();
});
export default router;
