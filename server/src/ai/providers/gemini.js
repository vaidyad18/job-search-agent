import { AppError } from '../../utils/errors.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Gemini provider via the REST generateContent endpoint (no SDK dependency).
 * The API key is sent in a header, never in the URL, so it can't leak into logs.
 */
export function createGeminiProvider({ apiKey, model, fetchImpl = fetch, timeoutMs = 60_000 }) {
  return {
    name: 'gemini',
    model,
    configured: !!apiKey,
    local: false, // cloud provider: profile data needs the user's ai_data_consent
    maxInputChars: 30000,
    /** Checks the key and model with a metadata request (models.get), which uses no generation quota. Never throws. */
    async health() {
      if (!apiKey) return { reachable: false, model_available: false, error: 'GEMINI_API_KEY is not set' };
      try {
        const res = await fetchImpl(`${BASE}/${encodeURIComponent(model)}`, { headers: { 'x-goog-api-key': apiKey }, signal: AbortSignal.timeout(8000) });
        if (res.ok) return { reachable: true, model_available: true, error: null };
        const data = await res.json().catch(() => ({}));
        const msg = data?.error?.message || `HTTP ${res.status}`;
        return { reachable: true, model_available: false, error: res.status === 404 ? `Gemini model "${model}" not found` : `Gemini: ${msg}` };
      } catch (err) {
        return { reachable: false, model_available: false, error: `Could not reach Gemini: ${err.name === 'TimeoutError' ? 'timed out' : err.message}` };
      }
    },
    async generate({ system, prompt, json = false, temperature = 0.4, maxOutputTokens = 4096 }) {
      if (!apiKey) throw new AppError(503, 'Gemini API key is not configured. Set GEMINI_API_KEY in .env.', { code: 'AI_NOT_CONFIGURED' });
      const body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature, maxOutputTokens, ...(json ? { responseMimeType: 'application/json' } : {}) },
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      };
      let res;
      try {
        res = await fetchImpl(`${BASE}/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new AppError(502, `Could not reach Gemini: ${err.name === 'TimeoutError' ? 'request timed out' : err.message}`, { code: 'AI_UNAVAILABLE' });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        if (res.status === 429) throw new AppError(429, `Gemini rate limit / quota reached: ${msg}`, { code: 'AI_RATE_LIMITED' });
        if (res.status === 400 || res.status === 403 || res.status === 404) throw new AppError(502, `Gemini rejected the request: ${msg}`, { code: 'AI_REQUEST_REJECTED' });
        throw new AppError(502, `Gemini error: ${msg}`, { code: 'AI_UNAVAILABLE' });
      }
      const candidate = data.candidates?.[0];
      const text = candidate?.content?.parts?.map((p) => p.text || '').join('') ?? '';
      if (!text) {
        const reason = candidate?.finishReason || data.promptFeedback?.blockReason || 'empty response';
        throw new AppError(502, `Gemini returned no content (${reason})`, { code: 'AI_EMPTY_RESPONSE' });
      }
      return {
        text,
        usage: { inputTokens: data.usageMetadata?.promptTokenCount, outputTokens: data.usageMetadata?.candidatesTokenCount },
        model,
      };
    },
  };
}
