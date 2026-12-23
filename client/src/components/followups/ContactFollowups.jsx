import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { CalendarClock, CalendarPlus } from 'lucide-react';
import { Badge, Button, Card, CardHeader, ErrorState, Skeleton } from '../ui/index.jsx';
import ScheduleDialog from './ScheduleDialog.jsx';
import { followupsApi } from '../../api/followups.js';
import { outreachApi } from '../../api/outreach.js';
import { useToast } from '../../context/ToastContext.jsx';
import { followupStatusLabel } from '../../lib/replies.js';
import { FOLLOWUPS_CHANGED, browserTimeZone, formatDue, kindLabel, notifyFollowupsChanged, relativeDue } from '../../lib/followups.js';

/** Conversations you can follow up: sent, or waiting for a reply. */
export const followupChoices = (outreach) =>
  (outreach || [])
    .filter((o) => ['sent', 'no_response'].includes(o.status))
    .map((o) => ({ value: String(o.id), label: `${o.job_title} · ${o.channel === 'email' ? 'Email' : 'LinkedIn'}` }));

/** M8.2 contact page card: the next follow-up, the other open ones, a shortcut to schedule one, and a link to all. */
export default function ContactFollowups({ contactId, rejected = false }) {
  const toast = useToast();
  const tz = browserTimeZone();
  const [state, setState] = useState({ items: [], choices: [], loading: true, error: null });
  const [scheduling, setScheduling] = useState(false);
  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const [page, outreach] = await Promise.all([followupsApi.section({ section: 'open', contact_id: contactId, tz, limit: 10 }), outreachApi.list({ contact_id: contactId })]);
      setState({ items: page.items, choices: followupChoices(outreach), loading: false, error: null });
    } catch (error) {
      setState((s) => ({ ...s, loading: false, error }));
    }
  }, [contactId, tz]);
  useEffect(() => {
    load();
    window.addEventListener(FOLLOWUPS_CHANGED, load);
    return () => window.removeEventListener(FOLLOWUPS_CHANGED, load);
  }, [load]);

  return (
    <>
      <ContactFollowupsView
        {...state}
        contactId={contactId}
        rejected={rejected}
        onRetry={load}
        onSchedule={() => setScheduling(true)}
      />
      <ScheduleDialog
        open={scheduling}
        onClose={() => setScheduling(false)}
        choices={state.choices}
        confirmLabel="Schedule"
        onConfirm={async (iso, outreachId) => {
          await followupsApi.schedule(Number(outreachId), iso, tz);
          toast.success('Follow-up scheduled');
          notifyFollowupsChanged();
        }}
      />
    </>
  );
}

export function ContactFollowupsView({ items = [], choices = [], loading = false, error = null, contactId, rejected = false, onRetry, onSchedule, now }) {
  const [next, ...rest] = items;
  const canSchedule = choices.length > 0 && !rejected;
  return (
    <Card>
      <CardHeader
        title="Follow-ups"
        description="Reminders for this person. Nothing is sent automatically."
        action={
          <Button size="sm" variant="secondary" icon={CalendarPlus} onClick={onSchedule} disabled={!canSchedule} title={rejected ? 'Restore this contact first' : choices.length ? 'Schedule a follow-up' : 'Send a message first'}>
            Schedule
          </Button>
        }
      />
      {loading && items.length === 0 ? (
        <div className="space-y-2 p-5" role="status" aria-label="Loading follow-ups">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      ) : error ? (
        <ErrorState error={{ message: 'Couldn’t load follow-ups.' }} onRetry={onRetry} />
      ) : items.length === 0 ? (
        <p className="px-5 py-4 text-sm text-zinc-500">{choices.length ? 'No follow-up scheduled.' : 'A follow-up can be scheduled once you’ve sent this person a message.'}</p>
      ) : (
        <div className="space-y-3 px-5 py-4 text-sm">
          {rejected && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">You rejected this contact, so these follow-ups are left out of your reminders.</p>}
          <div>
            <div className="text-xs font-medium text-zinc-500 uppercase">Next</div>
            <FollowupLine f={next} now={now} />
          </div>
          {rest.length > 0 && (
            <ul className="space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
              {rest.map((f) => (
                <li key={f.id}>
                  <FollowupLine f={f} now={now} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="border-t border-zinc-100 px-5 py-2.5 text-xs dark:border-zinc-800">
        <Link to={`/followups?contact_id=${contactId}&section=completed`} className="text-indigo-600 hover:underline dark:text-indigo-400">
          All follow-ups with this person
        </Link>
      </div>
    </Card>
  );
}

function FollowupLine({ f, now }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <Link to={`/followups?contact_id=${f.contact_id}&open=${f.id}`} className="font-medium hover:underline">
          {f.job.title}
        </Link>
        <div className="text-xs text-zinc-500">{kindLabel(f)}</div>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <CalendarClock className="size-3.5 text-zinc-400" aria-hidden="true" />
        <time dateTime={f.due_at} className={f.overdue ? 'font-medium text-red-600 dark:text-red-400' : ''}>
          {formatDue(f.due_at)}
        </time>
        <span className={f.overdue ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}>({relativeDue(f.due_at, now)})</span>
        <Badge tone={f.status === 'approved' ? 'indigo' : 'gray'}>{followupStatusLabel(f)}</Badge>
      </div>
    </div>
  );
}
