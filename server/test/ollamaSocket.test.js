/**
 * M6: the Ollama provider against a real HTTP socket on 127.0.0.1 (a small stand-in server, not Ollama itself),
 * using the provider's default native fetch. Covers generation, health, missing model, timeout, invalid JSON,
 * HTTP errors and a server that is not running. Live Ollama is not exercised here.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { createOllamaProvider } from '../src/ai/providers/ollama.js';

let server;
let base;
let mode = 'ok';
const seen = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      const send = (status, payload, type = 'application/json') => {
        res.writeHead(status, { 'content-type': type });
        res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
      };
      if (req.url === '/api/tags') return send(200, { models: [{ name: 'qwen2.5:3b' }, { name: 'nomic-embed-text:latest' }] });
      if (req.url !== '/api/chat') return send(404, { error: 'not found' });
      if (mode === 'slow') return setTimeout(() => send(200, { message: { content: 'late' }, done: true }), 1500);
      if (mode === 'html') return send(200, '<html>proxy error</html>', 'text/html');
      if (mode === 'missing') return send(404, { error: 'model "qwen2.5:3b" not found, try pulling it first' });
      if (mode === 'crash') return send(500, { error: 'llama runner process has terminated' });
      return send(200, { model: 'qwen2.5:3b', message: { role: 'assistant', content: '{"title":"Backend Engineer"}' }, done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const provider = (over = {}) => createOllamaProvider({ baseUrl: base, model: 'qwen2.5:3b', embedModel: 'nomic-embed-text', timeoutMs: 5000, ...over });

describe('Ollama provider over a real local socket (stand-in server)', () => {
  it('reports health and model availability from /api/tags', async () => {
    expect(await provider().health()).toMatchObject({ reachable: true, model_available: true, embed_model_available: true, error: null });
    const missing = await provider({ model: 'llama3.1:8b' }).health();
    expect(missing).toMatchObject({ reachable: true, model_available: false });
    expect(missing.error).toMatch(/ollama pull llama3\.1:8b/);
  });

  it('generates structured output through /api/chat on loopback only', async () => {
    mode = 'ok';
    const p = provider();
    expect(p.local).toBe(true);
    const out = await p.generate({ system: 's', prompt: 'p', json: true, temperature: 0 });
    expect(JSON.parse(out.text)).toEqual({ title: 'Backend Engineer' });
    const last = seen.at(-1);
    expect(last.body).toMatchObject({ model: 'qwen2.5:3b', stream: false, format: 'json' });
  });

  it('maps a slow server to AI_TIMEOUT', async () => {
    mode = 'slow';
    await expect(provider({ timeoutMs: 300 }).generate({ prompt: 'p' })).rejects.toMatchObject({ code: 'AI_TIMEOUT', status: 504 });
  });

  it('maps a non-JSON 200, a missing model and a server crash to clear errors', async () => {
    mode = 'html';
    await expect(provider().generate({ prompt: 'p' })).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    mode = 'missing';
    await expect(provider().generate({ prompt: 'p' })).rejects.toMatchObject({ code: 'AI_MODEL_NOT_FOUND' });
    mode = 'crash';
    await expect(provider().generate({ prompt: 'p' })).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', status: 502 });
  });

  it('reports a stopped server as unavailable, with no credentials echoed', async () => {
    const closed = http.createServer();
    await new Promise((r) => closed.listen(0, '127.0.0.1', r));
    const port = closed.address().port;
    await new Promise((r) => closed.close(r));
    const p = createOllamaProvider({ baseUrl: `http://user:pw@127.0.0.1:${port}`, model: 'qwen2.5:3b', timeoutMs: 2000 });
    const err = await p.generate({ prompt: 'p' }).catch((e) => e);
    expect(err.code).toBe('AI_UNAVAILABLE');
    // Native fetch refuses URLs with credentials before connecting; either way the message must not echo them.
    expect(err.message).toMatch(/Can't reach Ollama at http:\/\/127\.0\.0\.1:\d+ \(/);
    expect(err.message).not.toContain('pw');
    const h = await p.health();
    expect(h).toMatchObject({ reachable: false, model_available: false });
    expect(h.error).not.toContain('pw');
    const plain = createOllamaProvider({ baseUrl: `http://127.0.0.1:${port}`, model: 'qwen2.5:3b', timeoutMs: 2000 });
    await expect(plain.generate({ prompt: 'p' })).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: expect.stringMatching(/connection refused/) });
    expect((await plain.health()).error).toMatch(/connection refused/);
  });
});
