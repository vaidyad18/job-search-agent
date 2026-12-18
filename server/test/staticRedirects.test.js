import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles, fetchPage, fetchJson, requestJson } from '../src/utils/http.js';
import { getAiProvider } from '../src/ai/index.js';

/**
 * Static (non-browser) fetches never let the runtime follow redirects. Each redirect target is validated before any
 * request is sent to it, and credentials / API keys never cross to another origin.
 *
 * The fetch double records every request it receives; a request to a refused target would show up in `requests`.
 */

const PUBLIC = '93.184.216.34';
const DNS = { 'internal.example': ['10.0.0.7'], 'rebind.example': [PUBLIC, '127.0.0.1'] };
let requests;
let routes;

const redirect = (location, status = 302) => () => new Response(null, { status, headers: { location } });
const html = (body) => () => new Response(body, { headers: { 'content-type': 'text/html' } });
const json = (data) => () => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });

const fakeFetch = async (url, init = {}) => {
  requests.push({ url, method: init.method || 'GET', headers: { ...(init.headers || {}) }, body: init.body, redirect: init.redirect });
  const route = routes[url];
  if (route) return route(init);
  if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
  return new Response('not found', { status: 404 });
};
const urls = () => requests.map((r) => r.url);
const pageUrls = () => urls().filter((u) => !u.endsWith('/robots.txt'));

beforeEach(() => {
  requests = [];
  routes = {};
  getAiProvider().configured = false;
  __setHttpTestDoubles({ resolve: async (h) => DNS[h] || [PUBLIC], fetch: fakeFetch });
});

const refused = async (promise) => {
  const err = await promise.then(
    () => null,
    (e) => e
  );
  expect(err, 'expected the fetch to be refused').toBeTruthy();
  return err;
};

