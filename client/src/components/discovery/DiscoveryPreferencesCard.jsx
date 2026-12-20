import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { AsyncBoundary, Button, Card, CardHeader, Field } from '../ui/index.jsx';
import { fieldErrors } from '../shared/FormFields.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useToast } from '../../context/ToastContext.jsx';
import { jobDiscoveryApi } from '../../api/jobDiscovery.js';
import { DEFAULT_WEIGHTS, EMPLOYMENT_TYPES, INTERVALS, WEIGHT_FIELDS, WORK_MODES, discoveryErrorMessage, formToPrefs, prefsToForm, toggleIn } from '../../lib/jobDiscovery.js';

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

/**
 * "Required" switch for one preference. Off (the default): a mismatching job is kept and scored lower. On: discovery
 * skips postings that explicitly state something else (a posting that does not say is still kept).
 */
function RequiredToggle({ checked, onChange, what }) {
  return (
    <label className="mt-1.5 flex items-start gap-2 text-xs text-zinc-600 dark:text-zinc-400">
      <input type="checkbox" className="mt-0.5 accent-indigo-600" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={`Require matching ${what}`} />
      <span>
        <span className="font-medium">Required</span>: skip new jobs whose {what} does not match. Off: they are kept with a lower score.
      </span>
    </label>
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
  const setStrict = (k) => (on) => setForm((f) => ({ ...f, strict: { ...f.strict, [k]: on } }));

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
      <div>
        <Field label="Target roles" hint="Comma-separated, e.g. backend engineer, SDE. Related titles count too (Backend Developer, Node.js Developer…); unrelated roles score lower." error={errors.keywords}>
          <input className="input" value={form.keywords} onChange={set('keywords')} placeholder="backend engineer, platform engineer" />
        </Field>
        <RequiredToggle what="title" checked={form.strict.title} onChange={setStrict('title')} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Preferred skills" hint="Comma-separated. Raise the score when the posting mentions them." error={errors.preferred_skills}>
          <input className="input" value={form.preferred_skills} onChange={set('preferred_skills')} placeholder="Node.js, PostgreSQL, AWS" />
        </Field>
        <Field label="Skills to avoid" hint="Each one mentioned takes 10 points off. Never hides a job." error={errors.avoid_skills}>
          <input className="input" value={form.avoid_skills} onChange={set('avoid_skills')} placeholder="PHP" />
        </Field>
      </div>
      <div>
        <Field label="Locations" hint="Comma-separated. Jobs whose location isn't stated are kept." error={errors.locations}>
          <input className="input" value={form.locations} onChange={set('locations')} placeholder="Bengaluru, Pune, India" />
        </Field>
        <RequiredToggle what="location" checked={form.strict.location} onChange={setStrict('location')} />
      </div>
      <div>
        <Choices label="Work mode" options={WORK_MODES} value={form.workplace_types} onChange={set('workplace_types')} hint="None selected = any. Remote jobs pass the location check when Remote is selected." />
        <RequiredToggle what="work mode" checked={form.strict.work_mode} onChange={setStrict('work_mode')} />
      </div>
      <div>
        <Choices label="Employment type" options={EMPLOYMENT_TYPES} value={form.employment_types} onChange={set('employment_types')} hint="None selected = any." />
        <RequiredToggle what="employment type" checked={form.strict.employment} onChange={setStrict('employment')} />
      </div>
      <fieldset>
        <legend className="label">Your experience (years)</legend>
        <div className="flex flex-wrap items-center gap-2">
          <input className="input w-24" type="number" min="0" max="50" inputMode="numeric" aria-label="Experience from (years)" value={form.experience_min} onChange={set('experience_min')} placeholder="From" />
          <span className="text-sm text-zinc-500">to</span>
          <input className="input w-24" type="number" min="0" max="50" inputMode="numeric" aria-label="Experience to (years)" value={form.experience_max} onChange={set('experience_max')} placeholder="To" />
        </div>
        <p className="mt-1 text-xs text-zinc-500">Compared only with experience a posting states. Leave blank to skip.</p>
        {(errors.experience_min || errors.experience_max) && <p className="mt-1 text-xs text-red-600">{errors.experience_min || errors.experience_max}</p>}
      </fieldset>
      <Field label="Experience keywords (optional)" hint="Only shown as a reason when found, e.g. 3+ years, senior. They never exclude a job." error={errors.experience_keywords}>
        <input className="input" value={form.experience_keywords} onChange={set('experience_keywords')} placeholder="3+ years, senior" />
      </Field>
      <Field label="Minimum relevance score for new jobs" hint="0 keeps every posting. Higher skips postings below this score when discovery runs; jobs already in your feed stay." error={errors.min_score}>
        <input className="input w-28" type="number" min="0" max="100" inputMode="numeric" value={form.min_score} onChange={set('min_score')} />
      </Field>
      <details className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
        <summary className="cursor-pointer text-sm font-medium">Score weights (advanced)</summary>
        <p className="mt-2 text-xs text-zinc-500">How much each part counts, relative to the others. Parts you have no preference for are left out of the score.</p>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {WEIGHT_FIELDS.map((w) => (
            <Field key={w.key} label={w.label} hint={w.hint}>
              <input
                className="input"
                type="number"
                min="0"
                max="100"
                inputMode="numeric"
                aria-label={`${w.label} weight`}
                value={form.weights[w.key]}
                onChange={(e) => setForm((f) => ({ ...f, weights: { ...f.weights, [w.key]: e.target.value } }))}
              />
            </Field>
          ))}
        </div>
        {errors.weights && <p className="mt-2 text-xs text-red-600">{errors.weights}</p>}
        <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => setForm((f) => ({ ...f, weights: { ...DEFAULT_WEIGHTS } }))}>
          Reset to defaults
        </Button>
      </details>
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
