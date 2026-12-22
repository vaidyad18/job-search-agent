import { hunter } from './hunter.js';
import { tomba } from './tomba.js';

/**
 * Optional email-finder providers, tried in order. None is required.
 * Provider: { name, label, configured(), findEmail({ domain, fullName }) → { email, email_status, source_url, score } | null }.
 * email_status is the provider's own claim. Since M7.1 it can only lower the stored status: a data provider's result
 * is at most "public_unverified" (services/contacts/trust.js), so it never becomes sendable without your confirmation.
 */
export const EMAIL_PROVIDERS = [hunter, tomba];
export const configuredEmailProviders = () => EMAIL_PROVIDERS.filter((p) => p.configured());
const RANK = { verified_public: 3, public_unverified: 2, inferred: 1 };

/** Ask each configured provider until one returns a public (non-inferred) email; keep the best result. */
export async function findEmailWithProviders(args) {
  let best = null;
  const errors = [];
  for (const p of configuredEmailProviders()) {
    try {
      const r = await p.findEmail(args);
      if (r && (!best || RANK[r.email_status] > RANK[best.email_status])) best = { ...r, provider: p.label };
      if (best && best.email_status !== 'inferred') break;
    } catch (err) {
      errors.push(`${p.label}: ${err.message}`);
      if (err.code === 'UPSTREAM_RATE_LIMITED') continue;
    }
  }
  return { result: best, errors };
}
