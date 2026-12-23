import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { MessageSquareReply } from 'lucide-react';
import { Badge, Button, Card, CardHeader, ErrorState, Skeleton } from '../ui/index.jsx';
import RecordReplyDialog from './RecordReplyDialog.jsx';
import ReplyDetectionPanel from './ReplyDetectionPanel.jsx';
import { outreachApi } from '../../api/outreach.js';
import { formatDue } from '../../lib/followups.js';
import { REPLIES_CHANGED, gmailThreadUrl } from '../../lib/replies.js';

const AFTER_SEND = ['sent', 'no_response', 'replied', 'unsuccessful'];
/** This contact's sent conversations, replied first. */
export const contactConversations = (outreach) =>
  (outreach || []).filter((o) => AFTER_SEND.includes(o.status)).sort((a, b) => (a.status === 'replied') === (b.status === 'replied') ? String(b.sent_at).localeCompare(String(a.sent_at)) : a.status === 'replied' ? -1 : 1);

/** M8.3 contact page card: each conversation's reply status, record a reply, Open in Gmail, and messages to review. */
export default function ContactReplies({ contactId }) {
  const [state, setState] = useState({ items: [], loading: true, error: null });
  const [recording, setRecording] = useState(null);
  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      setState({ items: contactConversations(await outreachApi.list({ contact_id: contactId })), loading: false, error: null });
    } catch (error) {
      setState((s) => ({ ...s, loading: false, error }));
    }
  }, [contactId]);
  useEffect(() => {
    load();
    window.addEventListener(REPLIES_CHANGED, load);
    return () => window.removeEventListener(REPLIES_CHANGED, load);
  }, [load]);
  return (
    <Card>
      <CardHeader title="Replies" description="Who answered. Record replies yourself, or let reply detection find them in the emails you sent." />
      <ReplyDetectionPanel contactId={contactId} />
      <ContactRepliesView {...state} onRetry={load} onRecord={setRecording} />
      <RecordReplyDialog outreach={recording} open={!!recording} onClose={() => setRecording(null)} />
    </Card>
  );
}

export function ContactRepliesView({ items = [], loading = false, error = null, onRetry, onRecord }) {
  if (loading && !items.length)
    return (
      <div className="space-y-2 p-5" role="status" aria-label="Loading replies">
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  if (error) return <ErrorState error={{ message: 'Couldn’t load replies.' }} onRetry={onRetry} />;
  if (!items.length) return <p className="px-5 py-4 text-sm text-zinc-500">Nothing sent to this person yet.</p>;
  return (
    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
      {items.map((o) => (
        <li key={o.id} className="flex flex-col gap-2 px-5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <Link to={`/outreach/${o.id}`} className="font-medium hover:underline">
              {o.job_title}
            </Link>
            <span className="text-zinc-500"> · {o.channel === 'email' ? 'Email' : 'LinkedIn'}</span>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
              {o.status === 'replied' ? (
                <Badge tone="green">
                  <MessageSquareReply className="mr-1 inline size-3" aria-hidden="true" />
                  Replied{o.replied_at ? ` ${formatDue(`${String(o.replied_at).replace(' ', 'T')}Z`)}` : ''}
                </Badge>
              ) : o.status === 'unsuccessful' ? (
                <Badge tone="gray">Unsuccessful</Badge>
              ) : (
                <span className="text-zinc-500">Waiting for a reply · sent {o.sent_at ? formatDue(`${String(o.sent_at).replace(' ', 'T')}Z`) : ''}</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {gmailThreadUrl(o.gmail_thread_id) && (
              <a href={gmailThreadUrl(o.gmail_thread_id)} target="_blank" rel="noreferrer" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
                Open in Gmail
              </a>
            )}
            {['sent', 'no_response'].includes(o.status) && (
              <Button size="sm" variant="secondary" onClick={() => onRecord?.(o)}>
                Record reply
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
