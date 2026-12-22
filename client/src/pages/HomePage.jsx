import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { ArrowLeft, ArrowRight, ExternalLink, Link2, MapPin, Search, Users, MailCheck, Send, SlidersHorizontal } from 'lucide-react';
import StepIndicator from '../components/home/StepIndicator.jsx';
import JobConfirm, { JobConfirmSkeleton } from '../components/home/JobConfirm.jsx';
import PeopleStep from '../components/home/PeopleStep.jsx';
import DraftsStep from '../components/home/DraftsStep.jsx';
import SendStep from '../components/home/SendStep.jsx';
import { Skeleton } from '../components/ui/index.jsx';
import { formToJob, jobToForm } from '../components/shared/JobForm.jsx';
import { jobsApi } from '../api/jobs.js';
import { jobFeedApi } from '../api/jobFeed.js';
import { basicJobPayload, extractedJobPayload, failureFromError } from '../lib/addJobFlow.js';
import { normalizeJobUrl } from '../lib/homeFlow.js';
import { flowStepFor, jobStepOrDefault } from '../lib/outreachFlow.js';
import { cn } from '../lib/cn.js';

const SOURCES = ['Greenhouse', 'Lever', 'Ashby', 'Oracle HCM', 'Company career pages'];
const STEPS = [
  { icon: Search, label: 'Read the job' },
  { icon: Users, label: 'Find people' },
  { icon: MailCheck, label: 'Pick recipients' },
  { icon: Send, label: 'Send emails' },
];
const USER_META = { status: 'explicit', confidence: 1, source: 'user' };

/** Job payload from an extraction, with the company/role the user confirmed (an edit is recorded as the user's). */
function confirmedJobPayload(draft, { company, title }) {
  const meta = draft.field_meta ? { ...draft.field_meta } : null;
  if (meta && title !== (draft.title || '').trim()) meta.title = USER_META;
  if (meta && company !== (draft.company?.name || '').trim()) meta.company_name = USER_META;
  return extractedJobPayload({ fields: formToJob(jobToForm(draft)), draft, company, title, meta, description: draft.description || null });
}

