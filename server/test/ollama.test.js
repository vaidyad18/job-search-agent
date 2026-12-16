import { describe, it, expect, afterEach } from 'vitest';
import { z } from 'zod';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { createOllamaProvider, isLoopbackUrl, modelMatches, stripThinking } from '../src/ai/providers/ollama.js';
import { __setAiProvidersForTest, generateStructured, generateText, toJsonSchema, aiConsentSatisfied, aiInputLimit } from '../src/ai/index.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

const BASE = 'http://127.0.0.1:11434';
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const chat = (content, extra = {}) => json({ model: 'qwen2.5:3b', message: { role: 'assistant', content }, done: true, done_reason: 'stop', prompt_eval_count: 42, eval_count: 17, ...extra });
const refused = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

/** fetch double: `respond(url, body)` returns a Response (or throws); every call is recorded. */
function fakeFetch(respond) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, body, opts });
    return respond(url, body, calls.length);
  };
  fn.calls = calls;
  return fn;
}

const ollama = (fetchImpl, over = {}) => createOllamaProvider({ baseUrl: BASE, model: 'qwen2.5:3b', embedModel: 'nomic-embed-text', fetchImpl, ...over });
const schema = z.object({ title: z.string(), skills: z.array(z.string()).default([]) });

/** A stand-in cloud fallback provider (never makes network calls). */
function fakeCloud(responses = []) {
  const calls = [];
  return { name: 'gemini', model: 'gemini-test', configured: true, local: false, calls, health: async () => ({ reachable: true, model_available: true }), generate: async (req) => (calls.push(req), { text: responses.shift(), usage: {}, model: 'gemini-test' }) };
}

afterEach(() => __setAiProvidersForTest({ primary: undefined, fallback: undefined }));

