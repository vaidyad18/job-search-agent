import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { getDb } from '../../db/connection.js';
import { profileRepository, resumeRepository } from '../../repositories/profileRepository.js';
import { PROFILE_SECTIONS, SECTION_NAMES, profileImportSchema, basicsSchema } from '../../schemas/profile.js';
import { notFound, badRequest, AppError } from '../../utils/errors.js';
import { detectResumeType, extractResumeText, extractContactDetails, redactPersonalDetails, RESUME_TYPES } from './resumeParser.js';
import { generateStructured, aiConsentSatisfied } from '../../ai/index.js';
import { resumeExtractionOutput, RESUME_SYSTEM, buildResumePrompt } from '../../ai/prompts/resumeExtraction.js';
import { settingsService } from '../settings/settingsService.js';

const resumeDir = () => path.join(env.UPLOAD_PATH, 'resumes');

const keyFns = {
  skills: (x) => x.name.toLowerCase(),
  experiences: (x) => `${x.company}|${x.title}`.toLowerCase(),
  projects: (x) => x.name.toLowerCase(),
  education: (x) => `${x.institution}|${x.degree ?? ''}`.toLowerCase(),
  achievements: (x) => x.title.toLowerCase(),
};

export const profileService = {
  async getFull() {
    const [basics, ...sections] = await Promise.all([profileRepository.getBasics(), ...SECTION_NAMES.map((s) => profileRepository.listSection(s))]);
    return { basics, ...Object.fromEntries(SECTION_NAMES.map((s, i) => [s, sections[i]])) };
  },

  updateBasics: (patch) => profileRepository.updateBasics(patch),

  listSection: (section) => profileRepository.listSection(section),

  createItem: (section, data) => profileRepository.createItem(section, data),

  async updateItem(section, id, data) {
    const item = await profileRepository.updateItem(section, id, data);
    if (!item) throw notFound('Item');
    return item;
  },

  async deleteItem(section, id) {
    if (!(await profileRepository.deleteItem(section, id))) throw notFound('Item');
  },

  reorder: (section, ids) => profileRepository.reorder(section, ids),

  // ---- Resumes -------------------------------------------------------------

  listResumes: () => resumeRepository.list(),

  async uploadResume(file) {
    if (!file) throw badRequest('No file uploaded (field name: "resume")');
    const type = detectResumeType(file.buffer, file.originalname);
    if (!type) throw badRequest('Only PDF, DOCX or TXT resumes are supported');
    const text = await extractResumeText(file.buffer, type);
    await fs.mkdir(resumeDir(), { recursive: true, mode: 0o700 });
    const storedName = `${crypto.randomUUID()}${RESUME_TYPES[type].ext}`;
    await fs.writeFile(path.join(resumeDir(), storedName), file.buffer, { mode: 0o600 });
    const id = await resumeRepository.create({
      original_name: path.basename(file.originalname).slice(0, 200),
      mime_type: RESUME_TYPES[type].mime,
      size_bytes: file.size,
      stored_path: storedName,
      extracted_text: text,
    });
    return { ...(await this.getResume(id)), warning: text.length < 200 ? 'Very little text was extracted. If this is a scanned PDF, enter your profile manually.' : null };
  },

  async getResume(id) {
    const r = await resumeRepository.get(id);
    if (!r) throw notFound('Resume');
    const { stored_path, ...rest } = r;
    return rest;
  },

  async resumeFilePath(id) {
    const r = await resumeRepository.get(id);
    if (!r) throw notFound('Resume');
    return { filePath: path.join(resumeDir(), path.basename(r.stored_path)), name: r.original_name, mime: r.mime_type };
  },

  async setActiveResume(id) {
    await this.getResume(id);
    await resumeRepository.setActive(id);
  },

  async deleteResume(id) {
    const r = await resumeRepository.get(id);
    if (!r) throw notFound('Resume');
    await resumeRepository.delete(id);
    await fs.rm(path.join(resumeDir(), path.basename(r.stored_path)), { force: true });
  },

  /**
   * AI-assisted extraction. Returns a PROPOSAL only — nothing is saved until the user reviews and calls importProfile.
   * Emails and phone numbers are extracted locally and redacted before the text is sent to the AI provider.
   */
  async extractFromResume(id) {
    const settings = await settingsService.get();
    if (!aiConsentSatisfied(settings)) {
      throw new AppError(412, 'Enable "Allow sending profile and resume data to a cloud AI provider" in Settings first.', { code: 'AI_CONSENT_REQUIRED' });
    }
    const r = await resumeRepository.get(id);
    if (!r) throw notFound('Resume');
    if (!r.extracted_text?.trim()) throw badRequest('This resume has no extractable text');

    const local = extractContactDetails(r.extracted_text);
    const ai = await generateStructured({
      purpose: 'resume_extraction',
      system: RESUME_SYSTEM,
      prompt: buildResumePrompt(redactPersonalDetails(r.extracted_text)),
      schema: resumeExtractionOutput,
    });
    return cleanProposal(ai, local);
  },

  /** Apply a user-reviewed profile (merge: add new items + fill empty fields; replace: overwrite provided sections). */
  async importProfile(input) {
    const data = profileImportSchema.parse(input);
    const db = getDb();
    const summary = {};
    await db.transaction(async (trx) => {
      const current = await profileRepository.getBasics(trx);
      const basicsPatch = {};
      for (const [k, v] of Object.entries(data.basics)) {
        if (v === null || v === undefined || (Array.isArray(v) && !v.length)) continue;
        if (Array.isArray(v)) {
          const existing = data.mode === 'replace' ? [] : current[k] || [];
          const seen = new Set(existing.map((x) => JSON.stringify(x).toLowerCase()));
          basicsPatch[k] = [...existing, ...v.filter((x) => !seen.has(JSON.stringify(x).toLowerCase()))];
        } else if (data.mode === 'replace' || current[k] === null || current[k] === '') {
          basicsPatch[k] = v;
        }
      }
      if (Object.keys(basicsPatch).length) await profileRepository.updateBasics(basicsPatch, trx);
      summary.basics = Object.keys(basicsPatch);

      for (const section of SECTION_NAMES) {
        const items = data[section];
        if (!items.length) {
          summary[section] = 0;
          continue;
        }
        if (data.mode === 'replace') await profileRepository.clearSection(section, trx);
        const existing = data.mode === 'replace' ? [] : await profileRepository.listSection(section, trx);
        const seen = new Set(existing.map(keyFns[section]));
        let added = 0;
        for (const item of items) {
          const key = keyFns[section](item);
          if (seen.has(key)) continue;
          seen.add(key);
          await profileRepository.createItem(section, item, trx);
          added++;
        }
        summary[section] = added;
      }
    });
    return { summary, profile: await this.getFull() };
  },
};

