import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, ArrowRight, ChevronDown, FileText, Info, PenLine, Radar, RefreshCw, Search, Settings2, Users } from 'lucide-react';
import { Button, EmptyState, ErrorState, Skeleton } from '../ui/index.jsx';
import PeopleList from './PeopleList.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { contactsApi } from '../../api/contacts.js';
import { jobsApi } from '../../api/jobs.js';
import { campaignsApi } from '../../api/campaigns.js';
import { panelUrl } from '../layout/navigation.js';
import { aiRankAvailability, clearSearchMark, defaultDiscoverySources, markSearchStarted, peopleCounts, rankPeople, searchMaybeRunning, unavailableSources } from '../../lib/homeFlow.js';
import { MAX_BATCH, ROLE_GROUPS, filterPeople, recipientState, selectableIds, unsentDrafts } from '../../lib/outreachFlow.js';
import { cn } from '../../lib/cn.js';
import { skippedSummary } from '../../lib/contactReview.js';

const TONES = [
  { id: 'professional', label: 'Professional' },
  { id: 'friendly', label: 'Friendly' },
  { id: 'concise', label: 'Concise' },
  { id: 'enthusiastic', label: 'Enthusiastic' },
];

function Chip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'rounded-full border px-3 py-1 text-xs transition-colors',
        active ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900' : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
      )}
    >
      {children}
    </button>
  );
}

