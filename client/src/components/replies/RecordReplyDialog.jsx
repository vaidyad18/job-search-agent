import { useEffect, useState } from 'react';
import Modal from '../shared/Modal.jsx';
import { Button } from '../ui/index.jsx';
import { outreachApi } from '../../api/outreach.js';
import { localToday, notifyRepliesChanged, replyDayError, replyReceivedIso } from '../../lib/replies.js';

/**
 * M8.3: record a reply yourself: the day it arrived (today by default) and an optional note. This marks the
 * conversation as replied and closes its open follow-ups ("Closed by reply"). Nothing is sent.
 */
export default function RecordReplyDialog({ outreach, open, onClose, onRecorded }) {
  const [day, setDay] = useState(localToday());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) {
      setDay(localToday());
      setNote('');
      setError(null);
    }
  }, [open]);
  const invalid = replyDayError(day);

  async function save() {
    if (invalid) return setError(invalid);
    setBusy(true);
    setError(null);
    try {
      const r = await outreachApi.setStatus(outreach.id, 'replied', { replied_at: replyReceivedIso(day), note: note.trim() || undefined });
      notifyRepliesChanged();
      onRecorded?.(r);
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
      title={`Record a reply${outreach?.contact_name ? ` from ${outreach.contact_name}` : ''}`}
      description="This marks the conversation as replied and closes its open follow-ups. Nothing is sent."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={!!invalid}>
            Record reply
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">Day it arrived</span>
          <input type="date" className="input" value={day} max={localToday()} onChange={(e) => setDay(e.target.value)} aria-label="Day it arrived" />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">Note (optional)</span>
          <textarea className="input min-h-20" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Happy to refer me; asked for my resume" aria-label="Note" />
        </label>
        {(error || (invalid && day)) && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            {error || invalid}
          </p>
        )}
      </div>
    </Modal>
  );
}
