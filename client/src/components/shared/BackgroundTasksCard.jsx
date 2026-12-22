import { useState } from 'react';
import { Timer } from 'lucide-react';
import { AsyncBoundary, Badge, Button, Card, CardHeader } from '../ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useToast } from '../../context/ToastContext.jsx';
import { tasksApi } from '../../api/tasks.js';

const TONES = { pending: 'gray', running: 'blue', succeeded: 'green', failed: 'red', cancelled: 'gray' };
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

/** Read-only view of the background runner (maintenance tasks only) with "Run now" for manual types. */
export default function BackgroundTasksCard() {
  const toast = useToast();
  const state = useAsync(async () => {
    const [summary, recent] = await Promise.all([tasksApi.summary(), tasksApi.list({ limit: 8 })]);
    return { summary, recent };
  }, []);
  const [busy, setBusy] = useState(null);

  async function act(key, fn, message) {
    setBusy(key);
    try {
      await fn();
      toast.success(message);
      state.reload();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Background tasks"
        description="Local maintenance (AI health check, cleanup). Background tasks never send email."
        action={<Timer className="size-4 text-zinc-400" />}
      />
      <div className="space-y-4 p-5 text-sm">
        <AsyncBoundary state={state}>
          {({ summary, recent }) => (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={summary.runner.running ? 'green' : 'amber'}>{summary.runner.running ? 'Runner active' : 'Runner stopped'}</Badge>
                  {Object.entries(summary.counts).map(([status, n]) => (
                    <Badge key={status} tone={n ? TONES[status] : 'gray'}>
                      {status} {n}
                    </Badge>
                  ))}
                </div>
                <Button variant="secondary" onClick={state.reload} loading={state.loading}>
                  Refresh
                </Button>
              </div>
              {!summary.runner.running && <p className="text-xs text-zinc-500">Tasks are queued but only run while the server's runner is on (TASK_RUNNER=on).</p>}

              <div className="flex flex-wrap gap-2">
                {summary.types
                  .filter((t) => t.manual)
                  .map((t) => (
                    <Button key={t.type} size="sm" variant="secondary" loading={busy === t.type} onClick={() => act(t.type, () => tasksApi.enqueue(t.type), `Queued ${t.type}`)} title={t.description}>
                      Run {t.type.replaceAll('_', ' ')}
                    </Button>
                  ))}
              </div>

              {recent.length === 0 ? (
                <p className="text-xs text-zinc-500">No tasks have run yet.</p>
              ) : (
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {recent.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <div className="min-w-0">
                        <div className="font-medium">{t.type}</div>
                        <div className="truncate text-xs text-zinc-500">
                          {t.status === 'pending' ? `due ${when(t.run_at)}` : `finished ${when(t.completed_at)}`} · attempt {t.attempts}/{t.max_attempts}
                          {t.last_error ? ` · ${t.last_error}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge tone={TONES[t.status]}>{t.status}</Badge>
                        {(t.status === 'failed' || t.status === 'cancelled') && (
                          <Button size="sm" variant="secondary" loading={busy === t.id} onClick={() => act(t.id, () => tasksApi.retry(t.id), 'Task queued again')}>
                            Retry
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </AsyncBoundary>
      </div>
    </Card>
  );
}
