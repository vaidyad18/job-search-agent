import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { chromium } from 'playwright-core';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { getAiProvider } from '../src/ai/index.js';
import { __setBrowserTestDoubles, __browserStats, closeBrowser, renderJobPage, sameSite } from '../src/services/jobs/browserRender.js';
import { requisitionApiUrl } from '../src/integrations/ats/oracle.js';

/**
 * Headless-browser fallback.
 * - "fake launcher" tests always run (no browser needed).
 * - "real browser" tests drive a real Chromium through the real egress proxy and route rules, against local HTTP/HTTPS
 *   servers. Hostnames are mapped to them by test doubles for DNS (resolve) and sockets (connect). They are skipped when
 *   no Chromium is available (set BROWSER_EXECUTABLE_PATH or run `npx playwright-core install --only-shell chromium`).
 */

const FIX = new URL('./fixtures/', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, FIX), 'utf8');
const LIVE_SHELL = read('oracle/cummins-jobs-live-shell.html'); // what cummins.jobs serves to a non-browser client
const RENDERED = read('oracle/cummins-jobs-rendered.html'); // what the browser shows after the page's JS ran
const REQ = JSON.parse(read('oracle/requisition-2443207.json'));
const CUMMINS_URL = 'https://cummins.jobs/pune-ind/software-engineer/0BDB00F6E8D14C57A2ACD6CA65B816D4/job/?vs=1606&utm_source=LinkedIn.com-DE&utm_medium=Social+Media&utm_campaign=LinkedIn.com';
const ORACLE_HOST = 'fa-espx-saasfaprod1.fa.ocs.oraclecloud.com';
const ORACLE_API = requisitionApiUrl({ host: ORACLE_HOST, siteNumber: 'CX_1', jobId: '2443207' });

