import { AppError } from '../../utils/errors.js';

/**
 * AI_PROVIDER=none (R1.3): AI is turned off. Used for the cloud backend, which can't reach Ollama on your laptop. Nothing is
 * contacted: health() answers without a network call and every generation request fails with a clear message, so each
 * feature falls back to its manual path. A configured AI_FALLBACK is still used only with the user's ai_data_consent.
 */
export const AI_DISABLED_MESSAGE =
  'AI is turned off on this server (AI_PROVIDER=none): Ollama runs only on your own computer. Enter or edit this by hand, or run the app locally to use Ollama.';

export function createNoneProvider() {
  return {
    name: 'none',
    model: null,
    configured: false,
    local: true, // sends nothing anywhere
    async health() {
      return { reachable: false, model_available: false, error: AI_DISABLED_MESSAGE };
    },
    async generate() {
      throw new AppError(503, AI_DISABLED_MESSAGE, { code: 'AI_NOT_CONFIGURED' });
    },
  };
}
