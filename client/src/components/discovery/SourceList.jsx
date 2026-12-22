import { ExternalLink, History, Pause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { Badge, Button, EmptyState } from '../ui/index.jsx';
import { runSummary, sourceActions, sourceHealth, when } from '../../lib/jobDiscovery.js';

const ACTIONS = {
  run: { label: 'Run', icon: Play, variant: 'secondary' },
  retry: { label: 'Retry', icon: RotateCcw, variant: 'secondary' },
  disable: { label: 'Turn off', icon: Pause, variant: 'ghost' },
  enable: { label: 'Turn on', icon: Play, variant: 'secondary' },
  history: { label: 'History', icon: History, variant: 'ghost' },
  delete: { label: 'Delete', icon: Trash2, variant: 'ghost' },
};

/** The followed boards with health, last success / error and actions. No hooks (testable). */
export default function SourceList({ sources, queuedIds = [], busy, onAction }) {
  if (!sources.length) {
    return <EmptyState title="No job boards yet" description="Add a company's public Greenhouse, Lever or Ashby board to start discovering jobs automatically." />;
  }
  return (
    <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900" aria-label="Job boards">
      {sources.map((s) => {
        const health = sourceHealth(s, { queued: queuedIds.includes(s.id) });
        return (
          <li key={s.id} className="space-y-2 p-4" data-testid="source-row">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium">{s.company_name}</div>
                <a href={s.board_url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 truncate text-xs text-zinc-500 hover:underline">
                  {s.platform_label} · {s.board_token}
                  {s.region === 'eu' ? ' (EU)' : ''} <ExternalLink className="size-3 shrink-0" />
                </a>
              </div>
              <Badge tone={health.tone}>{health.label}</Badge>
            </div>
            <div className="grid gap-1 text-xs text-zinc-600 sm:grid-cols-2 dark:text-zinc-400">
              <div>Last success: {when(s.last_success_at) || 'never'}</div>
              <div>Jobs found: {s.jobs_total}</div>
              {s.latest_run && !(s.last_error && ['failed', 'interrupted'].includes(s.latest_run.status)) && <div className="sm:col-span-2">Last run: {runSummary(s.latest_run)}</div>}
              {s.last_error && (
                <div className="text-red-600 sm:col-span-2" role="status">
                  Last error ({when(s.last_error_at)}): {s.last_error}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {sourceActions(s).map((a) => (
                <Button key={a} size="sm" variant={ACTIONS[a].variant} icon={ACTIONS[a].icon} loading={busy?.id === s.id && busy.action === a} disabled={!!busy && busy.id === s.id && busy.action !== a} onClick={() => onAction(s, a)}>
                  {ACTIONS[a].label}
                </Button>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
