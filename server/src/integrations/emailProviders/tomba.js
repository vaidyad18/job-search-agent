import { env } from '../../config/env.js';
import { requestJson } from '../../utils/http.js';

/**
 * Optional Tomba.io (TOMBA_API_KEY + TOMBA_API_SECRET). Same rules as Hunter: per-contact action only, with Tomba
 * consent, no automatic retries. Response parsing is defensive; the live API has not been checked from this app yet.
 *
 * findEmail sends the first name, last name and company domain (counted as 1 credit when an email comes back).
 * verifyEmail sends the email address only (counted as 1 credit when a result comes back).
 */
const RESULT = { deliverable: 'deliverable', undeliverable: 'undeliverable', risky: 'risky', unknown: 'unknown', valid: 'deliverable', invalid: 'undeliverable', accept_all: 'risky' };
const headers = () => ({ 'X-Tomba-Key': env.TOMBA_API_KEY, 'X-Tomba-Secret': env.TOMBA_API_SECRET });

export const tomba = {
  name: 'tomba',
  label: 'Tomba.io',
  async findEmail({ domain, firstName, lastName }) {
    const q = new URLSearchParams({ domain, first_name: firstName, last_name: lastName });
    const data = await requestJson(`https://api.tomba.io/v1/email-finder?${q}`, { headers: headers(), timeoutMs: 15000, retries: 0 });
    const d = data?.data?.email ? data.data : data?.data?.data;
    if (!d?.email) return null;
    const sources = (d.sources || []).map((s) => s.uri || s.url).filter(Boolean);
    const vstatus = d.verification?.status || d.status;
    const status = sources.length && vstatus === 'valid' ? 'verified_public' : sources.length ? 'public_unverified' : 'inferred';
    return { email: String(d.email).toLowerCase(), email_status: status, source_url: sources[0] || null, score: d.score ?? null };
  },
  findCost: (r) => (r?.email ? 1 : 0),
  async verifyEmail(email) {
    const q = new URLSearchParams({ email });
    const data = await requestJson(`https://api.tomba.io/v1/email-verifier?${q}`, { headers: headers(), timeoutMs: 20000, retries: 0 });
    const e = data?.data?.email || data?.data || {};
    const raw = String(e.result || e.status || 'unknown').toLowerCase();
    return { result: RESULT[raw] || 'unknown', provider_status: raw };
  },
  verifyCost: (r) => (r?.result === 'unknown' ? 0 : 1),
};
