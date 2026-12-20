import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button, Field } from '../ui/index.jsx';
import { fieldErrors } from '../shared/FormFields.jsx';
import { EMPTY_SOURCE, PLATFORMS, discoveryErrorMessage, validateSource } from '../../lib/jobDiscovery.js';
import { jobDiscoveryApi } from '../../api/jobDiscovery.js';

/** Add a public job board to follow. Shows field errors from the client checks and from the server. */
export default function SourceForm({ onAdded }) {
  const [form, setForm] = useState(EMPTY_SOURCE);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const placeholder = PLATFORMS.find((p) => p.value === form.platform)?.placeholder;

  async function submit(e) {
    e.preventDefault();
    const local = validateSource(form);
    setErrors(local);
    if (Object.keys(local).length) return;
    setSaving(true);
    try {
      const source = await jobDiscoveryApi.addSource({ platform: form.platform, board: form.board.trim(), company_name: form.company_name.trim() });
      setForm(EMPTY_SOURCE);
      setErrors({});
      onAdded(source);
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(Object.keys(fe).length ? fe : { board: discoveryErrorMessage(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-xl border border-zinc-200 bg-white p-4 sm:grid-cols-[10rem_1fr_1fr_auto] sm:items-start dark:border-zinc-800 dark:bg-zinc-900" aria-label="Add a job board" noValidate>
      <Field label="Platform" error={errors.platform}>
        <select className="input" value={form.platform} onChange={set('platform')}>
          {PLATFORMS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Board identifier or URL" error={errors.board}>
        <input className="input" value={form.board} onChange={set('board')} placeholder={placeholder} maxLength={500} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Company name" error={errors.company_name}>
        <input className="input" value={form.company_name} onChange={set('company_name')} placeholder="Acme" maxLength={200} />
      </Field>
      <div className="sm:pt-5">
        <Button type="submit" icon={Plus} loading={saving} className="w-full sm:w-auto">
          Add board
        </Button>
      </div>
    </form>
  );
}
