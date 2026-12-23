import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Check, CheckCheck, Copy, ExternalLink, Mail, MessageSquareReply, Rocket, Send, ThumbsDown, UserCheck, X, PenLine, Sparkles, Bot, Hand } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Button, Card, CardHeader, EmptyState } from '../../components/ui/index.jsx';
import Modal from '../../components/shared/Modal.jsx';
import { EmailBadge } from '../../components/shared/ContactBits.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useClipboard } from '../../hooks/useClipboard.js';
import { campaignsApi } from '../../api/campaigns.js';
import { gmailApi } from '../../api/gmail.js';
import { useToast } from '../../context/ToastContext.jsx';
import { ROLE_LEVEL_LABELS, TONES } from '../../lib/constants.js';
import NeedsCheck from '../../components/contacts/NeedsCheck.jsx';
import { cn } from '../../lib/cn.js';
import CampaignPerformanceStrip from '../../components/analytics/CampaignPerformanceStrip.jsx';

const STATE = {
  discovered: ['gray', 'Discovered'],
  draft_ready: ['indigo', 'Draft ready'],
  connection_pending: ['amber', 'Connection pending'],
  connected: ['blue', 'Connected'],
  referral_pending: ['amber', 'Referral message pending'],
  referral_sent: ['blue', 'Referral sent'],
  email_sent: ['blue', 'Email sent'],
  replied: ['green', 'Replied'],
  followup_due: ['red', 'Follow-up due'],
  not_interested: ['gray', 'Not interested'],
  closed: ['gray', 'Closed'],
};
const STATS = [
  ['contacts', 'Contacts discovered'],
  ['linkedin_available', 'LinkedIn profiles'],
  ['verified_emails', 'Verified emails'],
  ['connection_pending', 'Connections pending'],
  ['connected', 'Connections accepted'],
  ['referral_pending', 'Referrals to send'],
  ['emails_sent', 'Emails sent'],
  ['replies', 'Replies'],
  ['followups_due', 'Follow-ups due'],
];

function CopyBtn({ text }) {
  const { copy, copied } = useClipboard();
  return (
    <Button size="sm" variant="secondary" icon={copied ? Check : Copy} onClick={() => copy(text)}>
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}
const OpenProfile = ({ url, label = 'Open LinkedIn profile' }) =>
  url ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      <Button size="sm" variant="secondary" icon={ExternalLink}>
        {label}
      </Button>
    </a>
  ) : null;

