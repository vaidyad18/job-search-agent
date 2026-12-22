import { useState } from 'react';
import { Info, MessageSquareReply } from 'lucide-react';
import { Button, EmptyState, ErrorState } from '../ui/index.jsx';
import { RowsSkeleton, SectionHeader } from './shared.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { systemApi } from '../../api/system.js';
import { outreachApi } from '../../api/outreach.js';
import { formatDate } from '../../lib/format.js';
import { awaitingReply, repliedRows } from '../../lib/dashboardFlow.js';

function Row({ r, children, meta }) {
  return (
    <li className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-zinc-900 dark:text-white">
          {r.contact_name} <span className="font-normal text-zinc-500">· {r.contact_email}</span>
        </p>
        <p className="truncate text-xs text-zinc-500">
          {r.job_title} at {r.company_name} · {meta}
        </p>
      </div>
      {children}
    </li>
  );
}

/**
 * E. Replies. Gmail is connected with permission to send only, so replies are never detected or assumed here:
 * they are what you record. Recording a reply stops the follow-ups for that email.
 */
export default function RepliesSection({ onChanged }) {
  const state = useAsync(() => systemApi.dashboardOutreach(), []);
  const [busy, setBusy] = useState({});
  const [error, setError] = useState(null);

  async function mark(r, status) {
    setBusy((b) => ({ ...b, [r.id]: status }));
    setError(null);
    try {
      await outreachApi.setStatus(r.id, status);
      await state.reload();
      onChanged?.();
    } catch (err) {
      setError(`${r.contact_name}: ${err.message}`);
    } finally {
      setBusy((b) => ({ ...b, [r.id]: null }));
    }
  }

  const rows = state.data || [];
  const replied = repliedRows(rows);
  const waiting = awaitingReply(rows);

  return (
    <>
      <SectionHeader title="Replies" description="Who answered, and who you're still waiting on." />
      <p className="flex items-start gap-2 border-b border-zinc-200 bg-zinc-50 px-5 py-2.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-400">
        <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />
        Replies aren't read from your inbox: Gmail is connected with permission to send only. When someone answers, record it here — that also stops their follow-ups.
      </p>
      {error && (
        <p role="alert" className="border-b border-zinc-200 px-5 py-2.5 text-sm text-red-600 dark:border-zinc-800 dark:text-red-400">
          {error}
        </p>
      )}
      {state.loading && !state.data ? (
        <RowsSkeleton label="Loading replies" />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : !replied.length && !waiting.length ? (
        <EmptyState icon={MessageSquareReply} title="No sent emails yet" description="Once you send referral emails, you can record replies here." />
      ) : (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
          <section aria-label="Replies recorded">
            <h3 className="px-5 pt-4 pb-1 text-xs font-medium text-zinc-500">Replied ({replied.length})</h3>
            {replied.length ? (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {replied.map((r) => (
                  <Row key={r.id} r={r} meta={`reply recorded ${formatDate(r.replied_at)}`} />
                ))}
              </ul>
            ) : (
              <p className="px-5 pb-4 text-sm text-zinc-500">No replies recorded yet.</p>
            )}
          </section>
          <section aria-label="Waiting for a reply">
            <h3 className="px-5 pt-4 pb-1 text-xs font-medium text-zinc-500">Waiting for a reply ({waiting.length})</h3>
            {waiting.length ? (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {waiting.map((r) => (
                  <Row key={r.id} r={r} meta={`${r.status === 'no_response' ? 'marked no response' : 'sent'} ${formatDate(r.sent_at)}`}>
                    <div className="flex shrink-0 gap-1.5">
                      <Button size="sm" variant="secondary" loading={busy[r.id] === 'replied'} onClick={() => mark(r, 'replied')}>
                        Got a reply
                      </Button>
                      {r.status === 'sent' && (
                        <Button size="sm" variant="ghost" loading={busy[r.id] === 'no_response'} onClick={() => mark(r, 'no_response')}>
                          No response
                        </Button>
                      )}
                    </div>
                  </Row>
                ))}
              </ul>
            ) : (
              <p className="px-5 pb-4 text-sm text-zinc-500">Nobody to wait on.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
