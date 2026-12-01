import { env } from '../../config/env.js';
import { requestJson } from '../../utils/http.js';

/**
 * Optional Tomba.io email finder (TOMBA_API_KEY + TOMBA_API_SECRET). Same status mapping as Hunter:
 * public sources + "valid" verification → verified_public; public sources only → public_unverified; no sources → inferred.
 * Response parsing is defensive; check the live API on first use.
 */
export const tomba = {
  name: 'tomba',
  label: 'Tomba.io',
  configured: () => !!(env.TOMBA_API_KEY && env.TOMBA_API_SECRET),
  async findEmail({ domain, fullName }) {
    const [first, ...rest] = fullName.trim().split(/\s+/);
    const last = rest.pop();
    if (!first || !last) return null;
    const q = new URLSearchParams({ domain, first_name: first, last_name: last });
    const data = await requestJson(`https://api.tomba.io/v1/email-finder?${q}`, { headers: { 'X-Tomba-Key': env.TOMBA_API_KEY, 'X-Tomba-Secret': env.TOMBA_API_SECRET }, timeoutMs: 15000 });
    const d = data?.data?.email ? data.data : data?.data?.data;
    if (!d?.email) return null;
    const sources = (d.sources || []).map((s) => s.uri || s.url).filter(Boolean);
    const vstatus = d.verification?.status || d.status;
    const status = sources.length && vstatus === 'valid' ? 'verified_public' : sources.length ? 'public_unverified' : 'inferred';
    return { email: String(d.email).toLowerCase(), email_status: status, source_url: sources[0] || null, score: d.score ?? null };
  },
};
