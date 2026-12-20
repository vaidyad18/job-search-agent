import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ChevronLeft, ChevronRight, Plus, Radar, Rss } from 'lucide-react';
import DiscoveryStrip from '../components/discovery/DiscoveryStrip.jsx';
import PageHeader from '../components/layout/PageHeader.jsx';
import { Button, EmptyState, ErrorState, Skeleton } from '../components/ui/index.jsx';
import FeedFilters from '../components/feed/FeedFilters.jsx';
import JobCard from '../components/feed/JobCard.jsx';
import JobDetailsPanel from '../components/feed/JobDetailsPanel.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { useDebounced } from '../hooks/useDebounced.js';
import { useToast } from '../context/ToastContext.jsx';
import { jobFeedApi } from '../api/jobFeed.js';
import { cn } from '../lib/cn.js';
import { EMPTY_FILTERS, FEED_VIEWS, PAGE_SIZE, actionMessage, applyFeedUpdate, feedErrorMessage, feedParams, hasActiveFilters } from '../lib/jobFeed.js';

/** View tabs with counts. */
export function FeedTabs({ view, counts, onChange }) {
  const count = (v) => (v.value === 'active' ? (counts?.new ?? 0) + (counts?.saved ?? 0) : (counts?.[v.value] ?? 0));
  return (
    <div role="tablist" aria-label="Job feed views" className="flex flex-wrap gap-1 rounded-full bg-zinc-100 p-1 dark:bg-zinc-800">
      {FEED_VIEWS.map((v) => (
        <button
          key={v.value}
          role="tab"
          aria-selected={view === v.value}
          onClick={() => onChange(v.value)}
          className={cn('rounded-full px-3 py-1.5 text-sm font-medium transition-colors', view === v.value ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-900 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400')}
        >
          {v.label} <span className="ml-0.5 text-xs text-zinc-400">{count(v)}</span>
        </button>
      ))}
    </div>
  );
}

/** Loading, error and empty states plus the list itself (presentational, so each state is easy to check). */
export function FeedResults({ state, view, filtered, busy, onAction, onOpen }) {
  if (state.loading && state.data === undefined) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading jobs">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-36 w-full rounded-xl" />
        ))}
      </div>
    );
  }
  if (state.error && state.data === undefined) return <ErrorState error={{ message: feedErrorMessage(state.error) }} onRetry={state.reload} />;
  const items = state.data?.items ?? [];
  if (!items.length) {
    if (filtered) return <EmptyState icon={Rss} title="No jobs match these filters" description="Try a different search, or clear the filters." />;
    if (view === 'dismissed') return <EmptyState icon={Rss} title="No dismissed jobs" description="Jobs you dismiss are kept here, so the same posting never comes back as new." />;
    if (view === 'saved') return <EmptyState icon={Rss} title="No saved jobs yet" description="Save jobs from your feed to shortlist them." />;
    return (
      <EmptyState
        icon={Rss}
        title="Your job feed is empty"
        description="Add a job by pasting its URL. Details are extracted automatically, and you can review or correct them before saving."
        action={
          <Link to="/feed/new">
            <Button icon={Plus}>Add a job</Button>
          </Link>
        }
      />
    );
  }
  return (
    <div className="space-y-3">
      {items.map((job) => (
        <JobCard key={job.id} job={job} busy={busy?.id === job.id ? busy.action : null} onAction={onAction} onOpen={onOpen} />
      ))}
    </div>
  );
}

export default function JobFeedPage() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState('active');
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [busy, setBusy] = useState(null); // { id, action }
  const search = useDebounced(filters.search);
  const location = useDebounced(filters.location);
  const query = feedParams({ view, page, filters: { ...filters, search, location } });
  const state = useAsync(() => jobFeedApi.list(query), [JSON.stringify(query)]);
  const openId = Number(params.get('job')) || null;

  // A page emptied by actions (e.g. dismissing its last job) refills from the server, or steps back if it is now
  // past the last page.
  const { data: current, reload } = state;
  useEffect(() => {
    if (!current || current.items.length || current.total === 0 || state.loading) return;
    if (page > Math.ceil(current.total / PAGE_SIZE)) setPage((p) => Math.max(1, p - 1));
    else reload();
  }, [current, page, reload, state.loading]);

  const changeFilters = (next) => (setFilters(next), setPage(1));
  const changeView = (v) => (setView(v), setPage(1));
  const open = (job) => setParams((p) => (p.set('job', String(job.id)), p));
  const close = () => setParams((p) => (p.delete('job'), p));

  async function onAction(job, action) {
    setBusy({ id: job.id, action });
    try {
      const updated = await jobFeedApi.action(job.id, action);
      state.setData((d) => applyFeedUpdate(d, updated, view));
      toast.success(actionMessage(action));
    } catch (err) {
      toast.error(feedErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const data = state.data;
  return (
    <>
      <PageHeader
        title="Job Feed"
        description="Review, save, dismiss and track job opportunities in one place."
        actions={
          <>
            <Link to="/feed/discovery">
              <Button variant="secondary" icon={Radar}>
                Discovery
              </Button>
            </Link>
            <Link to="/feed/new">
              <Button icon={Plus}>Add job</Button>
            </Link>
          </>
        }
      />
      <div className="space-y-4">
        <DiscoveryStrip />
        <FeedTabs view={view} counts={data?.counts} onChange={changeView} />
        <FeedFilters filters={filters} onChange={changeFilters} />
        {data && data.total > 0 && (
          <p className="text-sm text-zinc-500" aria-live="polite">
            {data.total} job{data.total === 1 ? '' : 's'}
            {state.loading && ' · updating…'}
          </p>
        )}
        <FeedResults state={state} view={view} filtered={hasActiveFilters(filters)} busy={busy} onAction={onAction} onOpen={open} />
        {data && data.pages > 1 && (
          <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
            <Button variant="secondary" size="sm" icon={ChevronLeft} disabled={page <= 1 || state.loading} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <span className="text-sm text-zinc-500">
              Page {data.page} of {data.pages}
            </span>
            <Button variant="secondary" size="sm" disabled={page >= data.pages || state.loading} onClick={() => setPage((p) => p + 1)}>
              Next <ChevronRight className="size-4" />
            </Button>
          </nav>
        )}
      </div>
      {openId && (
        <JobDetailsPanel
          key={openId}
          jobId={openId}
          discovery={data?.items?.find((i) => i.id === openId)?.discovery ?? null}
          onClose={close}
          onChanged={(updated, extra) => state.setData((d) => applyFeedUpdate(d, updated, view, extra))}
          onDeleted={() => {
            close();
            state.reload();
          }}
        />
      )}
    </>
  );
}
