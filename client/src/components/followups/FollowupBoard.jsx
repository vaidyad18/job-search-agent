import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AlarmClock, CalendarClock, CheckCheck, ExternalLink, History, Pencil, RotateCcw, SkipForward } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, Skeleton } from '../ui/index.jsx';
import ScheduleDialog from './ScheduleDialog.jsx';
import { followupsApi } from '../../api/followups.js';
import { useToast } from '../../context/ToastContext.jsx';
import { FOLLOWUPS_CHANGED, SECTIONS, SNOOZE_CHOICES, browserTimeZone, formatDue, kindLabel, mergeFollowups, notifyFollowupsChanged, relativeDue } from '../../lib/followups.js';
import { cn } from '../../lib/cn.js';
import { closedByReply, followupStatusLabel } from '../../lib/replies.js';

/**
 * M8.2 follow-up board: Overdue, Today, Upcoming, Completed and Skipped, with counts, quick actions and "Load more".
 * Reminders only: nothing is sent from here. `onOpen(id)` opens the existing editor (write, approve, send after you
 * confirm). `filters` = { contact_id, job_id, channel }.
 */
export default function FollowupBoard({ initialSection = 'overdue', filters = {}, onOpen, onSectionChange, api = followupsApi }) {
  const toast = useToast();
  const tz = browserTimeZone();
  const [section, setSection] = useState(initialSection);
  const [state, setState] = useState({ items: [], counts: null, cursor: null, loading: true, loadingMore: false, error: null, moreError: null });
  const [busyId, setBusyId] = useState(null);
  const [dialog, setDialog] = useState(null); // { mode: 'reschedule' | 'reopen', item }
  const seq = useRef(0);
  const key = JSON.stringify(filters);

  const load = useCallback(async () => {
    const id = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null, moreError: null }));
    try {
      const [page, counts] = await Promise.all([api.section({ section, tz, ...filters }), api.summary({ tz, contact_id: filters.contact_id, job_id: filters.job_id })]);
      if (id === seq.current) setState((s) => ({ ...s, items: page.items, cursor: page.next_cursor, counts, loading: false }));
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, loading: false, error }));
    }
  }, [api, section, tz, key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load();
    const refresh = () => load();
    window.addEventListener(FOLLOWUPS_CHANGED, refresh);
    window.addEventListener('focus', refresh); // due status is worked out when you come back to the page
    return () => {
      window.removeEventListener(FOLLOWUPS_CHANGED, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [load]);

  async function loadMore() {
    const id = seq.current;
    setState((s) => ({ ...s, loadingMore: true, moreError: null }));
    try {
      const page = await api.section({ section, tz, ...filters, cursor: state.cursor });
      if (id === seq.current) setState((s) => ({ ...s, items: mergeFollowups(s.items, page), cursor: page.next_cursor, loadingMore: false }));
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, loadingMore: false, moreError: error }));
    }
  }

  async function act(item, fn, message) {
    setBusyId(item.id);
    try {
      await fn();
      toast.success(message);
      notifyFollowupsChanged(); // reloads this board and the badge
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyId(null);
    }
  }

  const actions = {
    complete: (f) => act(f, () => api.mark(f.id, 'completed'), 'Marked complete'),
    skip: (f) => act(f, () => api.mark(f.id, 'skipped'), 'Skipped. No more automatic follow-ups for this conversation.'),
    snooze: (f, days) => act(f, () => api.snooze(f.id, { days }, tz), `Snoozed for ${days === 7 ? 'a week' : `${days} day${days === 1 ? '' : 's'}`}`),
    reschedule: (f) => setDialog({ mode: 'reschedule', item: f }),
    reopen: (f) => setDialog({ mode: 'reopen', item: f }),
    open: (f) => onOpen?.(f.id),
  };

  function choose(id) {
    setSection(id);
    onSectionChange?.(id);
  }

  return (
    <>
      <FollowupBoardView {...state} section={section} onSection={choose} onRetry={load} onLoadMore={loadMore} actions={actions} busyId={busyId} />
      <ScheduleDialog
        open={!!dialog}
        onClose={() => setDialog(null)}
        title={dialog?.mode === 'reopen' ? 'Reopen follow-up' : 'Reschedule follow-up'}
        initial={dialog?.item?.due_at}
        confirmLabel={dialog?.mode === 'reopen' ? 'Reopen' : 'Reschedule'}
        onConfirm={async (iso) => {
          const f = dialog.item;
          if (dialog.mode === 'reopen') await api.reopen(f.id, iso, tz);
          else await api.reschedule(f.id, iso, tz);
          toast.success(dialog.mode === 'reopen' ? 'Reopened' : 'Rescheduled');
          notifyFollowupsChanged();
        }}
      />
    </>
  );
}

