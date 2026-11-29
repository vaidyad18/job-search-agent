import { Link } from 'react-router';
import { CalendarPlus, MessageSquareReply, Clock, XCircle } from 'lucide-react';
import { Badge, Button, Card, CardHeader } from '../../components/ui/index.jsx';
import { outreachApi } from '../../api/outreach.js';
import { useToast } from '../../context/ToastContext.jsx';
import { formatDate, humanize } from '../../lib/format.js';

const AFTER_SEND = ['sent', 'replied', 'no_response', 'unsuccessful'];
const ACTIONS = [
  { status: 'replied', label: 'Got a reply', icon: MessageSquareReply },
  { status: 'no_response', label: 'No response', icon: Clock },
  { status: 'unsuccessful', label: 'Unsuccessful', icon: XCircle },
];
const FU_TONE = { pending: 'amber', drafted: 'indigo', approved: 'indigo', sent: 'green', completed: 'green', skipped: 'gray' };

/** Outcome tracking (replies are marked manually — the app has no inbox access) and the follow-up schedule. */
export default function TrackingPanel({ o, onChange }) {
  const toast = useToast();
  if (!AFTER_SEND.includes(o.status)) return null;

  async function act(fn, msg) {
    try {
      onChange(await fn());
      if (msg) toast.success(msg);
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <Card>
      <CardHeader title="Tracking" description={`Sent ${formatDate(o.sent_at)}${o.replied_at ? ` · replied ${formatDate(o.replied_at)}` : ''}. Mark replies yourself — the app can't read your inbox.`} />
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap gap-2">
          {ACTIONS.filter((a) => a.status !== o.status).map((a) => (
            <Button key={a.status} size="sm" variant="secondary" icon={a.icon} onClick={() => act(() => outreachApi.setStatus(o.id, a.status), 'Status updated')}>
              {a.label}
            </Button>
          ))}
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="label mb-0">Follow-ups</span>
            {['sent', 'no_response'].includes(o.status) && (
              <Button size="sm" variant="ghost" icon={CalendarPlus} onClick={() => act(() => outreachApi.scheduleFollowup(o.id), 'Follow-up scheduled')}>
                Schedule another
              </Button>
            )}
          </div>
          {o.followups.length === 0 ? (
            <p className="text-xs text-zinc-500">None scheduled.</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {o.followups.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-2">
                  <span>
                    #{f.sequence_no} · due {formatDate(f.due_date)}
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge tone={FU_TONE[f.status]}>{humanize(f.status)}</Badge>
                    {['pending', 'drafted', 'approved'].includes(f.status) && (
                      <Link to={`/followups?open=${f.id}`} className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
                        Open
                      </Link>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}
