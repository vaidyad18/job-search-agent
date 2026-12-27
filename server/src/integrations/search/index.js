import { env, searchConfigured } from '../../config/env.js';
import { requestJson } from '../../utils/http.js';
import { AppError } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';
import { providerUsage } from '../../services/providers/providerUsage.js';
import { PROVIDERS as METERED } from '../../services/providers/catalog.js';

/** Google Custom Search was removed in M7.1 (closed to new customers; its web search ends on 1 January 2027). */
export const REMOVED_PROVIDER_MESSAGE = 'Google Custom Search has been removed (Google is ending its web search on 1 January 2027). Search is off: set SEARCH_PROVIDER to tavily, serper or brave.';
if (env.SEARCH_PROVIDER_REMOVED) logger.warn(REMOVED_PROVIDER_MESSAGE);

/**
 * Web search providers (all optional, configured by env). Each returns [{ title, url, snippet }].
 * Used to find PUBLICLY INDEXED pages (e.g. LinkedIn profiles shown in search results).
 * We read only the text the search engine returns — LinkedIn itself is never fetched.
 * To add a provider: implement search(query, { num }) and register it in PROVIDERS.
 *
 * M7.3: every query to a paid provider is metered (services/providers/providerUsage.js): its credit is reserved against
 * the monthly budget before the request (Tavily: 900 by default), and a query that doesn't fit is refused locally with
 * PROVIDER_BUDGET_EXHAUSTED. There is no fallback to another provider: discovery goes on with its free sources.
 * Metered requests are never retried automatically (one reservation = one request).
 * A provider returns { items, credits? }: credits is the provider's own figure for the call when it reports one.
 */
const siteOf = (q) => q.match(/\bsite:(\S+)/)?.[1] ?? null;

const PROVIDERS = {
  // Basic depth: 1 credit per search (advanced would be 2). Raw page content doesn't change the cost.
  tavily: async (q, { num, raw, country }) => {
    const site = siteOf(q);
    const data = await requestJson('https://api.tavily.com/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TAVILY_API_KEY}` },
      body: {
        query: q.replace(/\bsite:\S+/, '').trim(),
        max_results: num,
        search_depth: 'basic',
        ...(raw ? { include_raw_content: true } : {}),
        // A path is kept (linkedin.com/in): Tavily then returns profiles only, not posts, jobs or company pages.
        ...(site ? { include_domains: [site] } : {}),
        ...(country ? { country } : {}),
      },
      retries: 0,
    });
    const items = (data?.results || [])
      .filter((r) => !site || r.url.includes(site))
      .map((r) => ({ title: r.title, url: r.url, snippet: r.content, content: raw && r.raw_content ? String(r.raw_content).slice(0, 50000) : null }));
    const credits = Number(data?.usage?.credits);
    return { items, credits: Number.isFinite(credits) ? credits : null };
  },
  serper: async (q, { num }) => {
    const data = await requestJson('https://google.serper.dev/search', { method: 'POST', headers: { 'X-API-KEY': env.SERPER_API_KEY }, body: { q, num }, retries: 0 });
    return { items: (data?.organic || []).map((r) => ({ title: r.title, url: r.link, snippet: r.snippet })) };
  },
  brave: async (q, { num }) => {
    const data = await requestJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${num}`, { headers: { 'X-Subscription-Token': env.BRAVE_SEARCH_API_KEY }, retries: 0 });
    return { items: (data?.web?.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.description })) };
  },
};

/** A run note for a failed query; a budget refusal says search was skipped and why. */
export const searchErrorNote = (e) => (e.code === 'PROVIDER_BUDGET_EXHAUSTED' ? `Search skipped: ${e.error}` : `Query failed (${e.query}): ${e.error}`);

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

  /** Options: num (max results), raw (full page text) and country (prefer results from there) where the provider supports them (Tavily). */
  async query(q, { num = 10, raw = false, country = null } = {}) {
    if (!isConfigured()) throw new AppError(400, 'No search provider configured. Set SEARCH_PROVIDER and its API key in .env (see docs/SETUP.md).', { code: 'SEARCH_NOT_CONFIGURED' });
    const wait = lastCall + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const provider = PROVIDERS[providerName()];
    if (!provider) throw new AppError(400, `Search provider "${providerName()}" is not available.`, { code: 'SEARCH_NOT_CONFIGURED' });
    const name = providerName();
    const call = () => provider(q, { num, raw, country });
    const out = METERED[name] ? await providerUsage.metered(name, { max: 1, purpose: 'search' }, call, { costOf: (r) => r?.credits ?? 1 }) : await call();
    return out.items.filter((r) => r?.url && r?.title).map((r) => ({ title: String(r.title), url: String(r.url), snippet: String(r.snippet || ''), content: r.content || null }));
  },

  /** This month's usage of the configured search provider (no network), or null when it isn't metered. */
  async usage() {
    return METERED[providerName()] ? providerUsage.status(providerName()) : null;
  },

  /** Run several queries, tolerating individual failures (partial results). Stops at the first budget refusal. */
  async many(queries, opts = {}) {
    const limit = opts.limit ?? env.SEARCH_MAX_QUERIES;
    const results = [];
    const errors = [];
    let budgetExhausted = false;
    for (const q of queries.slice(0, limit)) {
      try {
        results.push({ query: q, items: await this.query(q, opts) });
      } catch (err) {
        errors.push({ query: q, error: err.message, code: err.code });
        if (err.code === 'PROVIDER_BUDGET_EXHAUSTED') {
          budgetExhausted = true;
          break; // no paid fallback: the run goes on with its free sources
        }
        if (['UPSTREAM_RATE_LIMITED', 'SEARCH_NOT_CONFIGURED'].includes(err.code)) break; // don't hammer a limited provider
      }
    }
    return { results, errors, skipped: Math.max(0, queries.length - limit), budgetExhausted };
  },
};
