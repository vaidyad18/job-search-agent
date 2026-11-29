import { useState } from 'react';
import { Link } from 'react-router';
import { Briefcase, ClipboardList, Users, Mail, Share2, MessageSquareReply, CalendarCheck, Trophy, CalendarClock, Send, UserCheck, Plus, RotateCcw } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Button, Card, CardHeader } from '../components/ui/index.jsx';
import BarList from '../components/shared/BarList.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { useDebounced } from '../hooks/useDebounced.js';
import { systemApi } from '../api/system.js';
import { companiesApi } from '../api/jobs.js';
import { APPLICATION_STATUSES, OUTREACH_STATUSES, CHANNELS, optionLabel } from '../lib/constants.js';
import { formatDate, parseDbDate } from '../lib/format.js';
import { cn } from '../lib/cn.js';

const STATS = [
  { key: 'jobs', label: 'Jobs saved', icon: Briefcase, to: '/jobs' },
  { key: 'applications', label: 'Applications', icon: ClipboardList, to: '/applications' },
  { key: 'applied', label: 'Applications submitted', icon: Send, to: '/applications' },
  { key: 'recruitersContacted', label: 'Recruiters contacted', icon: UserCheck, to: '/outreach' },
  { key: 'contacts', label: 'Contacts discovered', icon: Users, to: '/contacts' },
  { key: 'emailsSent', label: 'Emails sent', icon: Mail, to: '/outreach?channel=email' },
  { key: 'linkedinSent', label: 'LinkedIn messages sent', icon: Share2, to: '/outreach' },
  { key: 'replies', label: 'Replies received', icon: MessageSquareReply, to: '/outreach' },
  { key: 'interviews', label: 'Interviews', icon: CalendarCheck, to: '/applications' },
  { key: 'offers', label: 'Offers', icon: Trophy, to: '/applications' },
  { key: 'followupsDue', label: 'Follow-ups due', icon: CalendarClock, to: '/followups', attention: true },
];
const EMPTY = { search: '', company_id: '', application_status: '', outreach_status: '', channel: '', from: '', to: '' };
const FUNNEL_LABEL = { drafted: 'Drafted', approved: 'Approved', sent: 'Sent', replied: 'Replied' };

export default function DashboardPage() {
  const [f, setF] = useState(EMPTY);
  const search = useDebounced(f.search);
  const companies = useAsync(() => companiesApi.list(), []);
  const state = useAsync(() => systemApi.dashboardSummary({ ...f, search }), [search, f.company_id, f.application_status, f.outreach_status, f.channel, f.from, f.to]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const filtered = Object.values(f).some(Boolean);

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Your job search at a glance."
        actions={
          <Link to="/jobs/new">
            <Button icon={Plus}>Add job</Button>
          </Link>
        }
      />
      <div className="mb-5 flex flex-wrap gap-2">
        <input className="input max-w-52" placeholder="Job title or company" value={f.search} onChange={set('search')} aria-label="Search" />
        <select className="input w-auto" value={f.company_id} onChange={set('company_id')} aria-label="Company">
          <option value="">All companies</option>
          {(companies.data || []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select className="input w-auto" value={f.application_status} onChange={set('application_status')} aria-label="Application status">
          <option value="">Any application status</option>
          {APPLICATION_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <select className="input w-auto" value={f.outreach_status} onChange={set('outreach_status')} aria-label="Outreach status">
          <option value="">Any outreach status</option>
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
        <input type="date" className="input w-auto" value={f.from} onChange={set('from')} aria-label="From" />
        <input type="date" className="input w-auto" value={f.to} onChange={set('to')} aria-label="To" />
        {filtered && (
          <Button variant="ghost" icon={RotateCcw} onClick={() => setF(EMPTY)}>
            Reset
          </Button>
        )}
      </div>

      <AsyncBoundary state={state}>
        {(d) => {
          const sent = d.funnel.find((x) => x.stage === 'sent').count;
          return (
            <div className={cn('space-y-6 transition-opacity', state.loading && 'opacity-60')}>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {STATS.map(({ key, label, icon: Icon, to, attention }) => (
                  <Link key={key} to={to}>
                    <Card className="p-4 transition-colors hover:border-zinc-300 dark:hover:border-zinc-700">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</span>
                        <Icon className="size-4 text-zinc-400" />
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <span className="text-2xl font-semibold tabular-nums">{d.stats[key]}</span>
                        {attention && d.stats[key] > 0 && <Badge tone="amber">Action needed</Badge>}
                      </div>
                    </Card>
                  </Link>
                ))}
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader title="Application pipeline" description="Applications by current status" />
                  <div className="p-5">
                    <BarList ariaLabel="Applications by status" rows={d.pipeline.map((p) => ({ key: p.status, label: optionLabel(APPLICATION_STATUSES, p.status), value: p.count }))} />
                  </div>
                </Card>
                <Card>
                  <CardHeader title="Outreach funnel" description="How many messages reached each stage" />
                  <div className="p-5">
                    <BarList
                      ariaLabel="Outreach funnel"
                      rows={d.funnel.map((x) => ({
                        key: x.stage,
                        label: FUNNEL_LABEL[x.stage],
                        value: x.count,
                        note: x.stage === 'replied' && sent ? `${Math.round((x.count / sent) * 100)}% reply rate` : null,
                      }))}
                    />
                  </div>
                </Card>
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader title="Follow-ups due soon" action={<Link to="/followups" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">All follow-ups</Link>} />
                  {d.dueFollowups.length === 0 ? (
                    <p className="p-5 text-sm text-zinc-500">Nothing due in the next 3 days.</p>
                  ) : (
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {d.dueFollowups.map((x) => (
                        <li key={x.id}>
                          <Link to={`/followups?open=${x.id}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                            <span className="min-w-0">
                              <span className="font-medium">{x.contact_name}</span>
                              <span className="block truncate text-xs text-zinc-500">
                                {x.job_title} · {x.company_name} · {x.channel === 'email' ? 'Email' : 'LinkedIn'}
                              </span>
                            </span>
                            <span className="text-xs whitespace-nowrap text-zinc-500">{formatDate(x.due_date)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
                <Card>
                  <CardHeader title="Upcoming interviews" />
                  {d.upcomingInterviews.length === 0 ? (
                    <p className="p-5 text-sm text-zinc-500">No interviews scheduled.</p>
                  ) : (
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {d.upcomingInterviews.map((i) => (
                        <li key={i.id}>
                          <Link to={`/jobs/${i.job_id}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                            <span className="min-w-0">
                              <span className="font-medium">{i.job_title}</span>
                              <span className="block truncate text-xs text-zinc-500">
                                {i.company_name}
                                {i.round && ` · ${i.round}`}
                              </span>
                            </span>
                            <span className="text-xs whitespace-nowrap text-zinc-500">{parseDbDate(i.scheduled_at)?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>
            </div>
          );
        }}
      </AsyncBoundary>
    </>
  );
}
