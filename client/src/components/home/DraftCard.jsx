import { useEffect, useState } from 'react';
import { AlertTriangle, Check, RotateCcw, Save, Sparkles, Trash2 } from 'lucide-react';
import { Badge, Button, Skeleton } from '../ui/index.jsx';
import { outreachApi } from '../../api/outreach.js';
import { initials } from '../../lib/homeFlow.js';
import NeedsCheck from '../contacts/NeedsCheck.jsx';
import { cn } from '../../lib/cn.js';

const STATUS = { draft: ['gray', 'Draft'], approved: ['green', 'Approved'] };

/**
 * One email draft: edit subject and body, regenerate, resolve fact-check flags, approve. Approving does not send.
 * Every change goes through the existing outreach endpoints, which re-run the claim guardrail on the new text.
 */
export default function DraftCard({ draft, onChange, onRemoved }) {
  const [detail, setDetail] = useState(null); // full outreach (claims, warnings)
  const [subject, setSubject] = useState(draft.outreach.subject || '');
  const [body, setBody] = useState(draft.outreach.body || '');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const id = draft.outreach.id;

  useEffect(() => {
    let live = true;
    outreachApi
      .get(id)
      .then((o) => live && setDetail(o))
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [id]);

  // Approved from outside the card ("Approve all"): re-read what is stored.
  useEffect(() => {
    if (detail && draft.outreach.status !== detail.status) outreachApi.get(id).then(setDetail, () => {});
  }, [draft.outreach.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const status = detail?.status ?? draft.outreach.status;
  const claims = (detail?.claims || []).filter((c) => c.status === 'unsupported');
  const dirty = subject !== (detail?.subject ?? draft.outreach.subject ?? '') || body !== (detail?.body ?? draft.outreach.body ?? '');

  /** Apply a server response: the card shows exactly what is stored. */
  function apply(o) {
    setDetail(o);
    setSubject(o.subject || '');
    setBody(o.body || '');
    onChange?.(id, { status: o.status, subject: o.subject, body: o.body, open_claims: o.open_claims });
  }

  async function run(kind, fn) {
    setBusy(kind);
    setError(null);
    try {
      apply(await fn());
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  const save = () => run('save', () => outreachApi.saveContent(id, { subject, body }));
  const regenerate = () => {
    if (dirty && !window.confirm('Regenerating replaces your unsaved edits. Continue?')) return;
    return run('regenerate', () => outreachApi.regenerate(id, {})); // keeps the draft's tone
  };
  const approve = () => run('approve', () => outreachApi.approve(id));
  const dismiss = (claimId) => run(`claim-${claimId}`, () => outreachApi.dismissClaim(id, claimId));
  async function remove() {
    if (!window.confirm(`Discard the draft for ${draft.name}?`)) return;
    setBusy('remove');
    try {
      await outreachApi.remove(id);
      onRemoved?.(id);
    } catch (err) {
      setError(err.message);
      setBusy(null);
    }
  }

  const [tone_, label] = STATUS[status] || STATUS.draft;
  const blocked = !draft.canEmail;

  return (
    <article aria-label={`Email to ${draft.name}`} className={cn('rounded-2xl border bg-white dark:bg-zinc-900', status === 'approved' ? 'border-emerald-200 dark:border-emerald-500/30' : 'border-zinc-200 dark:border-zinc-800')}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-xs font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
            {initials(draft.name)}
          </span>
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-medium text-zinc-900 dark:text-white">
              <span className="truncate">{draft.name}</span>
              <NeedsCheck check={draft.needsCheck} compact />
            </p>
            <p className="truncate text-xs text-zinc-500">
              To: <span className="text-zinc-700 dark:text-zinc-300">{draft.to || 'no address'}</span>
              {draft.designation ? ` · ${draft.designation}` : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {claims.length > 0 && <Badge tone="amber">{claims.length} to check</Badge>}
          <Badge tone={tone_}>{label}</Badge>
        </div>
      </header>

      <div className="space-y-3 p-5">
        {blocked && (
          <p role="alert" className="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
            <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" /> Can't be sent: {draft.blockReason || 'no eligible email'}.
          </p>
        )}
        <div>
          <label htmlFor={`subject-${id}`} className="mb-1 block text-xs font-medium text-zinc-500">
            Subject
          </label>
          <input id={`subject-${id}`} className="input" value={subject} onChange={(e) => setSubject(e.target.value)} disabled={!!busy} />
        </div>
        <div>
          <label htmlFor={`body-${id}`} className="mb-1 block text-xs font-medium text-zinc-500">
            Message
          </label>
          {busy === 'regenerate' ? (
            <div className="space-y-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
              {[100, 95, 88, 70].map((w) => (
                <Skeleton key={w} className="h-3" style={{ width: `${w}%` }} />
              ))}
            </div>
          ) : (
            <textarea id={`body-${id}`} className="input min-h-48 font-[inherit] leading-6" rows={9} value={body} onChange={(e) => setBody(e.target.value)} disabled={!!busy} />
          )}
          <p className="mt-1 text-right text-[11px] text-zinc-400">{body.trim() ? body.trim().split(/\s+/).length : 0} words</p>
        </div>

        {claims.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <p className="font-medium">Check these statements before approving</p>
            <p className="mt-0.5 text-xs opacity-80">They aren't backed by your profile or the job. Edit the message, or confirm each one is true.</p>
            <ul className="mt-2 space-y-1.5">
              {claims.map((c) => (
                <li key={c.id} className="flex items-start justify-between gap-3 text-xs">
                  <span>“{c.claim_text}”</span>
                  <Button size="sm" variant="secondary" loading={busy === `claim-${c.id}`} disabled={!!busy || dirty} onClick={() => dismiss(c.id)}>
                    It's true
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {detail?.warnings?.length > 0 && (
          <ul className="space-y-0.5 text-xs text-zinc-500">
            {detail.warnings.map((w, i) => (
              <li key={i}>· {typeof w === 'string' ? w : w.message}</li>
            ))}
          </ul>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" icon={Sparkles} loading={busy === 'regenerate'} disabled={!!busy} onClick={regenerate}>
            Regenerate
          </Button>
          <Button size="sm" variant="ghost" icon={Trash2} loading={busy === 'remove'} disabled={!!busy} onClick={remove}>
            Discard
          </Button>
        </div>
        <div className="flex gap-2">
          {dirty && (
            <>
              <Button size="sm" variant="ghost" icon={RotateCcw} disabled={!!busy} onClick={() => (setSubject(detail?.subject ?? draft.outreach.subject ?? ''), setBody(detail?.body ?? draft.outreach.body ?? ''))}>
                Undo
              </Button>
              <Button size="sm" variant="secondary" icon={Save} loading={busy === 'save'} disabled={!!busy || !body.trim()} onClick={save}>
                Save changes
              </Button>
            </>
          )}
          {status !== 'approved' && !dirty && (
            <Button size="sm" icon={Check} loading={busy === 'approve'} disabled={!!busy || !detail || claims.length > 0 || blocked || !subject.trim()} onClick={approve}>
              Approve
            </Button>
          )}
        </div>
      </footer>
    </article>
  );
}
