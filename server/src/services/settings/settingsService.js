import { z } from 'zod';
import { settingsRepository } from '../../repositories/settingsRepository.js';

export const SETTINGS_DEFAULTS = Object.freeze({
  daily_send_limit: 10,
  followup_interval_days: 5,
  default_tone: 'professional',
  signature: '',
  ai_data_consent: false,
});

export const settingsUpdateSchema = z
  .object({
    daily_send_limit: z.number().int().min(1).max(100),
    followup_interval_days: z.number().int().min(1).max(60),
    default_tone: z.enum(['professional', 'friendly', 'concise', 'enthusiastic']),
    signature: z.string().max(1000),
    ai_data_consent: z.boolean(),
  })
  .partial()
  .strict();

export const settingsService = {
  async get() {
    return { ...SETTINGS_DEFAULTS, ...(await settingsRepository.getAll()) };
  },
  async update(patch) {
    await settingsRepository.setMany(patch);
    return this.get();
  },
};
