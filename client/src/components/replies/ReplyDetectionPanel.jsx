import { useEffect, useState } from 'react';
import { Info, RefreshCw, ShieldCheck } from 'lucide-react';
import { Button } from '../ui/index.jsx';
import EnableReplyDetectionDialog from './EnableReplyDetectionDialog.jsx';
import ReplyReviewList from './ReplyReviewList.jsx';
import { useReplyDetection } from '../../hooks/useReplyDetection.js';
import { formatDue } from '../../lib/followups.js';
import { REPLIES_CHANGED, detectionState, syncErrorText } from '../../lib/replies.js';
import { cn } from '../../lib/cn.js';

/**
 * M8.3 reply-detection status for the dashboard's Replies section: off (send-only permission) with "Enable reply
 * detection", or on with the last check, any error, "Check for replies", and messages that need your review.
 */
export default function ReplyDetectionPanel({ onChanged, contactId }) {
  const d = useReplyDetection();
  const [enabling, setEnabling] = useState(false);
  useEffect(() => {
    if (!onChanged) return undefined;
    window.addEventListener(REPLIES_CHANGED, onChanged);
    return () => window.removeEventListener(REPLIES_CHANGED, onChanged);
  }, [onChanged]);
  return (
    <>
      <ReplyDetectionView gmail={d.gmail} sync={d.sync} checking={d.checking} error={d.error} onCheck={() => d.check('manual')} onEnable={() => setEnabling(true)} />
      {d.gmail?.can_read_replies && <ReplyReviewList contactId={contactId} accountEmail={d.gmail.account_email} />}
      <EnableReplyDetectionDialog open={enabling} onClose={() => setEnabling(false)} />
    </>
  );
}

export function ReplyDetectionView({ gmail, sync, checking = false, error = null, onCheck, onEnable }) {
  if (!gmail) return null;
  const state = detectionState(gmail, sync);
  const lastError = sync?.last_run && ['failed', 'partial'].includes(sync.last_run.status) ? syncErrorText(sync.last_run.error_code) : null;
  return (
    <div className={cn('flex flex-col gap-2 border-b border-zinc-200 px-5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800', state.key === 'error' ? 'bg-amber-50 dark:bg-amber-500/10' : 'bg-zinc-50 dark:bg-zinc-950/40')}>
      <div className="flex items-start gap-2 text-zinc-600 dark:text-zinc-400">
        {gmail.can_read_replies ? <ShieldCheck className="mt-px size-3.5 shrink-0 text-green-600" aria-hidden="true" /> : <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />}
        <div>
          {!gmail.connected ? (
            <span>Replies are recorded by you. Connect Gmail in Settings to send emails.</span>
          ) : !gmail.can_read_replies ? (
            <span>
              <strong className="font-medium text-zinc-800 dark:text-zinc-200">{state.label}.</strong> Gmail is connected with permission to send only, so record replies yourself. That also closes their follow-ups.
            </span>
          ) : (
            <span>
              <strong className="font-medium text-zinc-800 dark:text-zinc-200">{state.label}.</strong>{' '}
              {sync?.last_success_at ? `Last checked ${formatDue(sync.last_success_at)}.` : 'Not checked yet.'} Only the threads of emails you sent are checked; nothing is ever sent.
              {lastError && <span className="block text-amber-800 dark:text-amber-300">{lastError}</span>}
              {error && (
                <span role="alert" className="block text-red-600 dark:text-red-400">
                  {error}
                </span>
              )}
            </span>
          )}
        </div>
      </div>
      {gmail.connected &&
        (gmail.can_read_replies ? (
          <Button size="sm" variant="secondary" icon={RefreshCw} loading={checking} onClick={onCheck}>
            Check for replies
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={onEnable}>
            Enable reply detection
          </Button>
        ))}
    </div>
  );
}
