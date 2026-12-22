import { Check, Star, StarOff, SkipForward, X, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Button } from '../ui/index.jsx';
import { BULK_MAX } from '../../lib/peopleReview.js';
import { describeSkips } from '../../lib/contactReview.js';

const BUTTONS = [
  { action: 'shortlist', label: 'Shortlist', icon: Star, variant: 'primary' },
  { action: 'skip', label: 'Skip', icon: SkipForward, variant: 'secondary' },
  { action: 'clear', label: 'Clear shortlist', icon: StarOff, variant: 'ghost' },
  { action: 'approve', label: 'Approve', icon: Check, variant: 'secondary' },
  { action: 'reject', label: 'Reject', icon: X, variant: 'ghost' },
];

/** Actions on the people you ticked. Gated or rejected people are left out by the server, which says why. */
export function BulkActionBar({ count, busy, onAction, onClear }) {
  if (!count) return null;
  const tooMany = count > BULK_MAX;
  return (
    <div role="toolbar" aria-label="Bulk actions" className="sticky top-0 z-10 flex flex-col gap-2 border-b border-zinc-200 bg-indigo-50/95 px-5 py-2.5 backdrop-blur sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-indigo-500/10">
      <p className="text-sm">
        <span className="font-semibold">{count}</span> selected
        {tooMany && <span className="text-amber-700 dark:text-amber-400"> · up to {BULK_MAX} at a time</span>}
        <button type="button" onClick={onClear} className="ml-2 text-xs text-indigo-600 hover:underline dark:text-indigo-400">
          Clear selection
        </button>
      </p>
      <div className="flex flex-wrap gap-1.5">
        {BUTTONS.map((b) => (
          <Button key={b.action} size="sm" variant={b.variant} icon={b.icon} loading={busy === b.action} disabled={!!busy || tooMany} onClick={() => onAction(b.action)}>
            {b.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** What the last bulk action did: how many changed, and each skipped person with the server's reason. */
export function BulkResult({ result, byId, onDismiss }) {
  if (!result) return null;
  const skips = describeSkips(result.skipped, byId);
  return (
    <div role="status" className="border-b border-zinc-200 px-5 py-3 text-sm dark:border-zinc-800">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-1.5">
          <CheckCircle2 className="size-4 text-emerald-600" aria-hidden="true" /> {result.message}
        </p>
        <button type="button" onClick={onDismiss} className="text-xs text-zinc-500 hover:underline">
          Dismiss
        </button>
      </div>
      {skips.length > 0 && (
        <div className="mt-2">
          <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
            <AlertTriangle className="size-3.5" aria-hidden="true" /> Skipped — open each one to review it individually:
          </p>
          <ul className="mt-1 space-y-0.5 pl-5 text-xs text-zinc-600 dark:text-zinc-400" aria-label="Skipped people">
            {skips.map((s) => (
              <li key={s.contact_id}>
                <span className="font-medium text-zinc-800 dark:text-zinc-200">{s.name}</span>: {s.reasons.join(', ')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
