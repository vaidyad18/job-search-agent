import { Play } from 'lucide-react';
import { Badge, Button } from '../ui/index.jsx';
import { OVERALL, runSummary, scheduleText, when } from '../../lib/jobDiscovery.js';

function Stat({ label, value, tone }) {
  return (
    <div className="min-w-0 rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="truncate text-xs text-zinc-500">{label}</div>
      <div className={tone === 'red' && value ? 'text-lg font-semibold text-red-600' : 'text-lg font-semibold'}>{value}</div>
    </div>
  );
}

/** Compact discovery overview: counts, health, last run, schedule, and "Run discovery now". No hooks (testable). */
export default function DiscoveryOverview({ status, running, onRunAll }) {
  const overall = OVERALL[status.health] || OVERALL.no_sources;
  const last = status.last_run;
  return (
    <section aria-label="Discovery overview" className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Sources" value={status.sources} />
        <Stat label="Active" value={status.active_sources} />
        <Stat label="Failing" value={status.failed_sources} tone="red" />
        <Stat label="Jobs discovered" value={status.total_discovered} />
        <Stat label={`New (last ${status.recent_days} days)`} value={status.new_recently} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-zinc-600 dark:text-zinc-400">
          <Badge tone={overall.tone}>{overall.label}</Badge>
          <span>{scheduleText(status)}</span>
          {last && (
            <span className="truncate">
              · Last run {when(last.started_at)} ({last.company_name}: {runSummary(last)})
            </span>
          )}
        </div>
        <Button icon={Play} onClick={onRunAll} loading={running} disabled={!status.active_sources || status.queued?.all === 'pending'} title={status.active_sources ? 'Check every active board now' : 'Add or turn on a board first'}>
          {status.queued?.all === 'pending' ? 'Queued' : 'Run discovery now'}
        </Button>
      </div>
    </section>
  );
}
