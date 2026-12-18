import { useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCheck, FileText, Info } from 'lucide-react';
import { Button, EmptyState, ErrorState, Skeleton } from '../ui/index.jsx';
import DraftCard from './DraftCard.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { campaignsApi } from '../../api/campaigns.js';
import { outreachApi } from '../../api/outreach.js';
import { sendableDrafts, unsentDrafts } from '../../lib/outreachFlow.js';

/** People the last "Write emails" skipped, with the server's reason (e.g. already emailed, draft failed). */
function PreparedNotes({ prepared }) {
  const skipped = (prepared || []).filter((r) => r.email !== 'drafted' && r.email !== 'existing');
  if (!skipped.length) return null;
  return (
    <div className="mb-4 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-sm dark:border-zinc-800 dark:bg-zinc-950/40">
      <p className="flex items-center gap-1.5 font-medium text-zinc-800 dark:text-zinc-200">
        <Info className="size-4 text-zinc-400" aria-hidden="true" /> No email written for {skipped.length} {skipped.length === 1 ? 'person' : 'people'}
      </p>
      <ul className="mt-1.5 space-y-0.5 text-xs text-zinc-600 dark:text-zinc-400">
        {skipped.map((r) => (
          <li key={r.contact_id}>
            {r.name}: {r.notes.join('; ') || 'skipped'}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Step 3: review every unsent email draft for this job together. Edit, regenerate, resolve flags, approve.
 * Nothing is sent here; the Send step only offers approved drafts.
 */
export default function DraftsStep({ jobId, prepared, jdMissing, onBack, onContinue }) {
  const state = useAsync(() => campaignsApi.get(jobId), [jobId]);
  const [patches, setPatches] = useState({}); // outreach id → latest status/subject/body from the cards
  const [removed, setRemoved] = useState(() => new Set());
  const [approving, setApproving] = useState(false);
  const [bulkNote, setBulkNote] = useState(null);

  if (state.loading && !state.data)
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading drafts">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-72 rounded-2xl" />
        ))}
      </div>
    );
  if (state.error && !state.data) return <ErrorState error={state.error} onRetry={state.reload} />;

  const drafts = unsentDrafts(state.data)
    .filter((d) => !removed.has(d.outreach.id))
    .map((d) => ({ ...d, outreach: { ...d.outreach, ...patches[d.outreach.id] } }));
  const ready = sendableDrafts(drafts);
  const pending = drafts.filter((d) => d.outreach.status !== 'approved');

  const onChange = (id, patch) => setPatches((p) => ({ ...p, [id]: patch }));

  /** Approve every draft without open flags, one by one through the normal approve endpoint. */
  async function approveAllClean() {
    setApproving(true);
    setBulkNote(null);
    let ok = 0;
    const failed = [];
    for (const d of pending.filter((x) => !x.outreach.open_claims && x.canEmail)) {
      try {
        const o = await outreachApi.approve(d.outreach.id);
        onChange(d.outreach.id, { status: o.status, subject: o.subject, body: o.body, open_claims: o.open_claims });
        ok++;
      } catch (err) {
        failed.push(`${d.name}: ${err.message}`);
      }
    }
    setBulkNote({ ok, failed });
    setApproving(false);
  }

  return (
    <div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Review your emails</h2>
          <p className="mt-0.5 text-sm text-zinc-500">
            {drafts.length
              ? `${drafts.length} draft${drafts.length === 1 ? '' : 's'} · ${ready.length} approved. Written only from your profile, the job and each person's public details.`
              : 'No drafts yet.'}
          </p>
        </div>
        {pending.length > 0 && (
          <Button variant="secondary" icon={CheckCheck} loading={approving} onClick={approveAllClean}>
            Approve all without flags
          </Button>
        )}
      </div>

      {jdMissing && (
        <p className="mb-4 flex items-start gap-2 rounded-xl bg-sky-50 px-3.5 py-2.5 text-xs text-sky-800 dark:bg-sky-500/10 dark:text-sky-300">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" /> No job description was saved, so these are general referral requests based on the role and company. Nothing about the job's requirements is claimed.
        </p>
      )}
      <PreparedNotes prepared={prepared} />
      {bulkNote && (
        <p role="status" className="mb-4 text-sm text-zinc-600 dark:text-zinc-300">
          Approved {bulkNote.ok}.{bulkNote.failed.length > 0 && <span className="text-amber-700 dark:text-amber-400"> Needs attention: {bulkNote.failed.join(' · ')}</span>}
        </p>
      )}

      {drafts.length ? (
        <div className="space-y-4">
          {drafts.map((d) => (
            <DraftCard key={d.outreach.id} draft={d} onChange={onChange} onRemoved={(id) => setRemoved((s) => new Set(s).add(id))} />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <EmptyState icon={FileText} title="No email drafts" description="Go back, pick people with an eligible email and press Write emails." />
        </div>
      )}

      <div className="sticky bottom-0 z-10 mt-6 flex flex-col-reverse gap-2 border-t border-zinc-200 bg-zinc-50/95 py-3 backdrop-blur sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-zinc-950/90">
        <Button variant="ghost" icon={ArrowLeft} onClick={onBack}>
          Back to people
        </Button>
        <div className="flex items-center gap-3">
          <span className="text-xs text-zinc-500">{ready.length ? `${ready.length} ready to send` : 'Approve at least one email to continue'}</span>
          <Button disabled={!ready.length} onClick={onContinue}>
            Review & send <ArrowRight className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
