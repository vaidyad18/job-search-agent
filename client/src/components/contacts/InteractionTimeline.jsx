import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { History } from 'lucide-react';
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Skeleton } from '../ui/index.jsx';
import { timelineApi } from '../../api/timeline.js';
import { STATUS_LABELS, channelDisplay, dayLabel, groupByDay, iconFor, jobFilterOptions, mergePages, noteText, outcomeDisplay, timeLabel } from '../../lib/timeline.js';

/**
 * M8.1 "Outreach history" card on the contact page: a newest-first, day-grouped list of what happened with this
 * person, across jobs. Read-only. Entries carry labels, times, channels, outcomes and your own notes, never message
 * bodies, subjects or recipient addresses.
 */
export default function InteractionTimeline({ contactId, api = timelineApi }) {
  const [jobId, setJobId] = useState('');
  const [state, setState] = useState({ items: [], summary: [], cursor: null, loading: true, loadingMore: false, error: null, moreError: null });
  const seq = useRef(0);

  const load = useCallback(async () => {
    const id = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null, moreError: null }));
    try {
      const page = await api.forContact(contactId, { job_id: jobId || undefined });
      if (id !== seq.current) return;
      setState((s) => ({ ...s, items: page.items, summary: jobId ? s.summary : page.summary, cursor: page.next_cursor, loading: false }));
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, loading: false, error }));
    }
  }, [api, contactId, jobId]);

  useEffect(() => {
    load();
  }, [load]);

  async function loadMore() {
    const id = seq.current;
    setState((s) => ({ ...s, loadingMore: true, moreError: null }));
    try {
      const page = await api.forContact(contactId, { job_id: jobId || undefined, cursor: state.cursor });
      if (id !== seq.current) return;
      setState((s) => ({ ...s, items: mergePages(s.items, page), cursor: page.next_cursor, loadingMore: false }));
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, loadingMore: false, moreError: error }));
    }
  }

  return <TimelineView {...state} jobId={jobId} onJobChange={setJobId} onRetry={load} onLoadMore={loadMore} />;
}

/** Presentational card (no data loading), so each state can be rendered and tested on its own. */
export function TimelineView({ items = [], summary = [], cursor = null, loading = false, loadingMore = false, error = null, moreError = null, jobId = '', onJobChange, onRetry, onLoadMore, now }) {
  const jobs = jobFilterOptions(summary);
  const filter =
    jobs.length > 0 ? (
      <label className="flex items-center gap-2 text-xs text-zinc-500">
        <span className="sr-only sm:not-sr-only">Job</span>
        <select
          value={jobId}
          onChange={(e) => onJobChange?.(e.target.value)}
          aria-label="Filter by job"
          className="max-w-[12rem] rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
        >
          <option value="">All jobs</option>
          {jobs.map((j) => (
            <option key={j.id} value={String(j.id)}>
              {j.title} · {j.company}
            </option>
          ))}
        </select>
      </label>
    ) : null;

  return (
    <Card>
      <CardHeader title="Outreach history" description="What happened with this person, newest first." action={filter} />
      {loading && items.length === 0 ? (
        <div className="space-y-3 p-5" role="status" aria-label="Loading outreach history">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex gap-3">
              <Skeleton className="size-7 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <ErrorState error={{ message: 'Couldn’t load the outreach history.' }} onRetry={onRetry} />
      ) : items.length === 0 ? (
        <EmptyState icon={History} title="No outreach yet" description={jobId ? 'Nothing recorded with this person for this job.' : 'Drafts, sends and replies with this person will show here.'} />
      ) : (
        <>
          {!jobId && <Summary summary={summary} />}
          <ol className="space-y-5 px-5 py-4">
            {groupByDay(items).map((g) => (
              <li key={g.key}>
                <h3 className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{dayLabel(g.key, now)}</h3>
                <ol className="relative space-y-3 border-l border-zinc-200 pl-5 dark:border-zinc-800">
                  {g.items.map((item) => (
                    <Entry key={item.id} item={item} />
                  ))}
                </ol>
              </li>
            ))}
          </ol>
          {(cursor || moreError) && (
            <div className="flex flex-col items-center gap-2 border-t border-zinc-100 px-5 py-3 dark:border-zinc-800">
              {moreError && <p className="text-xs text-red-600 dark:text-red-400">Couldn’t load more. Try again.</p>}
              <Button variant="secondary" size="sm" loading={loadingMore} onClick={onLoadMore}>
                Load more
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function Entry({ item }) {
  const Icon = iconFor(item.type);
  const outcome = outcomeDisplay(item.outcome);
  const channel = channelDisplay(item.channel);
  const note = noteText(item);
  return (
    <li className="relative">
      <span className="absolute top-0.5 -left-[1.95rem] flex size-6 items-center justify-center rounded-full border border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-900">
        <Icon className="size-3.5 text-zinc-500" aria-hidden="true" />
      </span>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-medium">{item.label}</span>
        {channel && <Badge tone="gray">{channel.label}</Badge>}
        {outcome && <Badge tone={outcome.tone}>{outcome.label}</Badge>}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
        <time dateTime={item.occurred_at}>{timeLabel(item.occurred_at)}</time>
        {item.job && (
          <>
            <span aria-hidden="true">·</span>
            <Link to={`/jobs/${item.job.id}`} className="truncate hover:underline">
              {item.job.title} at {item.job.company}
            </Link>
          </>
        )}
      </div>
      {note && <p className="mt-1 rounded-md bg-zinc-50 px-2.5 py-1.5 text-xs break-words text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300">“{note}”</p>}
    </li>
  );
}

function Summary({ summary }) {
  if (!summary?.length) return null;
  return (
    <ul className="divide-y divide-zinc-100 border-b border-zinc-100 dark:divide-zinc-800 dark:border-zinc-800">
      {summary.map((s) => (
        <li key={s.job.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-xs">
          <Link to={`/jobs/${s.job.id}`} className="min-w-0 truncate font-medium text-zinc-700 hover:underline dark:text-zinc-200">
            {s.job.title} <span className="font-normal text-zinc-500">at {s.job.company}</span>
          </Link>
          <span className="flex flex-wrap gap-1.5">
            {Object.entries(s.channels || {}).map(([ch, status]) => (
              <Badge key={ch} tone="gray">
                {channelDisplay(ch)?.label || ch}: {STATUS_LABELS[status] || status}
              </Badge>
            ))}
            {s.campaign_state && <Badge tone="indigo">Campaign: {String(s.campaign_state).replace(/_/g, ' ')}</Badge>}
          </span>
        </li>
      ))}
    </ul>
  );
}
