import { z } from 'zod';
import { settingsRepository } from '../../repositories/settingsRepository.js';
import { getDb } from '../../db/connection.js';

export const SETTINGS_DEFAULTS = Object.freeze({
  daily_send_limit: 10,
  followup_interval_days: 5,
  default_tone: 'professional',
  signature: '',
  ai_data_consent: false,
  // D6: lets discovery send page text with people's names (and contact details for ranking) to the AI provider.
  ai_contact_consent: false,
  linkedin_note_limit: 200, // free LinkedIn accounts: 200 chars; Premium: 300
  max_followups: 2,
});

export const settingsUpdateSchema = z
  .object({
    daily_send_limit: z.number().int().min(1).max(100),
    followup_interval_days: z.number().int().min(1).max(60),
    default_tone: z.enum(['professional', 'friendly', 'concise', 'enthusiastic']),
    signature: z.string().max(1000),
    ai_data_consent: z.boolean(),
    ai_contact_consent: z.boolean(),
    linkedin_note_limit: z.union([z.literal(200), z.literal(300)]),
    max_followups: z.number().int().min(0).max(5),
  })
  .partial()
  .strict();

export const settingsService = {
  async get() {
    // Only the keys this endpoint owns: other features keep their own entries in user_settings (e.g. job_discovery).
    const stored = await settingsRepository.getAll();
    return Object.fromEntries(Object.keys(SETTINGS_DEFAULTS).map((k) => [k, Object.hasOwn(stored, k) ? stored[k] : SETTINGS_DEFAULTS[k]]));
  },
  async update(patch) {
    const before = 'ai_contact_consent' in patch ? await this.get() : null;
    await settingsRepository.setMany(patch);
    // Consent changes are kept in the audit log (what changed and when; no personal data).
    if (before && before.ai_contact_consent !== patch.ai_contact_consent)
      await getDb()('audit_log').insert({ entity_type: 'setting', entity_id: null, action: 'consent_changed', changes: JSON.stringify({ ai_contact_consent: { from: before.ai_contact_consent, to: patch.ai_contact_consent } }) });
    return this.get();
  },
};