/** Loads the job header on steps that don't load the job themselves. */
function JobLoader({ jobId, onJob }) {
  useEffect(() => {
    let live = true;
    jobsApi.get(jobId).then((j) => live && onJob(j), () => {});
    return () => {
      live = false;
    };
  }, [jobId]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** Shared frame for the workflow steps: back link, progress, then the step. */
function Workspace({ step, onBack, backLabel, children }) {
  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        {onBack ? (
          <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 self-start text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-white">
            <ArrowLeft className="size-4" /> {backLabel}
          </button>
        ) : (
          <span />
        )}
        <StepIndicator current={step} />
      </div>
      {children}
    </div>
  );
}

function JobHeader({ job }) {
  if (!job)
    return (
      <div className="mb-6 space-y-2">
        <Skeleton className="h-7 w-72 max-w-full" />
        <Skeleton className="h-4 w-48" />
      </div>
    );
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-white">{job.title}</h1>
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-500">
        <span className="font-medium text-zinc-700 dark:text-zinc-300">{job.company_name}</span>
        {job.location && (
          <span className="inline-flex items-center gap-1">
            <MapPin className="size-3.5" aria-hidden="true" /> {job.location}
          </span>
        )}
        {job.job_url && (
          <a href={job.job_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-indigo-600 dark:hover:text-indigo-400">
            <ExternalLink className="size-3.5" aria-hidden="true" /> Job posting
          </a>
        )}
        <Link to={`/jobs/${job.id}`} className="inline-flex items-center gap-1 hover:text-indigo-600 dark:hover:text-indigo-400">
          <SlidersHorizontal className="size-3.5" aria-hidden="true" /> Job details
        </Link>
      </p>
    </div>
  );
}

/**
 * Home: the workspace. Paste a job link → confirm the job → find people (→ pick recipients and send: Milestone 3).
 * A saved job lives in the URL (?job=<id>) so a reload or the dashboard can reopen it without re-running discovery.
 */
export default function HomePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const jobId = Number(params.get('job')) || null;
  const step = jobStepOrDefault(params.get('step'));
  const [hasPeople, setHasPeople] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState(null);
  const [flow, setFlow] = useState(null); // { phase: 'extracting' | 'confirm', url, result?, failure? }
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [job, setJob] = useState(null);
  const seq = useRef(0);

  async function readJob(url) {
    const id = ++seq.current;
    setFlow({ phase: 'extracting', url });
    setSaveError(null);
    try {
      const result = await jobsApi.extract({ url });
      if (id === seq.current) setFlow({ phase: 'confirm', url, result });
    } catch (err) {
      if (id === seq.current) setFlow({ phase: 'confirm', url, failure: failureFromError(err, url) });
    }
  }

  function submit(e) {
    e.preventDefault();
    const r = normalizeJobUrl(value);
    if (!r.ok) return setError(r.error);
    setError(null);
    readJob(r.url);
  }

  function startOver() {
    seq.current++; // ignore an extraction still in flight
    setFlow(null);
    setSaveError(null);
  }

  /** Save the confirmed job (or reuse the saved one), then open it with discovery starting. */
  async function confirm({ company, title, location: typedLocation }) {
    setSaving(true);
    setSaveError(null);
    try {
      let id = flow.result?.existing_job_id ?? null;
      let existing = !!id;
      if (!id) {
        const payload = flow.result ? confirmedJobPayload(flow.result.draft, { company, title }) : basicJobPayload({ company, title, url: flow.url, location: typedLocation });
        try {
          id = (await jobsApi.create(payload)).id;
        } catch (err) {
          if (err.code !== 'DUPLICATE_JOB' || !err.details?.job_id) throw err;
          id = err.details.job_id;
          existing = true;
        }
      }
      // An existing job may be an untracked Job Feed entry: working on it here moves it into the tracker (no-op if tracked).
      if (existing) await jobFeedApi.track(id);
      setFlow(null);
      setJob(null);
      navigate(`/?job=${id}`, { state: { discover: true } });
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (jobId) {
    const go = (next, state) => navigate(`/?job=${jobId}${next === 'people' ? '' : `&step=${next}`}`, state ? { state } : undefined);
    const indicator = step === 'people' ? (hasPeople ? 'select' : 'people') : flowStepFor(step);
    return (
      <Workspace step={indicator} backLabel="New job" onBack={() => navigate('/')}>
        <JobHeader job={job?.id === jobId ? job : null} />
        {step === 'people' && (
          <PeopleStep
            key={jobId}
            jobId={jobId}
            autoDiscover={!!location.state?.discover}
            onAutoDiscoverConsumed={() => navigate(`/?job=${jobId}`, { replace: true, state: null })}
            onJob={setJob}
            onHasPeople={setHasPeople}
            onDrafted={(res) => go('drafts', res ? { prepared: res.prepared, jd_missing: !!res.jd_missing } : null)}
          />
        )}
        {step === 'drafts' && (
          <DraftsStep
            key={jobId}
            jobId={jobId}
            prepared={location.state?.prepared}
            jdMissing={location.state?.jd_missing}
            onBack={() => go('people')}
            onContinue={() => go('send')}
          />
        )}
        {step === 'send' && <SendStep key={jobId} jobId={jobId} onBack={() => go('drafts')} onPeople={() => go('people')} onDone={() => navigate('/dashboard?section=outreach')} />}
        {step !== 'people' && job?.id !== jobId && <JobLoader jobId={jobId} onJob={setJob} />}
      </Workspace>
    );
  }

  if (flow) {
    return (
      <Workspace step="job">
        {flow.phase === 'extracting' ? (
          <JobConfirmSkeleton url={flow.url} />
        ) : (
          <JobConfirm key={flow.url} url={flow.url} result={flow.result} failure={flow.failure} busy={saving} error={saveError} onBack={startOver} onContinue={confirm} />
        )}
      </Workspace>
    );
  }

  return (
    <div className="flex min-h-[calc(100vh-10rem)] flex-col items-center justify-center pb-16">
      <div className="w-full max-w-2xl text-center">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
          Referral Agent
        </span>
        <h1 className="mt-5 text-4xl font-semibold tracking-tight text-balance text-zinc-900 sm:text-5xl dark:text-white">Find your next referral.</h1>
        <p className="mx-auto mt-4 max-w-xl text-base leading-7 text-pretty text-zinc-500 dark:text-zinc-400">
          Paste a job link. We find people who work there, look up their professional emails, and help you send a personal referral request — only to the people you pick.
        </p>

        <form onSubmit={submit} className="mt-9" noValidate>
          <div
            className={cn(
              'flex flex-col gap-2 rounded-2xl border bg-white p-2 shadow-sm transition-shadow focus-within:shadow-md sm:flex-row sm:items-center dark:bg-zinc-900',
              error ? 'border-red-300 dark:border-red-500/50' : 'border-zinc-200 focus-within:border-indigo-300 dark:border-zinc-800 dark:focus-within:border-indigo-500/50'
            )}
          >
            <label htmlFor="job-url" className="sr-only">
              Job posting URL
            </label>
            <div className="flex flex-1 items-center gap-2.5 px-3">
              <Link2 className="size-5 shrink-0 text-zinc-400" aria-hidden="true" />
              <input
                id="job-url"
                type="url"
                inputMode="url"
                autoComplete="off"
                autoFocus
                placeholder="Paste a job posting URL"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError(null);
                }}
                aria-invalid={!!error}
                aria-describedby={error ? 'job-url-error' : undefined}
                className="h-11 w-full bg-transparent text-base text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-white"
              />
            </div>
            <button
              type="submit"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-500 focus-visible:outline-indigo-500"
            >
              Find People
              <ArrowRight className="size-4" />
            </button>
          </div>
          {error && (
            <p id="job-url-error" role="alert" className="mt-2 text-left text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
        </form>

        <p className="mt-4 text-xs text-zinc-400">
          Works with {SOURCES.slice(0, -1).join(', ')} and most {SOURCES.at(-1).toLowerCase()}. No job description? You can still continue with the company and role.
        </p>
      </div>

      <ol className="mt-16 grid w-full max-w-2xl grid-cols-2 gap-3 sm:grid-cols-4" aria-label="How it works">
        {STEPS.map(({ icon: Icon, label }, i) => (
          <li key={label} className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-zinc-500 dark:text-zinc-400">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white text-zinc-500 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800">
              <Icon className="size-3.5" />
            </span>
            <span className="whitespace-nowrap">
              <span className="mr-1 text-zinc-300 dark:text-zinc-600">{i + 1}.</span>
              {label}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