/** One contact's sequence: LinkedIn (user actions) and Gmail (app actions after approval). */
function ContactCard({ row, onAction, onSendEmail, busy }) {
  const [tone, label] = STATE[row.effective_state] || STATE.discovered;
  const terminal = ['replied', 'not_interested', 'closed'].includes(row.state);
  const li = row.linkedin;
  const ref = row.referral;
  return (
    <li className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Link to={`/contacts/${row.contact_id}`} className="font-medium hover:underline">
              {row.full_name}
            </Link>
            <Badge tone={tone}>{label}</Badge>
            <Badge>{ROLE_LEVEL_LABELS[row.role_level] || 'Other'}</Badge>
            <NeedsCheck check={row.needs_check} compact />
          </div>
          <div className="text-xs text-zinc-500">{row.designation}</div>
          {row.next_action && !terminal && <div className="mt-1 text-xs font-medium text-indigo-700 dark:text-indigo-300">Next: {row.next_action}</div>}
          {row.last_error && <div className="mt-1 text-xs text-red-600">{row.last_error}</div>}
        </div>
        {!terminal && (
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant="ghost" icon={MessageSquareReply} onClick={() => onAction(row, 'replied')}>
              Replied
            </Button>
            <Button size="sm" variant="ghost" icon={ThumbsDown} onClick={() => onAction(row, 'not_interested')}>
              Not interested
            </Button>
            <Button size="sm" variant="ghost" icon={X} onClick={() => onAction(row, 'close')} aria-label="Close" title="Close (no further contact)" />
          </div>
        )}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {/* LinkedIn — always a user action */}
        <div className="rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-zinc-500 uppercase">
            <Hand className="size-3.5" /> LinkedIn · you send it
          </div>
          {!row.linkedin_url ? (
            <p className="text-xs text-zinc-500">No LinkedIn profile URL.</p>
          ) : ref && ['referral_pending', 'referral_sent'].includes(row.state) ? (
            <>
              <div className="text-xs text-zinc-500">Referral message {ref.status === 'sent' ? '(sent)' : ''}</div>
              <p className="mt-1 whitespace-pre-wrap">{ref.body}</p>
              {ref.open_flags > 0 && <p className="mt-1 text-xs text-amber-700">Fact-check flags to resolve — open it in Follow-ups.</p>}
              {row.state === 'referral_pending' && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <CopyBtn text={ref.body} />
                  <OpenProfile url={row.linkedin_url} label="Open profile → Message" />
                  <Link to={`/followups?open=${ref.id}`}>
                    <Button size="sm" variant="ghost" icon={PenLine}>
                      Edit
                    </Button>
                  </Link>
                  <Button size="sm" icon={Check} loading={busy} onClick={() => onAction(row, 'referral_sent')}>
                    I sent it
                  </Button>
                </div>
              )}
            </>
          ) : li ? (
            <>
              <div className="text-xs text-zinc-500">
                Connection note · {li.body?.length || 0} chars · {li.status}
                {li.open_claims > 0 && <span className="text-amber-700"> · {li.open_claims} flag(s)</span>}
              </div>
              <p className="mt-1 whitespace-pre-wrap">{li.body}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {li.status === 'draft' && (
                  <Link to={`/outreach/${li.id}`}>
                    <Button size="sm" variant="secondary" icon={PenLine}>
                      Review & approve
                    </Button>
                  </Link>
                )}
                {['draft_ready', 'email_sent'].includes(row.state) && li.status === 'approved' && (
                  <>
                    <CopyBtn text={li.body} />
                    <OpenProfile url={row.linkedin_url} label="Open profile → Connect → Add a note" />
                    <Button size="sm" icon={Check} loading={busy} onClick={() => onAction(row, 'connection_sent')}>
                      I sent it
                    </Button>
                  </>
                )}
                {row.state === 'connection_pending' && (
                  <>
                    <OpenProfile url={row.linkedin_url} label="Check profile" />
                    <Button size="sm" icon={UserCheck} loading={busy} onClick={() => onAction(row, 'connection_accepted')}>
                      They accepted
                    </Button>
                  </>
                )}
                {row.state === 'connected' && (
                  <Button size="sm" icon={Sparkles} loading={busy} onClick={() => onAction(row, 'prepare_referral')}>
                    Prepare referral message
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-zinc-500">No connection note yet — include this contact when preparing the campaign.</p>
          )}
        </div>

        {/* Email — app sends via Gmail after explicit approval */}
        <div className="rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-zinc-500 uppercase">
            <Bot className="size-3.5" /> Email · sent by the app after your approval
          </div>
          <NeedsCheck check={row.needs_check} className="mb-2" />
          {row.email ? (
            <>
              <div className="text-xs text-zinc-500">
                To {row.email_address || ''} · <span className="font-medium">{row.email.subject}</span> · {row.email.status}
              </div>
              <p className="mt-1 line-clamp-4 whitespace-pre-wrap">{row.email.body}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Link to={`/outreach/${row.email.id}`}>
                  <Button size="sm" variant="secondary" icon={PenLine}>
                    {row.email.status === 'draft' ? 'Review & approve' : 'Open'}
                  </Button>
                </Link>
                {row.email.status === 'approved' && row.can_email && !terminal && (
                  <Button size="sm" icon={Send} onClick={() => onSendEmail(row)}>
                    Send via Gmail
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-zinc-500">
              {row.email_address ? (
                <>
                  {row.email_address} <EmailBadge status={row.email_status} /> — {row.email_block_reason || 'no draft yet'}
                </>
              ) : (
                `No email: ${row.email_search_note || 'none found'}`
              )}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

export default function CampaignPage() {
  const { jobId } = useParams();
  const toast = useToast();
  const state = useAsync(() => campaignsApi.get(jobId), [jobId]);
  const gmail = useAsync(() => gmailApi.status(), []);
  const [selected, setSelected] = useState(null);
  const [channels, setChannels] = useState({ linkedin: true, email: true });
  const [tone, setTone] = useState('professional');
  const [busy, setBusy] = useState(null);
  const [startOpen, setStartOpen] = useState(false);
  const [sendPick, setSendPick] = useState({});
  const [confirmEmail, setConfirmEmail] = useState(null);
  const set = (d) => state.setData(d);

  async function run(name, fn, msg) {
    setBusy(name);
    try {
      const d = await fn();
      set(d);
      if (msg) toast.success(typeof msg === 'function' ? msg(d) : msg);
      return d;
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <AsyncBoundary state={state}>
      {(d) => {
        const approvedAvail = d.available.filter((c) => c.review_status === 'approved');
        const sel = selected ?? approvedAvail.slice(0, 10).map((c) => c.id);
        const rows = d.contacts;
        const sendable = rows.filter((r) => r.email?.status === 'approved' && r.can_email && !['replied', 'not_interested', 'closed'].includes(r.state));
        const drafts = rows.flatMap((r) => [r.linkedin, r.email].filter((x) => x?.status === 'draft'));
        return (
          <>
            <PageHeader title="Outreach campaign" description={`${d.job.title} at ${d.job.company_name}${d.campaign ? ` · ${d.campaign.status}` : ''}`}>
              <Link to={`/jobs/${jobId}`} className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800">
                <ArrowLeft className="size-3" /> Back to job
              </Link>
            </PageHeader>

            <div className="mb-6 grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9">
              {STATS.map(([k, label]) => (
                <Card key={k} className="p-3">
                  <div className="text-[11px] leading-tight text-zinc-500">{label}</div>
                  <div className={cn('mt-1 text-xl font-semibold tabular-nums', k === 'followups_due' && d.stats[k] > 0 && 'text-red-600')}>{d.stats[k]}</div>
                </Card>
              ))}
            </div>

            {d.campaign && <CampaignPerformanceStrip jobId={jobId} />}

            <Card className="mb-6">
              <CardHeader
                title={d.campaign ? 'Add contacts / prepare more drafts' : 'Start Outreach Campaign'}
                description="Generates a personalised LinkedIn connection note for every contact with a profile, and an email for every contact with a verified or confirmed address. Nothing is sent at this step."
              />
              <div className="space-y-4 p-5">
                {d.available.length === 0 ? (
                  <p className="text-sm text-zinc-500">
                    {d.contacts.length ? 'All relevant contacts are in the campaign.' : 'No contacts yet.'}{' '}
                    <Link to={`/jobs/${jobId}/discover`} className="text-indigo-600 underline">
                      Discover contacts
                    </Link>
                  </p>
                ) : (
                  <ul className="grid gap-1.5 sm:grid-cols-2">
                    {d.available.map((c) => (
                      <li key={c.id}>
                        <label className={cn('flex items-start gap-2 text-sm', c.review_status !== 'approved' && 'opacity-60')}>
                          <input
                            type="checkbox"
                            className="mt-1"
                            disabled={c.review_status !== 'approved'}
                            checked={sel.includes(c.id)}
                            onChange={(e) => setSelected(e.target.checked ? [...sel, c.id] : sel.filter((x) => x !== c.id))}
                          />
                          <span>
                            <span className="font-medium">{c.full_name}</span> <span className="text-xs text-zinc-500">· {ROLE_LEVEL_LABELS[c.role_level]}</span> <NeedsCheck check={c.needs_check} compact />
                            <span className="block text-xs text-zinc-500">
                              {c.linkedin_url ? 'LinkedIn ✓' : 'No LinkedIn'} · {c.can_email ? 'Email ✓' : 'No sendable email'}
                              {c.review_status !== 'approved' && ' · approve on the Discover page first'}
                            </span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={channels.linkedin} onChange={(e) => setChannels((c) => ({ ...c, linkedin: e.target.checked }))} /> LinkedIn notes
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={channels.email} onChange={(e) => setChannels((c) => ({ ...c, email: e.target.checked }))} /> Emails
                  </label>
                  <select className="input w-auto" value={tone} onChange={(e) => setTone(e.target.value)} aria-label="Tone">
                    {TONES.map((t) => (
                      <option key={t} value={t}>
                        {t[0].toUpperCase() + t.slice(1)}
                      </option>
                    ))}
                  </select>
                  <Button
                    className="ml-auto"
                    icon={Rocket}
                    disabled={!sel.length || (!channels.linkedin && !channels.email)}
                    loading={busy === 'prepare'}
                    onClick={() =>
                      run('prepare', () => campaignsApi.prepare(jobId, { contact_ids: sel, channels, tone }), (r) => {
                        const n = r.prepared.filter((p) => p.linkedin === 'drafted' || p.email === 'drafted').length;
                        return `Drafts generated for ${n} contact(s) — review below`;
                      })
                    }
                  >
                    {d.campaign ? 'Prepare drafts' : 'Start Outreach Campaign'}
                  </Button>
                </div>
              </div>
            </Card>

            {d.contacts.length > 0 && (
              <Card>
                <CardHeader
                  title={`Campaign (${d.contacts.length})`}
                  description="LinkedIn steps are done by you on LinkedIn — the app only records what you confirm. Emails are sent by the app through Gmail, only after you approve and confirm them."
                  action={
                    <div className="flex flex-wrap gap-2">
                      {drafts.length > 0 && (
                        <Button size="sm" variant="secondary" icon={CheckCheck} loading={busy === 'approve'} onClick={() => run('approve', () => campaignsApi.approveDrafts(jobId), (r) => `${r.approved.length} approved${r.blocked.length ? `, ${r.blocked.length} need attention` : ''}`)}>
                          Approve clean drafts ({drafts.length})
                        </Button>
                      )}
                      <Button
                        size="sm"
                        icon={Rocket}
                        onClick={() => {
                          setSendPick(Object.fromEntries(sendable.map((r) => [r.email.id, true])));
                          setStartOpen(true);
                        }}
                      >
                        {d.campaign?.status === 'active' ? 'Send approved emails' : 'Review & start campaign'}
                      </Button>
                    </div>
                  }
                />
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {rows.map((r) => (
                    <ContactCard
                      key={r.id}
                      row={r}
                      busy={busy === `a${r.id}`}
                      onAction={(row, a) => run(`a${row.id}`, () => campaignsApi.action(row.id, a), 'Updated')}
                      onSendEmail={(row) => setConfirmEmail(row)}
                    />
                  ))}
                </ul>
              </Card>
            )}
            {d.contacts.length === 0 && d.campaign && <EmptyState title="No contacts in this campaign yet" />}

            <Modal
              open={startOpen}
              onClose={() => setStartOpen(false)}
              size="lg"
              title="Start campaign"
              description="Review what will happen. Only the emails you tick are sent, from your Gmail, right now."
              footer={
                <>
                  <Button variant="secondary" onClick={() => setStartOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    icon={Rocket}
                    loading={busy === 'start'}
                    onClick={async () => {
                      const ids = sendable.filter((r) => sendPick[r.email.id]).map((r) => r.email.id);
                      const recips = sendable.filter((r) => sendPick[r.email.id]).map((r) => r.email_address);
                      const res = await run('start', () => campaignsApi.start(jobId, { send_email_outreach_ids: ids, confirm_recipients: recips }));
                      if (res) {
                        const ok = res.sends.filter((s) => s.status === 'sent').length;
                        const bad = res.sends.filter((s) => s.status !== 'sent');
                        toast.success(`Campaign active — ${ok} email(s) sent`);
                        bad.forEach((b) => toast.error(b.error));
                        setStartOpen(false);
                      }
                    }}
                  >
                    {sendable.some((r) => sendPick[r.email.id]) ? `Start & send ${sendable.filter((r) => sendPick[r.email.id]).length} email(s)` : 'Start campaign'}
                  </Button>
                </>
              }
            >
              <div className="space-y-4 text-sm">
                <section>
                  <h3 className="mb-1.5 flex items-center gap-1.5 font-semibold">
                    <Mail className="size-4" /> Sent now by the app via Gmail {gmail.data?.connected ? `(${gmail.data.account_email}, ${gmail.data.sent_today}/${gmail.data.daily_limit} today)` : '— Gmail not connected'}
                  </h3>
                  {sendable.length === 0 ? (
                    <p className="text-zinc-500">No approved emails to verified/confirmed addresses.</p>
                  ) : (
                    <ul className="space-y-2">
                      {sendable.map((r) => (
                        <li key={r.id} className="rounded-md border border-zinc-200 p-2.5 dark:border-zinc-800">
                          <label className="flex items-start gap-2">
                            <input type="checkbox" className="mt-1" checked={!!sendPick[r.email.id]} onChange={(e) => setSendPick((s) => ({ ...s, [r.email.id]: e.target.checked }))} />
                            <span>
                              <span className="font-medium">To: {r.full_name} &lt;{r.email_address}&gt;</span>
                              <span className="block">Subject: {r.email.subject}</span>
                              <span className="mt-1 block max-h-32 overflow-auto rounded bg-zinc-50 p-2 text-xs whitespace-pre-wrap dark:bg-zinc-800/60">{r.email.body}</span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section>
                  <h3 className="mb-1.5 flex items-center gap-1.5 font-semibold">
                    <Hand className="size-4" /> Your LinkedIn actions (not automated)
                  </h3>
                  <p className="text-zinc-600 dark:text-zinc-400">
                    {rows.filter((r) => r.linkedin?.status === 'approved' && r.state === 'draft_ready').length} connection note(s) are ready. For each one: Copy → Open profile → Connect → Add a note → paste → Send, then click "I sent it".
                    The app never sends anything on LinkedIn.
                  </p>
                </section>
              </div>
            </Modal>

            <Modal
              open={!!confirmEmail}
              onClose={() => setConfirmEmail(null)}
              title="Send this email via Gmail?"
              footer={
                <>
                  <Button variant="secondary" onClick={() => setConfirmEmail(null)}>
                    Cancel
                  </Button>
                  <Button icon={Send} loading={busy === 'send'} onClick={async () => (await run('send', () => campaignsApi.sendEmail(confirmEmail.id, confirmEmail.email_address), 'Email sent')) && setConfirmEmail(null)}>
                    Send now
                  </Button>
                </>
              }
            >
              {confirmEmail && (
                <dl className="space-y-2 text-sm">
                  <div>
                    <dt className="text-xs text-zinc-500">From</dt>
                    <dd>{gmail.data?.account_email || 'Gmail not connected'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">To</dt>
                    <dd className="font-medium">
                      {confirmEmail.full_name} &lt;{confirmEmail.email_address}&gt;
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Subject</dt>
                    <dd>{confirmEmail.email.subject}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Message</dt>
                    <dd className="max-h-60 overflow-auto rounded-md bg-zinc-50 p-3 whitespace-pre-wrap dark:bg-zinc-800/60">{confirmEmail.email.body}</dd>
                  </div>
                </dl>
              )}
            </Modal>
          </>
        );
      }}
    </AsyncBoundary>
  );
}
