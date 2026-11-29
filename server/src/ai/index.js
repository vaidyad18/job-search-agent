import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { getDb } from '../db/connection.js';
import { AppError } from '../utils/errors.js';
import { createGeminiProvider } from './providers/gemini.js';
import { createMockProvider } from './providers/mock.js';

/**
 * Provider interface: { name, model, configured, generate({ system, prompt, json, temperature }) → { text, usage, model } }
 * Add a provider by creating providers/<name>.js and registering it below.
 */
let provider;
export function getAiProvider() {
  if (!provider) {
    provider =
      env.AI_PROVIDER === 'mock' ? createMockProvider() : createGeminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL });
  }
  return provider;
}

async function logRequest(entry) {
  try {
    await getDb()('ai_requests').insert(entry);
  } catch (err) {
    logger.warn({ err }, 'failed to log ai request');
  }
}

/** Extracts a JSON value from model text (handles ```json fences). */
export function parseJsonText(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  return JSON.parse(cleaned);
}

/**
 * Generate and validate structured output. Retries once if JSON is malformed or fails the schema.
 * Only the request purpose and token counts are logged — never prompt contents.
 */
export async function generateStructured({ purpose, system, prompt, schema, temperature = 0.2 }) {
  const ai = getAiProvider();
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = Date.now();
    try {
      const res = await ai.generate({
        system,
        prompt: attempt === 1 ? prompt : `${prompt}\n\nYour previous reply was not valid JSON matching the schema. Reply with ONLY valid JSON.`,
        json: true,
        temperature,
      });
      const value = schema.parse(parseJsonText(res.text));
      await logRequest({ provider: ai.name, model: res.model, purpose, input_tokens: res.usage?.inputTokens, output_tokens: res.usage?.outputTokens, latency_ms: Date.now() - started, status: 'ok' });
      return value;
    } catch (err) {
      lastError = err;
      await logRequest({ provider: ai.name, model: ai.model, purpose, latency_ms: Date.now() - started, status: 'error', error: String(err.message).slice(0, 500) });
      if (err instanceof AppError) throw err; // provider/config errors: don't retry
    }
  }
  throw new AppError(502, `AI returned an invalid response for ${purpose}. Please try again.`, { code: 'AI_INVALID_OUTPUT', details: String(lastError?.message).slice(0, 300) });
}

/** Free-text generation (used by the outreach generator). */
export async function generateText({ purpose, system, prompt, temperature = 0.6 }) {
  const ai = getAiProvider();
  const started = Date.now();
  try {
    const res = await ai.generate({ system, prompt, temperature });
    await logRequest({ provider: ai.name, model: res.model, purpose, input_tokens: res.usage?.inputTokens, output_tokens: res.usage?.outputTokens, latency_ms: Date.now() - started, status: 'ok' });
    return res.text;
  } catch (err) {
    await logRequest({ provider: ai.name, model: ai.model, purpose, latency_ms: Date.now() - started, status: 'error', error: String(err.message).slice(0, 500) });
    throw err;
  }
}
