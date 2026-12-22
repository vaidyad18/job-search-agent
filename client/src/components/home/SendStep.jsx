import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, ArrowLeft, CheckCircle2, CircleDashed, Loader2, Mail, Send, XCircle } from 'lucide-react';
import { Button, EmptyState, ErrorState, Skeleton } from '../ui/index.jsx';
import Modal from '../shared/Modal.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { campaignsApi } from '../../api/campaigns.js';
import { gmailApi } from '../../api/gmail.js';
import { panelUrl } from '../layout/navigation.js';
import { remainingToday, sendBlocker, sendableDrafts, unsentDrafts } from '../../lib/outreachFlow.js';
import NeedsCheck from '../contacts/NeedsCheck.jsx';
import { cn } from '../../lib/cn.js';

const RESULT = {
  queued: { icon: CircleDashed, cls: 'text-zinc-400', label: 'Waiting' },
  sending: { icon: Loader2, cls: 'animate-spin text-indigo-500', label: 'Sending…' },
  sent: { icon: CheckCircle2, cls: 'text-emerald-600', label: 'Sent' },
  error: { icon: XCircle, cls: 'text-red-600', label: 'Not sent' },
  skipped: { icon: CircleDashed, cls: 'text-zinc-400', label: 'Not sent (stopped)' },
};

/**
 * Step 4: send only the approved emails the user ticks, after an explicit confirmation listing every recipient.
 * Emails go one at a time through the existing guarded path (POST /jobs/:id/campaign/start with one outreach id and its
 * confirmed address): the server re-checks eligibility, the daily limit and idempotency, so a retry can never double-send.
 */
