import { useState } from 'react';
import { CalendarClock, ChevronRight } from 'lucide-react';
import { Badge, EmptyState, ErrorState } from '../ui/index.jsx';
import { FilterChip, RowsSkeleton, SectionHeader } from './shared.jsx';
import FollowupEditor from '../shared/FollowupEditor.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { followupsApi } from '../../api/followups.js';
import { formatDate, humanize } from '../../lib/format.js';
import { todayIso } from '../../lib/dashboardFlow.js';

const TABS = [
  { id: 'due', label: 'Due now', params: { status: 'open', due: 'today' }, empty: 'Nothing is due. A follow-up is scheduled automatically after each sent email.' },
  { id: 'upcoming', label: 'Upcoming', params: { status: 'open', due: 'upcoming' }, empty: 'No follow-ups scheduled.' },
  { id: 'done', label: 'Done', params: { status: 'done' }, empty: 'No completed follow-ups yet.' },
];
const OPEN = ['pending', 'drafted', 'approved'];

/**
 * D. Follow-ups. Opening one shows the existing editor: preview, edit, generate, approve, send after confirmation,
 * mark completed, or stop (skip). Nothing is ever sent automatically.
 */
export default function FollowupsSection({ onChanged }) {
  const [tab, setTab] = useState('due');
  const t = TABS.find((x) => x.id === tab);
  const state = useAsync(() => followupsApi.list(t.params), [tab]);
  const [openId, setOpenId] = useState(null);
  const today = todayIso();

  return (
    <>
      <SectionHeader title="Follow-ups" description="Review each follow-up yourself. Nothing is sent automatically." />
      <div className="flex flex-wrap gap-1.5 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800" role="group" aria-label="Follow-up filter">
        {TABS.map((x) => (
          <FilterChip key={x.id} active={tab === x.id} onClick={() => setTab(x.id)}>
            {x.label}
          </FilterChip>
        ))}
      </div>
      {state.loading && !state.data ? (
        <RowsSkeleton label="Loading follow-ups" />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : !state.data.length ? (
        <EmptyState icon={CalendarClock} title={tab === 'due' ? 'Nothing due' : tab === 'upcoming' ? 'Nothing upcoming' : 'Nothing done yet'} description={t.empty} />
      ) : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {state.data.map((f) => {
            const overdue = OPEN.includes(f.status) && f.due_date < today;
            return (
              <li key={f.id}>
                <button type="button" onClick={() => setOpenId(f.id)} className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-zinc-900 dark:text-white">
                      {f.contact_name} <span className="font-normal text-zinc-500">· follow-up #{f.sequence_no}</span>
                    </p>
                    <p className="truncate text-xs text-zinc-500">
                      {f.job_title} at {f.company_name} · {f.channel === 'email' ? 'Email' : 'LinkedIn'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-xs">
                    <span className={overdue ? 'font-medium text-red-600 dark:text-red-400' : 'text-zinc-500'}>
                      {overdue ? 'Overdue · ' : OPEN.includes(f.status) ? 'Due ' : ''}
                      {formatDate(f.completed_at && !OPEN.includes(f.status) ? f.completed_at : f.due_date)}
                    </span>
                    <Badge tone={f.status === 'approved' ? 'indigo' : f.status === 'drafted' ? 'blue' : f.status === 'sent' ? 'green' : 'gray'}>{f.status === 'skipped' ? 'Stopped' : humanize(f.status)}</Badge>
                    <ChevronRight className="size-4 text-zinc-400" aria-hidden="true" />
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {openId && (
        <FollowupEditor
          id={openId}
          onClose={() => setOpenId(null)}
          onChanged={() => {
            state.reload();
            onChanged?.();
          }}
        />
      )}
    </>
  );
}