function Elapsed() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`}</span>;
}

function RowsSkeleton() {
  return (
    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
      {[0, 1, 2, 3].map((i) => (
        <li key={i} className="flex items-center gap-3 px-5 py-4">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
          <Skeleton className="hidden h-3 w-32 md:block" />
        </li>
      ))}
    </ul>
  );
}

/** Honest progress: discovery is one request, so we list what is being searched and show elapsed time — no fake per-source ticks. */
function Discovering({ labels }) {
  return (
    <div aria-busy="true" aria-live="polite">
      <div className="border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
        <p className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
          <Radar className="size-4 animate-pulse text-indigo-500" aria-hidden="true" /> Searching public sources… <span className="font-normal text-zinc-400"><Elapsed /></span>
        </p>
        {labels.length > 0 && <p className="mt-1 text-xs text-zinc-500">{labels.join(' · ')}</p>}
        <p className="mt-1 text-xs text-zinc-400">This usually takes under a minute. Nothing is sent to anyone.</p>
      </div>
      <RowsSkeleton />
    </div>
  );
}

/** After a reload during a search: the server may still be working, so say so and check back, instead of "Nobody found yet". */
function MaybeStillSearching({ since }) {
  return (
    <div aria-busy="true" aria-live="polite">
      <div className="border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
        <p className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
          <Radar className="size-4 animate-pulse text-indigo-500" aria-hidden="true" /> A search started {Math.max(0, Math.round((Date.now() - since) / 1000))}s ago may still be running
        </p>
        <p className="mt-1 text-xs text-zinc-400">The page was reloaded while searching. People will appear here when it finishes — checking every few seconds. Nothing is sent to anyone.</p>
      </div>
      <RowsSkeleton />
    </div>
  );
}

function RunSummary({ results }) {
  const [open, setOpen] = useState(false);
  if (!results?.length) return null;
  return (
    <div className="border-t border-zinc-200 px-5 py-3 text-xs dark:border-zinc-800">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
        <ChevronDown className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} /> Search details
      </button>
      {open && (
        <ul className="mt-2 space-y-2">
          {results.map((r) => (
            <li key={r.source}>
              <span className="font-medium text-zinc-700 dark:text-zinc-300">{r.label || r.source}: </span>
              <span className={r.status === 'error' ? 'text-red-600' : r.status === 'partial' ? 'text-amber-600' : 'text-zinc-500'}>
                {r.status === 'error' ? 'failed' : r.status === 'unavailable' ? 'unavailable' : `${r.found} found${r.created != null ? `, ${r.created} new` : ''}${r.status === 'partial' ? ' (partial)' : ''}`}
              </span>
              {r.notes?.length > 0 && (
                <ul className="mt-0.5 list-disc pl-4 text-zinc-500">
                  {r.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Step 2: find people for a saved job. Discovery runs automatically right after the job is confirmed (autoDiscover),
 * otherwise only when the user asks — reopening a job never re-runs it. Nothing is sent from here.
 */
export default function PeopleStep({ jobId, autoDiscover, onAutoDiscoverConsumed, onJob, onHasPeople, onDrafted }) {
  const state = useAsync(async () => {
    const [job, contacts, meta, campaign] = await Promise.all([jobsApi.get(jobId), contactsApi.forJob(jobId), contactsApi.sources(), campaignsApi.get(jobId)]);
    return { job, contacts, meta, campaign };
  }, [jobId]);
  const [filters, setFilters] = useState({ role: 'all', hasEmail: false, query: '' });
  const [selected, setSelected] = useState(() => new Set());
  const [tone, setTone] = useState('professional');
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState(null);
  const [confirmingId, setConfirmingId] = useState(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState(null);
  const [results, setResults] = useState(null);
  const started = useRef(false);
  // Set only if this tab started a search for this job moments ago and the page was then reloaded.
  const [maybeSince, setMaybeSince] = useState(() => (autoDiscover ? null : searchMaybeRunning(jobId)));

  const job = state.data?.job;
  useEffect(() => {
    if (job) onJob?.(job);
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

  async function discover(meta) {
    const sources = defaultDiscoverySources(meta);
    if (!sources.length) return setRunError({ message: 'No discovery source is available. Check Settings & integrations.' });
    setRunning(true);
    setRunError(null);
    setMaybeSince(null);
    markSearchStarted(jobId);
    try {
      const res = await contactsApi.discover(jobId, { sources, ai_rank: aiRankAvailability(meta).available, include_excluded: false });
      setResults(res.results);
      state.setData((d) => ({ ...d, contacts: res.contacts }));
      setSelected(new Set());
    } catch (err) {
      setRunError(err);
    } finally {
      clearSearchMark(jobId);
      setRunning(false);
    }
  }

  // Run once, straight after the job was confirmed on Home (guarded against StrictMode's double effects).
  useEffect(() => {
    if (!autoDiscover || !state.data || started.current) return;
    started.current = true;
    onAutoDiscoverConsumed?.();
    discover(state.data.meta);
  }, [autoDiscover, state.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // While an earlier search may still be running, re-read the people list every few seconds until someone appears.
  const peopleSoFar = state.data?.contacts.linked.length ?? 0;
  useEffect(() => {
    if (!maybeSince || !state.data) return;
    if (peopleSoFar > 0) {
      clearSearchMark(jobId);
      setMaybeSince(null);
      return;
    }
    const t = setInterval(async () => {
      if (!searchMaybeRunning(jobId)) {
        setMaybeSince(null);
        return clearInterval(t);
      }
      try {
        const contacts = await contactsApi.forJob(jobId);
        state.setData((d) => ({ ...d, contacts }));
      } catch {
        /* keep waiting; the grace period ends it */
      }
    }, 4000);
    return () => clearInterval(t);
  }, [maybeSince, peopleSoFar, jobId, !!state.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const campaignRows = useMemo(() => new Map((state.data?.campaign?.contacts || []).map((r) => [r.contact_id, r])), [state.data]);
  const stateOf = (p) => recipientState(p, campaignRows.get(p.id));
  const ranked = useMemo(() => rankPeople(state.data?.contacts.linked || []), [state.data]);
  useEffect(() => {
    onHasPeople?.(ranked.people.length > 0);
  }, [ranked.people.length]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggle(id) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** The user vouches for a publicly listed address (explicit click) — stored as "confirmed by you". */
  async function confirmEmail(p) {
    setConfirmingId(p.id);
    try {
      await contactsApi.update(p.id, { email_status: 'user_confirmed' });
      const contacts = await contactsApi.forJob(jobId);
      state.setData((d) => ({ ...d, contacts }));
    } catch (err) {
      setDraftError(err.message);
    } finally {
      setConfirmingId(null);
    }
  }

  /**
   * Draft one personalised email per selected person (nothing is sent). Picking someone marks them approved for
   * outreach; drafts are written only from your profile, the job and the contact.
   */
  async function writeEmails() {
    const ids = [...selected];
    setDrafting(true);
    setDraftError(null);
    try {
      const byId = new Map(ranked.people.map((p) => [p.id, p]));
      // M7.5: picking people is a bulk approval, so the server skips anyone with weak identity or who may have left
      // the company; approve those one at a time (with an explicit check) on the Discover page.
      const toApprove = ids.filter((id) => byId.get(id)?.review_status !== 'approved');
      let ready = ids;
      if (toApprove.length) {
        const { skipped } = await contactsApi.bulkReview(jobId, toApprove, 'approved');
        const skippedIds = new Set(skipped.map((x) => x.contact_id));
        ready = ids.filter((id) => !skippedIds.has(id));
        if (skipped.length) setDraftError(skippedSummary(skipped, byId));
      }
      if (!ready.length) return;
      const res = await campaignsApi.prepare(jobId, { contact_ids: ready, channels: { linkedin: false, email: true }, tone });
      onDrafted?.(res);
    } catch (err) {
      setDraftError(err.message);
    } finally {
      setDrafting(false);
    }
  }

  if (state.loading && !state.data)
    return (
      <section aria-busy="true" aria-label="Loading people" className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <Skeleton className="h-4 w-48" />
        </div>
        <RowsSkeleton />
      </section>
    );
  if (state.error && !state.data) return <ErrorState error={state.error} onRetry={state.reload} />;

  const { meta } = state.data;
  const { people, hidden } = ranked;
  const visible = filterPeople(people, filters);
  const eligibleVisible = selectableIds(visible, stateOf);
  const allVisibleSelected = eligibleVisible.length > 0 && eligibleVisible.every((id) => selected.has(id));
  const existingDrafts = unsentDrafts(state.data.campaign).length;
  const tooMany = selected.size > MAX_BATCH;
  const counts = peopleCounts(people);
  const labels = (meta.sources || []).filter((s) => defaultDiscoverySources(meta).includes(s.type)).map((s) => s.label);
  const missing = unavailableSources(meta);
  const pending = autoDiscover && !started.current; // about to start

  return (
    <section aria-label="People" className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <header className="flex flex-col gap-3 border-b border-zinc-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">People at {job.company_name}</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            {running || pending || maybeSince
              ? 'Engineering managers, tech leads and engineers first, then technical recruiters.'
              : counts.total
                ? `${counts.total} ${counts.total === 1 ? 'person' : 'people'} · ${counts.withEmail} with an email · ${counts.verifiedEmail} verified`
                : 'Nobody found yet.'}
          </p>
        </div>
        {!running && !pending && (
          <Button variant={maybeSince ? 'ghost' : 'secondary'} size="sm" icon={counts.total ? RefreshCw : Radar} onClick={() => discover(meta)}>
            {counts.total || maybeSince ? 'Search again' : 'Find people'}
          </Button>
        )}
      </header>

      {missing.length > 0 && !running && (
        <p className="flex items-start gap-2 border-b border-zinc-200 bg-zinc-50 px-5 py-2.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-400">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span>
            Not searched: {missing.map((s) => s.label).join(', ')} — needs a search provider.{' '}
            <Link to={panelUrl('settings')} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              <Settings2 className="mr-0.5 inline size-3" aria-hidden="true" />
              Settings
            </Link>
          </span>
        </p>
      )}

      {runError && !running && (
        <div role="alert" className="flex items-start gap-2 border-b border-zinc-200 px-5 py-3 text-sm text-red-700 dark:border-zinc-800 dark:text-red-400">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            Search failed: {runError.message}
            {counts.total > 0 && ' Showing the people found earlier.'}
          </span>
        </div>
      )}

      {running || pending ? (
        <Discovering labels={labels} />
      ) : maybeSince && !people.length ? (
        <MaybeStillSearching since={maybeSince} />
      ) : people.length ? (
        <>
          <div className="flex flex-col gap-3 border-b border-zinc-200 px-5 py-3 lg:flex-row lg:items-center lg:justify-between dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-1.5">
              {ROLE_GROUPS.map((g) => (
                <Chip key={g.id} active={filters.role === g.id} onClick={() => setFilters((f) => ({ ...f, role: g.id }))}>
                  {g.label}
                </Chip>
              ))}
              <span className="mx-1 h-4 border-l border-zinc-200 dark:border-zinc-700" aria-hidden="true" />
              <Chip active={filters.hasEmail} onClick={() => setFilters((f) => ({ ...f, hasEmail: !f.hasEmail }))}>
                Has email
              </Chip>
            </div>
            <label className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2.5 lg:w-56 dark:border-zinc-700">
              <Search className="size-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
              <span className="sr-only">Search people</span>
              <input
                type="search"
                value={filters.query}
                onChange={(e) => setFilters((f) => ({ ...f, query: e.target.value }))}
                placeholder="Search name, title, email"
                className="h-8 w-full bg-transparent text-xs focus:outline-none"
              />
            </label>
          </div>
          <div className="flex items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50/70 px-5 py-2 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/30 dark:text-zinc-400">
            <label className={cn('inline-flex items-center gap-2', !eligibleVisible.length && 'opacity-50')}>
              <input
                type="checkbox"
                className="size-4 rounded accent-indigo-600"
                disabled={!eligibleVisible.length}
                checked={allVisibleSelected}
                onChange={() =>
                  setSelected((cur) => {
                    const next = new Set(cur);
                    for (const id of eligibleVisible) allVisibleSelected ? next.delete(id) : next.add(id);
                    return next;
                  })
                }
              />
              Select all with an eligible email ({eligibleVisible.length})
            </label>
            <span>
              {visible.length} of {people.length} shown
            </span>
          </div>
          {visible.length ? (
            <PeopleList
              people={visible}
              company={job.company_name}
              selection={{ isSelected: (id) => selected.has(id), toggle, stateOf, onConfirmEmail: confirmEmail, confirmingId }}
            />
          ) : (
            <p className="px-5 py-10 text-center text-sm text-zinc-500">No one matches these filters.</p>
          )}
        </>
      ) : (
        <EmptyState
          icon={Users}
          title={results ? 'No one found on public sources' : 'Find people who work here'}
          description={
            results
              ? 'Try again later, connect a search provider in Settings, or add people you know from the advanced contacts screen.'
              : 'We search public sources only — the job posting, the company website, engineering blogs, GitHub and search engines. LinkedIn itself is never accessed.'
          }
          action={
            !results && (
              <Button icon={Radar} onClick={() => discover(meta)}>
                Find people
              </Button>
            )
          }
        />
      )}

      {!running && hidden > 0 && <p className="border-t border-zinc-200 px-5 py-2.5 text-xs text-zinc-400 dark:border-zinc-800">{hidden} executive, HR or sales contact{hidden === 1 ? '' : 's'} hidden.</p>}
      {!running && <RunSummary results={results} />}

      {!running && people.length > 0 && (
        <div className="sticky bottom-0 z-10 border-t border-zinc-200 bg-white/95 px-5 py-3 backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/95">
          {draftError && (
            <p role="alert" className="mb-2 flex items-start gap-1.5 text-sm text-red-600 dark:text-red-400">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                {draftError}{' '}
                {/consent|profile/i.test(draftError) && (
                  <Link to={panelUrl(/profile/i.test(draftError) ? 'profile' : 'settings')} className="font-medium underline">
                    Open {/profile/i.test(draftError) ? 'profile' : 'settings'}
                  </Link>
                )}
              </span>
            </p>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-zinc-600 dark:text-zinc-300">
              <span className="font-semibold text-zinc-900 dark:text-white">{selected.size}</span> selected
              {tooMany && <span className="text-amber-600 dark:text-amber-400"> · up to {MAX_BATCH} at a time</span>}
              {existingDrafts > 0 && (
                <button type="button" onClick={() => onDrafted?.(null)} className="ml-3 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                  <FileText className="size-3.5" aria-hidden="true" /> {existingDrafts} draft{existingDrafts === 1 ? '' : 's'} waiting
                </button>
              )}
            </p>
            <div className="flex items-center gap-2">
              <label className="sr-only" htmlFor="draft-tone">
                Tone
              </label>
              <select id="draft-tone" value={tone} onChange={(e) => setTone(e.target.value)} disabled={drafting} className="h-9 rounded-md border border-zinc-200 bg-white px-2 text-sm dark:border-zinc-700 dark:bg-zinc-900">
                {TONES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <Button icon={PenLine} onClick={writeEmails} loading={drafting} disabled={!selected.size || tooMany}>
                {drafting ? `Writing ${selected.size} email${selected.size === 1 ? '' : 's'}…` : 'Write emails'}
                {!drafting && <ArrowRight className="size-4" />}
              </Button>
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-zinc-400">Drafts only — nothing is sent until you review and press Send. Picking someone marks them as approved for outreach.</p>
        </div>
      )}
    </section>
  );
}