export default function SendStep({ jobId, onBack, onPeople, onDone }) {
  const state = useAsync(async () => {
    const [view, gmail] = await Promise.all([campaignsApi.get(jobId), gmailApi.status()]);
    return { view, gmail };
  }, [jobId]);
  const [unticked, setUnticked] = useState(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [results, setResults] = useState(null); // outreach id → { status, error }
  const [sending, setSending] = useState(false);
  const lock = useRef(false);

  if (state.loading && !state.data) return <Skeleton className="h-80 rounded-2xl" />;
  if (state.error && !state.data) return <ErrorState error={state.error} onRetry={state.reload} />;

  const { view, gmail } = state.data;
  // While/after sending, keep the list fixed to what was confirmed (sent rows leave unsentDrafts on reload).
  const drafts = results ? Object.keys(results).map((id) => results[id].draft) : sendableDrafts(unsentDrafts(view));
  const chosen = drafts.filter((d) => !unticked.has(d.outreach.id));
  const blocker = results ? null : sendBlocker({ gmail, count: chosen.length });
  const left = remainingToday(gmail);
  const done = results && !sending;
  const counts = results ? Object.values(results).reduce((a, r) => ((a[r.status] = (a[r.status] || 0) + 1), a), {}) : {};

  async function sendAll() {
    if (lock.current) return; // no double submits
    lock.current = true;
    setConfirming(false);
    setSending(true);
    const list = chosen;
    const r = Object.fromEntries(list.map((d) => [d.outreach.id, { status: 'queued', draft: d }]));
    setResults({ ...r });
    let stop = false;
    for (const d of list) {
      const id = d.outreach.id;
      if (stop) {
        r[id] = { ...r[id], status: 'skipped' };
        setResults({ ...r });
        continue;
      }
      r[id] = { ...r[id], status: 'sending' };
      setResults({ ...r });
      try {
        const res = await campaignsApi.start(jobId, { send_email_outreach_ids: [id], confirm_recipients: [d.to] });
        const s = res.sends?.find((x) => x.outreach_id === id);
        r[id] = s?.status === 'sent' ? { ...r[id], status: 'sent' } : { ...r[id], status: 'error', error: s?.error || 'Not sent' };
        if (s?.code === 'DAILY_LIMIT_REACHED' || s?.code === 'GMAIL_NOT_CONNECTED' || s?.code === 'EMAIL_SENDING_DISABLED') stop = true;
      } catch (err) {
        r[id] = { ...r[id], status: 'error', error: err.message };
        if (err.code === 'DAILY_LIMIT_REACHED' || err.code === 'EMAIL_SENDING_DISABLED') stop = true;
      }
      setResults({ ...r });
    }
    setSending(false);
    lock.current = false;
    try {
      const gmailNow = await gmailApi.status();
      state.setData((dt) => ({ ...dt, gmail: gmailNow }));
    } catch {
      /* status refresh is best-effort */
    }
  }

  return (
    <div>
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">{done ? 'Done' : 'Send emails'}</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          {done
            ? `${counts.sent || 0} sent${counts.error ? ` · ${counts.error} failed` : ''}${counts.skipped ? ` · ${counts.skipped} not attempted` : ''}. Sent emails and follow-ups are tracked on the dashboard.`
            : 'Only the approved emails you tick are sent, from your Gmail, one at a time.'}
        </p>
      </div>

      <section aria-label="Gmail" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm dark:border-zinc-800 dark:bg-zinc-900">
        {gmail.connected ? (
          <>
            <span className="flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
              <Mail className="size-4 text-zinc-400" aria-hidden="true" /> From <span className="font-medium">{gmail.account_email}</span>
            </span>
            <span className={cn('text-xs', left === 0 ? 'text-red-600' : 'text-zinc-500')}>
              {gmail.sent_today} of {gmail.daily_limit} sent today{left != null && ` · ${left} left`}
            </span>
          </>
        ) : (
          <>
            <span className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="size-4" aria-hidden="true" /> Gmail isn't connected.
            </span>
            <Link to={panelUrl('settings')} className="text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              Connect Gmail
            </Link>
          </>
        )}
      </section>

      {drafts.length ? (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {drafts.map((d) => {
            const id = d.outreach.id;
            const res = results?.[id];
            const R = res && RESULT[res.status];
            return (
              <li key={id} className="flex gap-3 px-5 py-4">
                <div className="pt-0.5">
                  {R ? (
                    <R.icon className={cn('size-4', R.cls)} aria-label={R.label} />
                  ) : (
                    <input type="checkbox" aria-label={`Send to ${d.name}`} className="size-4 accent-indigo-600" checked={!unticked.has(id)} onChange={() => setUnticked((s) => (s.has(id) ? (s.delete(id), new Set(s)) : new Set(s).add(id)))} />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                    <span className="font-medium text-zinc-900 dark:text-white">
                      {d.name} <span className="font-normal text-zinc-500">&lt;{d.to}&gt;</span>
                    </span>
                    {R && <span className={cn('text-xs', res.status === 'error' ? 'text-red-600' : res.status === 'sent' ? 'text-emerald-600' : 'text-zinc-500')}>{R.label}</span>}
                  </p>
                  <NeedsCheck check={d.needsCheck} className="mt-1" />
                  <p className="mt-0.5 truncate text-sm text-zinc-700 dark:text-zinc-300">{d.outreach.subject}</p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-zinc-500">{d.outreach.body}</p>
                  {res?.error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{res.error}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <EmptyState icon={Send} title="Nothing approved to send" description="Approve at least one email in the review step." />
        </div>
      )}

      <div className="sticky bottom-0 z-10 mt-6 flex flex-col-reverse gap-2 border-t border-zinc-200 bg-zinc-50/95 py-3 backdrop-blur sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-zinc-950/90">
        <Button variant="ghost" icon={ArrowLeft} onClick={done ? onPeople : onBack} disabled={sending}>
          {done ? 'Back to people' : 'Back to drafts'}
        </Button>
        {done ? (
          <Button onClick={onDone}>Go to dashboard</Button>
        ) : (
          <div className="flex flex-col items-stretch gap-1 sm:items-end">
            <Button icon={Send} disabled={!!blocker || sending} loading={sending} onClick={() => setConfirming(true)}>
              {sending ? 'Sending…' : `Send ${chosen.length} email${chosen.length === 1 ? '' : 's'}`}
            </Button>
            {blocker && <span className="text-xs text-amber-700 dark:text-amber-400">{blocker}</span>}
          </div>
        )}
      </div>

      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Send ${chosen.length} email${chosen.length === 1 ? '' : 's'}?`}
        description={`From ${gmail.account_email}. Each address below gets its own email. This can't be undone.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button icon={Send} onClick={sendAll}>
              Send now
            </Button>
          </>
        }
      >
        <ul className="max-h-64 space-y-1.5 overflow-y-auto text-sm">
          {chosen.map((d) => (
            <li key={d.outreach.id} className="flex justify-between gap-3">
              <span className="flex items-center gap-1.5 font-medium">
                {d.name} <NeedsCheck check={d.needsCheck} compact />
              </span>
              <span className="truncate text-zinc-500">{d.to}</span>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  );
}
