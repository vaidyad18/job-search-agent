import { env, searchConfigured } from '../../config/env.js';
import { requestJson } from '../../utils/http.js';
import { AppError } from '../../utils/errors.js';

/**
 * Web search providers (all optional, configured by env). Each returns [{ title, url, snippet }].
 * Used to find PUBLICLY INDEXED pages (e.g. LinkedIn profiles shown in search results).
 * We read only the search engine's result title/snippet — LinkedIn itself is never fetched.
 * To add a provider: implement search(query, { num }) and register it in PROVIDERS.
 */
const siteOf = (q) => q.match(/\bsite:(\S+)/)?.[1] ?? null;

const PROVIDERS = {
  tavily: async (q, { num, raw }) => {
    const site = siteOf(q);
    const data = await requestJson('https://api.tavily.com/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TAVILY_API_KEY}` },
      body: { query: q.replace(/\bsite:\S+/, '').trim(), max_results: num, search_depth: 'basic', ...(raw ? { include_raw_content: true } : {}), ...(site ? { include_domains: [site.replace(/\/.*$/, '')] } : {}) },
    });
    return (data?.results || [])
      .filter((r) => !site || r.url.includes(site))
      .map((r) => ({ title: r.title, url: r.url, snippet: r.content, content: raw && r.raw_content ? String(r.raw_content).slice(0, 50000) : null }));
  },
  serper: async (q, { num }) => {
    const data = await requestJson('https://google.serper.dev/search', { method: 'POST', headers: { 'X-API-KEY': env.SERPER_API_KEY }, body: { q, num } });
    return (data?.organic || []).map((r) => ({ title: r.title, url: r.link, snippet: r.snippet }));
  },
  brave: async (q, { num }) => {
    const data = await requestJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${num}`, { headers: { 'X-Subscription-Token': env.BRAVE_SEARCH_API_KEY } });
    return (data?.web?.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.description }));
  },
  google_cse: async (q, { num }) => {
    const data = await requestJson(`https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(env.GOOGLE_CSE_API_KEY)}&cx=${encodeURIComponent(env.GOOGLE_CSE_ID)}&q=${encodeURIComponent(q)}&num=${Math.min(10, num)}`);
    return (data?.items || []).map((r) => ({ title: r.title, url: r.link, snippet: r.snippet }));
  },
};

let lastCall = 0;
let configuredOverride = null;
let providerOverride = null;
/** Test hook: force the configured state. */
export const __setSearchConfigured = (v) => (configuredOverride = v);
/** Test hook: force the provider name (null = use SEARCH_PROVIDER). */
export const __setSearchProvider = (name) => (providerOverride = name);
const isConfigured = () => configuredOverride ?? searchConfigured();
const providerName = () => providerOverride ?? env.SEARCH_PROVIDER;
const MIN_INTERVAL_MS = env.isTest ? 0 : 400; // gentle client-side rate limit between queries

export const search = {
  provider: () => providerName(),
  configured: () => isConfigured(),

  /** Options: num (max results), raw (ask for full page text where the provider supports it — Tavily). */
  async query(q, { num = 10, raw = false } = {}) {
    if (!isConfigured()) throw new AppError(400, 'No search provider configured. Set SEARCH_PROVIDER and its API key in .env (see docs/SETUP.md).', { code: 'SEARCH_NOT_CONFIGURED' });
    const wait = lastCall + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const results = await PROVIDERS[providerName()](q, { num, raw });
    return results.filter((r) => r?.url && r?.title).map((r) => ({ title: String(r.title), url: String(r.url), snippet: String(r.snippet || ''), content: r.content || null }));
  },

  /** Run several queries, tolerating individual failures (partial results). */
  async many(queries, opts = {}) {
    const limit = opts.limit ?? env.SEARCH_MAX_QUERIES;
    const results = [];
    const errors = [];
    for (const q of queries.slice(0, limit)) {
      try {
        results.push({ query: q, items: await this.query(q, opts) });
      } catch (err) {
        errors.push({ query: q, error: err.message, code: err.code });
        if (['UPSTREAM_RATE_LIMITED', 'SEARCH_NOT_CONFIGURED'].includes(err.code)) break; // don't hammer a limited provider
      }
    }
    return { results, errors, skipped: Math.max(0, queries.length - limit) };
  },
};
