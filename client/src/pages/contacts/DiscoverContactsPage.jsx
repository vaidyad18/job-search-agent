import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Plus, Radar, Users, Link2, ExternalLink, Check, X, Unlink, PenLine, RefreshCw } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Button, Card, CardHeader, EmptyState } from '../../components/ui/index.jsx';
import ContactFormModal from '../../components/shared/ContactFormModal.jsx';
import ComposeModal from '../../components/shared/ComposeModal.jsx';
import { ReviewBadge, EmailBadge, ScoreBar } from '../../components/shared/ContactBits.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { contactsApi } from '../../api/contacts.js';
import { jobsApi } from '../../api/jobs.js';
import { useToast } from '../../context/ToastContext.jsx';
import { ROLE_LEVEL_LABELS } from '../../lib/constants.js';
import { humanize } from '../../lib/format.js';
import { cn } from '../../lib/cn.js';
import { SOURCE_LABEL, aiRankAvailability } from '../../lib/homeFlow.js';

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
  const [opts, setOpts] = useState({ include_excluded: false, email_lookup: false, ai_rank: false });
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);
  const [adding, setAdding] = useState(false);
  const [composing, setComposing] = useState(null);
  const [role, setRole] = useState('all');
  const [flags, setFlags] = useState({ email: false, linkedin: false, excluded: false });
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
  async function review(c, status) {
    try {
      await contactsApi.review(c.id, status);
      await refresh();
    } catch (err) {
      toast.error(err.message);
    }
  }

  const visible = useMemo(() => {
    const list = state.data?.contacts.linked || [];
    const f = ROLE_FILTERS.find((x) => x.key === role);
    return list.filter(
      (c) => (!c.excluded || flags.excluded) && (!f.levels || f.levels.includes(c.role_level)) && (!flags.email || c.email) && (!flags.linkedin || c.linkedin_url)
    );
  }, [state.data, role, flags]);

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

              <Card>
                <CardHeader
                  title={`Contacts for this job (${visible.length}${visible.length !== contacts.linked.length ? ` of ${contacts.linked.length}` : ''})`}
                  description="Ranked by relevance to this role. Only approved contacts with a verified or confirmed email can be emailed."
                />
                {visible.length === 0 ? (
                  <EmptyState icon={Users} title={contacts.linked.length ? 'No contacts match these filters' : 'No contacts yet'} description="Run discovery, or add people you found on LinkedIn yourself." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[46rem] text-sm">
                      <thead className="border-b border-zinc-200 text-left text-xs text-zinc-500 dark:border-zinc-800">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Person</th>
                          <th className="px-3 py-2.5 font-medium">LinkedIn</th>
                          <th className="px-3 py-2.5 font-medium">Email</th>
                          <th className="px-3 py-2.5 font-medium">Source</th>
                          <th className="px-3 py-2.5 font-medium">Relevance</th>
                          <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {visible.map((c) => (
                          <tr key={c.id} className={cn('align-top', c.excluded && 'opacity-60')}>
                            <td className="max-w-64 px-4 py-3">
                              <Link to={`/contacts/${c.id}`} className="font-medium hover:underline">
                                {c.full_name}
                              </Link>
                              <div className="text-xs text-zinc-500">{c.designation || 'No designation'}</div>
                              <div className="mt-1 flex flex-wrap gap-1">
                                <Badge tone={c.priority === 1 ? 'indigo' : c.excluded ? 'red' : 'gray'}>{ROLE_LEVEL_LABELS[c.role_level] || 'Other'}</Badge>
                                <ReviewBadge status={c.review_status} />
                              </div>
                              {c.relevance_reason && <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400">{c.relevance_reason}</p>}
                            </td>
                            <td className="px-3 py-3">
                              {c.linkedin_url ? (
                                <a href={c.linkedin_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400">
                                  <ExternalLink className="size-3" /> Profile
                                </a>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="px-3 py-3">
                              {c.email ? (
                                <>
                                  <div className="max-w-44 truncate" title={c.email}>{c.email}</div>
                                  <EmailBadge status={c.email_status} />
                                </>
                              ) : (
                                <span className="block max-w-44 text-xs text-zinc-400" title={c.email_search_note || ''}>
                                  {c.email_search_note || 'Not searched yet'}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-3 text-xs">
                              {(c.sources || []).map((s, i) =>
                                s.source_url ? (
                                  <a key={i} href={s.source_url} target="_blank" rel="noopener noreferrer" className="block hover:underline" title={s.evidence_snippet || ''}>
                                    {SOURCE_LABEL[s.source_type] || humanize(s.source_type)}
                                  </a>
                                ) : (
                                  <span key={i} className="block">
                                    {SOURCE_LABEL[s.source_type] || humanize(s.source_type)}
                                  </span>
                                )
                              )}
                            </td>
                            <td className="px-3 py-3">
                              <ScoreBar value={c.relevance_score} label="Relevance" />
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex justify-end gap-1">
                                {c.review_status !== 'rejected' && (
                                  <Button size="sm" icon={PenLine} onClick={() => setComposing(c)} aria-label="Write message" title="Write message" />
                                )}
                                {c.review_status !== 'approved' && <Button size="sm" variant="secondary" icon={Check} onClick={() => review(c, 'approved')} aria-label="Approve" title="Approve" />}
                                {c.review_status !== 'rejected' && <Button size="sm" variant="ghost" icon={X} onClick={() => review(c, 'rejected')} aria-label="Reject" title="Reject" />}
                                <Button size="sm" variant="ghost" icon={Unlink} onClick={async () => (await contactsApi.unlink(jobId, c.id), refresh())} aria-label="Remove from job" title="Remove from this job" />
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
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
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1" checked={opts.email_lookup} disabled={!meta.email_lookup.configured} onChange={(e) => setOpts((o) => ({ ...o, email_lookup: e.target.checked }))} />
                      <span>
                        Email-finder providers (optional)
                        <span className="block text-xs text-zinc-500">
                          {meta.email_lookup.configured
                            ? `${meta.email_lookup.providers.filter((p) => p.configured).map((p) => p.label).join(', ')} · uses credits; top 5 without email`
                            : 'Not configured — public email search still runs'}
                        </span>
                      </span>
                    </label>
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
          <ComposeModal open={!!composing} onClose={() => setComposing(null)} job={job} contact={composing} />
          <ContactFormModal open={adding} onClose={() => setAdding(false)} companyId={job.company_id} jobId={job.id} onSaved={refresh} />
        </>
      )}
    </AsyncBoundary>
  );
}
