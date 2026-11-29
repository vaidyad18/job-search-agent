import { useState } from 'react';
import { Link } from 'react-router';
import { Briefcase, Plus, Search } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Button, Card, EmptyState } from '../../components/ui/index.jsx';
import { ApplicationStatusBadge } from '../../components/shared/StatusBadge.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useDebounced } from '../../hooks/useDebounced.js';
import { jobsApi } from '../../api/jobs.js';
import { APPLICATION_STATUSES } from '../../lib/constants.js';
import { formatDate } from '../../lib/format.js';

export default function JobsPage() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const q = useDebounced(search);
  const state = useAsync(() => jobsApi.list({ search: q, status }), [q, status]);

  return (
    <>
      <PageHeader
        title="Jobs"
        description="Every job you've saved, with its application status."
        actions={
          <Link to="/jobs/new">
            <Button icon={Plus}>Add job</Button>
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute top-2.5 left-3 size-4 text-zinc-400" />
          <input className="input pl-9" placeholder="Search title or company" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
          <option value="">All statuses</option>
          {APPLICATION_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      <Card>
        <AsyncBoundary state={state}>
          {(jobs) =>
            jobs.length === 0 ? (
              <EmptyState
                icon={Briefcase}
                title={search || status ? 'No matching jobs' : 'No jobs yet'}
                description={search || status ? 'Try a different filter.' : 'Add a job by URL or by pasting the description.'}
                action={
                  !search &&
                  !status && (
                    <Link to="/jobs/new">
                      <Button icon={Plus}>Add job</Button>
                    </Link>
                  )
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-zinc-200 text-left text-xs text-zinc-500 dark:border-zinc-800">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Role</th>
                      <th className="px-3 py-2.5 font-medium">Location</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-5 py-2.5 text-right font-medium">Added</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {jobs.map((j) => (
                      <tr key={j.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                        <td className="px-5 py-3">
                          <Link to={`/jobs/${j.id}`} className="font-medium hover:underline">
                            {j.title}
                          </Link>
                          <div className="text-xs text-zinc-500">{j.company_name}</div>
                        </td>
                        <td className="px-3 py-3 text-zinc-600 dark:text-zinc-400">{j.location || '—'}</td>
                        <td className="px-3 py-3">
                          <ApplicationStatusBadge status={j.application_status} />
                        </td>
                        <td className="px-5 py-3 text-right text-zinc-500">{formatDate(j.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </AsyncBoundary>
      </Card>
    </>
  );
}
