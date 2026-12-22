import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Plus, Radar, Users, Link2, RefreshCw } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Button, Card, CardHeader, EmptyState } from '../../components/ui/index.jsx';
import ContactFormModal from '../../components/shared/ContactFormModal.jsx';
import ComposeModal from '../../components/shared/ComposeModal.jsx';
import PersonReviewRow from '../../components/contacts/PersonReviewRow.jsx';
import { BulkActionBar, BulkResult } from '../../components/contacts/BulkActions.jsx';
import { useAcknowledgement } from '../../components/contacts/AcknowledgeDialog.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { contactsApi } from '../../api/contacts.js';
import { STATUS_FILTERS, statusFilter, byServerRank, toggleId, toggleAll, runBulk, setOneSelection, reviewOne, actionErrorMessage } from '../../lib/peopleReview.js';
import { jobsApi } from '../../api/jobs.js';
import { useToast } from '../../context/ToastContext.jsx';
import { cn } from '../../lib/cn.js';
import { aiRankAvailability } from '../../lib/homeFlow.js';

const ROLE_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'managers', label: 'Engineering managers', levels: ['engineering_manager', 'hiring_manager', 'engineering_director'] },
  { key: 'leads', label: 'Tech leads', levels: ['tech_lead'] },
  { key: 'senior', label: 'Senior engineers', levels: ['senior_engineer'] },
  { key: 'sde2', label: 'SDE II', levels: ['engineer_ii', 'engineer'] },
  { key: 'sde1', label: 'SDE I', levels: ['engineer_i'] },
  { key: 'recruiters', label: 'Recruiters', levels: ['recruiter', 'talent_acquisition'] },
];

function Chip({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'rounded-full border px-3 py-1 text-xs',
        active ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
      )}
    >
      {children}
    </button>
  );
}

