import { AlertTriangle } from 'lucide-react';
import { cn } from '../../lib/cn.js';

/**
 * M7.7 stale-approval warning. Someone approved or shortlisted earlier whose identity or employment has since changed
 * (weak identity, may have left, left). Information only: it never blocks drafting or sending and never revokes an
 * approval. The usual approval, email-trust and sendability checks still apply.
 * `check` is the server's needs_check: { reasons, messages } or null.
 */
export default function NeedsCheck({ check, compact = false, className }) {
  if (!check?.messages?.length) return null;
  const text = check.messages.join('; ');
  if (compact)
    return (
      <span title={`${text}. Check before you send; nothing is blocked.`} className={cn('inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300', className)}>
        <AlertTriangle className="size-3" aria-hidden="true" /> Needs a check
      </span>
    );
  return (
    <p role="note" className={cn('flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300', className)}>
      <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      <span>
        <span className="font-semibold">Needs a check:</span> {text}. This changed after they were approved. Check before you send; nothing is blocked.
      </span>
    </p>
  );
}
