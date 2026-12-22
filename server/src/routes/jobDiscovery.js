import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { idParam } from '../schemas/common.js';
import { sourceCreateSchema, sourceUpdateSchema, runsQuery, discoveryPreferencesSchema } from '../schemas/jobDiscovery.js';
import { jobDiscoveryService } from '../services/jobDiscovery/jobDiscoveryService.js';
import { discoveryControl } from '../services/jobDiscovery/discoveryControl.js';

/**
 * Automated job discovery (M4): followed job boards, discovery preferences, manual runs and status.
 * Runs are queued on the background task runner (task type discover_jobs); nothing here sends anything.
 */
const router = Router();
const id = validate({ params: idParam });

router.get('/status', async (_req, res) => res.json(await discoveryControl.status()));
router.post('/run', async (_req, res) => res.status(202).json(await discoveryControl.enqueue()));

router.get('/preferences', async (_req, res) => res.json(await jobDiscoveryService.preferences.get()));
router.put('/preferences', validate({ body: discoveryPreferencesSchema }), async (req, res) => res.json(await jobDiscoveryService.preferences.update(req.valid.body)));

router.get('/sources', async (_req, res) => res.json({ items: await jobDiscoveryService.listSources() }));
router.post('/sources', validate({ body: sourceCreateSchema }), async (req, res) => res.status(201).json(await jobDiscoveryService.addSource(req.valid.body)));
router.get('/sources/:id', id, async (req, res) => res.json(await jobDiscoveryService.getSource(req.valid.params.id)));
router.patch('/sources/:id', validate({ params: idParam, body: sourceUpdateSchema }), async (req, res) => res.json(await jobDiscoveryService.updateSource(req.valid.params.id, req.valid.body)));
router.delete('/sources/:id', id, async (req, res) => {
  await jobDiscoveryService.deleteSource(req.valid.params.id);
  res.status(204).end();
});
for (const [action, enabled] of [['enable', true], ['disable', false]]) {
  router.post(`/sources/:id/${action}`, id, async (req, res) => res.json(await jobDiscoveryService.updateSource(req.valid.params.id, { enabled })));
}
router.post('/sources/:id/run', id, async (req, res) => res.status(202).json(await discoveryControl.enqueue({ sourceId: req.valid.params.id })));
router.post('/sources/:id/retry', id, async (req, res) => res.status(202).json(await discoveryControl.retry(req.valid.params.id)));
router.get('/sources/:id/runs', validate({ params: idParam, query: runsQuery }), async (req, res) => res.json({ items: await jobDiscoveryService.runsForSource(req.valid.params.id, req.valid.query) }));

export default router;
