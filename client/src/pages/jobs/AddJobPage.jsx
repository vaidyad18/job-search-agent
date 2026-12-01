import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertTriangle, ChevronDown, ChevronUp, Download, Sparkles } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { Badge, Button, Card, CardHeader, Field } from '../../components/ui/index.jsx';
import JobForm, { jobToForm, formToJob, JOB_FIELDS } from '../../components/shared/JobForm.jsx';
import { fieldErrors } from '../../components/shared/FormFields.jsx';
import { jobsApi } from '../../api/jobs.js';
import { useToast } from '../../context/ToastContext.jsx';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, optionLabel } from '../../lib/constants.js';
import { humanize } from '../../lib/format.js';

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

function salaryText(d) {
  if (d.salary_min == null && d.salary_max == null) return null;
  const f = (n) => (n == null ? '?' : Number(n).toLocaleString());
  return `${d.salary_currency || ''} ${f(d.salary_min)}${d.salary_max != null && d.salary_max !== d.salary_min ? ` – ${f(d.salary_max)}` : ''}${d.salary_period ? ` / ${d.salary_period}` : ''}`.trim();
}

/** Read-only overview of what was extracted; the full form lives under "Edit details". */
function ExtractedSummary({ d }) {
  const rows = [
    ['Location', d.location],
    ['Work mode', d.workplace_type && optionLabel(WORKPLACE_TYPES, d.workplace_type)],
    ['Employment', d.employment_type && optionLabel(EMPLOYMENT_TYPES, d.employment_type)],
    ['Seniority', d.seniority_level && humanize(d.seniority_level)],
    ['Experience', d.experience_text],
    ['Salary', salaryText(d)],
    ['Department', d.department],
  ];
  const lists = [
    ['Responsibilities', d.responsibilities],
    ['Qualifications', d.qualifications],
    ['Education', d.education_requirements],
    ['Benefits', d.benefits],
  ];
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {rows.map(([label, v]) => (
          <div key={label}>
            <dt className="text-xs text-zinc-500">{label}</dt>
            <dd className={v ? '' : 'text-zinc-400'}>{v || 'Not found'}</dd>
          </div>
        ))}
      </dl>
      {['required_skills', 'nice_to_have_skills'].map((k) =>
        d[k]?.length ? (
          <div key={k} className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-zinc-500">{k === 'required_skills' ? 'Required:' : 'Preferred:'}</span>
            {d[k].map((s) => (
              <Badge key={s} tone={k === 'required_skills' ? 'indigo' : 'gray'}>
                {s}
              </Badge>
            ))}
          </div>
        ) : null
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
        {lists.map(([label, v]) => (
          <span key={label}>
            {label}: <span className="font-medium">{v?.length ? `${v.length} item${v.length > 1 ? 's' : ''}` : 'not found'}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export default function AddJobPage() {
  const toast = useToast();
  const navigate = useNavigate();
  const [mode, setMode] = useState('url'); // 'url' (URL only) | 'manual' (company + role + pasted JD)
  const [urlError, setUrlError] = useState(null);
  const [inputs, setInputs] = useState({ company: '', title: '', description: '', url: '' });
  const [fetched, setFetched] = useState(null); // result of fetch-description (company website, ATS ids…)
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [result, setResult] = useState(null);
  const [form, setForm] = useState(null);
  const [meta, setMeta] = useState(null);
  const [editing, setEditing] = useState(false);
  const [errors, setErrors] = useState({});
  const set = (k) => (e) => setInputs((s) => ({ ...s, [k]: e.target.value }));
  const ready = inputs.company.trim() && inputs.title.trim() && inputs.description.trim().length >= 50;

  async function fetchFromUrl() {
    setBusy('fetch');
    setNotice(null);
    try {
      const r = await jobsApi.fetchDescription(inputs.url.trim());
      setFetched(r);
      setInputs((s) => ({ ...s, description: r.description, company: s.company || r.company_name || '', title: s.title || r.title || '' }));
      toast.success('Job description fetched — check the company and role, then extract');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(null);
    }
  }

  /** URL only: fetch + extract everything (company, role, JD, details) in one call. */
  async function extractFromUrl(e) {
    e.preventDefault();
    setBusy('extract');
    setUrlError(null);
    try {
      const res = await jobsApi.extract({ url: inputs.url.trim() });
      setInputs((s) => ({ ...s, company: res.draft.company.name || '', title: res.draft.title || '', description: res.draft.description || '' }));
      setResult(res);
      setForm(jobToForm(res.draft));
      setMeta(res.draft.field_meta || null);
      setErrors({});
      setEditing(false);
    } catch (err) {
      setUrlError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function extract(e) {
    e.preventDefault();
    setBusy('extract');
    try {
      const res = await jobsApi.extract({ text: inputs.description, url: inputs.url.trim() || null, company_name: inputs.company, title: inputs.title });
      setResult(res);
      setForm(jobToForm(res.draft));
      setMeta(res.draft.field_meta || null);
      setErrors({});
      setEditing(false);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  }

  function edit(k, v) {
    setForm((f) => ({ ...f, [k]: v }));
    setMeta((m) => (m ? { ...m, [k]: { status: 'explicit', confidence: 1, source: 'user' } } : m));
  }

  async function save() {
    setBusy('save');
    setErrors({});
    try {
      const job = await jobsApi.create({
        ...formToJob(form),
        title: inputs.title.trim(),
        company: { name: inputs.company.trim(), website: result.draft.company.website || fetched?.company_website || null },
        source_type: result.draft.source_type,
        ats_job_id: result.draft.ats_job_id ?? fetched?.ats_job_id ?? null,
        raw_extraction: result.draft.raw_extraction ?? null,
        original_description: result.draft.original_description ?? inputs.description,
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
      setErrors(fieldErrors(err));
      setEditing(true);
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  }

  if (result && form) {
    const live = formToJob(form);
    const filled = meta ? JOB_FIELDS.filter((f) => meta[f.name] && meta[f.name].status !== 'not_found').length : JOB_FIELDS.filter((f) => !empty(live[f.name])).length;
    const notFound = meta ? JOB_FIELDS.filter((f) => meta[f.name]?.status === 'not_found').map((f) => f.label) : [];
    return (
      <>
        <PageHeader title={inputs.title && inputs.company ? `${inputs.title} at ${inputs.company}` : 'Review job'} description={`${filled} of ${JOB_FIELDS.length} details extracted. Nothing was invented — missing details stay empty.`} />
        <Card className="mb-4 max-w-4xl">
          <div className="grid gap-3 p-5 sm:grid-cols-2">
            <Field label="Company name *" error={!inputs.company.trim() ? 'Not found on the page — please enter it' : null}>
              <input className="input" value={inputs.company} onChange={set('company')} />
            </Field>
            <Field label="Job role *" error={!inputs.title.trim() ? 'Not found on the page — please enter it' : null}>
              <input className="input" value={inputs.title} onChange={(e) => (set('title')(e), edit('title', e.target.value))} />
            </Field>
          </div>
        </Card>
        {result.existing_job_id && (
          <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            This job is already saved. <Link to={`/jobs/${result.existing_job_id}`} className="font-medium underline">Open it</Link>
          </div>
        )}
        {result.warnings.filter((w) => !/Company name/.test(w)).map((w, i) => (
          <div key={i} className="mb-2 flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {w}
          </div>
        ))}
        <Card className="max-w-4xl">
          <CardHeader title="Extracted details" description={notFound.length ? `Not found in the JD: ${notFound.join(', ')}` : 'All details found.'} />
          <div className="p-5">
            <ExtractedSummary d={live} />
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <Button variant="ghost" icon={editing ? ChevronUp : ChevronDown} onClick={() => setEditing((v) => !v)}>
                {editing ? 'Hide details' : 'Edit details (optional)'}
              </Button>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => setResult(null)}>
                  Back
                </Button>
                <Button onClick={save} loading={busy === 'save'} disabled={!inputs.company.trim() || !inputs.title.trim()}>
                  Save job
                </Button>
              </div>
            </div>
            {editing && (
              <div className="mt-5 border-t border-zinc-200 pt-5 dark:border-zinc-800">
                <JobForm values={form} errors={errors} meta={meta} onChange={edit} />
              </div>
            )}
          </div>
        </Card>
      </>
    );
  }

  if (mode === 'url') {
    return (
      <>
        <PageHeader title="Add job" description="Paste the job posting URL. Company, role, the full description and all details are extracted automatically." />
        <Card className="max-w-3xl">
          <form onSubmit={extractFromUrl} className="space-y-4 p-5">
            <Field label="Job posting URL" hint="Greenhouse, Lever, Ashby and most company career pages. LinkedIn, Naukri and Indeed don't allow automated access — use paste instead.">
              <input className="input" type="url" required autoFocus value={inputs.url} onChange={set('url')} placeholder="https://jobs.lever.co/company/…" />
            </Field>
            {urlError && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                <p className="font-medium">Couldn't extract the job from this URL.</p>
                <p className="mt-0.5">{urlError}</p>
                <Button className="mt-2" size="sm" variant="secondary" type="button" onClick={() => setMode('manual')}>
                  Paste the job description instead
                </Button>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <button type="button" onClick={() => setMode('manual')} className="text-sm text-zinc-500 hover:text-zinc-800 hover:underline dark:hover:text-zinc-200">
                No URL? Paste the description
              </button>
              <Button type="submit" icon={Sparkles} loading={busy === 'extract'}>
                Extract job
              </Button>
            </div>
          </form>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Add job" description="Company, role and the pasted description. Everything else — skills, experience, location, salary, responsibilities — is extracted." />
      <Card className="max-w-3xl">
        <form onSubmit={extract} className="space-y-4 p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Company name *">
              <input className="input" required value={inputs.company} onChange={set('company')} placeholder="e.g. Acme Payments" />
            </Field>
            <Field label="Job role *">
              <input className="input" required value={inputs.title} onChange={set('title')} placeholder="e.g. Senior Backend Engineer" />
            </Field>
          </div>
          <Field label="Job description *" hint="Paste the full posting. LinkedIn, Naukri and Indeed don't allow automated access, so copy the text from the page.">
            <textarea className="input" rows={12} required minLength={50} value={inputs.description} onChange={set('description')} />
          </Field>
          <div className="rounded-lg border border-dashed border-zinc-300 p-3 dark:border-zinc-700">
            <div className="label">Or fetch the description from a job URL (optional)</div>
            <div className="flex flex-wrap gap-2">
              <input className="input min-w-56 flex-1" type="url" value={inputs.url} onChange={set('url')} placeholder="https://jobs.lever.co/company/… or a careers page" />
              <Button type="button" variant="secondary" icon={Download} disabled={!/^https?:\/\//.test(inputs.url.trim())} loading={busy === 'fetch'} onClick={fetchFromUrl}>
                Fetch
              </Button>
            </div>
            {notice && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">{notice}</p>}
          </div>
          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setMode('url')} className="text-sm text-zinc-500 hover:text-zinc-800 hover:underline dark:hover:text-zinc-200">
              ← Use a job URL instead
            </button>
            <Button type="submit" icon={Sparkles} disabled={!ready} loading={busy === 'extract'}>
              Extract details
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
