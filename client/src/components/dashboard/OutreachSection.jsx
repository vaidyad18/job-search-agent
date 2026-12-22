import { useState } from 'react';
import { Link } from 'react-router';
import { Mail } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState } from '../ui/index.jsx';
import { FilterChip, RowsSkeleton, SectionHeader } from './shared.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { systemApi } from '../../api/system.js';
import { outreachApi } from '../../api/outreach.js';
import { gmailApi } from '../../api/gmail.js';
import { formatDate } from '../../lib/format.js';
import { OUTREACH_FILTERS, STATE_LABEL, filterOutreach, followupDue, outreachCounts, outreachState } from '../../lib/dashboardFlow.js';

/** What can be done on a row. Nothing here sends an email; sending happens on Home after review and confirmation. */
function RowActions({ row, busy, onStatus, onResolve, onFollowups }) {
  const s = outreachState(row);
  if (s === 'pending')
    return (
      <Link to={`/?job=${row.job_id}&step=${row.status === 'approved' ? 'send' : 'drafts'}`} className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
        {row.status === 'approved' ? 'Review & send' : 'Review draft'}
      </Link>
    );
  if (s === 'failed')
    return (
      <Link to={`/?job=${row.job_id}&step=send`} className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
        Try again
      </Link>
    );
  if (s === 'unknown')
    return (
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" loading={busy === 'resolve-sent'} onClick={() => onResolve(row, 'sent')}>
          It's in Gmail Sent
        </Button>
        <Button size="sm" variant="ghost" loading={busy === 'resolve-not_sent'} onClick={() => onResolve(row, 'not_sent')}>
          It wasn't sent
        </Button>
      </div>
    );
  if (['sent', 'no_response'].includes(row.status))
    return (
      <div className="flex flex-wrap gap-1.5">
        {followupDue(row) && (
          <Button size="sm" onClick={onFollowups}>
            Follow up
          </Button>
        )}
        <Button size="sm" variant="secondary" loading={busy === 'replied'} onClick={() => onStatus(row, 'replied')}>
          Got a reply
        </Button>
        {row.status === 'sent' && (
          <Button size="sm" variant="ghost" loading={busy === 'no_response'} onClick={() => onStatus(row, 'no_response')}>
            No response
          </Button>
        )}
      </div>
    );
  return null;
}

/** C. Email outreach: every referral email with its stored status, filterable. */
export default function OutreachSection({ onChanged, onFollowups }) {
  const state = useAsync(() => systemApi.dashboardOutreach(), []);
  const [filter, setFilter] = useState('all');
  const [busy, setBusy] = useState({}); // row id → action
  const [error, setError] = useState(null);

  async function act(row, name, fn) {
    setBusy((b) => ({ ...b, [row.id]: name }));
    setError(null);
    try {
      await fn();
      await state.reload();
      onChanged?.();
    } catch (err) {
      setError(`${row.contact_name}: ${err.message}`);
    } finally {
      setBusy((b) => ({ ...b, [row.id]: null }));
    }
  }
  const onStatus = (row, status) => act(row, status, () => outreachApi.setStatus(row.id, status));
  const onResolve = (row, outcome) => {
    const msg = outcome === 'sent' ? `Only confirm if this email to ${row.contact_email} is in your Gmail "Sent" folder.` : `Confirm the email to ${row.contact_email} is NOT in your Gmail "Sent" folder. You can then send it again from Home.`;
    if (!window.confirm(msg)) return;
    return act(row, `resolve-${outcome}`, () => gmailApi.resolve(row.id, row.last_email_id, outcome));
  };

  const rows = state.data || [];
  const counts = outreachCounts(rows);
  const visible = filterOutreach(rows, filter);

  return (
    <>
      <SectionHeader title="Email outreach" description="Every referral email with its recipient, job and status. Replies are recorded by you." />
      {state.loading && !state.data ? (
        <RowsSkeleton label="Loading emails" />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : !rows.length ? (
        <EmptyState icon={Mail} title="No emails yet" description="Emails you draft and send from Home show up here." />
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800" role="group" aria-label="Filter emails">
            {OUTREACH_FILTERS.map((f) => (
              <FilterChip key={f.id} active={filter === f.id} count={counts[f.id]} onClick={() => setFilter(f.id)}>
                {f.label}
              </FilterChip>
            ))}
          </div>
          {error && (
            <p role="alert" className="border-b border-zinc-200 px-5 py-2.5 text-sm text-red-600 dark:border-zinc-800 dark:text-red-400">
              {error}
            </p>
          )}
          {visible.length ? (
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {visible.map((r) => {
                const s = outreachState(r);
                const [tone, label] = STATE_LABEL[s] || ['gray', s];
                const due = followupDue(r);
                return (
                  <li key={r.id} className="grid gap-2 px-5 py-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.6fr)_auto] md:items-start md:gap-6">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-zinc-900 dark:text-white">{r.contact_name}</p>
                      <p className="truncate text-xs text-zinc-500">{r.contact_email || 'No email'}</p>
                      <p className="mt-0.5 truncate text-xs text-zinc-500">
                        {r.job_title} · {r.company_name}
                      </p>
                    </div>
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={tone}>{label}</Badge>
                        {due && <Badge tone="amber">Follow-up due</Badge>}
                        <span className="text-xs text-zinc-500">
                          {r.status === 'replied' && r.replied_at ? `Reply recorded ${formatDate(r.replied_at)}` : r.sent_at ? `Sent ${formatDate(r.sent_at)}` : `Updated ${formatDate(r.updated_at)}`}
                          {r.followups_sent > 0 && ` · ${r.followups_sent} follow-up${r.followups_sent === 1 ? '' : 's'} sent`}
                        </span>
                      </p>
                      <p className="mt-1 truncate text-sm text-zinc-700 dark:text-zinc-300">{r.subject || <span className="text-zinc-400">No subject</span>}</p>
                      {s === 'failed' && r.last_send_error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{r.last_send_error}</p>}
                      {s === 'unknown' && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">We couldn't confirm whether Gmail sent this. Check your Gmail "Sent" folder — it won't be resent automatically.</p>}
                    </div>
                    <div className="md:justify-self-end">
                      <RowActions row={r} busy={busy[r.id]} onStatus={onStatus} onResolve={onResolve} onFollowups={onFollowups} />
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-5 py-10 text-center text-sm text-zinc-500">No emails match this filter.</p>
          )}
        </>
      )}
    </>
  );
}