/** Convert lenient AI output into valid import shapes; drops items missing required fields or with bad URLs. */
function cleanProposal(ai, local) {
  const url = (u) => (u && /^https?:\/\/\S+$/i.test(u) ? u : null);
  const keep = (schema, arr) => arr.map((x) => schema.safeParse(x)).filter((r) => r.success).map((r) => r.data);
  const basics = basicsSchema.parse({
    full_name: ai.basics.full_name,
    headline: ai.basics.headline,
    summary: ai.basics.summary,
    location: ai.basics.location,
    years_of_experience: ai.basics.years_of_experience ?? null,
    email: local.email,
    phone: local.phone,
    links: local.links,
  });
  return {
    basics,
    skills: keep(PROFILE_SECTIONS.skills.schema, ai.skills),
    experiences: keep(PROFILE_SECTIONS.experiences.schema, ai.experiences.map((e) => ({ ...e, type: e.type || 'work' }))),
    projects: keep(PROFILE_SECTIONS.projects.schema, ai.projects.map((p) => ({ ...p, url: url(p.url), repo_url: url(p.repo_url) }))),
    education: keep(PROFILE_SECTIONS.education.schema, ai.education),
    achievements: keep(PROFILE_SECTIONS.achievements.schema, ai.achievements.map((a) => ({ ...a, url: url(a.url) }))),
  };
}
