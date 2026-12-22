/**
 * Paid-provider helpers (M7.3). Pure functions over the server's provider status (GET /api/discovery/sources →
 * providers): no keys are ever present in that data, only whether one is configured.
 */
const fmt = (n) => (n == null ? '—' : String(Math.round(n * 10) / 10));

/** "12 of 900 credits used · 888 left · resets 1 Jan" (or "12 queries used · no limit"). */
export function usageSummary(p) {
  const u = p?.usage;
  if (!u) return '';
  const spent = u.used + (u.reserved || 0);
  const reset = u.resets_at ? new Date(u.resets_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  if (u.budget == null) return `${fmt(spent)} ${p.unit} used this month · no limit set`;
  return `${fmt(spent)} of ${fmt(u.budget)} ${p.unit} used · ${fmt(u.remaining)} left${reset ? ` · resets ${reset} (UTC)` : ''}`;
}

/** Share of the budget used, 0–100 (null when there is no budget). */
export function usagePercent(p) {
  const u = p?.usage;
  if (!u || u.budget == null) return null;
  if (u.budget === 0) return 100;
  return Math.min(100, Math.round(((u.used + (u.reserved || 0)) / u.budget) * 100));
}

/** Badge for a provider: { tone, label }. */
export function providerBadge(p) {
  if (!p) return { tone: 'gray', label: 'Unknown' };
  if (p.available) return { tone: 'green', label: 'Available' };
  return (
    {
      no_key: { tone: 'gray', label: 'No API key' },
      no_consent: { tone: 'amber', label: 'Off' },
      budget_exhausted: { tone: 'red', label: 'Budget used up' },
      not_selected: { tone: 'gray', label: 'Not selected' },
    }[p.blocked_reason] || { tone: 'gray', label: 'Unavailable' }
  );
}

export const DELIVERABILITY = {
  unknown: { tone: 'gray', label: 'Not checked', hint: 'No deliverability check yet.' },
  deliverable: { tone: 'green', label: 'Deliverable', hint: 'The provider says the mailbox accepts mail. This does not make the email sendable: only your confirmation does.' },
  risky: { tone: 'amber', label: 'Risky', hint: 'Accept-all, webmail or disposable domain: delivery is uncertain.' },
  undeliverable: { tone: 'red', label: 'Undeliverable', hint: 'The provider says the mailbox does not exist.' },
};

/** The email providers you can pick for an action, with availability for that action. */
export function emailProviderChoices(providers, action) {
  return (providers || [])
    .filter((p) => p.kind === 'email')
    .map((p) => ({ name: p.name, label: p.label, available: !!p.actions?.[action]?.available, message: p.actions?.[action]?.message || p.message || null }));
}
