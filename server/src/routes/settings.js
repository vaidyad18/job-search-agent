import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { settingsService, settingsUpdateSchema } from '../services/settings/settingsService.js';

const router = Router();
router.get('/', async (_req, res) => res.json(await settingsService.get()));
router.patch('/', validate({ body: settingsUpdateSchema }), async (req, res) => res.json(await settingsService.update(req.valid.body)));
export default router;
