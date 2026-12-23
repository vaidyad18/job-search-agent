import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { idParam, patchOf } from '../schemas/common.js';
import { basicsSchema, PROFILE_SECTIONS, SECTION_NAMES } from '../schemas/profile.js';
import { profileService } from '../services/profile/profileService.js';

const router = Router();
// R1.3: 4 MB, so a whole upload (multipart overhead included) fits Vercel's 4.5 MB request limit. Larger files are refused
// with 413 LIMIT_FILE_SIZE, never truncated.
export const RESUME_MAX_BYTES = 4 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: RESUME_MAX_BYTES, files: 1 } });
const sectionParam = z.object({ section: z.enum(SECTION_NAMES) });
const sectionItemParam = sectionParam.extend({ id: z.coerce.number().int().positive() });

router.get('/', async (_req, res) => res.json(await profileService.getFull()));
router.patch('/basics', validate({ body: patchOf(basicsSchema) }), async (req, res) => res.json(await profileService.updateBasics(req.valid.body)));
router.post('/import', async (req, res) => res.json(await profileService.importProfile(req.body)));

// Resumes
router.get('/resumes', async (_req, res) => res.json(await profileService.listResumes()));
router.post('/resumes', upload.single('resume'), async (req, res) => res.status(201).json(await profileService.uploadResume(req.file)));
router.get('/resumes/:id', validate({ params: idParam }), async (req, res) => res.json(await profileService.getResume(req.valid.params.id)));
router.get('/resumes/:id/file', validate({ params: idParam }), async (req, res) => {
  const { filePath, name, mime } = await profileService.resumeFilePath(req.valid.params.id);
  res.type(mime).attachment(name).sendFile(filePath);
});
router.post('/resumes/:id/activate', validate({ params: idParam }), async (req, res) => {
  await profileService.setActiveResume(req.valid.params.id);
  res.status(204).end();
});
router.post('/resumes/:id/extract', validate({ params: idParam }), async (req, res) => res.json(await profileService.extractFromResume(req.valid.params.id)));
router.delete('/resumes/:id', validate({ params: idParam }), async (req, res) => {
  await profileService.deleteResume(req.valid.params.id);
  res.status(204).end();
});

// Generic section CRUD: /profile/:section where section ∈ skills|experiences|projects|education|achievements
router.get('/:section', validate({ params: sectionParam }), async (req, res) => res.json(await profileService.listSection(req.valid.params.section)));
router.post('/:section', validate({ params: sectionParam }), async (req, res) => {
  const { section } = req.valid.params;
  res.status(201).json(await profileService.createItem(section, PROFILE_SECTIONS[section].schema.parse(req.body)));
});
router.put('/:section/order', validate({ params: sectionParam, body: z.object({ ids: z.array(z.number().int().positive()).max(500) }) }), async (req, res) => {
  await profileService.reorder(req.valid.params.section, req.valid.body.ids);
  res.status(204).end();
});
router.patch('/:section/:id', validate({ params: sectionItemParam }), async (req, res) => {
  const { section, id } = req.valid.params;
  res.json(await profileService.updateItem(section, id, patchOf(PROFILE_SECTIONS[section].schema).parse(req.body)));
});
router.delete('/:section/:id', validate({ params: sectionItemParam }), async (req, res) => {
  await profileService.deleteItem(req.valid.params.section, req.valid.params.id);
  res.status(204).end();
});

export default router;
