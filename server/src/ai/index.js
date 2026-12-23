import { z } from 'zod';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { getDb } from '../db/connection.js';
import { AppError } from '../utils/errors.js';
import { createGeminiProvider } from './providers/gemini.js';
import { createMockProvider } from './providers/mock.js';
import { createOllamaProvider } from './providers/ollama.js';
import { createNoneProvider } from './providers/none.js';
import { settingsService } from '../services/settings/settingsService.js';

/**
 * Provider interface:
 *   { name, model, configured, local, maxInputChars?, health(),
 *     generate({ system, prompt, json, temperature, maxOutputTokens?, jsonSchema? }) → { text, usage, model } }
 * `jsonSchema` is optional: providers that support schema-constrained output (Ollama) use it, others ignore it.
 * `local` is true only when data never leaves this machine; cloud providers need the user's ai_data_consent.
 * Add a provider by creating providers/<name>.js and registering it in buildProvider().
 *
 * Fallback: AI_FALLBACK=gemini (off by default) is used ONLY when the primary provider is unavailable
 * (not running, timed out, model missing) AND the user has turned on ai_data_consent. It never switches silently:
 * every fallback is logged and recorded in ai_requests under the fallback provider's name.
 */

function buildProvider(name) {
  if (name === 'mock') return createMockProvider();
  if (name === 'none') return createNoneProvider();
  if (name === 'gemini') return createGeminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL });
  if (name === 'ollama') {
    return createOllamaProvider({
      baseUrl: env.OLLAMA_BASE_URL,
      model: env.OLLAMA_MODEL,
      embedModel: env.OLLAMA_EMBED_MODEL,
      numCtx: env.OLLAMA_NUM_CTX,
      maxCtx: env.OLLAMA_MAX_CTX,
      numPredict: env.OLLAMA_NUM_PREDICT,
      keepAlive: env.OLLAMA_KEEP_ALIVE,
      think: env.OLLAMA_THINK,
      timeoutMs: env.OLLAMA_TIMEOUT_MS,
      logger,
    });
  }
  throw new Error(`Unknown AI provider: ${name}`);
}

let provider;
let fallback; // undefined = not built yet; null = none
export function getAiProvider() {
  if (!provider) provider = buildProvider(env.AI_PROVIDER);
  return provider;
}

/** The configured fallback provider, or null. Never the same provider as the primary. */
export function getFallbackProvider() {
  if (fallback === undefined) fallback = env.AI_FALLBACK !== 'none' && env.AI_FALLBACK !== env.AI_PROVIDER ? buildProvider(env.AI_FALLBACK) : null;
  return fallback;
}

/** Test hook: replace the primary and/or fallback provider. Pass undefined to rebuild from env on next use. */
export function __setAiProvidersForTest({ primary, fallback: fb } = {}) {
  provider = primary;
  fallback = fb;
}

/**
 * Profile/resume data may go to the AI only if it stays on this machine (local provider) or the user consented.
 * Services call this instead of reading settings.ai_data_consent directly.
 */
export function aiConsentSatisfied(settings) {
  return !!getAiProvider().local || !!settings?.ai_data_consent;
}

/** Max characters of source text to put in a prompt, respecting small local context windows. */
export function aiInputLimit(defaultLimit) {
  const max = getAiProvider().maxInputChars;
  return Number.isFinite(max) ? Math.min(defaultLimit, max) : defaultLimit;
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

const schemaCache = new WeakMap();
/** zod → JSON Schema for schema-constrained decoding. Input shape (transforms/catch accept the raw value); null if unrepresentable. */
export function toJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') return null;
  if (schemaCache.has(schema)) return schemaCache.get(schema);
  let out = null;
  try {
    out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
    delete out.$schema;
  } catch (err) {
    logger.debug?.({ err: err.message }, 'could not convert zod schema to JSON Schema; using plain JSON mode');
    out = null;
  }
  schemaCache.set(schema, out);
  return out;
}

const FALLBACK_ON = new Set(['AI_UNAVAILABLE', 'AI_TIMEOUT', 'AI_MODEL_NOT_FOUND', 'AI_NOT_CONFIGURED']);

