import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, Check, ExternalLink, Pencil, Trash2, X } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Button, Card, CardHeader } from '../../components/ui/index.jsx';
import ContactFormModal from '../../components/shared/ContactFormModal.jsx';
import { VerificationBadge, ReviewBadge, ScoreBar, EmailBadge } from '../../components/shared/ContactBits.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { contactsApi } from '../../api/contacts.js';
import { useToast } from '../../context/ToastContext.jsx';
import { ROLE_LEVEL_LABELS } from '../../lib/constants.js';
import { formatDate, humanize } from '../../lib/format.js';

function Row({ label, children }) {
  return (
    <div className="grid grid-cols-3 gap-2 py-2 text-sm">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="col-span-2 break-words">{children || '—'}</dd>
    </div>
  );
}

export default function ContactDetailPage() {
  const { contactId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const state = useAsync(() => contactsApi.get(contactId), [contactId]);
  const [editing, setEditing] = useState(false);

  async function review(status) {
    try {
      state.setData(await contactsApi.review(contactId, status));
    } catch (err) {
      toast.error(err.message);
    }
  }
  async function remove() {
    if (!confirm('Delete this contact?')) return;
    try {
      await contactsApi.remove(contactId);
      navigate('/contacts');
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <AsyncBoundary state={state}>
      {(c) => (
        <>
          <PageHeader
            title={c.full_name}
            description={[c.designation, c.company_name].filter(Boolean).join(' at ')}
            actions={
              <>
                {c.review_status !== 'approved' && (
                  <Button variant="secondary" icon={Check} onClick={() => review('approved')}>
                    Approve
                  </Button>
                )}
                {c.review_status !== 'rejected' && (
                  <Button variant="ghost" icon={X} onClick={() => review('rejected')}>
                    Reject
                  </Button>
                )}
                <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                  Edit
                </Button>
                <Button variant="ghost" icon={Trash2} onClick={remove} aria-label="Delete" />
              </>
            }
          >
            <Link to="/contacts" className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800">
              <ArrowLeft className="size-3" /> Contacts
            </Link>
          </PageHeader>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Details" />
              <dl className="divide-y divide-zinc-100 px-5 dark:divide-zinc-800">
                <Row label="Status">
                  <span className="flex flex-wrap gap-1.5">
                    <ReviewBadge status={c.review_status} />
                    <VerificationBadge status={c.verification_status} />
                  </span>
                </Row>
                <Row label="Company">
                  <Link to={`/companies/${c.company_id}`} className="hover:underline">
                    {c.company_name}
                  </Link>
                </Row>
                <Row label="Role">{ROLE_LEVEL_LABELS[c.role_level]}{c.excluded && ' (excluded by default)'}</Row>
                <Row label="Location">{c.location}</Row>
                <Row label="Department">{c.department}</Row>
                <Row label="LinkedIn">
                  {c.linkedin_url && (
                    <a href={c.linkedin_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400">
                      Open profile <ExternalLink className="size-3" />
                    </a>
                  )}
                </Row>
                <Row label="Email">
                  {!c.email && c.email_search_note && <span className="text-xs text-zinc-500">{c.email_search_note}</span>}
                  {c.email && (
                    <span className="flex flex-wrap items-center gap-2">
                      {c.email} <EmailBadge status={c.email_status} />
                      {c.email_source_url && (
                        <a href={c.email_source_url} target="_blank" rel="noopener noreferrer" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
                          source
                        </a>
                      )}
                    </span>
                  )}
                </Row>
                <Row label="Can email">{c.can_email ? <span className="text-emerald-600">Yes</span> : <span className="text-zinc-500">No — {c.email_block_reason}</span>}</Row>
                <Row label="GitHub">{c.github_username && <a className="hover:underline" href={`https://github.com/${c.github_username}`} target="_blank" rel="noopener noreferrer">@{c.github_username}</a>}</Row>
                <Row label="Notes">{c.notes}</Row>
              </dl>
            </Card>
            <div className="space-y-6">
              <Card>
                <CardHeader title="Sources" description="Where each detail came from." />
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {c.sources.map((s) => (
                    <li key={s.id} className="space-y-1 px-5 py-3 text-sm">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{humanize(s.source_type)}</span>
                        <span className="text-xs text-zinc-500">{formatDate(s.retrieved_at)}</span>
                      </div>
                      {s.source_url && (
                        <a href={s.source_url} target="_blank" rel="noopener noreferrer" className="block truncate text-xs text-indigo-600 hover:underline dark:text-indigo-400">
                          {s.source_url}
                        </a>
                      )}
                      {s.evidence_snippet && <p className="text-xs text-zinc-500 italic">“{s.evidence_snippet}”</p>}
                      {s.fields_supported.length > 0 && <p className="text-xs text-zinc-500">Supports: {s.fields_supported.map(humanize).join(', ')}</p>}
                    </li>
                  ))}
                </ul>
              </Card>
              <Card>
                <CardHeader title="Linked jobs" />
                {c.jobs.length === 0 ? (
                  <p className="p-5 text-sm text-zinc-500">Not linked to any job.</p>
                ) : (
                  <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {c.jobs.map((j) => (
                      <li key={j.job_id} className="space-y-1 px-5 py-3 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <Link to={`/jobs/${j.job_id}/discover`} className="font-medium hover:underline">
                            {j.job_title}
                          </Link>
                          <ScoreBar value={j.relevance_score} label="Relevance" />
                        </div>
                        <p className="text-xs text-zinc-500">{j.relevance_reason}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
          <ContactFormModal open={editing} onClose={() => setEditing(false)} contact={c} onSaved={(u) => state.setData(u)} />
        </>
      )}
    </AsyncBoundary>
  );
}
