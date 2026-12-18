import net from 'node:net';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { assertPublicUrl, resolvePublicAddress } from '../../utils/http.js';
import { guardedGet, isAllowedPort, portOf, startEgressProxy } from '../../utils/egressProxy.js';
import { AppError } from '../../utils/errors.js';

/**
 * Headless-browser rendering for job pages that only show their content after JavaScript runs.
 * Used by the extraction pipeline as a LAST resort, after static extraction found no usable job details.
 *
 * Safety rules:
 *  - Read-only: the page is loaded and its DOM read. Nothing is clicked, typed or submitted; dialogs are dismissed,
 *    popups closed, downloads refused, service workers blocked; no cookies/storage persist between renders.
 *  - Network: all browser traffic goes through a loopback egress proxy that resolves each host once and connects only
 *    to public addresses (DNS-rebinding safe). Only http(s), ports 80/443.
 *  - Navigation: the top-level page may only navigate within the starting site; frames, form posts and other
 *    navigations are aborted. Top-level documents are fetched by this module, one hop at a time, never by the browser:
 *    a redirect is validated (same site, http(s), port 80/443, public DNS) BEFORE anything is sent to its destination,
 *    and only then loaded as a new navigation. Cookies/Referer go only to the same origin; Authorization never.
 *    The egress proxy also refuses hosts the request handler did not approve, so a subresource redirect (which the
 *    browser follows itself) cannot reach a new host either.
 *  - Budget: one render at a time, a hard timeout, request/byte caps, images/media/fonts/styles not loaded.
 *  - Honest client: the browser's own user agent is used, never a spoofed one. CAPTCHA, login walls and
 *    "access denied" pages stop the render — they are reported, never worked around.
 */