/**
 * Call the primary provider; on an availability error, use the fallback only if it is configured and
 * the user consented to cloud processing. Each provider call is logged (purpose and token counts only).
 * `onResult` validates the text; its exceptions are logged as errors of that provider and rethrown.
 */
async function callWithFallback({ purpose, request, onResult }) {
  const primary = getAiProvider();
  try {
    return await callOne(primary, { purpose, request, onResult });
  } catch (err) {
    if (!(err instanceof AppError) || !FALLBACK_ON.has(err.code)) throw err;
    const fb = getFallbackProvider();
    if (!fb || !fb.configured) throw err;
    const settings = await settingsService.get();
    if (!fb.local && !settings.ai_data_consent) {
      throw new AppError(err.status, `${err.message} (Fallback to ${fb.name} is configured but not used: turn on "Allow sending profile and resume data to a cloud AI provider" in Settings to allow it.)`, { code: err.code });
    }
    logger.warn({ purpose, primary: primary.name, fallback: fb.name, code: err.code }, 'AI primary provider unavailable; using configured fallback');
    return callOne(fb, { purpose, request, onResult });
  }
}

async function callOne(ai, { purpose, request, onResult }) {
  const started = Date.now();
  try {
    const res = await ai.generate(request);
    const value = onResult(res);
    await logRequest({ provider: ai.name, model: res.model, purpose, input_tokens: res.usage?.inputTokens, output_tokens: res.usage?.outputTokens, latency_ms: Date.now() - started, status: 'ok' });
    return value;
  } catch (err) {
    await logRequest({ provider: ai.name, model: ai.model, purpose, latency_ms: Date.now() - started, status: 'error', error: String(err.message).slice(0, 500) });
    throw err;
  }
}

/**
 * Generate and validate structured output. Retries once if JSON is malformed or fails the schema.
 * Only the request purpose and token counts are logged — never prompt contents.
 */
export async function generateStructured({ purpose, system, prompt, schema, temperature = 0.2 }) {
  const jsonSchema = toJsonSchema(schema);
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await callWithFallback({
        purpose,
        request: {
          system,
          prompt: attempt === 1 ? prompt : `${prompt}\n\nYour previous reply was not valid JSON matching the schema. Reply with ONLY valid JSON.`,
          json: true,
          temperature,
          jsonSchema,
        },
        onResult: (res) => schema.parse(parseJsonText(res.text)),
      });
    } catch (err) {
      lastError = err;
      if (err instanceof AppError) throw err; // provider/config errors: don't retry
    }
  }
  throw new AppError(502, `AI returned an invalid response for ${purpose}. Please try again.`, { code: 'AI_INVALID_OUTPUT', details: String(lastError?.message).slice(0, 300) });
}

/** Free-text generation. */
export async function generateText({ purpose, system, prompt, temperature = 0.6 }) {
  return callWithFallback({ purpose, request: { system, prompt, temperature }, onResult: (res) => res.text });
}

const safeUrl = (u) => {
  try {
    const url = new URL(u);
    url.username = '';
    url.password = '';
    return url.origin;
  } catch {
    return null;
  }
};

/** Provider status for Settings: reachability and model availability. No secrets. */
export async function aiHealth() {
  const ai = getAiProvider();
  const fb = getFallbackProvider();
  const h = await ai.health();
  return {
    provider: ai.name,
    model: ai.model,
    local: !!ai.local,
    configured: !!ai.configured,
    base_url: ai.name === 'ollama' ? safeUrl(ai.baseUrl) : null,
    reachable: !!h.reachable,
    model_available: !!h.model_available,
    error: h.error || null,
    ...(ai.name === 'ollama' ? { embed_model: ai.embedModel || null, embed_model_available: h.embed_model_available ?? null, installed_models: h.installed_models || [] } : {}),
    cloud_consent_required: !ai.local,
    fallback: fb ? { provider: fb.name, model: fb.model, configured: !!fb.configured, requires_consent: !fb.local } : null,
  };
}
