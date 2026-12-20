import { AppError } from '../../utils/errors.js';

/**
 * Ollama provider (local LLM) via the REST /api/chat endpoint, using native fetch (no SDK).
 *
 * Interface (same as the other providers):
 *   { name, model, configured, local, generate({ system, prompt, json, temperature, maxOutputTokens, jsonSchema }) → { text, usage, model }, health() }
 *
 * - Structured output: when `json` is true and a `jsonSchema` is given, it is sent as Ollama's `format`
 *   (schema-constrained decoding, Ollama ≥ 0.5). If the server rejects the schema, the request is retried once
 *   with `format: "json"`. The gateway still validates the result with the zod schema.
 * - Context window: `num_ctx` defaults to `numCtx` and is raised (up to `maxCtx`) only when the prompt plus the
 *   output budget would not fit. Changing num_ctx makes Ollama reload the model, so the default stays small.
 * - Errors are mapped to AppErrors with stable codes; the gateway decides about retries and fallback.
 */

const CHARS_PER_TOKEN = 3.2; // conservative estimate (code, skill lists and non-English text tokenise densely)
const PROMPT_OVERHEAD_TOKENS = 64; // chat template tokens

export const estimateTokens = (text) => Math.ceil(String(text || '').length / CHARS_PER_TOKEN);

function displayUrl(u) {
  try {
    const url = new URL(u);
    url.username = '';
    url.password = '';
    return url.origin;
  } catch {
    return '(invalid OLLAMA_BASE_URL)';
  }
}

/** Loopback hosts only. A remote Ollama server is treated like a cloud provider (data leaves this machine). */
export function isLoopbackUrl(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

/** Does an installed model name match the configured one? ("qwen3:4b" vs "qwen3:4b"; "llama3.2" vs "llama3.2:latest") */
export function modelMatches(installed, wanted) {
  const a = String(installed || '').toLowerCase();
  const b = String(wanted || '').toLowerCase();
  if (!a || !b) return false;
  const withTag = (n) => (n.includes(':') ? n : `${n}:latest`);
  return withTag(a) === withTag(b);
}

/** Remove a leading <think>…</think> block that some reasoning models emit in the content. */
export function stripThinking(text) {
  return String(text || '').replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '');
}

function contextFor(promptTokens, outputTokens, numCtx, maxCtx) {
  const needed = promptTokens + outputTokens + PROMPT_OVERHEAD_TOKENS;
  if (needed <= numCtx) return { numCtx, fits: true };
  const rounded = Math.ceil(needed / 1024) * 1024;
  return { numCtx: Math.min(maxCtx, Math.max(numCtx, rounded)), fits: needed <= maxCtx };
}

