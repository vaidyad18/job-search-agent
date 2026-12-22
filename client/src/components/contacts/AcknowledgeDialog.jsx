import { useCallback, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Modal from '../shared/Modal.jsx';
import { Button } from '../ui/index.jsx';

const REASON = {
  weak_identity: { title: 'Weak identity', text: 'We may not have matched the right person: the evidence for who this is is thin or conflicting.' },
  possibly_former: { title: 'May have left the company', text: 'Newer evidence names another employer.' },
  former: { title: 'Left the company', text: 'A source says they used to work here, or you marked them as having left.' },
};
const EMPLOYMENT_LABEL = { current: 'current', possibly_former: 'may have left', former: 'left', unknown: 'unknown' };

/**
 * The server refused an approval or shortlisting until you acknowledge (409 ACKNOWLEDGEMENT_REQUIRED). This shows the
 * exact reasons it gave and only continues if you tick the box and confirm. The server records the acknowledgement.
 */
export function AcknowledgeDialog({ request, onAnswer }) {
  const [checked, setChecked] = useState(false);
  if (!request) return null;
  const { error, name, action } = request;
  const details = error?.details || {};
  const verb = action === 'shortlist' ? 'Shortlist' : 'Approve';
  const close = (answer) => {
    setChecked(false);
    onAnswer(answer);
  };
  return (
    <Modal
      open
      onClose={() => close(false)}
      title={`${verb} ${name || 'this person'}?`}
      description="This person needs a check before they can be selected."
      footer={
        <>
          <Button variant="ghost" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={!checked} onClick={() => close(true)}>
            {verb} anyway
          </Button>
        </>
      }
    >
      <ul className="space-y-2.5 text-sm" aria-label="Reasons">
        {(details.reasons || []).map((r) => (
          <li key={r} className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />
            <span>
              <span className="font-medium">{REASON[r]?.title || r}.</span> {REASON[r]?.text}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-zinc-500">
        Identity confidence: {details.identity_confidence ?? 'n/a'}
        {details.identity_confidence != null && details.identity_confidence < 40 ? ' (weak, below 40)' : ''} · Employment: {EMPLOYMENT_LABEL[details.employment_status] || 'unknown'}
      </p>
      <label className="mt-4 flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 accent-indigo-600" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        <span>I’ve checked this myself and want to {verb.toLowerCase()} them anyway. This is recorded in the audit log.</span>
      </label>
    </Modal>
  );
}

/**
 * `confirm` for withAcknowledgement() that opens the dialog and resolves with your answer, plus the element to render.
 */
export function useAcknowledgement() {
  const [request, setRequest] = useState(null);
  const resolver = useRef(null);
  const confirm = useCallback(
    (_question, ctx) =>
      new Promise((resolve) => {
        resolver.current = resolve;
        setRequest(ctx);
      }),
    []
  );
  const onAnswer = (answer) => {
    resolver.current?.(answer);
    resolver.current = null;
    setRequest(null);
  };
  return { confirm, dialog: <AcknowledgeDialog request={request} onAnswer={onAnswer} /> };
}
