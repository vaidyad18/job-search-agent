import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertTriangle, CheckCircle2, CircleSlash, Link2, ClipboardPaste, XCircle } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { Button, Card, CardHeader, Field } from '../../components/ui/index.jsx';
import JobForm, { jobToForm, formToJob, FieldStatus, JOB_FIELDS } from '../../components/shared/JobForm.jsx';
import { fieldErrors } from '../../components/shared/FormFields.jsx';
import { jobsApi } from '../../api/jobs.js';
import { useToast } from '../../context/ToastContext.jsx';
import { cn } from '../../lib/cn.js';
import { humanize } from '../../lib/format.js';

const STEP_ICON = { ok: CheckCircle2, error: XCircle, not_found: CircleSlash, skipped: CircleSlash, weak: AlertTriangle };
const STEP_COLOR = { ok: 'text-emerald-500', error: 'text-red-500', weak: 'text-amber-500' };

export default function AddJobPage() {
  const toast = useToast();
  const navigate = useNavigate();
  const [mode, setMode] = useState('url');
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [result, setResult] = useState(null);
  const [needsPaste, setNeedsPaste] = useState(null);
  const [form, setForm] = useState(null);
  const [meta, setMeta] = useState(null);
  const [company, setCompany] = useState({ name: '', website: '' });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  async function extract(e) {
    e.preventDefault();
    setExtracting(true);
    setNeedsPaste(null);
    try {
      const input = mode === 'url' ? { url: url.trim(), ...(text.trim() ? { text } : {}) } : { text, ...(url.trim() ? { url: url.trim() } : {}) };
      const res = await jobsApi.extract(input);
      setResult(res);
      setForm(jobToForm(res.draft));
      setMeta(res.draft.field_meta || null);
      setCompany({ name: res.draft.company.name || '', website: res.draft.company.website || '' });
      setErrors({});
    } catch (err) {
      if (err.code === 'PASTE_REQUIRED' || err.code === 'ROBOTS_DISALLOWED' || err.code === 'ACCESS_RESTRICTED') {
        setNeedsPaste(err.message);
        setMode('paste');
      } else toast.error(err.message);
    } finally {
      setExtracting(false);
    }
  }

  function manual() {
    setResult({ draft: { source_type: 'manual', raw_extraction: null }, steps: [], warnings: [] });
    setForm(jobToForm({ job_url: url || null, description: text || null }));
    setMeta(null);
    setCompany({ name: '', website: '' });
  }

  async function save() {
    setSaving(true);
    setErrors({});
    try {
      const job = await jobsApi.create({
        ...formToJob(form),
        company: { name: company.name, website: company.website || null },
        source_type: result.draft.source_type,
        ats_job_id: result.draft.ats_job_id ?? null,
        raw_extraction: result.draft.raw_extraction ?? null,
        original_description: result.draft.original_description ?? null,
        hiring_contacts: result.draft.hiring_contacts ?? [],
        field_meta: meta,
      });
      toast.success('Job saved');
      navigate(`/jobs/${job.id}`);
    } catch (err) {
      if (err.code === 'DUPLICATE_JOB') {
        toast.error('This job is already saved');
        navigate(`/jobs/${err.details.job_id}`);
        return;
      }
      const fe = fieldErrors(err);
      setErrors(fe);
      toast.error(fe.company ? 'Company name is required' : err.message);
    } finally {
      setSaving(false);
    }
  }

  function markEdited(k) {
    setMeta((m) => (m ? { ...m, [k]: { status: 'explicit', confidence: 1, source: 'user' } } : m));
  }
  function edit(k, v) {
    setForm((f) => ({ ...f, [k]: v }));
    markEdited(k);
  }

  if (form) {
    const filled = meta ? JOB_FIELDS.filter((f) => meta[f.name] && meta[f.name].status !== 'not_found').length : 0;
    return (
      <>
        <PageHeader
          title="Review job"
          description={
            meta
              ? `${filled} of ${JOB_FIELDS.length} fields filled automatically. “In JD” = stated in the posting, “Inferred” = classified by AI/rules, “Not found” = not in the posting.`
              : 'Check the details before saving.'
          }
        />
        {result.existing_job_id && (
          <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            This job is already saved. <Link to={`/jobs/${result.existing_job_id}`} className="font-medium underline">Open it</Link>
          </div>
        )}
        {result.warnings.map((w, i) => (
          <div key={i} className="mb-2 flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {w}
          </div>
        ))}
        <div className="grid gap-6 lg:grid-cols-[1fr_16rem]">
          <Card>
            <div className="space-y-4 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={<>Company *{meta && <span className="ml-1.5"><FieldStatus meta={meta.company_name} /></span>}</>} error={errors.company}>
                  <input className="input" value={company.name} onChange={(e) => { setCompany((c) => ({ ...c, name: e.target.value })); markEdited('company_name'); }} />
                </Field>
                <Field label="Company website" hint="Used to match the same company across jobs">
                  <input className="input" placeholder="https://" value={company.website} onChange={(e) => setCompany((c) => ({ ...c, website: e.target.value }))} />
                </Field>
              </div>
              <JobForm values={form} errors={errors} meta={meta} onChange={edit} />
              {result.draft.hiring_contacts?.length > 0 && (
                <div className="rounded-md border border-zinc-200 p-3 text-sm dark:border-zinc-800">
                  <div className="label">Hiring contacts named in the JD</div>
                  <ul className="space-y-0.5">
                    {result.draft.hiring_contacts.map((h, i) => (
                      <li key={i}>{[h.name, h.title, h.email].filter(Boolean).join(' · ')}</li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-zinc-500">These are added as contacts when you run “Find contacts” on the saved job.</p>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setForm(null)}>
                  Back
                </Button>
                <Button onClick={save} loading={saving}>
                  Save job
                </Button>
              </div>
            </div>
          </Card>
          {result.steps.length > 0 && (
            <Card className="h-fit">
              <CardHeader title="Extraction steps" description={`Source: ${humanize(result.draft.source_type)}`} />
              <ul className="space-y-2 p-4 text-xs">
                {result.steps.map((s, i) => {
                  const Icon = STEP_ICON[s.status] || CircleSlash;
                  return (
                    <li key={i} className="flex gap-2">
                      <Icon className={cn('mt-0.5 size-3.5 shrink-0', STEP_COLOR[s.status] || 'text-zinc-400')} />
                      <div>
                        <div className="font-medium">{humanize(s.step)}</div>
                        {s.note && <div className="text-zinc-500">{s.note}</div>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Add job" description="Paste a job URL (Greenhouse, Lever, Ashby and most career pages) or the job description itself." />
      <Card className="max-w-3xl">
        <div className="flex border-b border-zinc-200 dark:border-zinc-800">
          {[
            ['url', 'From URL', Link2],
            ['paste', 'Paste description', ClipboardPaste],
          ].map(([m, label, Icon]) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={cn(
                'flex items-center gap-2 border-b-2 px-5 py-3 text-sm',
                mode === m ? 'border-indigo-600 font-medium text-zinc-900 dark:text-white' : 'border-transparent text-zinc-500 hover:text-zinc-800'
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
        <form onSubmit={extract} className="space-y-4 p-5">
          {needsPaste && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
              {needsPaste}
            </div>
          )}
          <Field label={mode === 'url' ? 'Job posting URL' : 'Job posting URL (optional)'}>
            <input className="input" type="url" required={mode === 'url'} placeholder="https://jobs.lever.co/company/…" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
          {mode === 'paste' && (
            <Field label="Job description" hint="LinkedIn, Naukri and Indeed restrict automated access, so copy the description from the page.">
              <textarea className="input" rows={12} required minLength={50} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
          )}
          <div className="flex items-center justify-between gap-2">
            <button type="button" onClick={manual} className="text-sm text-zinc-500 hover:text-zinc-800 hover:underline dark:hover:text-zinc-200">
              Enter manually instead
            </button>
            <Button type="submit" loading={extracting}>
              Extract details
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
