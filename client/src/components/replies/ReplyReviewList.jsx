import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Check, X } from 'lucide-react';
import { Badge, Button } from '../ui/index.jsx';
import { repliesApi } from '../../api/replies.js';
import { useToast } from '../../context/ToastContext.jsx';
import { formatDue } from '../../lib/followups.js';
import { REPLIES_CHANGED, REPLY_KIND_LABELS, gmailThreadUrl, notifyRepliesChanged } from '../../lib/replies.js';

/**
 * M8.3 "Needs your review": messages found in a thread the app sent that it can't be sure are the contact's reply
 * (another sender, an automatic reply, a delivery failure). They never count as replies until you confirm one.
 */
export default function ReplyReviewList({ contactId, accountEmail, api = repliesApi }) {
  const toast = useToast();
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(null);
  const load = useCallback(async () => {
    try {
      setItems((await api.list({ status: 'needs_review', contact_id: contactId, limit: 20 })).items);
    } catch {
      setItems([]);
    }
  }, [api, contactId]);
  useEffect(() => {
    load();
    window.addEventListener(REPLIES_CHANGED, load);
    return () => window.removeEventListener(REPLIES_CHANGED, load);
  }, [load]);

  async function decide(r, action) {
    setBusy(r.id);
    try {
      await api[action](r.id);
      toast.success(action === 'confirm' ? 'Recorded as their reply' : 'Dismissed: not a reply');
      notifyRepliesChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  }
  return <ReplyReviewView items={items} busyId={busy} onDecide={decide} accountEmail={accountEmail} />;
}

export function ReplyReviewView({ items = [], busyId = null, onDecide, accountEmail }) {
  if (!items.length) return null;
  return (
    <section aria-label="Needs your review" className="border-b border-zinc-200 dark:border-zinc-800">
      <h3 className="px-5 pt-4 pb-1 text-xs font-medium text-amber-700 dark:text-amber-400">Needs your review ({items.length})</h3>
      <p className="px-5 pb-2 text-xs text-zinc-500">Found in a thread you sent, but not clearly the contact’s reply. They don’t count as replies unless you confirm.</p>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
        {items.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Link to={`/contacts/${r.contact_id}`} className="font-medium hover:underline">
                  {r.contact_name}
                </Link>
                <Badge tone="amber">{REPLY_KIND_LABELS[r.kind] || 'Message'}</Badge>
              </div>
              <div className="text-xs text-zinc-500">
                From {r.from_email || 'an unknown sender'} · {formatDue(r.received_at)} · {r.job.title} at {r.company}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {gmailThreadUrl(r.gmail_thread_id, accountEmail) && (
                <a href={gmailThreadUrl(r.gmail_thread_id, accountEmail)} target="_blank" rel="noreferrer" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
                  Open in Gmail
                </a>
              )}
              <Button size="sm" variant="secondary" icon={Check} disabled={busyId === r.id} onClick={() => onDecide?.(r, 'confirm')}>
                It’s their reply
              </Button>
              <Button size="sm" variant="ghost" icon={X} disabled={busyId === r.id} onClick={() => onDecide?.(r, 'dismiss')}>
                Not a reply
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
