import { useEffect, useState } from 'react';
import Modal from '../shared/Modal.jsx';
import { Button } from '../ui/index.jsx';
import { defaultDue, fromLocalInputs, scheduleError, toLocalInputs } from '../../lib/followups.js';

/**
 * M8.2: pick a local date and time for a follow-up (schedule, reschedule or reopen). Past times are refused here and
 * by the server. `choices` (optional) lets you pick which conversation to follow up, e.g. on the contact page.
 */
export default function ScheduleDialog({ open, title = 'Schedule follow-up', description, initial, confirmLabel = 'Save', choices = null, onConfirm, onClose }) {
  const [value, setValue] = useState(() => toLocalInputs(initial || defaultDue()));
  const [choice, setChoice] = useState(choices?.[0]?.value ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) {
      setValue(toLocalInputs(initial && new Date(initial) > new Date() ? initial : defaultDue()));
      setChoice(choices?.[0]?.value ?? null);
      setError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const iso = fromLocalInputs(value.date, value.time);
  const invalid = scheduleError(iso);
  async function save() {
    if (invalid) return setError(invalid);
    setBusy(true);
    setError(null);
    try {
      await onConfirm(iso, choice);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description || 'A reminder in this app. Nothing is sent automatically.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={!!invalid || (choices && !choice)}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {choices && (
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">Conversation</span>
            <select className="input" value={choice ?? ''} onChange={(e) => setChoice(e.target.value)} aria-label="Conversation">
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">Date</span>
            <input type="date" className="input" value={value.date} min={toLocalInputs(new Date()).date} onChange={(e) => setValue((v) => ({ ...v, date: e.target.value }))} aria-label="Date" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">Time</span>
            <input type="time" className="input" value={value.time} onChange={(e) => setValue((v) => ({ ...v, time: e.target.value }))} aria-label="Time" />
          </label>
        </div>
        <p className="text-xs text-zinc-500">Your local time ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
        {(error || (invalid && value.date && value.time)) && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            {error || invalid}
          </p>
        )}
      </div>
    </Modal>
  );
}
