
import { useState } from 'react';
import { Link } from 'react-router';
import { Briefcase, Plus, Search } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import {
  AsyncBoundary,
  Button,
  Card,
  EmptyState,
} from '../../components/ui/index.jsx';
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

  const state = useAsync(
    () => jobsApi.list({ search: q, status, tracked: true }),
    [q, status]
  );

  return (
    <>
      <PageHeader
        title="My Jobs"
        description="Manage the job opportunities you're targeting."
        actions={
          <Link to="/jobs/new">
            <Button icon={Plus}>Add job</Button>
          </Link>
        }
      />

      <div className="mb-5 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute top-3 left-3 size-4 text-zinc-400" />

            <input
              className="input pl-9"
              placeholder="Search job title or company..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search jobs"
            />
          </div>

          <select
            className="input w-full sm:w-auto"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Filter by application status"
          >
            <option value="">All statuses</option>

            {APPLICATION_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <Card>
        <AsyncBoundary state={state}>
          {(jobs) =>
            jobs.length === 0 ? (
              <EmptyState
                icon={Briefcase}
                title={
                  search || status
                    ? 'No matching jobs'
                    : 'No jobs added yet'
                }
                description={
                  search || status
                    ? 'Try changing your search or filters.'
                    : 'Add a job posting to start discovering referral contacts.'
                }
                action={
                  !search &&
                  !status && (
                    <Link to="/jobs/new">
                      <Button icon={Plus}>Add your first job</Button>
                    </Link>
                  )
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-zinc-200 text-left text-xs text-zinc-500 dark:border-zinc-800">
                    <tr>
                      <th className="px-5 py-3 font-medium">Job position</th>
                      <th className="px-3 py-3 font-medium">Location</th>
                      <th className="px-3 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 text-right font-medium">
                        Added
                      </th>
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {jobs.map((job) => (
                      <tr
                        key={job.id}
                        className="transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
                      >
                        <td className="px-5 py-4">
                          <Link
                            to={`/jobs/${job.id}`}
                            className="font-medium text-zinc-900 hover:text-indigo-600 hover:underline dark:text-white dark:hover:text-indigo-400"
                          >
                            {job.title}
                          </Link>

                          <div className="mt-1 text-xs text-zinc-500">
                            {job.company_name}
                          </div>
                        </td>

                        <td className="px-3 py-4 text-zinc-600 dark:text-zinc-400">
                          {job.location || '—'}
                        </td>

                        <td className="px-3 py-4">
                          <ApplicationStatusBadge
                            status={job.application_status}
                          />
                        </td>

                        <td className="px-5 py-4 text-right text-zinc-500">
                          {formatDate(job.created_at)}
                        </td>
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
