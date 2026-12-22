import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AlertTriangle, ArrowLeft, CheckCircle2, RefreshCw, Save, ShieldAlert, ShieldCheck, Trash2, History, Check } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Button, Card, CardHeader, Field } from '../../components/ui/index.jsx';
import { OutreachStatusBadge } from '../../components/shared/StatusBadge.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { outreachApi } from '../../api/outreach.js';
import { useToast } from '../../context/ToastContext.jsx';
import { MESSAGE_TYPES, TONES, optionLabel } from '../../lib/constants.js';
import { humanize, parseDbDate } from '../../lib/format.js';
import SendPanel from './SendPanel.jsx';
import NeedsCheck from '../../components/contacts/NeedsCheck.jsx';
import TrackingPanel from './TrackingPanel.jsx';

const EDITABLE = ['draft', 'approved'];
const ORIGIN = { ai: 'AI draft', edit: 'Your edit', regenerate: 'Regenerated' };
const when = (v) => parseDbDate(v)?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function ClaimsPanel({ o, onDismiss, busy }) {
  const flagged = o.claims.filter((c) => c.status === 'unsupported');
  const ok = o.claims.filter((c) => c.status !== 'unsupported');
  return (
    <Card>
      <CardHeader
        title="Fact check"
        description="Every statement must come from your profile, the job, or the recipient's verified details."
        action={flagged.length ? <ShieldAlert className="size-5 text-amber-500" /> : <ShieldCheck className="size-5 text-emerald-500" />}
      />
      <div className="space-y-3 p-4 text-sm">
        {flagged.length === 0 && <p className="text-emerald-700 dark:text-emerald-400">No unsupported claims found.</p>}
        {flagged.map((c) => (
          <div key={c.id} className="rounded-md border border-amber-300 bg-amber-50 p-2.5 dark:border-amber-500/30 dark:bg-amber-500/10">
            <p className="text-amber-900 dark:text-amber-200">{c.claim_text}</p>
            {EDITABLE.includes(o.status) && (
              <div className="mt-2 flex items-center gap-2">
                <span className="text-xs text-zinc-500">Edit the message, or</span>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => onDismiss(c)}>
                  This is true
                </Button>
              </div>
            )}
          </div>
        ))}
        {o.warnings.length > 0 && (
          <div className="space-y-1">
            {o.warnings.map((w) => (
              <p key={w} className="flex items-start gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                <AlertTriangle className="mt-0.5 size-3 shrink-0 text-zinc-400" /> {w}
              </p>
            ))}
          </div>
        )}
        {ok.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer text-zinc-500">{ok.length} supported / confirmed statements</summary>
            <ul className="mt-2 space-y-1.5">
              {ok.map((c) => (
                <li key={c.id} className="flex gap-1.5">
                  <CheckCircle2 className="mt-0.5 size-3 shrink-0 text-emerald-500" />
                  <span>
                    {c.claim_text}
                    {c.status === 'dismissed' && <span className="text-zinc-400"> (confirmed by you)</span>}
                    {c.evidence_ref && <span className="block text-zinc-400">{c.evidence_ref}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}

export default function OutreachComposerPage() {
  const { outreachId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const state = useAsync(() => outreachApi.get(outreachId), [outreachId]);
  const o = state.data;
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tone, setTone] = useState('professional');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    if (!o) return;
    setSubject(o.subject || '');
    setBody(o.body || '');
    setTone(o.tone || 'professional');
  }, [o?.current_version_id, o?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = o && (body !== (o.body || '') || (o.channel === 'email' && subject !== (o.subject || '')));

  async function act(name, fn, msg) {
    setBusy(name);
    try {
      state.setData(await fn());
      if (msg) toast.success(msg);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirm('Delete this draft and its history?')) return;
    try {
      await outreachApi.remove(outreachId);
      navigate('/outreach');
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <AsyncBoundary state={state}>
      {() => {
        const editable = EDITABLE.includes(o.status);
        const words = body.trim() ? body.trim().split(/\s+/).length : 0;
        return (
          <>
            <PageHeader
              title={`${optionLabel(MESSAGE_TYPES, o.message_type)} to ${o.contact_name}`}
              description={`${o.job_title} at ${o.company_name} · ${o.channel === 'email' ? 'Email' : 'LinkedIn'}`}
              actions={
                <>
                  <OutreachStatusBadge status={o.status} />
                  {editable && <Button variant="ghost" icon={Trash2} onClick={remove} aria-label="Delete draft" />}
                </>
              }
            >
              <Link to="/outreach" className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800">
                <ArrowLeft className="size-3" /> Outreach
              </Link>
            </PageHeader>

            {o.other_outreach_to_contact.length > 0 && (
              <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                You've already contacted {o.contact_name} about: {o.other_outreach_to_contact.map((x) => `${x.job_title} (${humanize(x.status)}, ${x.channel})`).join('; ')}. Consider
                mentioning it or waiting.
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
              <div className="space-y-6">
                <Card>
                  <div className="space-y-4 p-5">
                    {o.channel === 'email' && (
                      <Field label="Subject">
                        <input className="input" value={subject} disabled={!editable} onChange={(e) => setSubject(e.target.value)} />
                      </Field>
                    )}
                    <Field label="Message">
                      <textarea className="input font-[inherit] leading-relaxed" rows={14} value={body} disabled={!editable} onChange={(e) => setBody(e.target.value)} />
                    </Field>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-zinc-500">
                        {words} words · {body.length} characters
                      </span>
                      {editable && (
                        <div className="flex gap-2">
                          <Button variant="secondary" icon={Save} disabled={!dirty} loading={busy === 'save'} onClick={() => act('save', () => outreachApi.saveContent(outreachId, { subject: subject || null, body }), 'Saved — fact check re-run')}>
                            Save edits
                          </Button>
                          <Button
                            icon={Check}
                            disabled={dirty || o.open_claims > 0 || o.status === 'approved'}
                            loading={busy === 'approve'}
                            onClick={() => act('approve', () => outreachApi.approve(outreachId), 'Approved')}
                            title={dirty ? 'Save your edits first' : o.open_claims ? 'Resolve flagged claims first' : ''}
                          >
                            {o.status === 'approved' ? 'Approved' : 'Approve'}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                </Card>

                {editable && (
                  <Card>
                    <CardHeader title="Regenerate" description="Creates a new version. Your current text stays in the history." />
                    <div className="flex flex-wrap items-end gap-2 p-5">
                      <Field label="Tone">
                        <select className="input w-auto" value={tone} onChange={(e) => setTone(e.target.value)}>
                          {TONES.map((t) => (
                            <option key={t} value={t}>
                              {t[0].toUpperCase() + t.slice(1)}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <div className="min-w-48 flex-1">
                        <Field label="Instructions (optional)">
                          <input className="input" value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. shorter, mention my React project" maxLength={500} />
                        </Field>
                      </div>
                      <Button
                        variant="secondary"
                        icon={RefreshCw}
                        loading={busy === 'regen'}
                        onClick={() => {
                          if (dirty && !confirm('Discard unsaved edits and regenerate?')) return;
                          act('regen', () => outreachApi.regenerate(outreachId, { tone, instructions: instructions || null }), 'New version generated');
                        }}
                      >
                        Regenerate
                      </Button>
                    </div>
                  </Card>
                )}

                <SendPanel outreach={o} dirty={dirty} onChange={state.setData} />
                <TrackingPanel o={o} onChange={state.setData} />
              </div>

              <div className="space-y-6">
                <ClaimsPanel o={o} busy={busy === 'dismiss'} onDismiss={(c) => act('dismiss', () => outreachApi.dismissClaim(outreachId, c.id))} />
                <Card>
                  <CardHeader title="Recipient" />
                  <div className="space-y-1 p-4 text-sm">
                    <Link to={`/contacts/${o.contact_id}`} className="font-medium hover:underline">
                      {o.contact_name}
                    </Link>
                    <div className="text-xs text-zinc-500">{o.contact_designation}</div>
                    <NeedsCheck check={o.contact_needs_check} className="mt-1.5" />
                    {o.channel === 'email' && (
                      <div className="pt-1 text-xs">
                        {o.contact_eligibility.can_email ? (
                          <Badge tone="green">Can email {o.contact_email}</Badge>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-400">Can't email: {o.contact_eligibility.email_block_reason}</span>
                        )}
                      </div>
                    )}
                  </div>
                </Card>
                <Card>
                  <CardHeader title="Versions" action={<History className="size-4 text-zinc-400" />} />
                  <ul className="divide-y divide-zinc-100 text-xs dark:divide-zinc-800">
                    {o.versions.map((v) => (
                      <li key={v.id} className="flex items-center justify-between gap-2 px-4 py-2">
                        <span>
                          <span className="font-medium">{ORIGIN[v.origin] ?? v.origin}</span>
                          {v.tone && <span className="text-zinc-500"> · {v.tone}</span>}
                          <span className="block text-zinc-400">{when(v.created_at)}</span>
                        </span>
                        {v.id === o.current_version_id ? (
                          <Badge tone="indigo">Current</Badge>
                        ) : (
                          editable && (
                            <Button size="sm" variant="ghost" onClick={() => act('restore', () => outreachApi.restore(outreachId, v.id), 'Version restored')}>
                              Restore
                            </Button>
                          )
                        )}
                      </li>
                    ))}
                  </ul>
                </Card>
                <Card>
                  <CardHeader title="Activity" />
                  <ul className="space-y-1.5 p-4 text-xs text-zinc-600 dark:text-zinc-400">
                    {o.events.map((e) => (
                      <li key={e.id}>
                        <span className="text-zinc-400">{when(e.created_at)}</span> · {humanize(e.event_type)}
                        {e.payload?.claim && <span className="text-zinc-400"> — “{e.payload.claim}”</span>}
                      </li>
                    ))}
                  </ul>
                </Card>
              </div>
            </div>
          </>
        );
      }}
    </AsyncBoundary>
  );
}