const MAX_REQUESTS = 150;
const MAX_REDIRECTS = 5;
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
// Request headers forwarded on a top-level navigation. Anything else (Authorization, Proxy-Authorization, custom
// headers) is dropped; Cookie and Referer only go to the same origin as the starting page.
const FORWARD_HEADERS = new Set(['accept', 'accept-language', 'user-agent', 'upgrade-insecure-requests', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user']);
const SAME_ORIGIN_HEADERS = new Set(['cookie', 'referer']);
const DROP_RESPONSE_HEADERS = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive', 'location']);
const MAX_HTML_CHARS = 3 * 1024 * 1024;
const BLOCKED_TYPES = new Set(['image', 'media', 'font', 'stylesheet', 'manifest', 'texttrack', 'ping', 'eventsource', 'websocket']);
const CHALLENGE_RE = /\b(captcha|recaptcha|hcaptcha|turnstile|verify (?:that )?you are (?:a )?human|are you a robot|unusual traffic|access denied|request blocked|attention required|checking your browser|enable cookies to continue)\b/i;

let launcher = async (options) => (await import('playwright-core')).chromium.launch(options);
let connectOverride = null;
let enabledOverride = null;
let timeoutOverride = null;
let approvedHosts = new Set(); // hosts the current render's request handler allowed; the egress proxy refuses others
let browserPromise = null;
let proxy = null;
let idleTimer = null;
let queue = Promise.resolve();
let launches = 0;

/** Test hooks: a fake/real launcher, a socket `connect` for the egress proxy, and an on/off switch. */
export function __setBrowserTestDoubles({ launch, connect, enabled, timeoutMs } = {}) {
  if (launch !== undefined) launcher = launch;
  if (timeoutMs !== undefined) timeoutOverride = timeoutMs;
  if (connect !== undefined) connectOverride = connect;
  if (enabled !== undefined) enabledOverride = enabled;
}
export const __browserStats = () => ({ launches, running: !!browserPromise });

export const browserRenderingEnabled = () => (enabledOverride ?? env.BROWSER_RENDERING === 'auto');

const err = (code, message, status = 422) => new AppError(status, message, { code });

/** Same site = same host, or both under the same registrable domain (last two labels; three for e.g. co.uk). */
export function sameSite(a, b) {
  const base = (h) => {
    const p = String(h).toLowerCase().split('.');
    const n = p.length >= 3 && p.at(-1).length === 2 && p.at(-2).length <= 3 ? 3 : 2;
    return p.slice(-n).join('.');
  };
  return a === b || base(a) === base(b);
}

async function getBrowser() {
  if (browserPromise) return browserPromise;
  launches++;
  browserPromise = (async () => {
    proxy = await startEgressProxy({
      ...(connectOverride && { connect: connectOverride }),
      allowHost: (host) => approvedHosts.has(host),
      onBlocked: (b) => logger.info({ blocked: b }, 'browser egress blocked'),
    });
    try {
      return await launcher({
        headless: true,
        executablePath: env.BROWSER_EXECUTABLE_PATH || undefined,
        timeout: 20_000,
        proxy: { server: `http://127.0.0.1:${proxy.port}` },
        args: [
          '--proxy-bypass-list=<-loopback>', // Chromium skips proxies for localhost by default; force everything through the guard
          '--disable-extensions',
          '--disable-background-networking',
          '--disable-sync',
          '--disable-default-apps',
          '--no-first-run',
          '--mute-audio',
          '--disable-features=WebRtcHideLocalIpsWithMdns,InterestFeedContentSuggestions',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
      });
    } catch (e) {
      await proxy?.close();
      proxy = null;
      const missing = /Executable doesn't exist|executable.*not found|ENOENT|Cannot find module|playwright-core/i.test(e.message);
      throw err(missing ? 'BROWSER_UNAVAILABLE' : 'BROWSER_FAILED', missing ? 'No headless browser is installed (run: npx playwright-core install --only-shell chromium, or set BROWSER_EXECUTABLE_PATH)' : `Could not start the headless browser: ${e.message.split('\n')[0]}`);
    }
  })();
  browserPromise.catch(() => {
    browserPromise = null;
  });
  return browserPromise;
}

/** Close the shared browser (idle timeout, shutdown, tests). Safe to call at any time. */
export async function closeBrowser() {
  clearTimeout(idleTimer);
  idleTimer = null;
  const p = browserPromise;
  browserPromise = null;
  if (p) await p.then((b) => b.close()).catch(() => {});
  if (proxy) await proxy.close().catch(() => {});
  proxy = null;
}

function scheduleIdleClose() {
  clearTimeout(idleTimer);
  if (env.BROWSER_IDLE_CLOSE_MS === 0) return void closeBrowser();
  idleTimer = setTimeout(() => void closeBrowser(), env.BROWSER_IDLE_CLOSE_MS);
  idleTimer.unref?.();
}

/**
 * Render one public job page and return its DOM as HTML. One render at a time (queued); the browser is launched
 * lazily and closed after BROWSER_IDLE_CLOSE_MS of inactivity.
 * Resolves { html, url, status, title, requests: { allowed, blocked } } or throws AppError with code
 * BROWSER_UNAVAILABLE | BROWSER_FAILED | BROWSER_TIMEOUT | BROWSER_NAVIGATION_FAILED | BROWSER_BLOCKED | INVALID_URL.
 */
export function renderJobPage(rawUrl, { timeoutMs = timeoutOverride ?? env.BROWSER_RENDER_TIMEOUT_MS } = {}) {
  const run = queue.then(() => renderOnce(rawUrl, timeoutMs));
  queue = run.catch(() => {});
  return run;
}

const hostOf = (u) => u.hostname.replace(/^\[|\]$/g, '').toLowerCase();

/**
 * Validate a top-level destination (the start URL or a redirect target) BEFORE any request is sent to it:
 * http(s) only, port 80/443, no localhost or other IP literal than the start host, same site as the start page,
 * and a hostname that resolves only to public addresses. Throws { reason } when not allowed.
 */
async function assertAllowedHop(target, start) {
  const fail = (reason) => Object.assign(new Error(reason), { reason });
  let u;
  try {
    u = new URL(target);
  } catch {
    throw fail('bad_url');
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw fail('scheme');
  if (u.username || u.password) throw fail('credentials_in_url');
  if (!isAllowedPort(portOf(u))) throw fail('port');
  const host = hostOf(u);
  if (host === 'localhost' || host.endsWith('.localhost') || (net.isIP(host) && host !== hostOf(start))) throw fail('ip_or_local_host');
  if (!sameSite(host, hostOf(start))) throw fail('offsite');
  try {
    await resolvePublicAddress(host);
  } catch (e) {
    throw fail(e.code === 'INVALID_URL' ? 'private_address' : 'dns');
  }
  return u;
}

async function renderOnce(rawUrl, timeoutMs) {
  const start = await assertPublicUrl(rawUrl); // same SSRF gate as static fetches
  const startHost = start.hostname.toLowerCase();
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  try {
    await assertAllowedHop(start.href, start); // ports 80/443 and public DNS, like every later hop
  } catch (e) {
    throw err(e.reason === 'private_address' ? 'INVALID_URL' : 'BROWSER_BLOCKED', `The page address is not allowed for the browser (${e.reason})`, 400);
  }
  const browser = await getBrowser();
  proxy?.resetBudget();
  approvedHosts = new Set();
  let pendingRedirect = null; // a validated redirect target the next goto() will load
  let refusedRedirect = null; // why a redirect was not followed
  const counts = { allowed: 0, blocked: 0 };
  const blockedReasons = {};
  const block = (route, reason) => {
    counts.blocked++;
    blockedReasons[reason] = (blockedReasons[reason] || 0) + 1;
    // A blocked navigation is aborted silently ('aborted'), so Chromium keeps the current page instead of replacing it
    // with an error page; other requests fail as blocked by the client.
    return route.abort(route.request().isNavigationRequest() ? 'aborted' : 'blockedbyclient').catch(() => {});
  };

  // Top-level document: fetched here (no redirect following) and handed to the browser with route.fulfill().
  async function fetchDocument(route, req, u) {
    const headers = {};
    const all = await req.allHeaders().catch(() => req.headers());
    for (const [k, v] of Object.entries(all)) {
      const key = k.toLowerCase();
      if (FORWARD_HEADERS.has(key) || (SAME_ORIGIN_HEADERS.has(key) && u.origin === start.origin)) headers[key] = v;
    }
    let res;
    try {
      res = await guardedGet(u.href, { headers, connect: connectOverride || undefined, timeoutMs: left(), maxBytes: MAX_DOCUMENT_BYTES });
    } catch (e) {
        return block(route, `document_${e.reason || e.code || 'error'}`);
    }
    if (res.redirect) {
      try {
        await assertAllowedHop(res.redirect, start);
      } catch (e) {
        refusedRedirect = e.reason;
        return block(route, `redirect_${refusedRedirect}`);
      }
      // Allowed: hand the browser a blank page that keeps the redirect's Set-Cookie (scoped by the browser as usual),
      // and load the validated target as the next navigation.
      pendingRedirect = res.redirect;
      const setCookie = res.headers['set-cookie'];
      return route
        .fulfill({ status: 200, headers: { 'content-type': 'text/html', ...(setCookie && { 'set-cookie': [].concat(setCookie).join('\n') }) }, body: '' })
        .catch(() => {});
    }
    const out = {};
    for (const [k, v] of Object.entries(res.headers)) if (!DROP_RESPONSE_HEADERS.has(k)) out[k] = Array.isArray(v) ? v.join('\n') : String(v);
    return route.fulfill({ status: res.status, headers: out, body: res.body }).catch(() => {});
  }

  const context = await browser.newContext({
    javaScriptEnabled: true,
    acceptDownloads: false,
    serviceWorkers: 'block',
    ignoreHTTPSErrors: false,
    bypassCSP: false,
    permissions: [],
    viewport: { width: 1280, height: 900 },
    locale: 'en-US',
  });
  let page;
  try {
    context.setDefaultTimeout(timeoutMs);
    context.setDefaultNavigationTimeout(timeoutMs);
    await context.route('**/*', async (route) => {
      const req = route.request();
      let u;
      try {
        u = new URL(req.url());
      } catch {
        return block(route, 'bad_url');
      }
      if (!['http:', 'https:'].includes(u.protocol)) return block(route, 'scheme');
      if (counts.allowed >= MAX_REQUESTS) return block(route, 'request_limit');
      const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (host === 'localhost' || host.endsWith('.localhost') || (net.isIP(host) && host !== start.hostname)) return block(route, 'ip_or_local_host');
      if (BLOCKED_TYPES.has(req.resourceType())) return block(route, 'resource_type');
      if (req.isNavigationRequest()) {
        if (req.frame() !== page?.mainFrame()) return block(route, 'subframe');
        if (req.method() !== 'GET') return block(route, 'non_get_navigation');
        if (!sameSite(host, startHost)) return block(route, 'offsite_navigation');
        counts.allowed++;
        return fetchDocument(route, req, u);
      }
      counts.allowed++;
      approvedHosts.add(host);
      return route.continue().catch(() => {});
    });
    // Popups (window.open / target=_blank) are closed. The 'page' event also fires for our own page while newPage() is
    // still pending, so only pages opened by another page are closed.
    context.on('page', async (p) => {
      if (await p.opener().catch(() => null)) p.close().catch(() => {});
    });
    page = await context.newPage();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    page.on('download', (d) => d.cancel().catch(() => {}));

    // Each redirect hop is a separate navigation whose target was validated before it was requested.
    let response;
    let target = start.href;
    for (let hop = 0; ; hop++) {
      pendingRedirect = null;
      refusedRedirect = null;
      try {
        response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: left() });
        if (!pendingRedirect) break;
        if (hop >= MAX_REDIRECTS) throw err('BROWSER_NAVIGATION_FAILED', `Too many redirects (more than ${MAX_REDIRECTS})`);
        target = pendingRedirect;
        continue;
      } catch (e) {
        if (e instanceof AppError) throw e;
        if (/Timeout/i.test(e.name) || /Timeout/i.test(e.message)) throw err('BROWSER_TIMEOUT', `The page did not load within ${Math.round(timeoutMs / 1000)}s`);
        if (refusedRedirect === 'private_address') throw err('BROWSER_BLOCKED', 'The page redirected to a private network address; not followed');
        if (refusedRedirect) throw err('BROWSER_NAVIGATION_FAILED', `The page redirected to ${refusedRedirect === 'offsite' ? 'another site' : `a disallowed address (${refusedRedirect})`}; not followed`);
        throw err('BROWSER_NAVIGATION_FAILED', `The browser could not load the page (${e.message.split('\n')[0].replace(/^page\.goto:\s*/, '')})`);
      }
    }
    const status = response?.status() ?? 0;
    if ([401, 403, 407, 429, 451].includes(status)) throw err('BROWSER_BLOCKED', `The site refused access (HTTP ${status}); not retried`);
    if (status >= 400) throw err('BROWSER_NAVIGATION_FAILED', `The page returned HTTP ${status}`);

    // Wait (bounded) until job content appears: a JobPosting JSON-LD block or a substantial amount of visible text.
    const waited = await page
      .waitForFunction(
        () => {
          const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].some((s) => /JobPosting/i.test(s.textContent || ''));
          return ld || (document.body?.innerText || '').trim().length > 1500;
        },
        null,
        { timeout: Math.max(1, Math.min(left() - 1000, 15_000)), polling: 250 }
      )
      .then(() => true)
      .catch(() => false); // no job content appeared in time → read what is there; the caller reports "no job details"

    const finalUrl = page.url();
    if (!sameSite(new URL(finalUrl).hostname.toLowerCase(), startHost)) throw err('BROWSER_NAVIGATION_FAILED', 'The page redirected to another site; not followed');
    const title = (await page.title().catch(() => '')) || '';
    const visible = await page.evaluate(() => (document.body?.innerText || '').slice(0, 5000)).catch(() => '');
    const hasPassword = await page.$('input[type="password"]').then(Boolean).catch(() => false);
    if (CHALLENGE_RE.test(`${title}\n${visible}`) && !waited) throw err('BROWSER_BLOCKED', 'The page showed a CAPTCHA or bot check; it was not bypassed');
    if (hasPassword && !waited) throw err('BROWSER_BLOCKED', 'The page asks you to sign in; job details behind a login are not read');

    const html = (await page.content()).slice(0, MAX_HTML_CHARS);
    return { html, url: finalUrl, status, title, contentFound: waited, requests: { ...counts, blocked_reasons: blockedReasons } };
  } finally {
    await context.close().catch(() => {});
    approvedHosts = new Set();
    scheduleIdleClose();
  }
}