describe('Ollama provider', () => {
  it('generates text through /api/chat with system + user messages', async () => {
    const f = fakeFetch(() => chat('Hello there'));
    const res = await ollama(f).generate({ system: 'Be brief', prompt: 'Say hi', temperature: 0.7 });
    expect(res).toEqual({ text: 'Hello there', usage: { inputTokens: 42, outputTokens: 17 }, model: 'qwen2.5:3b' });
    const { url, body } = f.calls[0];
    expect(url).toBe(`${BASE}/api/chat`);
    expect(body.model).toBe('qwen2.5:3b');
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Say hi' }]);
    expect(body.options.temperature).toBe(0.7);
    expect(body.options.num_ctx).toBe(4096);
    expect(body.format).toBeUndefined();
    expect(body.think).toBeUndefined();
  });

  it('forwards the JSON Schema as `format` and makes extraction deterministic', async () => {
    const f = fakeFetch(() => chat('{"title":"Engineer","skills":["Go"]}'));
    const js = toJsonSchema(schema);
    await ollama(f).generate({ prompt: 'x', json: true, temperature: 0.2, jsonSchema: js });
    const { body } = f.calls[0];
    expect(body.format).toEqual(js);
    expect(body.format.type).toBe('object');
    expect(body.format.properties.title.type).toBe('string');
    expect(body.format.$schema).toBeUndefined();
    expect(body.options.temperature).toBe(0);
    expect(body.options.seed).toBe(42);
  });

  it('uses format "json" without a schema, and retries with "json" if the server rejects the schema', async () => {
    let f = fakeFetch(() => chat('{}'));
    await ollama(f).generate({ prompt: 'x', json: true });
    expect(f.calls[0].body.format).toBe('json');

    f = fakeFetch((_u, body) => (typeof body.format === 'object' ? json({ error: 'invalid JSON schema in format' }, 400) : chat('{"title":"A"}')));
    const res = await ollama(f).generate({ prompt: 'x', json: true, jsonSchema: { type: 'object' } });
    expect(res.text).toBe('{"title":"A"}');
    expect(f.calls.map((c) => c.body.format)).toEqual([{ type: 'object' }, 'json']);
  });

  it('raises num_ctx for long prompts, capped at maxCtx', async () => {
    const f = fakeFetch(() => chat('ok'));
    const p = ollama(f, { numCtx: 4096, maxCtx: 8192, numPredict: 1024 });
    await p.generate({ prompt: 'a'.repeat(12000) }); // ≈3750 tokens + 1024 output
    expect(f.calls[0].body.options.num_ctx).toBe(5120);
    await p.generate({ prompt: 'a'.repeat(60000) });
    expect(f.calls[1].body.options.num_ctx).toBe(8192);
    expect(f.calls[1].body.options.num_predict).toBe(1024);
  });

  it('sends the think flag only when configured and strips <think> blocks', async () => {
    const f = fakeFetch(() => chat('<think>reasoning…</think>\n{"title":"A"}'));
    const res = await ollama(f, { think: false }).generate({ prompt: 'x', json: true });
    expect(f.calls[0].body.think).toBe(false);
    expect(res.text).toBe('{"title":"A"}');
    expect(stripThinking('plain')).toBe('plain');
  });

  it('reports connection refused clearly', async () => {
    const f = fakeFetch(() => {
      throw refused();
    });
    await expect(ollama(f).generate({ prompt: 'x' })).rejects.toMatchObject({ status: 503, code: 'AI_UNAVAILABLE', message: expect.stringMatching(/connection refused.*ollama serve/i) });
  });

  it('reports timeouts clearly', async () => {
    const f = fakeFetch(() => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    await expect(ollama(f, { timeoutMs: 5000 }).generate({ prompt: 'x' })).rejects.toMatchObject({ status: 504, code: 'AI_TIMEOUT' });
  });

  it('reports a missing model with the pull command', async () => {
    const f = fakeFetch(() => json({ error: "model 'qwen2.5:3b' not found, try pulling it first" }, 404));
    await expect(ollama(f).generate({ prompt: 'x' })).rejects.toMatchObject({ code: 'AI_MODEL_NOT_FOUND', message: expect.stringContaining('ollama pull qwen2.5:3b') });
  });

  it('reports server errors, rejected requests and non-JSON responses', async () => {
    await expect(ollama(fakeFetch(() => json({ error: 'CUDA out of memory' }, 500))).generate({ prompt: 'x' })).rejects.toMatchObject({ status: 502, code: 'AI_UNAVAILABLE', message: expect.stringContaining('CUDA out of memory') });
    await expect(ollama(fakeFetch(() => json({ error: 'bad option' }, 400))).generate({ prompt: 'x' })).rejects.toMatchObject({ code: 'AI_REQUEST_REJECTED' });
    await expect(ollama(fakeFetch(() => new Response('<html>proxy</html>', { status: 200 }))).generate({ prompt: 'x' })).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: expect.stringMatching(/not valid JSON/) });
  });

  it('reports truncated and empty answers', async () => {
    await expect(ollama(fakeFetch(() => chat('{"title":', { done_reason: 'length' }))).generate({ prompt: 'x', json: true })).rejects.toMatchObject({ code: 'AI_OUTPUT_TRUNCATED' });
    await expect(ollama(fakeFetch(() => chat(''))).generate({ prompt: 'x' })).rejects.toMatchObject({ code: 'AI_EMPTY_RESPONSE' });
  });

  it('health: reachable + model availability via /api/tags; never throws', async () => {
    let p = ollama(fakeFetch(() => json({ models: [{ name: 'qwen2.5:3b' }, { name: 'nomic-embed-text:latest' }] })));
    expect(await p.health()).toMatchObject({ reachable: true, model_available: true, embed_model_available: true, error: null });
    p = ollama(fakeFetch(() => json({ models: [{ name: 'llama3.2:latest' }] })));
    expect(await p.health()).toMatchObject({ reachable: true, model_available: false, error: expect.stringContaining('ollama pull qwen2.5:3b') });
    p = ollama(
      fakeFetch(() => {
        throw refused();
      })
    );
    expect(await p.health()).toMatchObject({ reachable: false, model_available: false, error: expect.stringMatching(/connection refused/) });
  });

  it('helpers: loopback detection and model-name matching', () => {
    expect(isLoopbackUrl('http://127.0.0.1:11434')).toBe(true);
    expect(isLoopbackUrl('http://localhost:11434')).toBe(true);
    expect(isLoopbackUrl('http://[::1]:11434')).toBe(true);
    expect(isLoopbackUrl('http://192.168.1.5:11434')).toBe(false);
    expect(ollama(() => {}, { baseUrl: 'http://gpu-box.lan:11434' }).local).toBe(false);
    expect(modelMatches('llama3.2:latest', 'llama3.2')).toBe(true);
    expect(modelMatches('qwen2.5:3b', 'qwen2.5:7b')).toBe(false);
  });
});

