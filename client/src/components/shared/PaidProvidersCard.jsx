import { useEffect, useState } from 'react';
import { AsyncBoundary, Badge, Button, Card, CardHeader } from '../ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useToast } from '../../context/ToastContext.jsx';
import { contactsApi } from '../../api/contacts.js';
import { systemApi } from '../../api/system.js';
import { providerBadge, usagePercent, usageSummary } from '../../lib/providers.js';

/**
 * Settings → Paid providers (M7.3): key configured (never the key), consent for Hunter and Tomba, monthly budgets,
 * this month's usage and why a provider is blocked. Consent switches save at once and are audit-logged.
 */
function ProviderRow({ p, budget, onBudget, onConsent, saving }) {
  const badge = providerBadge(p);
  const pct = usagePercent(p);
  return (
    <div className="space-y-2 py-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-medium">{p.label}</span>
          <span className="ml-2 text-xs text-zinc-500">{p.kind === 'search' ? 'Web search' : 'Email finder & deliverability'}</span>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={p.key_configured ? 'green' : 'gray'}>{p.key_configured ? 'Key configured' : 'No key'}</Badge>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
      </div>
      {pct != null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${p.label} budget used`}>
          <div className={pct >= 100 ? 'h-full bg-red-500' : pct >= 80 ? 'h-full bg-amber-500' : 'h-full bg-indigo-500'} style={{ width: `${pct}%` }} />
        </div>
      )}
      <p className="text-xs text-zinc-500">{usageSummary(p)}</p>
      {p.message && p.blocked_reason !== 'not_selected' && <p className="text-xs text-amber-700 dark:text-amber-400">{p.message}</p>}
      <div className="flex flex-wrap items-end gap-4">
        {p.consent_required && (
          <label className="flex max-w-xl items-start gap-2">
            <input type="checkbox" className="mt-1" checked={!!p.consent} disabled={saving} onChange={(e) => onConsent(p, e.target.checked)} />
            <span>
              <span className="font-medium">Allow {p.label}</span>
              <span className="block text-xs text-zinc-500">
                Only when you click “Find email” or “Check deliverability” on a contact, never during discovery. {p.sends}
              </span>
            </span>
          </label>
        )}
        <label className="text-xs">
          <span className="block text-zinc-500">Monthly budget ({p.unit})</span>
          <input
            type="number"
            min={0}
            step={p.name === 'hunter' ? 0.5 : 1}
            className="input mt-1 w-32"
            value={budget ?? ''}
            placeholder={p.name === 'tavily' ? '900' : 'no limit'}
            onChange={(e) => onBudget(p.name, e.target.value)}
          />
        </label>
      </div>
    </div>
  );
}

export default function PaidProvidersCard() {
  const toast = useToast();
  const state = useAsync(() => contactsApi.sources(), []);
  const settings = useAsync(() => systemApi.getSettings(), []);
  const [budgets, setBudgets] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => settings.data && setBudgets(settings.data.provider_budgets || {}), [settings.data]);

  const refresh = async () => state.setData(await contactsApi.sources());

  async function setConsent(p, on) {
    setSaving(true);
    try {
      await systemApi.updateSettings({ [`${p.name}_consent`]: on });
      await refresh();
      toast.success(on ? `${p.label} allowed for actions you confirm` : `${p.label} switched off`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function saveBudgets() {
    setSaving(true);
    try {
      const patch = Object.fromEntries(Object.entries(budgets).map(([k, v]) => [k, v === '' || v == null ? (k === 'tavily' ? 900 : null) : Number(v)]));
      const saved = await systemApi.updateSettings({ provider_budgets: patch });
      settings.setData(saved);
      await refresh();
      toast.success('Budgets saved');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Paid providers"
        description="Usage is counted per calendar month (UTC). A budget stops calls before they are made; there is no automatic switch to another paid provider. API keys live in server/.env and are never shown here."
        action={
          <Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap" loading={saving} onClick={saveBudgets}>
            Save budgets
          </Button>
        }
      />
      <div className="divide-y divide-zinc-200 px-5 dark:divide-zinc-800">
        <AsyncBoundary state={state}>
          {(s) =>
            s.providers
              .filter((p) => p.kind === 'email' || p.selected || p.key_configured)
              .map((p) => <ProviderRow key={p.name} p={p} budget={budgets[p.name]} saving={saving} onConsent={setConsent} onBudget={(name, v) => setBudgets((b) => ({ ...b, [name]: v }))} />)
          }
        </AsyncBoundary>
      </div>
    </Card>
  );
}
