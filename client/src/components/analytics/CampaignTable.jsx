import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Button, ErrorState } from '../ui/index.jsx';
import { analyticsApi } from '../../api/analytics.js';
import { SORTS, rateText, pct } from '../../lib/analytics.js';
import { cn } from '../../lib/cn.js';

/** Campaign comparison (M8.4): one row per campaign, sortable, paged with the server's cursor. */
export default function CampaignTable({ figures }) {
  const [sort, setSort] = useState({ by: 'started_at', dir: 'desc' });
  const [state, setState] = useState({ items: [], next: null, loading: true, error: null, total: 0 });
  const key = JSON.stringify([figures, sort]);

  const load = async (cursor) => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const r = await analyticsApi.campaigns({ ...figures, sort: sort.by, dir: sort.dir, cursor, limit: 20 });
      setState((s) => ({ items: cursor ? [...s.items, ...r.items] : r.items, next: r.next_cursor, loading: false, error: null, total: r.total }));
    } catch (error) {
      setState((s) => ({ ...s, loading: false, error }));
    }
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const header = (id, label, right = true) => {
    const active = sort.by === id;
    const Icon = sort.dir === 'asc' ? ArrowUp : ArrowDown;
    return (
      <th scope="col" aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('px-3 py-2 font-medium', right && 'text-right')}>
        <button type="button" onClick={() => setSort({ by: id, dir: active && sort.dir === 'desc' ? 'asc' : 'desc' })} className="inline-flex items-center gap-1 hover:text-zinc-800 dark:hover:text-zinc-200">
          {label}
          {active && <Icon className="size-3" aria-hidden />}
        </button>
      </th>
    );
  };
  const label = (id) => SORTS.find((s) => s.id === id).label;

  if (state.error && !state.items.length) return <ErrorState error={state.error} onRetry={() => load()} />;
  if (!state.loading && !state.items.length) return <p className="text-xs text-zinc-500 dark:text-zinc-400">No campaigns yet.</p>;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
        <table className="w-full min-w-[44rem] text-left text-xs">
          <caption className="sr-only">Campaign comparison</caption>
          <thead className="bg-zinc-50 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Campaign
              </th>
              {header('started_at', label('started_at'), false)}
              {header('enrolled', label('enrolled'))}
              {header('emails_sent', label('emails_sent'))}
              {header('replied', label('replied'))}
              {header('reply_rate', label('reply_rate'))}
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Follow-ups done
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Active for
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {state.items.map((r) => (
              <tr key={r.campaign_id}>
                <th scope="row" className="px-3 py-2 font-normal">
                  <Link to={`/jobs/${r.job.id}/campaign`} className="font-medium text-zinc-900 hover:underline dark:text-white">
                    {r.job.title}
                  </Link>
                  <span className="block text-zinc-500 dark:text-zinc-400">
                    {r.company} · {r.status === 'active' ? 'Active' : 'Draft'}
                  </span>
                </th>
                <td className="px-3 py-2 text-zinc-600 dark:text-zinc-300">{r.started_at ? new Date(r.started_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not started'}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.enrolled}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.emails_sent}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.replied}</td>
                <td className="px-3 py-2 text-right tabular-nums">{rateText(r.reply_rate, r.reply_rate_hidden)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {r.followups_done}
                  {r.followup_completion_rate != null && <span className="text-zinc-500 dark:text-zinc-400"> · {pct(r.followup_completion_rate)}</span>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{r.duration_days == null ? '—' : `${r.duration_days} d`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
        <span>
          {state.items.length} of {state.total}
        </span>
        {state.next && (
          <Button variant="secondary" size="sm" loading={state.loading} onClick={() => load(state.next)}>
            Show more
          </Button>
        )}
      </div>
    </div>
  );
}
