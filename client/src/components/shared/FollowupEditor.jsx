import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Check, Copy, ExternalLink, Send, SkipForward, Sparkles, CheckCheck, AlertTriangle, CalendarClock, RotateCcw } from 'lucide-react';
import { AsyncBoundary, Badge, Button, Field } from '../ui/index.jsx';
import Modal from './Modal.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useClipboard } from '../../hooks/useClipboard.js';
import { followupsApi } from '../../api/followups.js';
import { useToast } from '../../context/ToastContext.jsx';
import { formatDate } from '../../lib/format.js';
import { cn } from '../../lib/cn.js';
import ScheduleDialog from '../followups/ScheduleDialog.jsx';
import { browserTimeZone, formatDue, relativeDue } from '../../lib/followups.js';
import { closedByReply, followupStatusLabel, notifyRepliesChanged } from '../../lib/replies.js';

/** A stored UTC time ("YYYY-MM-DD HH:MM:SS") → ISO. */
const isoOf = (t) => (t ? `${String(t).replace(' ', 'T')}Z` : null);

/**
 * Follow-up editor (modal): preview, edit, generate/regenerate, resolve flags, approve, send via Gmail after an explicit
 * confirmation, mark complete or skip (stop). Used by the dashboard and the follow-ups page.
 */
export default function FollowupEditor({ id, onClose, onChanged }) {
  const toast = useToast();
  const { copy, copied } = useClipboard();
  const state = useAsync(() => followupsApi.get(id), [id]);
  const f = state.data;
  const [body, setBody] = useState('');
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(null);
  const [confirmSend, setConfirmSend] = useState(false);
  const [scheduling, setScheduling] = useState(null); // 'reschedule' | 'reopen'
  useEffect(() => {
    if (f) {
      setBody(f.body || '');
      setSubject(f.subject || '');
    }
  }, [f?.body, f?.subject]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = f && ['pending', 'drafted', 'approved'].includes(f.status);
  const dirty = f && (body !== (f.body || '') || (f.channel === 'email' && subject !== (f.subject || '')));

  async function act(name, fn, msg) {
    setBusy(name);
    try {
      const r = await fn();
      state.setData(r);
      onChanged();
      if (msg) toast.success(msg);
      return r;
    } catch (err) {
      toast.error(err.message);
      // M8.3: the pre-send check found a reply (or a message to review). Nothing was sent; show the new state.
      if (err.code === 'REPLY_DETECTED' || err.code === 'REPLY_NEEDS_REVIEW') {
        setConfirmSend(false);
        notifyRepliesChanged();
        onChanged();
        state.reload?.();
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal open onClose={onClose} size="lg" title={f ? `Follow-up #${f.sequence_no} to ${f.contact_name}` : 'Follow-up'} description={f && `${f.job_title} at ${f.company_name} · ${f.channel === 'email' ? 'Email (reply in thread)' : 'LinkedIn'}`}>
      <AsyncBoundary state={state}>
        {() => (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone={f.status === 'approved' || closedByReply(f) ? 'indigo' : 'gray'}>{followupStatusLabel(f)}</Badge>
              <span className="text-zinc-500">
                Due {f.due_at ? formatDue(isoOf(f.due_at)) : formatDate(f.due_date)}
                {open && f.due_at && ` (${relativeDue(isoOf(f.due_at))})`}
              </span>
              {open && (
                <Button size="sm" variant="ghost" icon={CalendarClock} className="ml-auto" onClick={() => setScheduling('reschedule')}>
                  Reschedule
                </Button>
              )}
              {['completed', 'skipped'].includes(f.status) && !(closedByReply(f) && f.outreach_status === 'replied') && (
                <Button size="sm" variant="ghost" icon={RotateCcw} className="ml-auto" onClick={() => setScheduling('reopen')}>
                  Reopen
                </Button>
              )}
            </div>
            {f.channel === 'email' && f.body && (
              <Field label="Subject">
                <input className="input" value={subject} disabled={!open} onChange={(e) => setSubject(e.target.value)} />
              </Field>
            )}
            {f.body || dirty ? (
              <Field label="Message">
                <textarea className="input" rows={8} value={body} disabled={!open} onChange={(e) => setBody(e.target.value)} />
              </Field>
            ) : (
              open && (
                <div className="rounded-lg border border-dashed border-zinc-300 p-5 text-center dark:border-zinc-700">
                  <p className="mb-3 text-sm text-zinc-500">No draft yet.</p>
                  <div className="flex justify-center gap-2">
                    <Button icon={Sparkles} loading={busy === 'gen'} onClick={() => act('gen', () => followupsApi.generate(id), 'Draft generated')}>
                      Generate with AI
                    </Button>
                    <Button variant="secondary" onClick={() => setBody(' ')}>
                      Write myself
                    </Button>
                  </div>
                </div>
              )
            )}
            {f.flags.length > 0 && (
              <div className="space-y-2">
                {f.flags.map((fl) => (
                  <div key={fl.text} className={cn('flex items-start justify-between gap-2 rounded-md p-2.5 text-sm', fl.dismissed ? 'bg-zinc-50 text-zinc-500 dark:bg-zinc-800/50' : 'bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200')}>
                    <span className="flex gap-1.5">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {fl.text}
                      {fl.dismissed && ' (confirmed by you)'}
                    </span>
                    {!fl.dismissed && open && (
                      <Button size="sm" variant="secondary" onClick={() => act('flag', () => followupsApi.dismissFlag(id, fl.text))}>
                        This is true
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {open && (
              <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                <Button variant="ghost" icon={SkipForward} onClick={() => act('skip', () => followupsApi.mark(id, 'skipped'), 'Skipped')}>
                  Skip
                </Button>
                <Button variant="ghost" icon={CheckCheck} onClick={() => act('done', () => followupsApi.mark(id, 'completed'), 'Marked complete')} title="You followed up some other way">
                  Mark complete
                </Button>
                {f.body && (
                  <Button variant="secondary" icon={Sparkles} loading={busy === 'gen'} onClick={() => act('gen', () => followupsApi.generate(id), 'New draft generated')}>
                    Regenerate
                  </Button>
                )}
                {dirty && (
                  <Button variant="secondary" loading={busy === 'save'} onClick={() => act('save', () => followupsApi.update(id, { body: body.trim(), ...(f.channel === 'email' ? { subject } : {}) }), 'Saved')}>
                    Save
                  </Button>
                )}
                {f.status !== 'approved' && f.body && !dirty && (
                  <Button icon={Check} disabled={f.open_flags > 0} loading={busy === 'approve'} onClick={() => act('approve', () => followupsApi.approve(id), 'Approved')}>
                    Approve
                  </Button>
                )}
                {f.status === 'approved' && !dirty && f.channel === 'email' && (
                  <Button icon={Send} onClick={() => setConfirmSend(true)}>
                    Send via Gmail
                  </Button>
                )}
                {f.status === 'approved' && !dirty && f.channel === 'linkedin' && (
                  <>
                    <Button variant="secondary" icon={copied ? Check : Copy} onClick={() => copy(f.body)}>
                      {copied ? 'Copied' : 'Copy'}
                    </Button>
                    {f.contact_linkedin_url && (
                      <a href={f.contact_linkedin_url} target="_blank" rel="noopener noreferrer">
                        <Button variant="secondary" icon={ExternalLink}>
                          Open profile
                        </Button>
                      </a>
                    )}
                    <Button icon={Check} onClick={() => act('sent', () => followupsApi.mark(id, 'sent'), 'Marked as sent')}>
                      I sent it
                    </Button>
                  </>
                )}
              </div>
            )}
            <Link to={`/outreach/${f.outreach_id}`} className="block text-xs text-zinc-500 hover:underline">
              View original message →
            </Link>
            <Modal
              open={confirmSend}
              onClose={() => setConfirmSend(false)}
              title="Send this follow-up?"
              description={`To ${f.contact_name} <${f.contact_email}>, as a reply in the original thread.`}
              footer={
                <>
                  <Button variant="secondary" onClick={() => setConfirmSend(false)}>
                    Cancel
                  </Button>
                  <Button icon={Send} loading={busy === 'send'} onClick={() => act('send', () => followupsApi.send(id, f.contact_email), 'Follow-up sent').then(() => setConfirmSend(false))}>
                    Send now
                  </Button>
                </>
              }
            >
              <p className="text-sm whitespace-pre-wrap">{f.body}</p>
            </Modal>
          </div>
        )}
      </AsyncBoundary>
      <ScheduleDialog
        open={!!scheduling}
        onClose={() => setScheduling(null)}
        title={scheduling === 'reopen' ? 'Reopen follow-up' : 'Reschedule follow-up'}
        initial={isoOf(f?.due_at)}
        confirmLabel={scheduling === 'reopen' ? 'Reopen' : 'Reschedule'}
        onConfirm={async (iso) => {
          const r = scheduling === 'reopen' ? await followupsApi.reopen(id, iso, browserTimeZone()) : await followupsApi.reschedule(id, iso, browserTimeZone());
          state.setData(r);
          onChanged();
          toast.success(scheduling === 'reopen' ? 'Reopened' : 'Rescheduled');
        }}
      />
    </Modal>
  );
}
