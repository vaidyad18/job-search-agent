import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { RefreshCw } from 'lucide-react';
import { Button, ErrorState, Skeleton } from '../components/ui/index.jsx';
import JobsSection from '../components/dashboard/JobsSection.jsx';
import OutreachSection from '../components/dashboard/OutreachSection.jsx';
import FollowupsSection from '../components/dashboard/FollowupsSection.jsx';
import RepliesSection from '../components/dashboard/RepliesSection.jsx';
import PerformanceSection from '../components/analytics/PerformanceSection.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { systemApi } from '../api/system.js';
import { DASHBOARD_SECTIONS, overviewStats, sectionOrDefault } from '../lib/homeFlow.js';
import { cn } from '../lib/cn.js';

/** A. Overview: numbers straight from GET /api/dashboard/summary. `version` bumps when a section changes data. */
function Overview({ version }) {
  const state = useAsync(() => systemApi.dashboardSummary(), [version]);
  const stats = overviewStats(state.data);
  return (
    <section aria-labelledby="overview-heading">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="overview-heading" className="text-sm font-semibold text-zinc-900 dark:text-white">
          Overview
        </h2>
        {state.data && (
          <Button variant="ghost" size="sm" icon={RefreshCw} loading={state.loading} onClick={state.reload} aria-label="Refresh overview">
            Refresh
          </Button>
        )}
      </div>
      {state.error && !state.data ? (
        <div className="rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <ErrorState error={state.error} onRetry={state.reload} />
        </div>
      ) : (
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-200 sm:grid-cols-3 lg:grid-cols-5 dark:border-zinc-800 dark:bg-zinc-800">
          {stats.map((s) => (
            <div key={s.key} className="bg-white px-5 py-4 max-sm:last:col-span-2 sm:max-lg:last:col-span-2 dark:bg-zinc-900">
              <dt className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{s.label}</dt>
              <dd className="mt-1.5">
                {state.loading && !state.data ? (
                  <Skeleton className="h-7 w-12" />
                ) : (
                  <span className={cn('text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white', s.alertWhenPositive && s.value > 0 && 'text-amber-600 dark:text-amber-400')}>
                    {s.value ?? '—'}
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export default function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const section = sectionOrDefault(params.get('section'));
  const [version, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);
  const select = (id) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set('section', id);
        return next;
      },
      { replace: true }
    );

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-white">Dashboard</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Track jobs, outreach, replies and follow-ups.</p>
      </header>

      <Overview version={version} />

      <section aria-label="Activity">
        <div role="tablist" aria-label="Dashboard sections" className="flex gap-1 overflow-x-auto border-b border-zinc-200 dark:border-zinc-800">
          {DASHBOARD_SECTIONS.map((s) => (
            <button
              key={s.id}
              role="tab"
              aria-selected={section === s.id}
              onClick={() => select(s.id)}
              className={cn(
                '-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors',
                section === s.id ? 'border-indigo-600 text-zinc-900 dark:border-indigo-400 dark:text-white' : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              )}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" aria-label={DASHBOARD_SECTIONS.find((x) => x.id === section).label} className="mt-5 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          {section === 'jobs' && <JobsSection key={version} />}
          {section === 'outreach' && <OutreachSection onChanged={changed} onFollowups={() => select('followups')} />}
          {section === 'followups' && <FollowupsSection onChanged={changed} />}
          {section === 'replies' && <RepliesSection onChanged={changed} />}
          {section === 'performance' && <PerformanceSection key={version} />}
        </div>
      </section>
    </div>
  );
}
