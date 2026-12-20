import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AlertTriangle, ArrowLeft, ExternalLink, FileText, Pencil, Trash2, Users, Rocket } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Badge, Button, Card, CardHeader } from '../../components/ui/index.jsx';
import Modal from '../../components/shared/Modal.jsx';
import JobForm, { jobToForm, formToJob } from '../../components/shared/JobForm.jsx';
import { fieldErrors } from '../../components/shared/FormFields.jsx';
import ApplicationEditor from '../../components/shared/ApplicationEditor.jsx';
import { ApplicationStatusBadge } from '../../components/shared/StatusBadge.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { jobsApi } from '../../api/jobs.js';
import { jobFeedApi } from '../../api/jobFeed.js';
import { useToast } from '../../context/ToastContext.jsx';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, optionLabel } from '../../lib/constants.js';
import { humanize } from '../../lib/format.js';

const DETAIL_LISTS = [
  ['key_requirements', 'Key requirements'],
  ['responsibilities', 'Responsibilities'],
  ['qualifications', 'Qualifications'],
  ['education_requirements', 'Education'],
  ['benefits', 'Benefits'],
];

function formatSalary(j) {
  if (j.salary_min == null && j.salary_max == null) return null;
  const f = (n) => (n == null ? '?' : Number(n).toLocaleString());
  return `${j.salary_currency || ''} ${f(j.salary_min)}${j.salary_max != null && j.salary_max !== j.salary_min ? ` – ${f(j.salary_max)}` : ''}${j.salary_period ? ` / ${j.salary_period}` : ''}`.trim();
}

