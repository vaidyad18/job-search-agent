import { useState } from 'react';
import { Link } from 'react-router';
import { ClipboardList, Search } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary, Card, EmptyState } from '../components/ui/index.jsx';
import Modal from '../components/shared/Modal.jsx';
import ApplicationEditor from '../components/shared/ApplicationEditor.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { useDebounced } from '../hooks/useDebounced.js';
import { applicationsApi } from '../api/jobs.js';
import { useToast } from '../context/ToastContext.jsx';
import { APPLICATION_STATUSES } from '../lib/constants.js';
import { formatDate, parseDbDate } from '../lib/format.js';
import { cn } from '../lib/cn.js';

export default function ApplicationsPage() {
  const toast = useToast();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const state = useAsync(() => applicationsApi.list({ status, search: q }), [status, q]);
  const counts = useAsync(() => applicationsApi.list({}), []);
  const [open, setOpen] = useState(null);

  async function quickStatus(app, value) {
    try {
      const updated = await applicationsApi.update(app.id, { status: value });
      state.setData((list) => list.map((a) => (a.id === app.id ? { ...a, ...updated } : a)));
      counts.reload();
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function openApp(id) {
    try {
      setOpen(await applicationsApi.get(id));
    } catch (err) {
      toast.error(err.message);
    }
  }

  const countBy = (s) => (counts.data || []).filter((a) => a.status === s).length;

  return (
    <>
      <PageHeader title="Applications" description="Your application pipeline, separate from outreach." />
      <div className="mb-4 flex flex-wrap gap-1.5">
        {[{ value: '', label: 'All' }, ...APPLICATION_STATUSES].map((s) => (
          <button
            key={s.value}
            onClick={() => setStatus(s.value)}
            className={cn(
              'rounded-full border px-3 py-1 text-xs',
              status === s.value
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
            )}
          >
            {s.label}
            <span className="ml-1.5 opacity-70">{s.value ? countBy(s.value) : (counts.data || []).length}</span>
          </button>
        ))}
      </div>
      <div className="relative mb-4">
        <Search className="absolute top-2.5 left-3 size-4 text-zinc-400" />
        <input className="input pl-9" placeholder="Search title or company" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <Card>
        <AsyncBoundary state={state}>
          {(apps) =>
            apps.length === 0 ? (
              <EmptyState icon={ClipboardList} title="No applications" description="Saving a job creates an application record automatically." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-zinc-200 text-left text-xs text-zinc-500 dark:border-zinc-800">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Job</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Applied</th>
                      <th className="px-3 py-2.5 font-medium">Next interview</th>
                      <th className="px-5 py-2.5 text-right font-medium">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {apps.map((a) => (
                      <tr key={a.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                        <td className="px-5 py-3">
                          <button onClick={() => openApp(a.id)} className="text-left font-medium hover:underline">
                            {a.job_title}
                          </button>
                          <div className="text-xs text-zinc-500">
                            <Link to={`/jobs/${a.job_id}`} className="hover:underline">
                              {a.company_name}
                            </Link>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <select className="input w-auto py-1 text-xs" value={a.status} onChange={(e) => quickStatus(a, e.target.value)} aria-label="Status">
                            {APPLICATION_STATUSES.map((s) => (
                              <option key={s.value} value={s.value}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-3 text-zinc-600 dark:text-zinc-400">{a.applied_at ? formatDate(a.applied_at) : '—'}</td>
                        <td className="px-3 py-3 text-zinc-600 dark:text-zinc-400">
                          {a.next_interview_at ? parseDbDate(a.next_interview_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—'}
                        </td>
                        <td className="px-5 py-3 text-right text-zinc-500">{formatDate(a.updated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </AsyncBoundary>
      </Card>
      <Modal open={!!open} onClose={() => (setOpen(null), state.reload(), counts.reload())} title={open?.job_title} description={open?.company_name}>
        {open && <ApplicationEditor key={open.updated_at} application={open} onChange={setOpen} />}
      </Modal>
    </>
  );
}