function findBrowser() {
  const candidates = [process.env.BROWSER_EXECUTABLE_PATH];
  try {
    candidates.push(chromium.executablePath());
  } catch {
    /* not installed */
  }
  const root = '/opt/pw-browsers';
  if (fs.existsSync(root))
    for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium_headless_shell-')).sort().reverse()) candidates.push(path.join(root, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}
const EXE = findBrowser();

const shell = (script) => `<!DOCTYPE html><html><head><title>Jobs</title></head><body><div id="__nuxt"></div><script type="module">${script}</script></body></html>`;
const ldOf = (html) => JSON.parse(html.match(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/)[1]);
const renderedBody = RENDERED.slice(RENDERED.indexOf('<body>') + 6, RENDERED.indexOf('</body>'));
// Mimics the real Nuxt bundle: fetch the job from a same-origin API, then inject JSON-LD and the visible posting.
const HYDRATE = `const d = await (await fetch('/api/job')).json();
const s = document.createElement('script'); s.type = 'application/ld+json'; s.textContent = JSON.stringify(d.jsonld); document.head.appendChild(s);
document.getElementById('__nuxt').innerHTML = d.html; document.title = d.jsonld.title;`;
const LONG_JOB_TEXT = `<main><h1>Platform Engineer</h1>${'<p>You will build and operate our deployment platform, improve reliability, own on-call for core services, and mentor other engineers on the team.</p>'.repeat(14)}</main>`;

let hits;
let requests; // every request a test server received, with its headers
const jobPage = () => shell(`document.getElementById('__nuxt').innerHTML = ${JSON.stringify(LONG_JOB_TEXT)};`);
function handle(req, res) {
  const host = String(req.headers.host || '').split(':')[0];
  const url = new URL(req.url, `http://${host}`);
  hits.push(`${host}${url.pathname}`);
  requests.push({ at: `${host}${url.pathname}`, headers: req.headers });
  const send = (status, type, body) => res.writeHead(status, { 'content-type': type }).end(body);
  const redirect = (location, extra = {}) => res.writeHead(302, { location, ...extra }).end();
  if (url.pathname === '/secret') return send(200, 'text/plain', 'SECRET');
  if (host === 'cummins.jobs') {
    if (url.pathname === '/_nuxt/BwB9y3XM.js') return send(200, 'application/javascript', HYDRATE);
    if (url.pathname === '/api/job') return send(200, 'application/json', JSON.stringify({ jsonld: ldOf(RENDERED), html: renderedBody }));
    return send(200, 'text/html', LIVE_SHELL);
  }
  if (host === 'spa.test') {
    if (url.pathname === '/job') return send(200, 'text/html', shell(`document.getElementById('__nuxt').innerHTML = ${JSON.stringify(LONG_JOB_TEXT)};`));
    if (url.pathname === '/empty') return send(200, 'text/html', shell(`document.getElementById('__nuxt').textContent = 'Loading…';`));
    if (url.pathname === '/redirect-private') return redirect('http://internal.test/admin');
    if (url.pathname === '/redirect-offsite') return redirect('http://other-site.test/job');
    if (url.pathname === '/redirect-private-same-site') return redirect('http://private.spa.test/secret');
    if (url.pathname === '/redirect-offsite-https') return redirect('https://other-site.test/job');
    if (url.pathname === '/redirect-loopback') return redirect(`http://127.0.0.1:${ports.http}/secret`);
    if (url.pathname === '/redirect-loopback-80') return redirect('http://127.0.0.1/secret');
    if (url.pathname === '/redirect-metadata') return redirect('http://169.254.169.254/latest/meta-data/');
    if (url.pathname === '/redirect-localhost') return redirect('http://localhost/secret');
    if (url.pathname === '/redirect-ipv6-loopback') return redirect('http://[::1]/secret');
    if (url.pathname === '/redirect-public-ip') return redirect('http://93.184.216.34/secret');
    if (url.pathname === '/redirect-port') return redirect('http://spa.test:8080/secret');
    if (url.pathname === '/redirect-file') return redirect('file:///etc/passwd');
    if (url.pathname === '/redirect-userinfo') return redirect('http://user:pw@spa.test/secret');
    if (url.pathname === '/redirect-same-origin') return redirect('/job?from=same-origin');
    if (url.pathname === '/redirect-https') return redirect('https://spa.test/job?from=http');
    if (url.pathname === '/redirect-chain') return redirect('/redirect-same-origin');
    if (url.pathname === '/redirect-loop') return redirect('/redirect-loop');
    // Sets a cookie for the whole site, then redirects within the origin or to another origin of the same site.
    if (url.pathname === '/cookie-same-origin') return redirect('/job?from=cookie', { 'set-cookie': 'sid=s3cret; Domain=spa.test; Path=/' });
    if (url.pathname === '/cookie-other-origin') return redirect('http://jobs.spa.test/job', { 'set-cookie': 'sid=s3cret; Domain=spa.test; Path=/' });
    // A page whose own script and data requests are redirected to another site (followed by the browser itself).
    if (url.pathname === '/subresource-redirect')
      return send(200, 'text/html', shell(`fetch('/api/hop').catch(() => {}); const s = document.createElement('script'); s.src = '/js/hop.js'; document.head.appendChild(s);
        document.getElementById('__nuxt').innerHTML = ${JSON.stringify(LONG_JOB_TEXT)};`));
    if (url.pathname === '/api/hop') return redirect('http://other-site.test/data');
    if (url.pathname === '/js/hop.js') return redirect('https://other-site.test/app.js');
    if (url.pathname === '/error') return send(500, 'text/html', 'boom');
    if (url.pathname === '/ssrf')
      return send(
        200,
        'text/html',
        shell(`for (const u of ['http://127.0.0.1:${'${PORT}'}/secret', 'http://internal.test/secret', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/secret', 'http://spa.test:8080/secret', 'file:///etc/passwd'])
          fetch(u).catch(() => {});
        const f = document.createElement('iframe'); f.src = 'http://spa.test/secret'; document.body.appendChild(f);
        const form = document.createElement('form'); form.method = 'POST'; form.action = '/secret'; document.body.appendChild(form);
        setTimeout(() => { try { form.submit(); } catch {} }, 50);
        setTimeout(() => { location.href = 'http://evil.test/secret'; }, 100);
        setTimeout(() => { document.getElementById('__nuxt').innerHTML = ${JSON.stringify(LONG_JOB_TEXT)}; }, 400);`).replace('${PORT}', String(ports.http))
      );
  }
  if (host === 'jobs.spa.test' && url.pathname === '/job') return send(200, 'text/html', jobPage());
  if (host === 'captcha.test') return send(200, 'text/html', '<html><head><title>Just a moment</title></head><body><h1>Verify you are human</h1><div class="cf-turnstile"></div></body></html>');
  if (host === 'slow.test') return; // never answers
  if (host === 'down.test') return req.socket.destroy();
  return send(404, 'text/plain', 'nf');
}

let ports = {};
let servers = [];
let launchOptions = [];
const DNS = (h) => (h === 'internal.test' ? ['10.0.0.7'] : h === 'private.spa.test' ? ['10.0.0.8'] : ['93.184.216.34']);
// Static fetches (the pipeline's first attempt) get the non-browser view of each page.
const staticFetch = async (url) => {
  const u = new URL(url);
  if (u.pathname === '/robots.txt') return new Response('', { status: 404 });
  if (url === ORACLE_API) return new Response(JSON.stringify(REQ), { headers: { 'content-type': 'application/json' } });
  if (u.hostname === 'cummins.jobs') return new Response(LIVE_SHELL, { headers: { 'content-type': 'text/html' } });
  return new Response(shell('/* app */'), { headers: { 'content-type': 'text/html' } });
};

beforeAll(async () => {
  hits = [];
  const h = http.createServer(handle);
  const s = https.createServer({ key: read('browser/test-only-key.pem'), cert: read('browser/test-only-cert.pem') }, handle);
  for (const [name, srv] of [['http', h], ['https', s]]) {
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    ports[name] = srv.address().port;
    servers.push(srv);
  }
});
afterAll(async () => {
  await closeBrowser();
  __setBrowserTestDoubles({ launch: async (o) => chromium.launch(o), connect: null, enabled: null, timeoutMs: null });
  for (const s of servers) {
    s.closeAllConnections?.();
    await new Promise((r) => s.close(r));
  }
});
beforeEach(() => {
  hits = [];
  requests = [];
  launchOptions = [];
  getAiProvider().configured = false;
  // Server-side document fetches trust the throwaway test CA; hostname verification still runs (the cert lists the
  // fake test hostnames as SANs).
  __setHttpTestDoubles({ resolve: async (h) => DNS(h), fetch: staticFetch, ca: read('browser/test-only-cert.pem') });
});
afterEach(() => __setBrowserTestDoubles({ enabled: null, timeoutMs: null }));

const realBrowser = () =>
  __setBrowserTestDoubles({
    enabled: true,
    timeoutMs: 12_000,
    // Sockets the egress proxy opens (to the address it resolved and checked) go to the local test servers instead.
    connect: ({ port }) => net.connect({ host: '127.0.0.1', port: port === 443 ? ports.https : ports.http }),
    launch: async (options) => {
      launchOptions.push(options);
      return chromium.launch({ ...options, executablePath: EXE, args: [...options.args, '--ignore-certificate-errors'] }); // test-only self-signed cert
    },
  });
const extract = (url) => api.post('/api/jobs/extract').send({ url });
const stepsOf = (body) => (body.draft?.raw_extraction?.steps || body.error?.details?.steps || []).map((s) => `${s.step}:${s.status}`);

describe('browser fallback: no browser needed', () => {
  it('is skipped entirely when disabled (the test default)', async () => {
    __setBrowserTestDoubles({ enabled: false });
    const before = __browserStats().launches;
    const res = await extract(CUMMINS_URL);
    expect(res.status).toBe(422);
    expect(stepsOf(res.body)).not.toContain('browser_render:unavailable');
    expect(stepsOf(res.body).some((s) => s.startsWith('browser_render'))).toBe(false);
    expect(__browserStats().launches).toBe(before);
  });

  it('reports a missing browser and keeps the JD-optional fallback', async () => {
    __setBrowserTestDoubles({ enabled: true, launch: async () => { throw new Error("browserType.launch: Executable doesn't exist at /x/chrome"); } });
    const res = await extract(CUMMINS_URL);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PASTE_REQUIRED');
    const step = res.body.error.details.steps.find((s) => s.step === 'browser_render');
    expect(step).toMatchObject({ status: 'unavailable' });
    expect(step.note).toMatch(/npx playwright-core install --only-shell chromium/);
    expect(res.body.error.details.partial).toEqual({ job_url: CUMMINS_URL });
  });

  it('never launches a browser for private destinations, restricted sites or pages that extracted fine', async () => {
    let launched = 0;
    __setBrowserTestDoubles({ enabled: true, launch: async () => { launched++; throw new Error('should not launch'); } });
    await expect(renderJobPage('http://internal.test/job')).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(renderJobPage('http://127.0.0.1:9/job')).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(renderJobPage('file:///etc/passwd')).rejects.toMatchObject({ code: 'INVALID_URL' });
    expect((await extract('https://www.linkedin.com/jobs/view/123')).body.error.code).toBe('PASTE_REQUIRED');
    expect((await extract('http://10.1.2.3/jobs/1')).status).toBe(400);
    expect(launched).toBe(0);
  });

  it('treats only the same registrable domain as the same site', () => {
    expect(sameSite('cummins.jobs', 'cummins.jobs')).toBe(true);
    expect(sameSite('careers.acme.com', 'acme.com')).toBe(true);
    expect(sameSite('jobs.acme.co.uk', 'acme.co.uk')).toBe(true);
    expect(sameSite('acme.co.uk', 'evil.co.uk')).toBe(false);
    expect(sameSite('cummins.jobs', 'evil.jobs')).toBe(false);
  });
});

describe.skipIf(!EXE)('browser fallback: real headless Chromium', { timeout: 40000 }, () => {
  it('renders the exact Cummins URL (JavaScript shell → hydrated job) and bridges to Oracle HCM', async () => {
    realBrowser();
    const res = await extract(CUMMINS_URL);
    expect(res.status).toBe(200);
    const d = res.body.draft;
    expect(stepsOf(res.body)).toEqual(['jsonld:not_found', 'html:weak', 'page_rendering:requires_javascript', 'oracle_bridge:not_found', 'browser_render:ok', 'ats_oracle_hcm:ok', 'ai_structuring:skipped']);
    expect(d.title).toBe('Software Engineer');
    expect(d.company.name).toBe('Cummins Inc.');
    expect(d.location).toBe('Pune, IND');
    expect(d.description).toMatch(/Key Responsibilities:/);
    expect(d.field_meta.title).toMatchObject({ status: 'explicit', source: 'jsonld_rendered', confidence: 0.95 });
    expect(d.field_meta.company_name.source).toBe('jsonld_rendered');
    expect(d.field_meta.qualifications.source).toBe('oracle_hcm');
    expect(d.field_meta.workplace_type.source).toBe('oracle_hcm');
    expect(d.source_type).toBe('jsonld');
    expect(d.raw_extraction.raw.rendered).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/INTERNAL_ONLY_SENTINEL/);
    // The page's own same-origin data request was allowed; the apply link and Oracle sign-in page were never opened.
    expect(hits).toEqual(expect.arrayContaining(['cummins.jobs/pune-ind/software-engineer/0BDB00F6E8D14C57A2ACD6CA65B816D4/job/', 'cummins.jobs/_nuxt/BwB9y3XM.js', 'cummins.jobs/api/job']));
    expect(hits.some((h) => /jobsyn|oraclecloud|sign-in/.test(h))).toBe(false);
    // The browser was forced through the loopback egress guard, loopback included.
    expect(launchOptions[0]?.proxy?.server ?? '').toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(launchOptions[0]?.args ?? []).toContain('--proxy-bypass-list=<-loopback>');
  });

  it('reads visible job text when the rendered page has no structured data', async () => {
    realBrowser();
    const res = await extract('http://spa.test/job');
    expect(res.status).toBe(200);
    expect(res.body.draft.title).toBe('Platform Engineer');
    expect(res.body.draft.field_meta.title.source).toBe('html_rendered');
    expect(res.body.draft.description).toMatch(/deployment platform/);
  });

  it('times out cleanly and falls back to basic details', async () => {
    realBrowser();
    __setBrowserTestDoubles({ timeoutMs: 3000 });
    const res = await extract('http://slow.test/job');
    expect(res.status).toBe(422);
    expect(res.body.error.details.steps.find((s) => s.step === 'browser_render')).toMatchObject({ status: 'timeout' });
    expect(res.body.error.details.partial).toEqual({ job_url: 'http://slow.test/job' });
  });

  it('reports navigation failures (connection dropped, HTTP 500)', async () => {
    realBrowser();
    for (const url of ['http://down.test/job', 'http://spa.test/error']) {
      const res = await extract(url);
      expect(res.status).toBe(422);
      expect(res.body.error.details.steps.find((s) => s.step === 'browser_render')).toMatchObject({ status: 'navigation_failed' });
    }
  });

  it('reports a rendered page without job details', async () => {
    realBrowser();
    __setBrowserTestDoubles({ timeoutMs: 4000 });
    const res = await extract('http://spa.test/empty');
    expect(res.status).toBe(422);
    expect(res.body.error.details.steps.find((s) => s.step === 'browser_render')).toMatchObject({ status: 'no_job_details' });
  });

  it('keeps private networks, other sites, frames and form posts blocked inside the browser', async () => {
    realBrowser();
    const res = await extract('http://spa.test/ssrf');
    expect(res.status).toBe(200); // the job text still rendered
    expect(hits.filter((h) => h.endsWith('/secret'))).toEqual([]); // loopback, private DNS, metadata IP, iframe, form POST, off-site navigation
    expect(hits.some((h) => h.startsWith('internal.test') || h.startsWith('evil.test'))).toBe(false);
    const note = res.body.draft.raw_extraction.steps.find((s) => s.step === 'browser_render').note;
    expect(note).toMatch(/\d+ blocked/);
  });

  const renderStepOf = (res) => res.body.error?.details?.steps?.find((s) => s.step === 'browser_render') ?? res.body.draft?.raw_extraction?.steps?.find((s) => s.step === 'browser_render');

  it('refuses an off-site redirect before the other site receives any request (http and https)', async () => {
    realBrowser();
    for (const url of ['http://spa.test/redirect-offsite', 'http://spa.test/redirect-offsite-https']) {
      const res = await extract(url);
      expect(res.status).toBe(422);
      expect(renderStepOf(res)).toMatchObject({ status: 'navigation_failed', note: expect.stringMatching(/redirected to another site; not followed/) });
      expect(res.body.error.details.partial).toEqual({ job_url: url }); // JD-optional fallback still offered
    }
    expect(hits.filter((h) => h.startsWith('other-site.test'))).toEqual([]);
    expect(hits).toEqual(['spa.test/redirect-offsite', 'spa.test/redirect-offsite-https']);
  });

  it('refuses redirects to private, loopback, link-local/metadata, other ports, IP literals and other schemes before connecting', async () => {
    realBrowser();
    const cases = {
      'redirect-private': 'navigation_failed', // another site (internal.test → 10.0.0.7): refused before any DNS lookup
      'redirect-private-same-site': 'blocked', // same site, but private.spa.test resolves to 10.0.0.8
      'redirect-loopback': 'navigation_failed', // 127.0.0.1 on a non-standard port
      'redirect-loopback-80': 'navigation_failed',
      'redirect-metadata': 'navigation_failed', // 169.254.169.254
      'redirect-localhost': 'navigation_failed',
      'redirect-ipv6-loopback': 'navigation_failed',
      'redirect-public-ip': 'navigation_failed', // IP literal other than the start host
      'redirect-port': 'navigation_failed', // same site, port 8080
      'redirect-file': 'navigation_failed',
      'redirect-userinfo': 'navigation_failed',
    };
    for (const [path, status] of Object.entries(cases)) {
      const res = await extract(`http://spa.test/${path}`);
      expect(res.status, path).toBe(422);
      expect(renderStepOf(res), path).toMatchObject({ status, note: expect.stringMatching(/not followed/) });
    }
    // Only the redirecting pages themselves were requested: no /secret, no metadata path, no internal host.
    expect(hits).toEqual(Object.keys(cases).map((p) => `spa.test/${p}`));
  });

  it('follows a same-origin redirect after validating it', async () => {
    realBrowser();
    const res = await extract('http://spa.test/redirect-same-origin');
    expect(res.status).toBe(200);
    expect(res.body.draft.title).toBe('Platform Engineer');
    expect(renderStepOf(res).status).toBe('ok');
    expect(hits.slice(0, 2)).toEqual(['spa.test/redirect-same-origin', 'spa.test/job']);
  });

  it('follows permitted same-site redirects (http → https, chains) and stops redirect loops', async () => {
    realBrowser();
    const upgrade = await extract('http://spa.test/redirect-https');
    expect(upgrade.status).toBe(200);
    expect(upgrade.body.draft.title).toBe('Platform Engineer');
    const chain = await extract('http://spa.test/redirect-chain');
    expect(chain.status).toBe(200);
    const loop = await extract('http://spa.test/redirect-loop');
    expect(loop.status).toBe(422);
    expect(renderStepOf(loop)).toMatchObject({ status: 'navigation_failed', note: expect.stringMatching(/Too many redirects/) });
    expect(hits.filter((h) => h === 'spa.test/redirect-loop').length).toBe(6); // the first request + 5 validated hops
  });

  it('sends cookies only to the same origin and never forwards credentials across origins', async () => {
    realBrowser();
    const same = await extract('http://spa.test/cookie-same-origin');
    expect(same.status).toBe(200);
    const sameHop = requests.find((r) => r.at === 'spa.test/job');
    expect(sameHop.headers.cookie).toBe('sid=s3cret');

    requests = [];
    const other = await extract('http://spa.test/cookie-other-origin');
    expect(other.status).toBe(200); // jobs.spa.test is the same site, so the redirect is allowed…
    const otherHop = requests.find((r) => r.at === 'jobs.spa.test/job');
    expect(otherHop).toBeTruthy();
    // …but the browser's cookie for .spa.test, the referrer and any authorization are not sent to the other origin.
    expect(otherHop.headers.cookie).toBeUndefined();
    expect(otherHop.headers.referer).toBeUndefined();
    expect(otherHop.headers.authorization).toBeUndefined();
    expect(otherHop.headers['proxy-authorization']).toBeUndefined();
  });

  it('refuses subresource redirects to hosts the page never requested (egress allowlist)', async () => {
    realBrowser();
    const res = await extract('http://spa.test/subresource-redirect');
    expect(res.status).toBe(200); // the job still renders
    expect(hits).toEqual(expect.arrayContaining(['spa.test/api/hop', 'spa.test/js/hop.js']));
    expect(hits.filter((h) => h.startsWith('other-site.test'))).toEqual([]);
  });

  it('stops at CAPTCHA / bot checks instead of working around them', async () => {
    realBrowser();
    __setBrowserTestDoubles({ timeoutMs: 4000 });
    const res = await extract('http://captcha.test/job');
    expect(res.status).toBe(422);
    expect(res.body.error.details.steps.find((s) => s.step === 'browser_render')).toMatchObject({ status: 'blocked' });
  });

  it('shares one browser, renders one page at a time, and closes it', async () => {
    realBrowser();
    await closeBrowser();
    const before = __browserStats().launches;
    const [a, b] = await Promise.all([extract('http://spa.test/job'), extract('http://spa.test/job?x=2')]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(__browserStats().launches - before).toBe(1);
    expect(__browserStats().running).toBe(true);
    await closeBrowser();
    expect(__browserStats().running).toBe(false);
  });
});