/** Presentational board (no data loading), so each state can be rendered and tested on its own. */
export function FollowupBoardView({ section = 'overdue', counts = null, items = [], cursor = null, loading = false, loadingMore = false, error = null, moreError = null, onSection, onRetry, onLoadMore, actions = {}, busyId = null, now }) {
  const current = SECTIONS.find((s) => s.id === section) || SECTIONS[0];
  return (
    <div>
      <div className="flex gap-1 overflow-x-auto border-b border-zinc-200 px-3 dark:border-zinc-800" role="tablist" aria-label="Follow-up sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            role="tab"
            aria-selected={section === s.id}
            onClick={() => onSection?.(s.id)}
            className={cn('-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm', section === s.id ? 'border-indigo-600 font-medium text-zinc-900 dark:border-indigo-400 dark:text-white' : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200')}
          >
            {s.label}
            {counts && <span className={cn('rounded-full px-1.5 text-xs', counts[s.id] > 0 && ['overdue', 'today'].includes(s.id) ? (s.id === 'overdue' ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300') : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300')}>{counts[s.id] ?? 0}</span>}
          </button>
        ))}
      </div>
      {loading && items.length === 0 ? (
        <div className="space-y-3 p-5" role="status" aria-label="Loading follow-ups">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : error ? (
        <ErrorState error={{ message: 'Couldn’t load your follow-ups.' }} onRetry={onRetry} />
      ) : items.length === 0 ? (
        <EmptyState icon={CalendarClock} title={`${current.label}: nothing here`} description={current.empty} />
      ) : (
        <>
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {items.map((f) => (
              <FollowupRow key={f.id} f={f} section={section} actions={actions} busy={busyId === f.id} now={now} />
            ))}
          </ul>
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
    </div>
  );
}

export function FollowupRow({ f, section, actions = {}, busy = false, now }) {
  const open = ['overdue', 'today', 'upcoming'].includes(section) || ['pending', 'drafted', 'approved'].includes(f.status);
  const done = !open;
  return (
    <li className={cn('flex flex-col gap-3 px-5 py-3 sm:flex-row sm:items-start sm:justify-between', f.overdue && 'bg-red-50/60 dark:bg-red-500/5')}>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <Link to={`/contacts/${f.contact_id}`} className="font-medium hover:underline">
            {f.contact_name}
          </Link>
          <span className="text-zinc-500">{f.company}</span>
          <Badge tone={closedByReply(f) || f.status === 'sent' || f.status === 'completed' ? 'green' : f.status === 'approved' ? 'indigo' : f.status === 'drafted' ? 'blue' : 'gray'}>{followupStatusLabel(f)}</Badge>
          {f.outreach_status === 'replied' && <Badge tone="green">Replied{f.replied_at ? ` ${formatDue(f.replied_at)}` : ''}</Badge>}
          {f.contact_rejected && <Badge tone="amber">Contact rejected</Badge>}
        </div>
        <div className="text-xs text-zinc-500">
          <Link to={`/jobs/${f.job.id}`} className="hover:underline">
            {f.job.title}
          </Link>{' '}
          · {kindLabel(f)}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-xs">
          {open ? (
            <>
              <time dateTime={f.due_at} className={f.overdue ? 'font-medium text-red-600 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-300'}>
                {formatDue(f.due_at)}
              </time>
              <span className={f.overdue ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}>({relativeDue(f.due_at, now)})</span>
            </>
          ) : (
            <span className="text-zinc-500">
              {closedByReply(f) ? 'Closed by reply' : f.status === 'skipped' ? 'Skipped' : 'Done'} {f.completed_at ? formatDue(f.completed_at) : ''}
            </span>
          )}
          <span className="text-zinc-400" aria-hidden="true">
            ·
          </span>
          <span className="text-zinc-500">Last interaction: {f.last_interaction_at ? formatDue(f.last_interaction_at) : 'none yet'}</span>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        {open && (
          <>
            <Button size="sm" variant="secondary" icon={Pencil} onClick={() => actions.open?.(f)} disabled={busy}>
              Open
            </Button>
            <Button size="sm" variant="ghost" icon={CheckCheck} onClick={() => actions.complete?.(f)} disabled={busy} title="You followed up some other way">
              Complete
            </Button>
            <details className="relative">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800">
                <AlarmClock className="size-4" /> Snooze
              </summary>
              <div className="absolute right-0 z-10 mt-1 w-32 rounded-md border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                {SNOOZE_CHOICES.map((c) => (
                  <button key={c.days} type="button" disabled={busy} onClick={(e) => { e.currentTarget.closest('details')?.removeAttribute('open'); actions.snooze?.(f, c.days); }} className="block w-full rounded px-2 py-1.5 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    {c.label}
                  </button>
                ))}
              </div>
            </details>
            <Button size="sm" variant="ghost" icon={CalendarClock} onClick={() => actions.reschedule?.(f)} disabled={busy}>
              Reschedule
            </Button>
            <Button size="sm" variant="ghost" icon={SkipForward} onClick={() => actions.skip?.(f)} disabled={busy}>
              Skip
            </Button>
          </>
        )}
        {/* A follow-up closed by a reply stays closed while the conversation is replied (the server refuses it too). */}
        {done && f.status !== 'sent' && !(closedByReply(f) && f.outreach_status === 'replied') && (
          <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => actions.reopen?.(f)} disabled={busy}>
            Reopen
          </Button>
        )}
        <Link to={`/contacts/${f.contact_id}#outreach-history`} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800" title="Open outreach history">
          <History className="size-3.5" /> History
        </Link>
        <Link to={`/jobs/${f.job.id}`} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800" title="Open job">
          <ExternalLink className="size-3.5" /> Job
        </Link>
      </div>
    </li>
  );
}
