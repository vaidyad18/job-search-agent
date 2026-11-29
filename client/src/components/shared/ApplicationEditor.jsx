import { useEffect, useState } from 'react';
import { CalendarPlus, Trash2 } from 'lucide-react';
import { Button, Field } from '../ui/index.jsx';
import { applicationsApi } from '../../api/jobs.js';
import { useToast } from '../../context/ToastContext.jsx';
import { APPLICATION_STATUSES, optionLabel } from '../../lib/constants.js';
import { formatDate, parseDbDate } from '../../lib/format.js';

/** Status, applied date, notes, interviews and history for one application. */
export default function ApplicationEditor({ application, onChange }) {
  const toast = useToast();
  const [notes, setNotes] = useState(application.notes || '');
  const [appliedAt, setAppliedAt] = useState(application.applied_at || '');
  const [interview, setInterview] = useState({ scheduled_at: '', round: '' });
  const [busy, setBusy] = useState(false);
  // Keep local inputs in sync when the server returns new values (e.g. applied_at auto-set on "Applied").
  useEffect(() => setAppliedAt(application.applied_at || ''), [application.applied_at]);
  useEffect(() => setNotes(application.notes || ''), [application.notes]);

  async function patch(data, msg = 'Updated') {
    setBusy(true);
    try {
      onChange(await applicationsApi.update(application.id, data));
      toast.success(msg);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function addInterview(e) {
    e.preventDefault();
    try {
      await applicationsApi.addInterview(application.id, { scheduled_at: interview.scheduled_at, round: interview.round || null });
      setInterview({ scheduled_at: '', round: '' });
      onChange(await applicationsApi.get(application.id));
      toast.success('Interview added');
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function removeInterview(id) {
    await applicationsApi.deleteInterview(id);
    onChange(await applicationsApi.get(application.id));
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Status">
          <select className="input" value={application.status} disabled={busy} onChange={(e) => patch({ status: e.target.value }, 'Status updated')}>
            {APPLICATION_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Applied on">
          <input type="date" className="input" value={appliedAt} onChange={(e) => setAppliedAt(e.target.value)} onBlur={() => appliedAt !== (application.applied_at || '') && patch({ applied_at: appliedAt || null })} />
        </Field>
      </div>
      <Field label="Notes">
        <textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {notes !== (application.notes || '') && (
        <div className="-mt-3 flex justify-end">
          <Button size="sm" onClick={() => patch({ notes: notes || null }, 'Notes saved')} loading={busy}>
            Save notes
          </Button>
        </div>
      )}

      <div>
        <div className="label">Interviews</div>
        {application.interviews.length > 0 && (
          <ul className="mb-2 divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {application.interviews.map((i) => (
              <li key={i.id} className="flex items-center justify-between px-3 py-2 text-sm">
                <span>
                  {parseDbDate(i.scheduled_at)?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  {i.round && <span className="text-zinc-500"> · {i.round}</span>}
                </span>
                <Button size="sm" variant="ghost" icon={Trash2} onClick={() => removeInterview(i.id)} aria-label="Delete interview" />
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={addInterview} className="flex flex-wrap gap-2">
          <input type="datetime-local" required className="input w-auto" value={interview.scheduled_at} onChange={(e) => setInterview((s) => ({ ...s, scheduled_at: e.target.value }))} />
          <input className="input min-w-32 flex-1" placeholder="Round (e.g. Technical 1)" value={interview.round} onChange={(e) => setInterview((s) => ({ ...s, round: e.target.value }))} />
          <Button type="submit" size="sm" variant="secondary" icon={CalendarPlus}>
            Add
          </Button>
        </form>
      </div>

      <div>
        <div className="label">History</div>
        <ol className="space-y-1 text-xs text-zinc-500">
          {application.history.map((h) => (
            <li key={h.id}>
              {formatDate(h.changed_at)} — {h.from_status ? `${optionLabel(APPLICATION_STATUSES, h.from_status)} → ` : ''}
              <span className="font-medium text-zinc-700 dark:text-zinc-300">{optionLabel(APPLICATION_STATUSES, h.to_status)}</span>
              {h.note && ` (${h.note})`}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
