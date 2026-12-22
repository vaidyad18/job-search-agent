import { useEffect, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Button, Card, CardHeader, Field } from '../components/ui/index.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { useToast } from '../context/ToastContext.jsx';
import { systemApi } from '../api/system.js';
import GmailCard from '../components/shared/GmailCard.jsx';
import AiProviderCard from '../components/shared/AiProviderCard.jsx';
import BackgroundTasksCard from '../components/shared/BackgroundTasksCard.jsx';
import DiscoveryPreferencesCard from '../components/discovery/DiscoveryPreferencesCard.jsx';
import PaidProvidersCard from '../components/shared/PaidProvidersCard.jsx';

function StatusRow({ label, ok, detail }) {
  return (
    <div className="flex items-center justify-between py-3 text-sm">
      <div>
        <div className="font-medium">{label}</div>
        {detail && <div className="text-xs text-zinc-500">{detail}</div>}
      </div>
      {ok ? (
        <Badge tone="green">
          <CheckCircle2 className="mr-1 size-3" /> Configured
        </Badge>
      ) : (
        <Badge tone="gray">
          <XCircle className="mr-1 size-3" /> Not configured
        </Badge>
      )}
    </div>
  );
}

function PreferencesForm({ initial, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  useEffect(() => setForm(initial), [initial]);

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      const saved = await systemApi.updateSettings({
        daily_send_limit: Number(form.daily_send_limit),
        followup_interval_days: Number(form.followup_interval_days),
        default_tone: form.default_tone,
        signature: form.signature,
        ai_data_consent: !!form.ai_data_consent,
        ai_contact_consent: !!form.ai_contact_consent,
        linkedin_note_limit: Number(form.linkedin_note_limit),
        max_followups: Number(form.max_followups),
      });
      onSaved(saved);
      toast.success('Settings saved');
    } catch (err) {
      setErrors(Object.fromEntries((err.details || []).map((d) => [d.path, d.message])));
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <form onSubmit={save} className="space-y-4 p-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Daily email limit" hint="Max emails sent per day (1–100)" error={errors.daily_send_limit}>
          <input type="number" min={1} max={100} className="input" value={form.daily_send_limit} onChange={set('daily_send_limit')} />
        </Field>
        <Field label="Follow-up interval (days)" error={errors.followup_interval_days}>
          <input type="number" min={1} max={60} className="input" value={form.followup_interval_days} onChange={set('followup_interval_days')} />
        </Field>
        <Field label="Default tone">
          <select className="input" value={form.default_tone} onChange={set('default_tone')}>
            {['professional', 'friendly', 'concise', 'enthusiastic'].map((t) => (
              <option key={t} value={t}>
                {t[0].toUpperCase() + t.slice(1)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="LinkedIn invitation-note limit" hint="Free accounts: 200 characters (and a few personalised notes per month). Premium: 300.">
          <select className="input" value={form.linkedin_note_limit} onChange={set('linkedin_note_limit')}>
            <option value={200}>200 characters (free)</option>
            <option value={300}>300 characters (Premium)</option>
          </select>
        </Field>
        <Field label="Max follow-ups per thread" error={errors.max_followups}>
          <input type="number" min={0} max={5} className="input" value={form.max_followups} onChange={set('max_followups')} />
        </Field>
      </div>
      <Field label="Email signature" error={errors.signature}>
        <textarea rows={3} className="input" value={form.signature} onChange={set('signature')} placeholder="Your name&#10;Portfolio · GitHub · Phone" />
      </Field>
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm dark:border-amber-500/30 dark:bg-amber-500/10">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1"
            checked={!!form.ai_data_consent}
            onChange={(e) => setForm((f) => ({ ...f, ai_data_consent: e.target.checked }))}
          />
          <span>
            <span className="font-medium">Allow sending profile and resume data to a cloud AI provider</span>
            <span className="mt-1 block text-xs text-zinc-600 dark:text-zinc-400">
              Not needed when the AI runs locally with Ollama: your data stays on this computer. It applies when the provider (or the optional fallback) is
              a cloud service such as Gemini: resume extraction and message generation then send your profile text (and contacts' public professional
              details) to it. On Google AI Studio's <strong>free tier</strong>, Google may use prompts and responses to improve its products and human reviewers may read
              them; the paid tier excludes this. Emails and phone numbers are stripped from resume text before it is sent. Leave this off to enter your
              profile manually.
            </span>
          </span>
        </label>
      </div>
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm dark:border-amber-500/30 dark:bg-amber-500/10">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1"
            checked={!!form.ai_contact_consent}
            onChange={(e) => setForm((f) => ({ ...f, ai_contact_consent: e.target.checked }))}
          />
          <span>
            <span className="font-medium">Allow AI processing of contact data during people discovery</span>
            <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
              Off by default. When on, discovery sends the text of public pages it reads (job postings, team pages, articles), which contain people&rsquo;s names
              and titles, to your AI provider to find names, and, for the optional relevance ranking, contacts&rsquo; titles, departments, locations and short source
              snippets (which can include names). This applies to local and cloud providers alike. When it is off, names come only from structured page
              data and ranking stays rule-based.
            </span>
          </span>
        </label>
      </div>
      <div className="flex justify-end">
        <Button type="submit" loading={saving}>
          Save settings
        </Button>
      </div>
    </form>
  );
}

export default function SettingsPage() {
  const settings = useAsync(() => systemApi.getSettings(), []);
  const integrations = useAsync(() => systemApi.integrations(), []);
  return (
    <>
      <PageHeader title="Settings & Integrations" description="Sending limits, defaults and connected services." />
      <div className="space-y-6">
        <Card>
          <CardHeader title="Preferences" />
          <AsyncBoundary state={settings}>{(s) => <PreferencesForm initial={s} onSaved={settings.setData} />}</AsyncBoundary>
        </Card>
        <AiProviderCard />
        <GmailCard />
        <DiscoveryPreferencesCard />
        <PaidProvidersCard />
        <BackgroundTasksCard />
        <Card>
          <CardHeader title="Integrations" description="Configured through the .env file. Secret values are never shown here." />
          <div className="divide-y divide-zinc-200 px-5 dark:divide-zinc-800">
            <AsyncBoundary state={integrations}>
              {(i) => (
                <>
                  <StatusRow label="AI provider" ok={i.ai.configured} detail={`${i.ai.provider} · ${i.ai.model}`} />
                  <StatusRow label="Google OAuth (Gmail)" ok={i.google.configured} detail="Client ID and secret in .env" />
                  <StatusRow label="Web search provider" ok={i.search.configured} detail={`${i.search.provider} · finds public LinkedIn profiles, talks and publications`} />
                  <StatusRow label="Email finder: Hunter.io" ok={i.hunter.configured} detail="Optional — also needs its consent under Paid providers" />
                  <StatusRow label="Email finder: Tomba.io" ok={i.tomba.configured} detail="Optional — also needs its consent under Paid providers" />
                  <StatusRow label="GitHub token" ok={i.github.tokenConfigured} detail="Optional: raises GitHub API rate limit" />
                  <StatusRow label="Token encryption key" ok={i.encryption.configured} detail="Required before connecting Gmail" />
                </>
              )}
            </AsyncBoundary>
          </div>
        </Card>
      </div>
    </>
  );
}
