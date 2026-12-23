import { useState } from 'react';
import { Check, X } from 'lucide-react';
import Modal from '../shared/Modal.jsx';
import { Button } from '../ui/index.jsx';
import { gmailApi } from '../../api/gmail.js';

export const READS = [
  'Which messages are in the Gmail threads of emails you sent from this app',
  'For those messages only: who sent each one, when it arrived, and whether Gmail marks it as yours, a draft, an automatic reply or a delivery failure',
];
export const NEVER = [
  'Message text, previews (snippets) or attachments: the permission doesn’t allow reading message content',
  'Subject lines: the permission would allow them, but the app never asks Gmail for them',
  'The rest of your inbox: only the threads this app started are ever looked at',
  'Sending anything: a reply never triggers an email, a draft or an AI request',
];

/**
 * M8.3: explains the optional Gmail metadata permission before asking Google for it. Only "Continue to Google" starts
 * the consent screen. Declining there leaves everything as it was: sending keeps working.
 */
export default function EnableReplyDetectionDialog({ open, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const { url } = await gmailApi.startWithReplyDetection();
      window.location.assign(url);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Enable reply detection"
      description="Lets the app notice replies to the emails it sent. This needs one more Gmail permission: “View your email message metadata” (gmail.metadata)."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Not now
          </Button>
          <Button onClick={go} loading={busy}>
            Continue to Google
          </Button>
        </>
      }
    >
      <EnableReplyDetectionText />
      {error && (
        <p role="alert" className="mt-3 text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </Modal>
  );
}

export function EnableReplyDetectionText() {
  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="mb-1.5 text-xs font-semibold text-zinc-700 uppercase dark:text-zinc-300">What the app reads</h3>
        <ul className="space-y-1.5">
          {READS.map((t) => (
            <li key={t} className="flex gap-2">
              <Check className="mt-0.5 size-4 shrink-0 text-green-600" aria-hidden="true" />
              {t}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="mb-1.5 text-xs font-semibold text-zinc-700 uppercase dark:text-zinc-300">What it never reads or does</h3>
        <ul className="space-y-1.5">
          {NEVER.map((t) => (
            <li key={t} className="flex gap-2">
              <X className="mt-0.5 size-4 shrink-0 text-zinc-400" aria-hidden="true" />
              {t}
            </li>
          ))}
        </ul>
      </div>
      <ul className="list-disc space-y-1 pl-5 text-xs text-zinc-500">
        <li>Google will show its consent screen. You can untick the permission or cancel: sending keeps working either way.</li>
        <li>Only the sender, the time and the Gmail message ids are stored. A message is counted as a reply only if it comes from the contact’s exact address; anything else waits for your review.</li>
        <li>Checks run when you click “Check for replies”, or when you open the dashboard or a contact and the last check is over 15 minutes old. Nothing runs in the background.</li>
        <li>To turn it off, reconnect Gmail normally or remove the app at myaccount.google.com/permissions.</li>
      </ul>
    </div>
  );
}
