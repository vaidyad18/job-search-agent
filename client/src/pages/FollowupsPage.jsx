import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { CalendarClock } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Card, EmptyState } from '../components/ui/index.jsx';
import FollowupEditor from '../components/shared/FollowupEditor.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { followupsApi } from '../api/followups.js';
import { formatDate, humanize } from '../lib/format.js';
import { cn } from '../lib/cn.js';

const TABS = [
  { key: 'due', label: 'Due now', params: { status: 'open', due: 'today' } },
  { key: 'upcoming', label: 'Upcoming', params: { status: 'open', due: 'upcoming' } },
  { key: 'done', label: 'Done', params: { status: 'done' } },
];
const today = () => new Date().toLocaleDateString('en-CA');

export default function FollowupsPage() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('due');
  const t = TABS.find((x) => x.key === tab);
  const state = useAsync(() => followupsApi.list(t.params), [tab]);
  const openId = params.get('open') ? Number(params.get('open')) : null;

  return (
    <>
      <PageHeader title="Follow-ups" description="Nothing is sent automatically. Review, edit and approve each follow-up yourself." />
      <div className="mb-4 flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
        {TABS.map((x) => (
          <button
            key={x.key}
            onClick={() => setTab(x.key)}
            className={cn('-mb-px border-b-2 px-4 py-2 text-sm', tab === x.key ? 'border-indigo-600 font-medium' : 'border-transparent text-zinc-500 hover:text-zinc-800')}
          >
            {x.label}
          </button>
        ))}
      </div>
      <Card>
        <AsyncBoundary state={state}>
          {(list) =>
            list.length === 0 ? (
              <EmptyState icon={CalendarClock} title={tab === 'due' ? 'Nothing due' : tab === 'upcoming' ? 'Nothing upcoming' : 'No completed follow-ups'} description="A follow-up is scheduled automatically when you send a message." />
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {list.map((f) => {
                  const overdue = f.due_date < today() && ['pending', 'drafted', 'approved'].includes(f.status);
                  return (
                    <li key={f.id}>
                      <button onClick={() => setParams({ open: f.id })} className="flex w-full items-center justify-between gap-4 px-5 py-3 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                        <div>
                          <div className="text-sm font-medium">
                            {f.contact_name} <span className="font-normal text-zinc-500">· #{f.sequence_no}</span>
                          </div>
                          <div className="text-xs text-zinc-500">
                            {f.job_title} at {f.company_name} · {f.channel === 'email' ? 'Email' : 'LinkedIn'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 text-xs">
                          <span className={overdue ? 'font-medium text-red-600' : 'text-zinc-500'}>{overdue ? 'Overdue · ' : ''}{formatDate(f.due_date)}</span>
                          <Badge tone={f.status === 'approved' ? 'indigo' : f.status === 'drafted' ? 'blue' : 'gray'}>{humanize(f.status)}</Badge>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          }
        </AsyncBoundary>
      </Card>
      {openId && <FollowupEditor id={openId} onClose={() => setParams({})} onChanged={state.reload} />}
    </>
  );
}
