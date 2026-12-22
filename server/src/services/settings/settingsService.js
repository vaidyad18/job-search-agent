import { z } from 'zod';
import { settingsRepository } from '../../repositories/settingsRepository.js';
import { getDb } from '../../db/connection.js';
import { DEFAULT_BUDGETS, PROVIDER_NAMES } from '../providers/catalog.js';

// Consents whose changes are audit-logged (from/to and when; no personal data).
const CONSENT_KEYS = ['ai_contact_consent', 'hunter_consent', 'tomba_consent'];
const MAX_BUDGET = 1_000_000;

export const SETTINGS_DEFAULTS = Object.freeze({
  daily_send_limit: 10,
  followup_interval_days: 5,
  default_tone: 'professional',
  signature: '',
  ai_data_consent: false,
  // D6: lets discovery send page text with people's names (and contact details for ranking) to the AI provider.
  ai_contact_consent: false,
  // D5 (M7.3): each email provider needs its own consent (off by default) as well as its key in .env.
  hunter_consent: false,
  tomba_consent: false,
  // D2 (M7.3): monthly budgets of paid providers, in their own credits; null = tracked, not limited.
  provider_budgets: DEFAULT_BUDGETS,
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
    hunter_consent: z.boolean(),
    tomba_consent: z.boolean(),
    // Partial: only the providers you send change; null removes the limit (not allowed for Tavily: D2 keeps it capped).
    provider_budgets: z
      .object(Object.fromEntries(PROVIDER_NAMES.map((n) => [n, n === 'tavily' ? z.number().min(0).max(MAX_BUDGET) : z.number().min(0).max(MAX_BUDGET).nullable()])))
      .partial()
      .strict(),
    linkedin_note_limit: z.union([z.literal(200), z.literal(300)]),
    max_followups: z.number().int().min(0).max(5),
  })
  .partial()
  .strict();

export const settingsService = {
  async get() {
    // Only the keys this endpoint owns: other features keep their own entries in user_settings (e.g. job_discovery).
    const stored = await settingsRepository.getAll();
    const out = Object.fromEntries(Object.keys(SETTINGS_DEFAULTS).map((k) => [k, Object.hasOwn(stored, k) ? stored[k] : SETTINGS_DEFAULTS[k]]));
    out.provider_budgets = { ...DEFAULT_BUDGETS, ...(stored.provider_budgets || {}) };
    return out;
  },
  async update(input) {
    const before = await this.get();
    const patch = { ...input };
    if (patch.provider_budgets) patch.provider_budgets = { ...before.provider_budgets, ...patch.provider_budgets };
    await settingsRepository.setMany(patch);
    // Consent and budget changes are kept in the audit log (what changed and when; no personal data). Switching a consent
    // off takes effect at once: every provider call reads it from the database.
    const db = getDb();
    for (const key of CONSENT_KEYS) {
      if (key in patch && before[key] !== patch[key])
        await db('audit_log').insert({ entity_type: 'setting', entity_id: null, action: 'consent_changed', changes: JSON.stringify({ [key]: { from: before[key], to: patch[key] } }) });
    }
    if (patch.provider_budgets) {
      const changed = Object.fromEntries(PROVIDER_NAMES.filter((n) => before.provider_budgets[n] !== patch.provider_budgets[n]).map((n) => [n, { from: before.provider_budgets[n], to: patch.provider_budgets[n] }]));
      if (Object.keys(changed).length) await db('audit_log').insert({ entity_type: 'setting', entity_id: null, action: 'provider_budget_changed', changes: JSON.stringify(changed) });
    }
    return this.get();
  },
};
