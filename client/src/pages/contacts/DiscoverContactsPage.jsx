import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Plus, Radar, Users, Link2 } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Button, Card, CardHeader, EmptyState } from '../../components/ui/index.jsx';
import ContactFormModal from '../../components/shared/ContactFormModal.jsx';
import ComposeModal from '../../components/shared/ComposeModal.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { contactsApi } from '../../api/contacts.js';
import { jobsApi } from '../../api/jobs.js';
import { useToast } from '../../context/ToastContext.jsx';
import ContactRow from './ContactRow.jsx';

export default function DiscoverContactsPage() {
  const { jobId } = useParams();
  const toast = useToast();
  const state = useAsync(async () => {
    const [job, contacts, sources] = await Promise.all([jobsApi.get(jobId), contactsApi.forJob(jobId), contactsApi.sources()]);
    return { job, contacts, sources };
  }, [jobId]);
  const [selected, setSelected] = useState(['job_posting', 'team_page', 'github']);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);
  const [adding, setAdding] = useState(false);
  const [composing, setComposing] = useState(null);
  const setContacts = (contacts) => state.setData((d) => ({ ...d, contacts }));

  async function run() {
    setRunning(true);
    try {
      const res = await contactsApi.discover(jobId, selected);
      setResults(res.results);
      setContacts(res.contacts);
      const created = res.results.reduce((a, r) => a + r.created, 0);
      toast.success(`Discovery finished — ${created} new contact${created === 1 ? '' : 's'}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRunning(false);
    }
  }

  async function review(c, status) {
    try {
      await contactsApi.review(c.id, status);
      setContacts(await contactsApi.forJob(jobId));
    } catch (err) {
      toast.error(err.message);
    }
  }
  async function unlink(c) {
    await contactsApi.unlink(jobId, c.id);
    setContacts(await contactsApi.forJob(jobId));
  }
  async function link(c) {
    setContacts(await contactsApi.link(jobId, c.id));
  }

  return (
    <AsyncBoundary state={state}>
      {({ job, contacts, sources }) => (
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

          <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
            <div className="space-y-6">
              <Card>
                <CardHeader title={`Contacts for this job (${contacts.linked.length})`} description="Ranked by relevance. Only approved contacts with a verified or user-provided email can be emailed." />
                {contacts.linked.length === 0 ? (
                  <EmptyState icon={Users} title="No contacts yet" description="Run discovery or add people you found on LinkedIn yourself." />
                ) : (
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {contacts.linked.map((c) => (
                      <ContactRow key={c.id} contact={c} onReview={review} onUnlink={unlink} onCompose={setComposing} />
                    ))}
                  </ul>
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
                        <Button size="sm" variant="secondary" icon={Link2} onClick={() => link(c)}>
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
                <div className="space-y-3 p-5">
                  {sources.map((s) => (
                    <label key={s.type} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={selected.includes(s.type)}
                        onChange={(e) => setSelected((sel) => (e.target.checked ? [...sel, s.type] : sel.filter((x) => x !== s.type)))}
                      />
                      {s.label}
                    </label>
                  ))}
                  <Button className="w-full" icon={Radar} loading={running} disabled={!selected.length} onClick={run}>
                    Run discovery
                  </Button>
                  <p className="text-xs text-zinc-500">
                    Uses only public information and respects robots.txt. Free sources often find few people at large companies — LinkedIn search is
                    manual: look people up yourself and add them here.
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
                          <span className={r.status === 'error' ? 'text-red-600' : 'text-zinc-500'}>
                            {r.status === 'error' ? 'failed' : `${r.found} found, ${r.created} new`}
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
          <ContactFormModal open={adding} onClose={() => setAdding(false)} companyId={job.company_id} jobId={job.id} onSaved={async () => setContacts(await contactsApi.forJob(jobId))} />
        </>
      )}
    </AsyncBoundary>
  );
}
