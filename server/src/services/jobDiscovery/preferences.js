import { z } from 'zod';
import { settingsRepository } from '../../repositories/settingsRepository.js';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from '../../db/enums.js';

/** Stored in user_settings under one key, so no new table is needed. */
export const PREFERENCES_KEY = 'job_discovery';
export const INTERVAL_HOURS = [6, 12, 24];

export const PREFERENCE_DEFAULTS = Object.freeze({
  keywords: [], // job titles or keywords
  locations: [],
  workplace_types: [], // remote | hybrid | onsite
  employment_types: [],
  experience_keywords: [], // optional, positive signal only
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
    return { ...PREFERENCE_DEFAULTS, ...(parsed.success ? parsed.data : {}) };
  },
  async update(patch, db) {
    const next = { ...(await this.get(db)), ...patch };
    await settingsRepository.setMany({ [PREFERENCES_KEY]: next }, db);
    return this.get(db);
  },
};
