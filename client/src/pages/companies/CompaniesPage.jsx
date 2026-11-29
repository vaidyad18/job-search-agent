import { useState } from 'react';
import { Link } from 'react-router';
import { Building2, Search } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Card, EmptyState } from '../../components/ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useDebounced } from '../../hooks/useDebounced.js';
import { companiesApi } from '../../api/jobs.js';

export default function CompaniesPage() {
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const state = useAsync(() => companiesApi.list({ search: q }), [q]);
  return (
    <>
      <PageHeader title="Companies" description="Created automatically when you save jobs, and shared across jobs at the same company." />
      <div className="relative mb-4">
        <Search className="absolute top-2.5 left-3 size-4 text-zinc-400" />
        <input className="input pl-9" placeholder="Search companies" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <Card>
        <AsyncBoundary state={state}>
          {(list) =>
            list.length === 0 ? (
              <EmptyState icon={Building2} title="No companies yet" description="Save a job to add its company." />
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {list.map((c) => (
                  <li key={c.id}>
                    <Link to={`/companies/${c.id}`} className="flex items-center justify-between px-5 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                      <div>
                        <div className="text-sm font-medium">{c.name}</div>
                        <div className="text-xs text-zinc-500">{c.domain || 'No website set'}</div>
                      </div>
                      <div className="text-xs text-zinc-500">
                        {c.job_count} job{c.job_count === 1 ? '' : 's'} · {c.contact_count} contact{c.contact_count === 1 ? '' : 's'}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )
          }
        </AsyncBoundary>
      </Card>
    </>
  );
}