export default function DiscoverContactsPage() {
  const { jobId } = useParams();
  const toast = useToast();
  const state = useAsync(async () => {
    const [job, contacts, meta] = await Promise.all([jobsApi.get(jobId), contactsApi.forJob(jobId), contactsApi.sources()]);
    return { job, contacts, meta };
  }, [jobId]);
  const [selected, setSelected] = useState(null);
  const [opts, setOpts] = useState({ include_excluded: false, ai_rank: false });
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);
  const [adding, setAdding] = useState(false);
  const [composing, setComposing] = useState(null);
  const [role, setRole] = useState('all');
  const [flags, setFlags] = useState({ email: false, linkedin: false, excluded: false });
  const [status, setStatus] = useState('all');
  const [checked, setChecked] = useState(() => new Set());
  const [expanded, setExpanded] = useState(() => new Set());
  const [busy, setBusy] = useState({}); // contact id → the action running for them
  const [bulkBusy, setBulkBusy] = useState(null);
  const [bulkResult, setBulkResult] = useState(null);
  const ack = useAcknowledgement();
  const setContacts = (contacts) => state.setData((d) => ({ ...d, contacts }));

  const meta = state.data?.meta;
  const sel = selected ?? meta?.sources.filter((s) => s.available && s.type !== 'web_search').map((s) => s.type) ?? [];

  async function run() {
    setRunning(true);
    try {
      const res = await contactsApi.discover(jobId, { sources: sel, ...opts });
      setResults(res.results);
      setContacts(res.contacts);
      const created = res.results.reduce((a, r) => a + (r.created || 0), 0);
      toast.success(`Discovery finished — ${created} new contact${created === 1 ? '' : 's'}, existing ones merged`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRunning(false);
    }
  }
  const refresh = async () => setContacts(await contactsApi.forJob(jobId));

  /** Run one person's action with its own spinner; the list is reloaded so rank, gating and badges stay the server's. */
  async function act(c, key, fn, success) {
    setBusy((b) => ({ ...b, [c.id]: key }));
    try {
      const done = await fn();
      if (done === null) return; // you declined the acknowledgement: nothing changed
      await refresh();
      if (success) toast.success(success);
    } catch (err) {
      toast.error(actionErrorMessage(err));
    } finally {
      setBusy((b) => ({ ...b, [c.id]: undefined }));
    }
  }
  const select = (c, selection) =>
    act(c, selection ? 'shortlist' : 'unshortlist', () => setOneSelection(contactsApi, jobId, c, selection, ack.confirm), selection ? `${c.full_name} shortlisted` : `${c.full_name} removed from the shortlist`);
  const review = (c, to) =>
    act(c, { approved: 'approve', rejected: 'reject', pending: 'restore' }[to], () => reviewOne(contactsApi, c, to, ack.confirm), `${c.full_name} ${{ approved: 'approved', rejected: 'rejected', pending: 'restored to “Needs review”' }[to]}`);
  const markEmployment = (c, to) =>
    act(c, `employment:${to || 'clear'}`, () => contactsApi.markEmployment(c.id, to), to ? `Marked ${c.full_name} as ${to === 'former' ? 'having left' : 'still working here'}` : 'Your employment mark was cleared');

  async function bulk(action) {
    setBulkBusy(action);
    try {
      const result = await runBulk(contactsApi, jobId, action, [...checked]);
      setBulkResult(result);
      await refresh();
      setChecked(new Set(result.skipped.map((x) => x.contact_id).filter((id) => byId.has(id)))); // keep the skipped ones ticked, to review one by one
      toast.success(result.skipped.length ? `${result.message}. See who was skipped and why above the list.` : result.message);
    } catch (err) {
      toast.error(actionErrorMessage(err));
    } finally {
      setBulkBusy(null);
    }
  }

  const linked = useMemo(() => byServerRank(state.data?.contacts.linked || []), [state.data]);
  const byId = useMemo(() => new Map(linked.map((c) => [c.id, c])), [linked]);
  const visible = useMemo(() => {
    const f = ROLE_FILTERS.find((x) => x.key === role);
    const st = statusFilter(status);
    return linked.filter(
      (c) => (!c.excluded || flags.excluded) && (!f.levels || f.levels.includes(c.role_level)) && (!flags.email || c.email) && (!flags.linkedin || c.linkedin_url) && st.test(c)
    );
  }, [linked, role, flags, status]);
  const visibleIds = visible.map((c) => c.id);
  const allChecked = visibleIds.length > 0 && visibleIds.every((id) => checked.has(id));

  return (
    <AsyncBoundary state={state}>
      {({ job, contacts }) => (
        <>
          <PageHeader
            title="Discover contacts"
            description={`${job.title} at ${job.company_name}`}
            actions={
              <Button icon={Plus} onClick={() => setAdding(true)}>
                Add manually
              </Button>
            }
          >
            <Link to={`/jobs/${job.id}`} className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800">
              <ArrowLeft className="size-3" /> Back to job
            </Link>
          </PageHeader>

          <div className="grid gap-6 xl:grid-cols-[1fr_18rem]">
            <div className="min-w-0 space-y-4">
              <div className="flex flex-wrap gap-1.5">
                {ROLE_FILTERS.map((f) => (
                  <Chip key={f.key} active={role === f.key} onClick={() => setRole(f.key)}>
                    {f.label}
                  </Chip>
                ))}
                <span className="mx-1 border-l border-zinc-200 dark:border-zinc-700" />
                <Chip active={flags.email} onClick={() => setFlags((s) => ({ ...s, email: !s.email }))}>
                  Email available
                </Chip>
                <Chip active={flags.linkedin} onClick={() => setFlags((s) => ({ ...s, linkedin: !s.linkedin }))}>
                  LinkedIn available
                </Chip>
                <Chip active={flags.excluded} onClick={() => setFlags((s) => ({ ...s, excluded: !s.excluded }))}>
                  Show excluded roles
                </Chip>
              </div>
              <div className="flex flex-wrap gap-1.5" aria-label="Review status">
                {STATUS_FILTERS.map((f) => (
                  <Chip key={f.key} active={status === f.key} onClick={() => setStatus(f.key)}>
                    {f.label} ({linked.filter(f.test).length})
                  </Chip>
                ))}
              </div>

              <Card>
                <CardHeader
                  title={`People for this job (${visible.length}${visible.length !== linked.length ? ` of ${linked.length}` : ''})`}
                  description="Ranked by identity first, then employment, then relevance to this job; rejected people last. Expand a person to see why. Only approved people with a verified or confirmed email can be emailed."
                />
                <BulkActionBar count={checked.size} busy={bulkBusy} onAction={bulk} onClear={() => setChecked(new Set())} />
                <BulkResult result={bulkResult} byId={byId} onDismiss={() => setBulkResult(null)} />
                {visible.length === 0 ? (
                  <EmptyState icon={Users} title={linked.length ? 'No one matches these filters' : 'No contacts yet'} description={linked.length ? 'Try another filter.' : 'Run discovery, or add people you found on LinkedIn yourself.'} />
                ) : (
                  <>
                    <label className="flex items-center gap-2 border-b border-zinc-200 px-4 py-2 text-xs text-zinc-600 sm:px-5 dark:border-zinc-800 dark:text-zinc-400">
                      <input type="checkbox" className="size-4 rounded accent-indigo-600" checked={allChecked} onChange={() => setChecked((cur) => toggleAll(cur, visibleIds))} />
                      Select all shown ({visibleIds.length})
                    </label>
                    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                      {visible.map((c) => (
                        <PersonReviewRow
                          key={c.id}
                          person={c}
                          company={job.company_name}
                          jobTitle={job.title}
                          selected={checked.has(c.id)}
                          onToggleSelect={(id) => setChecked((cur) => toggleId(cur, id))}
                          expanded={expanded.has(c.id)}
                          onToggleExpand={(id) => setExpanded((cur) => toggleId(cur, id))}
                          busy={busy[c.id]}
                          onSelection={select}
                          onReview={review}
                          onMarkEmployment={markEmployment}
                          onCompose={setComposing}
                          onUnlink={(p) => act(p, 'unlink', () => contactsApi.unlink(jobId, p.id), `${p.full_name} removed from this job`)}
                          loadContact={contactsApi.get}
                        />
                      ))}
                    </ul>
                  </>
                )}
              </Card>

              {contacts.others.length > 0 && (
                <Card>
                  <CardHeader title="Other contacts at this company" description="Saved for other jobs. Link them if they're relevant here." />
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {contacts.others.map((c) => (
                      <li key={c.id} className="flex items-center justify-between px-5 py-3 text-sm">
                        <div>
                          <Link to={`/contacts/${c.id}`} className="font-medium hover:underline">
                            {c.full_name}
                          </Link>
                          <span className="text-xs text-zinc-500"> · {c.designation || 'No designation'}</span>
                        </div>
                        <Button size="sm" variant="secondary" icon={Link2} onClick={async () => setContacts(await contactsApi.link(jobId, c.id))}>
                          Link
                        </Button>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>

            <div className="space-y-6">
              <Card className="h-fit">
                <CardHeader title="Public sources" />
                <div className="space-y-3 p-5 text-sm">
                  {meta.sources.map((s) => (
                    <label key={s.type} className={cn('flex items-start gap-2', !s.available && 'opacity-50')} title={s.available ? '' : 'Needs a search provider — see Settings'}>
                      <input type="checkbox" className="mt-1" disabled={!s.available} checked={sel.includes(s.type)} onChange={(e) => setSelected(e.target.checked ? [...sel, s.type] : sel.filter((x) => x !== s.type))} />
                      <span>
                        {s.label}
                        {!s.available && <span className="block text-xs text-zinc-500">Search provider not configured</span>}
                      </span>
                    </label>
                  ))}
                  <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1" checked={opts.ai_rank && aiRankAvailability(meta).available} disabled={!aiRankAvailability(meta).available} onChange={(e) => setOpts((o) => ({ ...o, ai_rank: e.target.checked }))} />
                      <span>
                        AI relevance ranking
                        {aiRankAvailability(meta).reason && <span className="block text-xs text-zinc-500">{aiRankAvailability(meta).reason}</span>}
                      </span>
                    </label>
                    <p className="text-xs text-zinc-500">
                      Hunter and Tomba never run during discovery: open a contact and use “Find email” (needs the provider’s consent in Settings).
                      {meta.search?.message ? ` ${meta.search.message}` : ''}
                    </p>
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1" checked={opts.include_excluded} onChange={(e) => setOpts((o) => ({ ...o, include_excluded: e.target.checked }))} />
                      <span>Include executives, HR & sales</span>
                    </label>
                  </div>
                  <Button className="w-full" icon={contacts.linked.length ? RefreshCw : Radar} loading={running} disabled={!sel.length} onClick={run}>
                    {contacts.linked.length ? 'Rediscover & merge' : 'Run discovery'}
                  </Button>
                  <p className="text-xs text-zinc-500">
                    Public information only. LinkedIn profiles come from search-engine results; LinkedIn itself is never accessed or automated. Re-running merges results without duplicates and
                    never overwrites details you confirmed.
                  </p>
                </div>
              </Card>
              {results && (
                <Card className="h-fit">
                  <CardHeader title="Last run" />
                  <ul className="space-y-3 p-5 text-xs">
                    {results.map((r) => (
                      <li key={r.source}>
                        <div className="font-medium">
                          {r.label || r.source}:{' '}
                          <span className={r.status === 'error' ? 'text-red-600' : r.status === 'partial' ? 'text-amber-600' : 'text-zinc-500'}>
                            {r.status === 'error' ? 'failed' : r.status === 'unavailable' ? 'unavailable' : `${r.found} found${r.created != null ? `, ${r.created} new` : ''}${r.status === 'partial' ? ' (partial)' : ''}`}
                          </span>
                        </div>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-zinc-500">
                          {r.notes.map((n, i) => (
                            <li key={i}>{n}</li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          </div>
          {ack.dialog}
          <ComposeModal open={!!composing} onClose={() => setComposing(null)} job={job} contact={composing} />
          <ContactFormModal open={adding} onClose={() => setAdding(false)} companyId={job.company_id} jobId={job.id} onSaved={refresh} />
        </>
      )}
    </AsyncBoundary>
  );
}
