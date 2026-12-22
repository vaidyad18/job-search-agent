import { useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, CheckCircle2, Send } from 'lucide-react';
import { Button, Card, CardHeader } from '../../components/ui/index.jsx';
import Modal from '../../components/shared/Modal.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { gmailApi } from '../../api/gmail.js';
import { outreachApi } from '../../api/outreach.js';
import { useToast } from '../../context/ToastContext.jsx';
import { parseDbDate } from '../../lib/format.js';
import { resolveChoices } from '../../lib/outreachFlow.js';
import NeedsCheck from '../../components/contacts/NeedsCheck.jsx';
import LinkedInPanel from './LinkedInPanel.jsx';

const when = (v) => parseDbDate(v)?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function EmailLog({ o, onChange }) {
  const toast = useToast();
  if (!o.emails.length) return null;
  async function resolve(e, outcome) {
    try {
      onChange(await gmailApi.resolve(o.id, e.id, outcome));
    } catch (err) {
      toast.error(err.message);
    }
  }
  return (
    <ul className="space-y-2 text-xs">
      {o.emails.map((e) => (
        <li key={e.id} className="rounded-md border border-zinc-200 p-2.5 dark:border-zinc-800">
          <div className="flex items-center gap-1.5 font-medium">
            {e.status === 'sent' ? <CheckCircle2 className="size-3.5 text-emerald-500" /> : <AlertTriangle className="size-3.5 text-amber-500" />}
            {e.status === 'sent' ? `Sent ${when(e.sent_at)}` : e.status === 'failed' ? 'Failed' : 'Outcome unknown'}
            {e.followup_id && <span className="font-normal text-zinc-500">(follow-up)</span>}
          </div>
          <div className="mt-0.5 text-zinc-500">
            To {e.to_email} from {e.from_email}
            {e.gmail_message_id && ` · Gmail id ${e.gmail_message_id}`}
          </div>
          {e.error && <div className="mt-0.5 text-zinc-500">{e.error}</div>}
          {e.status === 'sending' && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-zinc-600 dark:text-zinc-400">
                {resolveChoices(e).includes('not_sent') ? 'Check your Gmail “Sent” folder, then:' : 'Gmail confirmed this email was sent. Record it:'}
              </span>
              <Button size="sm" variant="secondary" onClick={() => resolve(e, 'sent')}>
                It was sent
              </Button>
              {resolveChoices(e).includes('not_sent') && (
                <Button size="sm" variant="secondary" onClick={() => resolve(e, 'not_sent')}>
                  It was not sent
                </Button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function EmailSend({ o, dirty, onChange }) {
  const toast = useToast();
  const gmail = useAsync(() => gmailApi.status(), [o.status]);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const g = gmail.data;

  async function send() {
    setSending(true);
    try {
      onChange(await gmailApi.send(o.id, o.contact_email));
      toast.success('Email sent');
      setConfirming(false);
    } catch (err) {
      toast.error(err.message);
      setConfirming(false);
      onChange(await outreachApi.get(o.id));
    } finally {
      setSending(false);
    }
  }

  const blockers = [];
  if (o.status !== 'approved') blockers.push(o.status === 'draft' ? 'Approve the message first' : null);
  if (dirty) blockers.push('Save your edits first');
  if (!o.contact_eligibility.can_email) blockers.push(o.contact_eligibility.email_block_reason);
  if (g && !g.connected) blockers.push('Gmail is not connected');
  if (g && g.sent_today >= g.daily_limit) blockers.push(`Daily limit reached (${g.sent_today}/${g.daily_limit})`);
  if (o.emails.some((e) => e.status === 'sending')) blockers.push('A previous send has an unknown outcome — resolve it below');
  const realBlockers = blockers.filter(Boolean);

  return (
    <div className="space-y-3">
      {o.status !== 'sent' && <NeedsCheck check={o.contact_needs_check} />}
      {o.status !== 'sent' && (
        <>
          {realBlockers.length > 0 ? (
            <ul className="space-y-1 text-sm text-zinc-600 dark:text-zinc-400">
              {realBlockers.map((b) => (
                <li key={b} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
                  {b === 'Gmail is not connected' ? (
                    <span>
                      Gmail is not connected — <Link to="/settings" className="underline">connect it in Settings</Link>
                    </span>
                  ) : (
                    b
                  )}
                </li>
              ))}
            </ul>
          ) : (
            g && <p className="text-sm text-zinc-600 dark:text-zinc-400">Ready to send from {g.account_email}. {g.sent_today}/{g.daily_limit} sent today.</p>
          )}
          <Button icon={Send} disabled={realBlockers.length > 0 || !g} onClick={() => setConfirming(true)}>
            Send via Gmail
          </Button>
        </>
      )}
      <EmailLog o={o} onChange={onChange} />
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Send this email?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button icon={Send} loading={sending} onClick={send}>
              Send now
            </Button>
          </>
        }
      >
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="text-xs text-zinc-500">From</dt>
            <dd>{g?.account_email}</dd>
          </div>
          <div>
            <dt className="text-xs text-zinc-500">To</dt>
            <dd className="font-medium">
              {o.contact_name} &lt;{o.contact_email}&gt;
            </dd>
          </div>
          <div>
            <dt className="text-xs text-zinc-500">Subject</dt>
            <dd>{o.subject}</dd>
          </div>
          <div>
            <dt className="text-xs text-zinc-500">Message</dt>
            <dd className="max-h-60 overflow-auto rounded-md bg-zinc-50 p-3 whitespace-pre-wrap dark:bg-zinc-800/60">{o.body}</dd>
          </div>
        </dl>
      </Modal>
    </div>
  );
}

export default function SendPanel({ outreach: o, dirty, onChange }) {
  if (o.status === 'draft' && !o.emails?.length) return null;
  if (o.channel === 'linkedin' && o.status !== 'approved') return null;
  return (
    <Card>
      <CardHeader title={o.channel === 'email' ? 'Send' : 'Send on LinkedIn'} />
      <div className="p-5">{o.channel === 'email' ? <EmailSend o={o} dirty={dirty} onChange={onChange} /> : <LinkedInPanel o={o} onChange={onChange} />}</div>
    </Card>
  );
}