export function createOllamaProvider({
  baseUrl = 'http://127.0.0.1:11434',
  model,
  embedModel = null,
  numCtx = 4096,
  maxCtx = 8192,
  numPredict = 2048,
  keepAlive = '5m',
  think = undefined, // true/false sends the `think` flag (reasoning models only); undefined leaves the model default
  timeoutMs = 180_000,
  fetchImpl = (...a) => fetch(...a),
  logger = null,
}) {
  const base = String(baseUrl).replace(/\/+$/, '');
  const shown = displayUrl(base); // never echo credentials from the URL in messages
  // fetch's own error text can quote the full URL, credentials included: strip any user:password@ from it.
  const unreachable = (detail) =>
    new AppError(503, `Can't reach Ollama at ${shown} (${String(detail).replace(/\/\/[^/\s@]*@/g, '//')}). Start Ollama (run "ollama serve" or open the Ollama app) and try again.`, { code: 'AI_UNAVAILABLE' });

  async function post(path, body) {
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new AppError(504, `Ollama did not answer within ${Math.round(timeoutMs / 1000)} s. The model may still be loading or is too large for this machine; try a smaller model or raise OLLAMA_TIMEOUT_MS.`, { code: 'AI_TIMEOUT' });
      }
      const code = err?.cause?.code || err?.code;
      throw unreachable(code === 'ECONNREFUSED' ? 'connection refused' : code || err?.message || 'network error');
    }
    const raw = await res.text().catch(() => '');
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = null;
    }
    return { res, data, raw };
  }

  function httpError(res, data, raw) {
    const msg = String(data?.error || raw || `HTTP ${res.status}`).slice(0, 300);
    if (res.status === 404 || /model .*not found|pull the model|try pulling/i.test(msg)) {
      return new AppError(503, `Ollama model "${model}" is not installed. Run: ollama pull ${model}`, { code: 'AI_MODEL_NOT_FOUND' });
    }
    if (res.status >= 500) return new AppError(502, `Ollama error: ${msg}`, { code: 'AI_UNAVAILABLE' });
    return new AppError(502, `Ollama rejected the request: ${msg}`, { code: 'AI_REQUEST_REJECTED' });
  }

  return {
    name: 'ollama',
    model,
    embedModel,
    configured: !!model,
    local: isLoopbackUrl(base),
    baseUrl: base,
    /** Characters of source text (JD, resume…) that fit next to instructions and the output budget. */
    maxInputChars: Math.max(2000, Math.floor((maxCtx - numPredict - 900) * CHARS_PER_TOKEN)),

    async generate({ system, prompt, json = false, temperature = 0.4, maxOutputTokens, jsonSchema = null }) {
      if (!model) throw new AppError(503, 'No Ollama model configured. Set OLLAMA_MODEL in .env.', { code: 'AI_NOT_CONFIGURED' });
      const outputTokens = Math.min(maxOutputTokens || numPredict, numPredict);
      const promptTokens = estimateTokens(system) + estimateTokens(prompt);
      const ctx = contextFor(promptTokens, outputTokens, numCtx, maxCtx);
      if (!ctx.fits) logger?.warn?.({ promptTokens, maxCtx }, 'Ollama prompt may exceed the context window; input will be truncated by Ollama');

      const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
      const body = {
        model,
        messages,
        stream: false,
        keep_alive: keepAlive,
        options: {
          // Extraction/classification: fully deterministic. Writing keeps the caller's temperature.
          temperature: json && temperature <= 0.2 ? 0 : temperature,
          ...(json && temperature <= 0.2 ? { seed: 42 } : {}),
          num_ctx: ctx.numCtx,
          num_predict: outputTokens,
        },
        ...(think === undefined ? {} : { think }),
      };
      if (json) body.format = jsonSchema || 'json';

      let { res, data, raw } = await post('/api/chat', body);
      // Some Ollama versions/models can't compile a given JSON Schema into a grammar: retry with plain JSON mode.
      if (!res.ok && json && jsonSchema && res.status < 500 && res.status !== 404 && /format|schema|grammar/i.test(String(data?.error || raw))) {
        logger?.warn?.({ status: res.status }, 'Ollama rejected the JSON schema; retrying with format "json"');
        ({ res, data, raw } = await post('/api/chat', { ...body, format: 'json' }));
      }
      if (!res.ok) throw httpError(res, data, raw);
      if (!data || typeof data !== 'object') throw new AppError(502, 'Ollama returned a response that is not valid JSON', { code: 'AI_UNAVAILABLE' });

      const text = stripThinking(data.message?.content ?? '').trim();
      if (data.done_reason === 'length') {
        throw new AppError(502, `The model's answer was cut off at ${outputTokens} tokens. Raise OLLAMA_NUM_PREDICT or shorten the input.`, { code: 'AI_OUTPUT_TRUNCATED' });
      }
      if (!text) throw new AppError(502, `Ollama returned no content (${data.done_reason || 'empty response'})`, { code: 'AI_EMPTY_RESPONSE' });
      return {
        text,
        usage: { inputTokens: data.prompt_eval_count, outputTokens: data.eval_count },
        model: data.model || model,
      };
    },

    /** Reachability and model availability (GET /api/tags). Never throws. */
    async health() {
      let res;
      try {
        res = await fetchImpl(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) });
      } catch (err) {
        const code = err?.cause?.code || err?.code;
        return { reachable: false, model_available: false, error: `Can't reach Ollama at ${shown} (${code === 'ECONNREFUSED' ? 'connection refused' : code || err?.name || 'network error'}). Is Ollama running?` };
      }
      if (!res.ok) return { reachable: false, model_available: false, error: `Ollama answered HTTP ${res.status}` };
      const data = await res.json().catch(() => null);
      if (!data || !Array.isArray(data.models)) return { reachable: false, model_available: false, error: 'Unexpected response from Ollama /api/tags' };
      const names = data.models.map((m) => m.name || m.model).filter(Boolean);
      const modelAvailable = names.some((n) => modelMatches(n, model));
      const embedAvailable = embedModel ? names.some((n) => modelMatches(n, embedModel)) : null;
      return {
        reachable: true,
        model_available: modelAvailable,
        embed_model_available: embedAvailable,
        installed_models: names.slice(0, 50),
        error: modelAvailable ? null : `Model "${model}" is not installed. Run: ollama pull ${model}`,
      };
    },
  };
}
