import { useEffect, useState } from 'react';
import { Button, Spinner } from '../ui/index.jsx';
import Modal from './Modal.jsx';
import { contactsApi } from '../../api/contacts.js';
import { useToast } from '../../context/ToastContext.jsx';
import { emailProviderChoices, usageSummary } from '../../lib/providers.js';

const COPY = {
  find_email: { title: 'Find email', run: 'Find email', preview: contactsApi.findEmailPreview, call: contactsApi.findEmail },
  verify_email: { title: 'Check deliverability', run: 'Check deliverability', preview: contactsApi.deliverabilityPreview, call: contactsApi.checkDeliverability },
};
const unitOf = (n, unit) => (n === 1 ? unit.replace(/s$/, '') : unit); // "1 credit", "0.5 credits"
const SENDS_LABELS = { first_name: 'First name', last_name: 'Last name', domain: 'Company domain', email: 'Email address' };

/**
 * Confirmation for a per-contact provider action (M7.3). Shows exactly what would be sent to the provider you pick, what
 * it costs, this month's budget, and what happens with the result. Nothing is sent until you press the button.
 */
export default function ProviderActionModal({ open, onClose, contact, action, providers, onDone }) {
  const toast = useToast();
  const copy = COPY[action];
  const choices = emailProviderChoices(providers, action);
  const [provider, setProvider] = useState(null);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (open) setProvider((choices.find((c) => c.available) || choices[0])?.name ?? null);
    else setPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || !provider || !contact) return;
    let alive = true;
    setLoading(true);
    copy
      .preview(contact.id, provider)
      .then((p) => alive && setPreview(p))
      .catch((err) => alive && toast.error(err.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, provider, contact?.id, action]);

  async function run() {
    setRunning(true);
    try {
      const res = await copy.call(contact.id, provider);
      const msg =
        action === 'find_email'
          ? res.outcome === 'found'
            ? res.shown === 'shown'
              ? `${res.label} found an email (stored as ${res.stored_as === 'inferred' ? 'Inferred' : 'Public'}). Confirm it before sending.`
              : `${res.label} found a different email; it is kept as an alternative and didn't replace the current one.`
            : res.outcome === 'suppressed'
              ? 'The email belongs to someone you deleted with “Delete and forget”; it was not stored.'
              : `${res.label} found no email.`
          : `${res.label}: ${res.outcome}. The email's status and sendability are unchanged.`;
      toast.success(msg);
      onDone?.(res.contact);
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRunning(false);
    }
  }

  const p = providers?.find((x) => x.name === provider);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={copy?.title}
      description="Runs only now, once, with the provider you choose."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={running} disabled={!preview?.available || loading} onClick={run}>
            {copy?.run}
            {preview?.available ? ` (${preview.cost} ${unitOf(preview.cost, preview.unit)})` : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        {choices.length > 1 && (
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-xs font-medium text-zinc-500">Provider</legend>
            {choices.map((c) => (
              <label key={c.name} className="flex items-center gap-2">
                <input type="radio" name="provider" checked={provider === c.name} onChange={() => setProvider(c.name)} />
                {c.label}
                {!c.available && <span className="text-xs text-zinc-500">(unavailable)</span>}
              </label>
            ))}
          </fieldset>
        )}
        {loading || !preview ? (
          <Spinner label="Checking…" />
        ) : (
          <>
            <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="mb-2 text-xs font-medium text-zinc-500">{preview.sends_description}</div>
              <dl className="grid grid-cols-3 gap-x-2 gap-y-1">
                {Object.entries(preview.sends).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-zinc-500">{SENDS_LABELS[k] || k}</dt>
                    <dd className="col-span-2 break-all font-mono text-xs">{v ?? '—'}</dd>
                  </div>
                ))}
              </dl>
            </div>
            {preview.message && <p className="rounded-lg bg-amber-50 p-3 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">{preview.message}</p>}
            <p className="text-zinc-600 dark:text-zinc-400">{preview.result_note}</p>
            <p className="text-xs text-zinc-500">
              Cost: up to {preview.cost} {unitOf(preview.cost, preview.unit)}
              {action === 'find_email' ? ' (charged only if an email is found)' : ''}. {p ? usageSummary(p) : ''}
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
