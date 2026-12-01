import { env } from '../../config/env.js';
import { requestJson } from '../../utils/http.js';

/**
 * Optional Hunter.io email finder (HUNTER_API_KEY). Uses one credit per lookup.
 * Mapping (never presents a pattern guess as verified):
 *  - found on ≥1 public web source AND Hunter verification "valid" → verified_public
 *  - found on public web source(s), not verified                   → public_unverified
 *  - no public source (pattern-based guess)                          → inferred (never sendable)
 */
export const hunter = {
  name: 'hunter',
  label: 'Hunter.io',
  configured: () => !!env.HUNTER_API_KEY,
  async findEmail({ domain, fullName }) {
    const [first, ...rest] = fullName.trim().split(/\s+/);
    const last = rest.pop();
    if (!first || !last) return null;
    const q = new URLSearchParams({ domain, first_name: first, last_name: last });
    const data = await requestJson(`https://api.hunter.io/v2/email-finder?${q}`, { headers: { 'X-API-KEY': env.HUNTER_API_KEY }, timeoutMs: 15000 });
    const d = data?.data;
    if (!d?.email) return null;
    const sources = (d.sources || []).map((s) => s.uri).filter(Boolean);
    const status = sources.length && d.verification?.status === 'valid' ? 'verified_public' : sources.length ? 'public_unverified' : 'inferred';
    return { email: d.email.toLowerCase(), email_status: status, source_url: sources[0] || null, score: d.score ?? null };
  },
};
