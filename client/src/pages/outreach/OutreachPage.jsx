import { useState } from 'react';
import { Link } from 'react-router';
import { Search, Send } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Card, EmptyState } from '../../components/ui/index.jsx';
import { OutreachStatusBadge } from '../../components/shared/StatusBadge.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useDebounced } from '../../hooks/useDebounced.js';
import { outreachApi } from '../../api/outreach.js';
import { CHANNELS, MESSAGE_TYPES, OUTREACH_STATUSES, optionLabel } from '../../lib/constants.js';
import { formatDate } from '../../lib/format.js';

export default function OutreachPage() {
  const [f, setF] = useState({ search: '', status: '', channel: '', from: '', to: '' });
  const search = useDebounced(f.search);
  const state = useAsync(() => outreachApi.list({ ...f, search }), [search, f.status, f.channel, f.from, f.to]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  return (
    <>
      <PageHeader title="Outreach" description="Every message you've drafted, approved or sent. Start a new one from a job's contacts." />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute top-2.5 left-3 size-4 text-zinc-400" />
          <input className="input pl-9" placeholder="Search contact, job, company or subject" value={f.search} onChange={set('search')} />
        </div>
        <select className="input w-auto" value={f.status} onChange={set('status')} aria-label="Status">
          <option value="">All statuses</option>
          {OUTREACH_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <select className="input w-auto" value={f.channel} onChange={set('channel')} aria-label="Channel">
          <option value="">All channels</option>
          {CHANNELS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <input type="date" className="input w-auto" value={f.from} onChange={set('from')} aria-label="From date" />
        <input type="date" className="input w-auto" value={f.to} onChange={set('to')} aria-label="To date" />
      </div>
      <Card>
        <AsyncBoundary state={state}>
          {(list) =>
            list.length === 0 ? (
              <EmptyState icon={Send} title="No outreach yet" description="Open a job → Find contacts → Write message." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-zinc-200 text-left text-xs text-zinc-500 dark:border-zinc-800">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Contact</th>
                      <th className="px-3 py-2.5 font-medium">Message</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-5 py-2.5 text-right font-medium">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {list.map((o) => (
                      <tr key={o.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                        <td className="px-5 py-3">
                          <Link to={`/outreach/${o.id}`} className="font-medium hover:underline">
                            {o.contact_name}
                          </Link>
                          <div className="text-xs text-zinc-500">
                            {o.job_title} · {o.company_name}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div>{optionLabel(MESSAGE_TYPES, o.message_type)}</div>
                          <div className="text-xs text-zinc-500">{o.channel === 'email' ? o.subject || 'Email' : 'LinkedIn'}</div>
                        </td>
                        <td className="px-3 py-3">
                          <OutreachStatusBadge status={o.status} />
                        </td>
                        <td className="px-5 py-3 text-right text-zinc-500">{formatDate(o.updated_at)}</td>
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
