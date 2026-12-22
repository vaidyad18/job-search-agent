import { z } from 'zod';
import { settingsRepository } from '../../repositories/settingsRepository.js';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from '../../db/enums.js';
import { DEFAULT_STRICT, DEFAULT_WEIGHTS } from '../matching/scorer.js';
import { AppError } from '../../utils/errors.js';

/** Stored in user_settings under one key, so no new table is needed. */
export const PREFERENCES_KEY = 'job_discovery';
export const INTERVAL_HOURS = [6, 12, 24];

export const PREFERENCE_DEFAULTS = Object.freeze({
  keywords: [], // target roles / job titles or keywords (related titles match too, see services/matching)
  preferred_skills: [], // M5: skills you want to use; scored when the posting names them
  avoid_skills: [], // M5: lowers the score when the posting names them (never rejects on its own)
  locations: [],
  workplace_types: [], // remote | hybrid | onsite
  employment_types: [],
  experience_keywords: [], // optional, positive signal only
  experience_min: null, // M5: your experience range in years, compared only with what a posting explicitly asks for
  experience_max: null,
  min_score: 0, // M5: discovery skips postings scoring below this (0 = keep every posting)
  weights: DEFAULT_WEIGHTS, // M5: relative importance of each score component
  // M5: preferences the user marked as required. Off by default: a mismatch only lowers the score, and the job still
  // reaches the feed. When on, discovery skips postings that explicitly state something else.
  strict: DEFAULT_STRICT,
  scheduled_enabled: false, // opt-in: no recurring board requests until the user turns this on (manual runs always work)
  interval_hours: 12, // how often each source is checked automatically
});

const phraseList = (max = 30) =>
  z
    .array(z.string().trim().min(1, 'Empty entries are not allowed').max(100))
    .max(max)
    .transform((l) => [...new Map(l.map((s) => [s.toLowerCase(), s])).values()]); // drop case-insensitive duplicates

export const preferencesSchema = z
  .object({
    keywords: phraseList(),
    locations: phraseList(),
    workplace_types: z.array(z.enum(WORKPLACE_TYPES)).max(3).transform((l) => [...new Set(l)]),
    employment_types: z.array(z.enum(EMPLOYMENT_TYPES)).max(EMPLOYMENT_TYPES.length).transform((l) => [...new Set(l)]),
    experience_keywords: phraseList(),
    preferred_skills: phraseList(50),
    avoid_skills: phraseList(30),
    experience_min: z.number().min(0).max(50).nullable(),
    experience_max: z.number().min(0).max(50).nullable(),
    min_score: z.number().int().min(0).max(100),
    weights: z
      .object(Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, z.number().int().min(0).max(100)])))
      .partial()
      .strict(),
    strict: z
      .object(Object.fromEntries(Object.keys(DEFAULT_STRICT).map((k) => [k, z.boolean()])))
      .partial()
      .strict(),
    scheduled_enabled: z.boolean(),
    interval_hours: z.union(INTERVAL_HOURS.map((h) => z.literal(h))),
  })
  .partial()
  .strict();

const storedSchema = preferencesSchema; // stored values are re-validated on read; anything invalid falls back to defaults

export const discoveryPreferences = {
  async get(db) {
    const stored = await settingsRepository.get(PREFERENCES_KEY, db);
    const parsed = storedSchema.safeParse(stored && typeof stored === 'object' ? stored : {});
    const saved = parsed.success ? parsed.data : {};
    return { ...PREFERENCE_DEFAULTS, ...saved, weights: { ...DEFAULT_WEIGHTS, ...(saved.weights || {}) }, strict: { ...DEFAULT_STRICT, ...(saved.strict || {}) } };
  },
  async update(patch, db) {
    const current = await this.get(db);
    const next = {
      ...current,
      ...patch,
      ...(patch.weights ? { weights: { ...current.weights, ...patch.weights } } : {}),
      ...(patch.strict ? { strict: { ...current.strict, ...patch.strict } } : {}),
    };
    if (next.experience_min != null && next.experience_max != null && next.experience_min > next.experience_max) {
      throw new AppError(400, 'Minimum experience cannot be more than maximum experience', { code: 'VALIDATION_ERROR', details: [{ path: 'experience_min', message: 'Must not be more than the maximum' }] });
    }
    if (!Object.values(next.weights).some((w) => w > 0)) {
      throw new AppError(400, 'At least one scoring weight must be above 0', { code: 'VALIDATION_ERROR', details: [{ path: 'weights', message: 'At least one weight must be above 0' }] });
    }
    await settingsRepository.setMany({ [PREFERENCES_KEY]: next }, db);
    return this.get(db);
  },
};