describe('static fetch redirects', () => {
  it('never asks the runtime to follow redirects', async () => {
    routes['https://jobs.example/a'] = redirect('/b');
    routes['https://jobs.example/b'] = html('<p>ok</p>');
    await fetchPage('https://jobs.example/a');
    await fetchJson('https://api.example/x').catch(() => {});
    await requestJson('https://api.example/y').catch(() => {});
    expect(requests.length).toBeGreaterThan(3);
    expect(requests.every((r) => r.redirect === 'manual')).toBe(true);
  });

  it('follows a validated redirect (same origin, and to another public site) and reports the final URL', async () => {
    routes['https://jobs.example/old'] = redirect('/new?x=1', 301);
    routes['https://jobs.example/new?x=1'] = redirect('https://careers.other.example/job/42');
    routes['https://careers.other.example/job/42'] = html('<h1>Job</h1>');
    const page = await fetchPage('https://jobs.example/old');
    expect(page.url).toBe('https://careers.other.example/job/42');
    expect(page.body).toContain('Job');
    // robots.txt of the new origin is checked before the redirected page is requested
    expect(urls()).toEqual(['https://jobs.example/robots.txt', 'https://jobs.example/old', 'https://jobs.example/new?x=1', 'https://careers.other.example/robots.txt', 'https://careers.other.example/job/42']);
  });

  it('refuses redirects to private, loopback, link-local/metadata and other non-public destinations before requesting them', async () => {
    const targets = {
      'http://internal.example/admin': 'INVALID_URL', // resolves to 10.0.0.7
      'http://rebind.example/': 'INVALID_URL', // one public and one loopback address
      'http://127.0.0.1/secret': 'INVALID_URL',
      'http://[::1]/secret': 'INVALID_URL',
      'http://[::ffff:127.0.0.1]/secret': 'INVALID_URL',
      'http://169.254.169.254/latest/meta-data/': 'INVALID_URL',
      'http://localhost/secret': 'INVALID_URL',
      'http://api.localhost./secret': 'INVALID_URL',
      'http://0.0.0.0/secret': 'INVALID_URL',
      'http://10.1.2.3/secret': 'INVALID_URL',
      'http://192.168.1.1/secret': 'INVALID_URL',
      'http://public.example:8080/secret': 'INVALID_URL', // non-standard port on another host
      'http://user:pw@public.example/secret': 'INVALID_URL',
      'file:///etc/passwd': 'INVALID_URL',
      'ftp://public.example/x': 'INVALID_URL',
    };
    for (const [target, code] of Object.entries(targets)) {
      requests = [];
      routes = { 'https://jobs.example/go': redirect(target) };
      const err = await refused(fetchPage('https://jobs.example/go'));
      expect(err.code, target).toBe(code);
      expect(pageUrls(), target).toEqual(['https://jobs.example/go']); // nothing was sent to the target
    }
  });

  it('allows a non-standard port only when the redirect stays on the same host and port', async () => {
    routes['https://jobs.example:8443/a'] = redirect('/b');
    routes['https://jobs.example:8443/b'] = html('<p>ok</p>');
    expect((await fetchPage('https://jobs.example:8443/a')).url).toBe('https://jobs.example:8443/b');
  });

  it('stops after 5 redirects', async () => {
    routes['https://jobs.example/loop'] = redirect('/loop');
    const err = await refused(fetchPage('https://jobs.example/loop'));
    expect(err.code).toBe('FETCH_FAILED');
    expect(err.message).toMatch(/Too many redirects/);
    expect(pageUrls().length).toBe(6);
  });

  it("does not request a redirected page that the new origin's robots.txt disallows", async () => {
    routes['https://jobs.example/go'] = redirect('https://blocked.example/job');
    routes['https://blocked.example/robots.txt'] = () => new Response('User-agent: *\nDisallow: /', { status: 200 });
    const err = await refused(fetchPage('https://jobs.example/go'));
    expect(err.code).toBe('ROBOTS_DISALLOWED');
    expect(urls()).not.toContain('https://blocked.example/job');
  });

  it('keeps API keys and authorization on the same origin, and drops them when the origin changes', async () => {
    const secrets = { 'X-API-KEY': 'k-123', Authorization: 'Bearer t-456', 'X-Tomba-Secret': 's-789', Cookie: 'sid=1' };
    routes['https://api.example/v1/a'] = redirect('/v1/b', 307);
    routes['https://api.example/v1/b'] = redirect('https://cdn.other.example/v1/c', 307);
    routes['https://cdn.other.example/v1/c'] = json({ ok: true });
    expect(await requestJson('https://api.example/v1/a', { headers: secrets })).toEqual({ ok: true });
    const [first, sameOrigin, otherOrigin] = requests;
    expect(first.headers).toMatchObject(secrets);
    expect(sameOrigin.headers).toMatchObject(secrets);
    expect(Object.keys(otherOrigin.headers).map((k) => k.toLowerCase()).sort()).toEqual(['accept', 'user-agent']);
    expect(JSON.stringify(otherOrigin.headers)).not.toMatch(/k-123|t-456|s-789|sid=1/);
  });

  it('turns POST into a body-less GET on 303, and keeps method and body on 307 within the origin', async () => {
    routes['https://api.example/search'] = redirect('/results', 303);
    routes['https://api.example/results'] = json({ hits: 1 });
    expect(await requestJson('https://api.example/search', { method: 'POST', body: { q: 'x' } })).toEqual({ hits: 1 });
    expect(requests[1]).toMatchObject({ method: 'GET', body: undefined });
    expect(Object.keys(requests[1].headers).map((k) => k.toLowerCase())).not.toContain('content-type');

    requests = [];
    routes['https://api.example/v2'] = redirect('/v2/', 307);
    routes['https://api.example/v2/'] = json({ ok: 1 });
    await requestJson('https://api.example/v2', { method: 'POST', body: { q: 'y' } });
    expect(requests[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ q: 'y' }) });
  });

  it('applies the same checks to JSON API fetches (ATS adapters) and robots.txt', async () => {
    routes['https://boards-api.example/jobs/1'] = redirect('http://169.254.169.254/latest/meta-data/iam/');
    const err = await refused(fetchJson('https://boards-api.example/jobs/1'));
    expect(err.code).toBe('INVALID_URL');
    expect(urls()).toEqual(['https://boards-api.example/jobs/1']);

    // A robots.txt that redirects to a private address is not followed (treated as "no robots.txt").
    requests = [];
    routes['https://jobs.example/robots.txt'] = redirect('http://10.0.0.1/robots.txt');
    routes['https://jobs.example/job'] = html('<p>ok</p>');
    await fetchPage('https://jobs.example/job');
    expect(urls()).toEqual(['https://jobs.example/robots.txt', 'https://jobs.example/job']);
  });

  it('end to end: a job URL that redirects to the cloud metadata address is refused and the address is never requested', async () => {
    routes['https://jobs.example/role/7'] = redirect('http://169.254.169.254/latest/meta-data/');
    const res = await api.post('/api/jobs/extract').send({ url: 'https://jobs.example/role/7' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_URL');
    expect(urls().some((u) => u.includes('169.254'))).toBe(false);
  });
});