describe('AI gateway with Ollama', () => {
  it('structured generation: forwards the zod-derived schema, validates, logs', async () => {
    const f = fakeFetch(() => chat('{"title":"Backend Engineer","skills":["Go"]}'));
    __setAiProvidersForTest({ primary: ollama(f), fallback: null });
    const out = await generateStructured({ purpose: 'test_parse', system: 's', prompt: 'p', schema });
    expect(out).toEqual({ title: 'Backend Engineer', skills: ['Go'] });
    expect(f.calls[0].body.format.properties.skills.type).toBe('array');
    const logs = await getDb()('ai_requests').where({ purpose: 'test_parse' });
    expect(logs).toEqual([expect.objectContaining({ provider: 'ollama', status: 'ok', input_tokens: 42, output_tokens: 17 })]);
  });

  it('retries once on invalid JSON, then fails with AI_INVALID_OUTPUT', async () => {
    let f = fakeFetch((_u, _b, n) => chat(n === 1 ? 'not json at all' : '{"title":"Fixed"}'));
    __setAiProvidersForTest({ primary: ollama(f), fallback: null });
    expect(await generateStructured({ purpose: 'retry_ok', prompt: 'p', schema })).toEqual({ title: 'Fixed', skills: [] });
    expect(f.calls[1].body.messages.at(-1).content).toMatch(/not valid JSON/);

    f = fakeFetch(() => chat('{"oops":'));
    __setAiProvidersForTest({ primary: ollama(f), fallback: null });
    await expect(generateStructured({ purpose: 'retry_fail', prompt: 'p', schema })).rejects.toMatchObject({ status: 502, code: 'AI_INVALID_OUTPUT' });
    expect(f.calls).toHaveLength(2);
  });

  it('zod validation failures are retried and reported', async () => {
    const f = fakeFetch(() => chat('{"title": 123}'));
    __setAiProvidersForTest({ primary: ollama(f), fallback: null });
    await expect(generateStructured({ purpose: 'zod_fail', prompt: 'p', schema })).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
    expect(f.calls).toHaveLength(2);
    expect(await getDb()('ai_requests').where({ purpose: 'zod_fail', status: 'error' })).toHaveLength(2);
  });

  it('provider errors are not retried and do not fall back when no fallback is configured', async () => {
    const f = fakeFetch(() => {
      throw refused();
    });
    __setAiProvidersForTest({ primary: ollama(f), fallback: null });
    await expect(generateText({ purpose: 'down', prompt: 'p' })).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(f.calls).toHaveLength(1);
  });

  it('configured fallback is NOT used without cloud consent', async () => {
    const cloud = fakeCloud(['{"title":"From cloud"}']);
    __setAiProvidersForTest({ primary: ollama(fakeFetch(() => { throw refused(); })), fallback: cloud });
    await api.patch('/api/settings').send({ ai_data_consent: false });
    await expect(generateStructured({ purpose: 'fb_no_consent', prompt: 'p', schema })).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: expect.stringMatching(/Fallback to gemini is configured but not used/) });
    expect(cloud.calls).toHaveLength(0);
  });

  it('explicitly configured fallback is used when Ollama is down and consent is given', async () => {
    const cloud = fakeCloud(['{"title":"From cloud"}']);
    __setAiProvidersForTest({ primary: ollama(fakeFetch(() => { throw refused(); })), fallback: cloud });
    await api.patch('/api/settings').send({ ai_data_consent: true });
    expect(await generateStructured({ purpose: 'fb_used', prompt: 'p', schema })).toEqual({ title: 'From cloud', skills: [] });
    expect(cloud.calls).toHaveLength(1);
    const logs = await getDb()('ai_requests').where({ purpose: 'fb_used' }).orderBy('id');
    expect(logs.map((l) => [l.provider, l.status])).toEqual([['ollama', 'error'], ['gemini', 'ok']]);
  });

  it('fallback is not used for invalid model output (only for availability errors)', async () => {
    const cloud = fakeCloud(['{"title":"From cloud"}']);
    __setAiProvidersForTest({ primary: ollama(fakeFetch(() => json({ error: 'bad option' }, 400))), fallback: cloud });
    await api.patch('/api/settings').send({ ai_data_consent: true });
    await expect(generateText({ purpose: 'fb_rejected', prompt: 'p' })).rejects.toMatchObject({ code: 'AI_REQUEST_REJECTED' });
    expect(cloud.calls).toHaveLength(0);
  });

  it('consent: local Ollama needs none; cloud providers do', () => {
    __setAiProvidersForTest({ primary: ollama(() => {}), fallback: null });
    expect(aiConsentSatisfied({ ai_data_consent: false })).toBe(true);
    __setAiProvidersForTest({ primary: ollama(() => {}, { baseUrl: 'http://10.0.0.9:11434' }), fallback: null });
    expect(aiConsentSatisfied({ ai_data_consent: false })).toBe(false);
    __setAiProvidersForTest({ primary: fakeCloud(), fallback: null });
    expect(aiConsentSatisfied({ ai_data_consent: false })).toBe(false);
    expect(aiConsentSatisfied({ ai_data_consent: true })).toBe(true);
  });

  it('input limit shrinks to fit a small local context window', () => {
    __setAiProvidersForTest({ primary: ollama(() => {}, { numCtx: 4096, maxCtx: 4096, numPredict: 1024 }), fallback: null });
    expect(aiInputLimit(25000)).toBe(Math.floor((4096 - 1024 - 900) * 3.2));
    expect(aiInputLimit(1000)).toBe(1000);
  });

  it('local Ollama generates outreach without cloud consent (end to end through the API)', async () => {
    const { job, contact } = await seedOutreach();
    await api.patch('/api/settings').send({ ai_data_consent: false });
    const f = fakeFetch(() => chat(JSON.stringify(goodDraft)));
    __setAiProvidersForTest({ primary: ollama(f), fallback: null });
    const res = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    expect(res.status).toBe(201);
    expect(res.body.open_claims).toBe(0);
    expect(f.calls[0].body.options.temperature).toBe(0.7); // writing keeps a higher temperature
    expect(f.calls[0].body.messages[1].content).toContain('P1. Name: Jane Doe');
  });

  it('GET /api/system/ai/health reports provider, model, reachability and no secrets', async () => {
    __setAiProvidersForTest({ primary: ollama(fakeFetch(() => json({ models: [{ name: 'qwen2.5:3b' }] }))), fallback: null });
    let res = await api.get('/api/system/ai/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provider: 'ollama', model: 'qwen2.5:3b', local: true, reachable: true, model_available: true, error: null, base_url: BASE, cloud_consent_required: false, fallback: null });

    __setAiProvidersForTest({ primary: ollama(fakeFetch(() => { throw refused(); }), { baseUrl: 'http://user:secret@127.0.0.1:11434' }), fallback: fakeCloud() });
    res = await api.get('/api/system/ai/health');
    expect(res.body).toMatchObject({ reachable: false, model_available: false, fallback: { provider: 'gemini', requires_consent: true } });
    expect(res.body.error).toMatch(/connection refused/);
    expect(JSON.stringify(res.body)).not.toMatch(/secret/);
  });
});
