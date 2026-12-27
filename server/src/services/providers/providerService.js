import { search } from '../../integrations/search/index.js';
import { settingsRepository } from '../../repositories/settingsRepository.js';
import { PROVIDERS, PROVIDER_NAMES } from './catalog.js';
import { providerUsage as defaultUsage } from './providerUsage.js';

/**
 * Provider visibility and gating (M7.3). Never returns or logs a key: only whether one is configured.
 *
 * Hunter and Tomba need three things, checked on every call (nothing is cached, so switching consent off takes effect
 * at once): their key in .env, their own consent in Settings (off by default), and room in this month's budget.
 * Search providers are chosen in .env (SEARCH_PROVIDER) and limited by their budget; there is no automatic fallback.
 */
const KEY_MESSAGE = (p) => `No API key: set ${p.keyEnv.join(' and ')} in server/.env (see docs/SETUP.md) and restart the server.`;
const CONSENT_MESSAGE = (p) => `${p.label} is off: turn on “Allow ${p.label}” in Settings → Paid providers. ${p.sends}`;
const BUDGET_MESSAGE = (p, u) => `This month’s ${p.label} budget is used up (${fmt(u.used + u.reserved)} of ${fmt(u.budget)} ${p.unit}). It resets on ${u.resets_at.slice(0, 10)} (UTC); you can raise the budget in Settings.`;
const fmt = (n) => (Math.round(n * 10) / 10).toString();

export const consentFor = async (name) => {
  const key = PROVIDERS[name]?.consentKey;
  return key ? (await settingsRepository.get(key)) === true : null;
};

export function createProviderService({ usage = defaultUsage } = {}) {
  const service = {
    /** One provider's status. For email providers, per action (find_email, verify_email) availability as well. */
    async status(name) {
      const p = PROVIDERS[name];
      const u = await usage.status(name);
      const key = p.keyConfigured();
      const consent = await consentFor(name);
      const selected = p.kind === 'search' ? search.provider() === name : null;
      const blockFor = (cost) => {
        if (!key) return { reason: 'no_key', message: KEY_MESSAGE(p) };
        if (p.consentKey && !consent) return { reason: 'no_consent', message: CONSENT_MESSAGE(p) };
        if (u.budget != null && u.remaining + 1e-9 < cost) return { reason: 'budget_exhausted', message: BUDGET_MESSAGE(p, u) };
        return null;
      };
      const base = blockFor(p.kind === 'search' ? 1 : Math.min(...Object.values(p.cost)));
      const out = {
        name,
        label: p.label,
        kind: p.kind,
        unit: p.unit,
        key_configured: key,
        consent_required: !!p.consentKey,
        consent,
        selected,
        sends: p.sends,
        usage: u,
        available: !base && (p.kind !== 'search' || selected),
        blocked_reason: base?.reason ?? (p.kind === 'search' && !selected ? 'not_selected' : null),
        message: base?.message ?? (p.kind === 'search' && !selected ? `Not used: SEARCH_PROVIDER is ${search.provider()}.` : null),
      };
      if (p.kind === 'email') {
        out.actions = Object.fromEntries(
          Object.entries(p.cost).map(([action, cost]) => {
            const off = p.actionOff?.(action);
            const b = blockFor(cost) || (off ? { reason: 'not_in_plan', message: off } : null);
            return [action, { cost, available: !b, blocked_reason: b?.reason ?? null, message: b?.message ?? null }];
          })
        );
      }
      return out;
    },

    async list() {
      return Promise.all(PROVIDER_NAMES.map((n) => service.status(n)));
    },
  };
  return service;
}

export const providerService = createProviderService();
