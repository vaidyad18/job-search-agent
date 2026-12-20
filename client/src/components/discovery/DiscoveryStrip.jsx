import { Link } from 'react-router';
import { Radar } from 'lucide-react';
import { Badge } from '../ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { jobDiscoveryApi } from '../../api/jobDiscovery.js';
import { OVERALL, scheduleText } from '../../lib/jobDiscovery.js';

/** One line on the Job Feed: discovery health and a link to manage it. No hooks (testable). */
export function DiscoveryStripView({ status }) {
  if (!status) return null;
  if (!status.sources) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-zinc-300 px-3 py-2 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
        <Radar className="size-4 text-zinc-400" />
        <span>Find new jobs automatically from company job boards.</span>
        <Link to="/feed/discovery" className="font-medium text-indigo-600 hover:underline">
          Set up discovery
        </Link>
      </div>
    );
  }
  const overall = OVERALL[status.health] || OVERALL.ok;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
      <Radar className="size-4 text-zinc-400" />
      <span>
        Discovery: {status.active_sources} of {status.sources} board{status.sources === 1 ? '' : 's'} active · {status.new_recently} new in {status.recent_days} days
      </span>
      {status.health !== 'ok' && <Badge tone={overall.tone}>{overall.label}</Badge>}
      <span className="hidden md:inline">· {scheduleText(status)}</span>
      <Link to="/feed/discovery" className="ml-auto font-medium text-indigo-600 hover:underline">
        Manage
      </Link>
    </div>
  );
}

/** Loads the status; errors are silent here (the feed must keep working), the Discovery page shows them. */
export default function DiscoveryStrip() {
  const state = useAsync(() => jobDiscoveryApi.status(), []);
  return <DiscoveryStripView status={state.data} />;
}
