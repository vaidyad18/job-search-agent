import { env } from '../../config/env.js';
import { requestJson } from '../../utils/http.js';

/**
 * Optional Hunter.io (HUNTER_API_KEY). Called only from a per-contact action you confirm, with Hunter consent on
 * (services/contacts/contactEmailService.js); never during discovery. No automatic retries (each request may cost).
 *
 * findEmail sends the first name, last name and company domain. Hunter charges 1 credit when it finds an email,
 * nothing otherwise. Its status claim maps to verified_public / public_unverified / inferred, and since M7.1 a data
 * provider's result is stored as at most public_unverified (never sendable without your confirmation).
 * The found address comes already verified by Hunter (included in that credit): `verification` holds the result, so the
 * same address needn't be paid for again with verifyEmail.
 *
 * verifyEmail sends the email address only: 0.5 credit, nothing when the result is "unknown". Hunter statuses:
 * valid → deliverable; invalid → undeliverable; accept_all / webmail / disposable → risky; unknown → unknown.
 */
const VERIFY = { valid: 'deliverable', invalid: 'undeliverable', accept_all: 'risky', webmail: 'risky', disposable: 'risky', unknown: 'unknown' };

export const hunter = {
  name: 'hunter',
  label: 'Hunter.io',
  async findEmail({ domain, firstName, lastName }) {
    const q = new URLSearchParams({ domain, first_name: firstName, last_name: lastName });
    const data = await requestJson(`https://api.hunter.io/v2/email-finder?${q}`, { headers: { 'X-API-KEY': env.HUNTER_API_KEY }, timeoutMs: 15000, retries: 0 });
    const d = data?.data;
    if (!d?.email) return null;
    const sources = (d.sources || []).map((s) => s.uri).filter(Boolean);
    const status = sources.length && d.verification?.status === 'valid' ? 'verified_public' : sources.length ? 'public_unverified' : 'inferred';
    const raw = String(d.verification?.status || '').toLowerCase();
    const verification = VERIFY[raw] && raw !== 'unknown' ? { result: VERIFY[raw], provider_status: raw } : null;
    return { email: String(d.email).toLowerCase(), email_status: status, source_url: sources[0] || null, score: d.score ?? null, verification };
  },
  findCost: (r) => (r?.email ? 1 : 0),
  async verifyEmail(email) {
    const q = new URLSearchParams({ email });
    const data = await requestJson(`https://api.hunter.io/v2/email-verifier?${q}`, { headers: { 'X-API-KEY': env.HUNTER_API_KEY }, timeoutMs: 20000, retries: 0 });
    const raw = String(data?.data?.status || 'unknown').toLowerCase();
    return { result: VERIFY[raw] || 'unknown', provider_status: raw };
  },
  verifyCost: (r) => (r?.result === 'unknown' ? 0 : 0.5),
};
