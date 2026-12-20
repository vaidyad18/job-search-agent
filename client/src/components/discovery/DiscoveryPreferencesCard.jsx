import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { AsyncBoundary, Button, Card, CardHeader, Field } from '../ui/index.jsx';
import { fieldErrors } from '../shared/FormFields.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useToast } from '../../context/ToastContext.jsx';
import { jobDiscoveryApi } from '../../api/jobDiscovery.js';
import { EMPLOYMENT_TYPES, INTERVALS, WORK_MODES, discoveryErrorMessage, formToPrefs, prefsToForm, toggleIn } from '../../lib/jobDiscovery.js';

function Choices({ label, options, value, onChange, hint }) {
  return (
    <fieldset>
      <legend className="label">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label key={o.value} className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-zinc-300 px-3 py-1 text-sm has-checked:border-indigo-500 has-checked:bg-indigo-50 dark:border-zinc-700 dark:has-checked:bg-indigo-500/15">
            <input type="checkbox" className="accent-indigo-600" checked={value.includes(o.value)} onChange={() => onChange(toggleIn(value, o.value))} />
            {o.label}
          </label>
        ))}
      </div>
      {hint && <p className="mt-1 text-xs text-zinc-500">{hint}</p>}
    </fieldset>
  );
}

/** The form itself (no data loading), so the Settings panel and the Discovery page share it. */
export function DiscoveryPreferencesForm({ initial, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(() => prefsToForm(initial));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => setForm(prefsToForm(initial)), [initial]);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v?.target ? (v.target.type === 'checkbox' ? v.target.checked : v.target.value) : v }));

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      const saved = await jobDiscoveryApi.savePreferences(formToPrefs(form));
      toast.success('Discovery preferences saved');
      onSaved?.(saved);
    } catch (err) {
      setErrors(fieldErrors(err));
      toast.error(discoveryErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4 p-5" aria-label="Discovery preferences">
      <Field label="Job titles or keywords" hint="Comma-separated, e.g. backend engineer, platform, SRE. A job must mention one in its title or description." error={errors.keywords}>
        <input className="input" value={form.keywords} onChange={set('keywords')} placeholder="backend engineer, platform engineer" />
      </Field>
      <Field label="Locations" hint="Comma-separated. Jobs whose location isn't stated are kept." error={errors.locations}>
        <input className="input" value={form.locations} onChange={set('locations')} placeholder="Bengaluru, Pune, India" />
      </Field>
      <Choices label="Work mode" options={WORK_MODES} value={form.workplace_types} onChange={set('workplace_types')} hint="None selected = any. Remote jobs pass the location check when Remote is selected." />
      <Choices label="Employment type" options={EMPLOYMENT_TYPES} value={form.employment_types} onChange={set('employment_types')} hint="None selected = any." />
      <Field label="Experience keywords (optional)" hint="Only shown as a reason when found, e.g. 3+ years, senior. They never exclude a job." error={errors.experience_keywords}>
        <input className="input" value={form.experience_keywords} onChange={set('experience_keywords')} placeholder="3+ years, senior" />
      </Field>
      <div className="flex flex-wrap items-end gap-4 border-t border-zinc-100 pt-4 dark:border-zinc-800">
        <label className="inline-flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-indigo-600" checked={form.scheduled_enabled} onChange={set('scheduled_enabled')} />
          Discover jobs automatically
          <span className="text-xs text-zinc-500">(off until you turn it on; “Run” always works)</span>
        </label>
        <Field label="Check each board every">
          <select className="input w-auto" value={form.interval_hours} onChange={set('interval_hours')} disabled={!form.scheduled_enabled}>
            {INTERVALS.map((h) => (
              <option key={h} value={h}>
                {h} hours
              </option>
            ))}
          </select>
        </Field>
        <Button type="submit" loading={saving} className="ml-auto">
          Save preferences
        </Button>
      </div>
    </form>
  );
}

/** Settings card: discovery preferences, editable from Settings and from the Discovery page. */
export default function DiscoveryPreferencesCard({ onSaved }) {
  const state = useAsync(() => jobDiscoveryApi.preferences(), []);
  return (
    <Card>
      <CardHeader title="Job discovery preferences" description="Which jobs from your followed boards reach the Job Feed. Discovery only reads public job boards and never contacts anyone." action={<SlidersHorizontal className="size-4 text-zinc-400" />} />
      <AsyncBoundary state={state}>
        {(prefs) => (
          <DiscoveryPreferencesForm
            initial={prefs}
            onSaved={(saved) => {
              state.setData(saved);
              onSaved?.(saved);
            }}
          />
        )}
      </AsyncBoundary>
    </Card>
  );
}
