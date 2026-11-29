import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CalendarClock, Check, Copy, ExternalLink, Send, SkipForward, Sparkles, CheckCheck, AlertTriangle } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Button, Card, EmptyState, Field } from '../components/ui/index.jsx';
import Modal from '../components/shared/Modal.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { useClipboard } from '../hooks/useClipboard.js';
import { followupsApi } from '../api/followups.js';
import { useToast } from '../context/ToastContext.jsx';
import { formatDate, humanize } from '../lib/format.js';
import { cn } from '../lib/cn.js';

const TABS = [
  { key: 'due', label: 'Due now', params: { status: 'open', due: 'today' } },
  { key: 'upcoming', label: 'Upcoming', params: { status: 'open', due: 'upcoming' } },
  { key: 'done', label: 'Done', params: { status: 'done' } },
];
const today = () => new Date().toLocaleDateString('en-CA');

function FollowupEditor({ id, onClose, onChanged }) {
  const toast = useToast();
  const { copy, copied } = useClipboard();
  const state = useAsync(() => followupsApi.get(id), [id]);
  const f = state.data;
  const [body, setBody] = useState('');
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(null);
  const [confirmSend, setConfirmSend] = useState(false);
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
              <Badge tone={f.status === 'approved' ? 'indigo' : 'gray'}>{humanize(f.status)}</Badge>
              <span className="text-zinc-500">Due {formatDate(f.due_date)}</span>
              {open && (
                <input type="date" className="input ml-auto w-auto py-1 text-xs" value={f.due_date} min={today()} onChange={(e) => act('date', () => followupsApi.update(id, { due_date: e.target.value }), 'Rescheduled')} aria-label="Reschedule" />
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
    </Modal>
  );
}

export default function FollowupsPage() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('due');
  const t = TABS.find((x) => x.key === tab);
  const state = useAsync(() => followupsApi.list(t.params), [tab]);
  const openId = params.get('open') ? Number(params.get('open')) : null;

  return (
    <>
      <PageHeader title="Follow-ups" description="Nothing is sent automatically. Review, edit and approve each follow-up yourself." />
      <div className="mb-4 flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
        {TABS.map((x) => (
          <button
            key={x.key}
            onClick={() => setTab(x.key)}
            className={cn('-mb-px border-b-2 px-4 py-2 text-sm', tab === x.key ? 'border-indigo-600 font-medium' : 'border-transparent text-zinc-500 hover:text-zinc-800')}
          >
            {x.label}
          </button>
        ))}
      </div>
      <Card>
        <AsyncBoundary state={state}>
          {(list) =>
            list.length === 0 ? (
              <EmptyState icon={CalendarClock} title={tab === 'due' ? 'Nothing due' : tab === 'upcoming' ? 'Nothing upcoming' : 'No completed follow-ups'} description="A follow-up is scheduled automatically when you send a message." />
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {list.map((f) => {
                  const overdue = f.due_date < today() && ['pending', 'drafted', 'approved'].includes(f.status);
                  return (
                    <li key={f.id}>
                      <button onClick={() => setParams({ open: f.id })} className="flex w-full items-center justify-between gap-4 px-5 py-3 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                        <div>
                          <div className="text-sm font-medium">
                            {f.contact_name} <span className="font-normal text-zinc-500">· #{f.sequence_no}</span>
                          </div>
                          <div className="text-xs text-zinc-500">
                            {f.job_title} at {f.company_name} · {f.channel === 'email' ? 'Email' : 'LinkedIn'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 text-xs">
                          <span className={overdue ? 'font-medium text-red-600' : 'text-zinc-500'}>{overdue ? 'Overdue · ' : ''}{formatDate(f.due_date)}</span>
                          <Badge tone={f.status === 'approved' ? 'indigo' : f.status === 'drafted' ? 'blue' : 'gray'}>{humanize(f.status)}</Badge>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          }
        </AsyncBoundary>
      </Card>
      {openId && <FollowupEditor id={openId} onClose={() => setParams({})} onChanged={state.reload} />}
    </>
  );
}
