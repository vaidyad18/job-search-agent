import Modal from '../shared/Modal.jsx';
import { AsyncBoundary, Badge, EmptyState } from '../ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { jobDiscoveryApi } from '../../api/jobDiscovery.js';
import { runSummary, when } from '../../lib/jobDiscovery.js';

const TONES = { running: 'blue', succeeded: 'green', failed: 'red', interrupted: 'amber' };
const TRIGGERS = { scheduled: 'Scheduled', manual: 'Manual', retry: 'Retry' };

export function RunList({ runs }) {
  if (!runs.length) return <EmptyState title="No runs yet" description="Runs appear here after the first discovery for this board." />;
  return (
    <ul className="divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
      {runs.map((r) => (
        <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
          <div className="min-w-0">
            <div>
              {when(r.started_at)} · {TRIGGERS[r.trigger] || r.trigger}
            </div>
            <div className={r.status === 'failed' ? 'text-xs break-words text-red-600' : 'text-xs text-zinc-500'}>{runSummary(r)}</div>
          </div>
          <Badge tone={TONES[r.status] || 'gray'}>{r.status}</Badge>
        </li>
      ))}
    </ul>
  );
}

/** Recent runs of one source. */
export default function SourceHistory({ source, onClose }) {
  const state = useAsync(() => jobDiscoveryApi.runs(source.id), [source.id]);
  return (
    <Modal open onClose={onClose} title={`${source.company_name}: run history`} description={`${source.platform_label} · ${source.board_token}`}>
      <AsyncBoundary state={state}>{(runs) => <RunList runs={runs} />}</AsyncBoundary>
    </Modal>
  );
}