function Meta({ label, children }) {
  if (!children) return null;
  return (
    <div>
      <dt className="text-xs text-zinc-500">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

/** Jobs saved with company + role only: say so plainly, and let the user paste the JD whenever they have it. */
function MissingDescription({ jobId, onAdded }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true);
    try {
      const { job, warnings } = await jobsApi.addDescription(jobId, text);
      onAdded(job);
      setText('');
      toast.success(warnings?.length ? 'Job description added — review the extracted details' : 'Job description added');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="border-amber-300 dark:border-amber-500/30">
      <div className="space-y-3 p-5">
        <div className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">No job description saved yet</p>
            <p className="mt-0.5">
              Contacts are found from the company and role only, and messages are general referral requests built from your profile — no skills or requirements are assumed. Paste the
              full description to get role-specific matching and messages.
            </p>
          </div>
        </div>
        <textarea className="input" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the full job description" aria-label="Job description" />
        <div className="flex justify-end">
          <Button size="sm" icon={FileText} onClick={add} loading={busy} disabled={text.trim().length < 50}>
            Add job description
          </Button>
        </div>
      </div>
    </Card>
  );
}

export default function JobDetailPage() {
  const { jobId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const state = useAsync(async () => {
    const job = await jobsApi.get(jobId);
    // A Job Feed entry that is not tracked yet has no application.
    const application = job.application_id != null ? await jobsApi.application(jobId) : null;
    return { job, application };
  }, [jobId]);
  const [editing, setEditing] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  async function saveEdit() {
    setSaving(true);
    try {
      const job = await jobsApi.update(jobId, formToJob(editing));
      state.setData((d) => ({ ...d, job }));
      setEditing(null);
      toast.success('Job updated');
    } catch (err) {
      setErrors(fieldErrors(err));
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  const [tracking, setTracking] = useState(false);
  async function startTracking() {
    setTracking(true);
    try {
      const job = await jobFeedApi.track(jobId);
      state.setData({ job, application: await jobsApi.application(jobId) });
      toast.success('Now tracking this job');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setTracking(false);
    }
  }

  async function remove() {
    if (!confirm('Delete this job and its application record?')) return;
    try {
      await jobsApi.remove(jobId);
      toast.success('Job deleted');
      navigate('/jobs');
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <AsyncBoundary state={state}>
      {({ job, application }) => (
        <>
          <PageHeader
            title={job.title}
            actions={
              <>
                <Button variant="secondary" icon={Pencil} onClick={() => (setErrors({}), setEditing(jobToForm(job)))}>
                  Edit
                </Button>
                <Button variant="ghost" icon={Trash2} onClick={remove} aria-label="Delete job" />
              </>
            }
          >
            <Link to="/jobs" className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800">
              <ArrowLeft className="size-3" /> Jobs
            </Link>
            <div className="mb-1 flex items-center gap-2 text-sm text-zinc-500">
              <Link to={`/companies/${job.company_id}`} className="font-medium text-zinc-700 hover:underline dark:text-zinc-300">
                {job.company_name}
              </Link>
              {application && <ApplicationStatusBadge status={application.status} />}
            </div>
          </PageHeader>

          <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
            <div className="space-y-6">
              {(job.description || '').trim().length < 50 && <MissingDescription jobId={jobId} onAdded={(updated) => state.setData((d) => ({ ...d, job: updated }))} />}
              <Card>
                <div className="p-5">
                  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                    <Meta label="Location">{job.location}</Meta>
                    <Meta label="Employment">{job.employment_type && optionLabel(EMPLOYMENT_TYPES, job.employment_type)}</Meta>
                    <Meta label="Workplace">{job.workplace_type && optionLabel(WORKPLACE_TYPES, job.workplace_type)}</Meta>
                    <Meta label="Department">{job.department}</Meta>
                    <Meta label="Experience">{job.experience_text}</Meta>
                    <Meta label="Seniority">{job.seniority_level && humanize(job.seniority_level)}</Meta>
                    <Meta label="Category">{job.job_category && humanize(job.job_category)}</Meta>
                    <Meta label="Salary">{formatSalary(job)}</Meta>
                    <Meta label="Source">{humanize(job.source_type)}</Meta>
                  </dl>
                  {(job.required_skills.length > 0 || job.nice_to_have_skills.length > 0) && (
                    <div className="mt-5 space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {job.required_skills.map((s) => (
                          <Badge key={s} tone="indigo">
                            {s}
                          </Badge>
                        ))}
                      </div>
                      {job.nice_to_have_skills.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-zinc-500">Nice to have:</span>
                          {job.nice_to_have_skills.map((s) => (
                            <Badge key={s}>{s}</Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="mt-5 flex flex-wrap gap-2">
                    {job.job_url && (
                      <a href={job.job_url} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="secondary" icon={ExternalLink}>
                          Job posting
                        </Button>
                      </a>
                    )}
                    {job.application_url && job.application_url !== job.job_url && (
                      <a href={job.application_url} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="secondary" icon={ExternalLink}>
                          Apply
                        </Button>
                      </a>
                    )}
                    <Link to={`/jobs/${job.id}/discover`}>
                      <Button size="sm" variant="secondary" icon={Users}>
                        Find contacts
                      </Button>
                    </Link>
                    <Link to={`/jobs/${job.id}/campaign`}>
                      <Button size="sm" icon={Rocket}>
                        Outreach campaign
                      </Button>
                    </Link>
                  </div>
                </div>
              </Card>
              {DETAIL_LISTS.some(([k]) => job[k]?.length > 0) && (
                <Card>
                  <CardHeader title="Requirements & details" />
                  <div className="grid gap-5 p-5 sm:grid-cols-2">
                    {DETAIL_LISTS.filter(([k]) => job[k]?.length > 0).map(([k, label]) => (
                      <div key={k}>
                        <div className="label">{label}</div>
                        <ul className="list-disc space-y-1 pl-4 text-sm text-zinc-700 dark:text-zinc-300">
                          {job[k].map((x, i) => (
                            <li key={i}>{x}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                    {job.tech_stack?.length > 0 && (
                      <div>
                        <div className="label">Tech stack</div>
                        <p className="text-sm">{job.tech_stack.join(', ')}</p>
                      </div>
                    )}
                    {job.hiring_contacts?.length > 0 && (
                      <div>
                        <div className="label">Hiring contacts named in the JD</div>
                        <ul className="space-y-1 text-sm">
                          {job.hiring_contacts.map((h, i) => (
                            <li key={i}>{[h.name, h.title, h.email].filter(Boolean).join(' · ')}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </Card>
              )}
              <Card>
                <CardHeader title="Job description" />
                <div className="p-5 text-sm leading-relaxed whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">{job.description || 'No job description saved.'}</div>
                {job.original_description && job.original_description !== job.description && (
                  <details className="border-t border-zinc-200 px-5 py-3 text-sm dark:border-zinc-800">
                    <summary className="cursor-pointer text-zinc-500">Original job description (as extracted)</summary>
                    <div className="mt-3 whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">{job.original_description}</div>
                  </details>
                )}
              </Card>
            </div>
            <Card className="h-fit">
              <CardHeader title="Application" />
              <div className="p-5">
                {application ? (
                  <ApplicationEditor
                    key={application.updated_at}
                    application={application}
                    onChange={(a) => state.setData((d) => ({ ...d, application: a }))}
                  />
                ) : (
                  <div className="space-y-3 text-sm">
                    <p className="text-zinc-600 dark:text-zinc-400">This job is in your Job Feed but not tracked yet.</p>
                    <Button onClick={startTracking} loading={tracking}>
                      Start tracking
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          </div>

          <Modal
            open={!!editing}
            onClose={() => setEditing(null)}
            title="Edit job"
            size="lg"
            footer={
              <>
                <Button variant="secondary" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button onClick={saveEdit} loading={saving}>
                  Save
                </Button>
              </>
            }
          >
            {editing && <JobForm values={editing} errors={errors} onChange={(k, v) => setEditing((f) => ({ ...f, [k]: v }))} />}
          </Modal>
        </>
      )}
    </AsyncBoundary>
  );
}
