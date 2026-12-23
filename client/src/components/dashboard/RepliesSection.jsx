import { useState } from 'react';
import { MessageSquareReply } from 'lucide-react';
import { Button, EmptyState, ErrorState } from '../ui/index.jsx';
import { RowsSkeleton, SectionHeader } from './shared.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { systemApi } from '../../api/system.js';
import { outreachApi } from '../../api/outreach.js';
import { formatDate } from '../../lib/format.js';
import { awaitingReply, repliedRows } from '../../lib/dashboardFlow.js';
import { gmailThreadUrl } from '../../lib/replies.js';
import RecordReplyDialog from '../replies/RecordReplyDialog.jsx';
import ReplyDetectionPanel from '../replies/ReplyDetectionPanel.jsx';

function GmailLink({ r }) {
  const url = gmailThreadUrl(r.gmail_thread_id);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
      Open in Gmail
    </a>
  );
}

function Row({ r, children, meta }) {
  return (
    <li className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-zinc-900 dark:text-white">
          {r.contact_name} <span className="font-normal text-zinc-500">· {r.contact_email}</span>
        </p>
        <p className="truncate text-xs text-zinc-500">
          {r.job_title} at {r.company_name} · {meta}
        </p>
      </div>
      {children}
    </li>
  );
}

/**
 * E. Replies: who answered and who you're still waiting on. Replies are what you record (with the day they arrived and a
 * note), plus, only if you turned on reply detection, what the app found in the threads it sent. Messages it isn't sure
 * about wait for your review and never count as replies on their own. Recording a reply closes that email's follow-ups.
 */
export default function RepliesSection({ onChanged }) {
  const state = useAsync(() => systemApi.dashboardOutreach(), []);
  const [busy, setBusy] = useState({});
  const [error, setError] = useState(null);
  const [recording, setRecording] = useState(null);

  async function mark(r, status) {
    setBusy((b) => ({ ...b, [r.id]: status }));
    setError(null);
    try {
      await outreachApi.setStatus(r.id, status);
      await state.reload();
      onChanged?.();
    } catch (err) {
      setError(`${r.contact_name}: ${err.message}`);
    } finally {
      setBusy((b) => ({ ...b, [r.id]: null }));
    }
  }

  const rows = state.data || [];
  const replied = repliedRows(rows);
  const waiting = awaitingReply(rows);

  return (
    <>
      <SectionHeader title="Replies" description="Who answered, and who you're still waiting on." />
      <ReplyDetectionPanel onChanged={() => { state.reload(); onChanged?.(); }} />
      {error && (
        <p role="alert" className="border-b border-zinc-200 px-5 py-2.5 text-sm text-red-600 dark:border-zinc-800 dark:text-red-400">
          {error}
        </p>
      )}
      {state.loading && !state.data ? (
        <RowsSkeleton label="Loading replies" />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : !replied.length && !waiting.length ? (
        <EmptyState icon={MessageSquareReply} title="No sent emails yet" description="Once you send referral emails, you can record replies here." />
      ) : (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
          <section aria-label="Replies recorded">
            <h3 className="px-5 pt-4 pb-1 text-xs font-medium text-zinc-500">Replied ({replied.length})</h3>
            {replied.length ? (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {replied.map((r) => (
                  <Row key={r.id} r={r} meta={`replied ${formatDate(r.replied_at)}`}>
                    <GmailLink r={r} />
                  </Row>
                ))}
              </ul>
            ) : (
              <p className="px-5 pb-4 text-sm text-zinc-500">No replies recorded yet.</p>
            )}
          </section>
          <section aria-label="Waiting for a reply">
            <h3 className="px-5 pt-4 pb-1 text-xs font-medium text-zinc-500">Waiting for a reply ({waiting.length})</h3>
            {waiting.length ? (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {waiting.map((r) => (
                  <Row key={r.id} r={r} meta={`${r.status === 'no_response' ? 'marked no response' : 'sent'} ${formatDate(r.sent_at)}`}>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <GmailLink r={r} />
                      <Button size="sm" variant="secondary" onClick={() => setRecording(r)}>
                        Record reply
                      </Button>
                      {r.status === 'sent' && (
                        <Button size="sm" variant="ghost" loading={busy[r.id] === 'no_response'} onClick={() => mark(r, 'no_response')}>
                          No response
                        </Button>
                      )}
                    </div>
                  </Row>
                ))}
              </ul>
            ) : (
              <p className="px-5 pb-4 text-sm text-zinc-500">Nobody to wait on.</p>
            )}
          </section>
        </div>
      )}
      <RecordReplyDialog outreach={recording} open={!!recording} onClose={() => setRecording(null)} onRecorded={() => { state.reload(); onChanged?.(); }} />
    </>
  );
}
