import { env } from '../../config/env.js';

/**
 * Paid / metered providers (M7.3). Static facts only: no keys, no network.
 *
 * Budgets are monthly, in the provider's own credits, counted per calendar month in UTC (see providerUsage.js). The
 * defaults stay below the providers' free tiers as checked on 2026-12-22 (re-check your own plan):
 *  - Tavily: 1,000 credits a month free; a basic search costs 1 credit → default budget 900 (D2).
 *  - Hunter: 50 credits a month free; Email Finder 1 credit only when an email is found, Email Verifier 0.5 credit,
 *    nothing for "not found" or an "unknown" verification → default budget 50.
 *  - Tomba: 25 search credits per 30 days free (verifications have a separate allowance) → default budget 25, shared by
 *    finding and verifying (conservative).
 *  - Serper and Brave: usage is tracked; no default budget (their free credits are not a monthly allowance). Set one in
 *    Settings to enforce it.
 */
let keyOverride = null;
/** Test hook: force which provider keys count as configured, e.g. { hunter: false }. null = use .env. */
export const __setProviderKeysForTest = (v) => (keyOverride = v);

const keyConfigured = (name, fromEnv) => (keyOverride && name in keyOverride ? !!keyOverride[name] : fromEnv());

export const PROVIDERS = Object.freeze({
  tavily: {
    name: 'tavily',
    label: 'Tavily',
    kind: 'search',
    unit: 'credits',
    defaultBudget: 900,
    keyEnv: ['TAVILY_API_KEY'],
    consentKey: null, // chosen in .env as SEARCH_PROVIDER; budget-limited
    sends: 'Search queries made of the company name and public job titles or keywords (e.g. "Engineering Manager" "Acme"). Never your profile, resume or contacts’ emails.',
    keyConfigured: () => keyConfigured('tavily', () => !!env.TAVILY_API_KEY),
  },
  serper: {
    name: 'serper',
    label: 'Serper',
    kind: 'search',
    unit: 'queries',
    defaultBudget: null,
    keyEnv: ['SERPER_API_KEY'],
    consentKey: null,
    sends: 'Search queries made of the company name and public job titles or keywords.',
    keyConfigured: () => keyConfigured('serper', () => !!env.SERPER_API_KEY),
  },
  brave: {
    name: 'brave',
    label: 'Brave Search',
    kind: 'search',
    unit: 'queries',
    defaultBudget: null,
    keyEnv: ['BRAVE_SEARCH_API_KEY'],
    consentKey: null,
    sends: 'Search queries made of the company name and public job titles or keywords.',
    keyConfigured: () => keyConfigured('brave', () => !!env.BRAVE_SEARCH_API_KEY),
  },
  hunter: {
    name: 'hunter',
    label: 'Hunter.io',
    kind: 'email',
    unit: 'credits',
    defaultBudget: 50,
    keyEnv: ['HUNTER_API_KEY'],
    consentKey: 'hunter_consent',
    cost: { find_email: 1, verify_email: 0.5 },
    sends: 'Find email: the person’s first and last name and the company’s domain. Check deliverability: the email address only.',
    keyConfigured: () => keyConfigured('hunter', () => !!env.HUNTER_API_KEY),
  },
  tomba: {
    name: 'tomba',
    label: 'Tomba.io',
    kind: 'email',
    unit: 'credits',
    defaultBudget: 25,
    keyEnv: ['TOMBA_API_KEY', 'TOMBA_API_SECRET'],
    consentKey: 'tomba_consent',
    cost: { find_email: 1, verify_email: 1 },
    sends: 'Find email: the person’s first and last name and the company’s domain. Check deliverability: the email address only.',
    keyConfigured: () => keyConfigured('tomba', () => !!(env.TOMBA_API_KEY && env.TOMBA_API_SECRET)),
  },
});

export const PROVIDER_NAMES = Object.keys(PROVIDERS);
export const EMAIL_PROVIDER_NAMES = PROVIDER_NAMES.filter((n) => PROVIDERS[n].kind === 'email');
export const DEFAULT_BUDGETS = Object.freeze(Object.fromEntries(PROVIDER_NAMES.map((n) => [n, PROVIDERS[n].defaultBudget])));
