import { useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, Briefcase, Building2, FileText, Globe2, Info, MapPin } from 'lucide-react';
import { Badge, Button, Skeleton } from '../ui/index.jsx';
import { EXTRACT_FAILED_MESSAGE } from '../../lib/addJobFlow.js';
import { WORKPLACE_TYPES, optionLabel } from '../../lib/constants.js';
import { jdWordCount } from '../../lib/homeFlow.js';
import { cn } from '../../lib/cn.js';

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

function TextInput({ id, label, icon: Icon, value, onChange, placeholder, required, disabled, invalid }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-zinc-500 dark:text-zinc-400">
        {label}
        {required && <span className="text-zinc-400"> *</span>}
      </label>
      <div
        className={cn(
          'flex items-center gap-2 rounded-lg border bg-white px-3 dark:bg-zinc-950',
          invalid ? 'border-amber-400 dark:border-amber-500/60' : 'border-zinc-200 focus-within:border-indigo-400 dark:border-zinc-800',
          disabled && 'opacity-70'
        )}
      >
        <Icon className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
        <input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          required={required}
          disabled={disabled}
          className="h-10 w-full bg-transparent text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-white"
        />
      </div>
    </div>
  );
}

/** Skeleton shown while the job page is being read. */
export function JobConfirmSkeleton({ url }) {
  return (
    <section aria-busy="true" aria-label="Reading the job posting" className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
      <p className="flex items-center gap-2 text-sm text-zinc-500">
        <span className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-indigo-400 opacity-75" />
          <span className="relative inline-flex size-2 rounded-full bg-indigo-500" />
        </span>
        <span>
          Reading the job posting on <span className="font-medium text-zinc-700 dark:text-zinc-300">{hostOf(url)}</span>…
        </span>
      </p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
      </div>
      <div className="mt-5 flex flex-wrap gap-2">
        {[16, 20, 14, 24, 18].map((w, i) => (
          <Skeleton key={i} className="h-6 rounded-full" style={{ width: `${w * 4}px` }} />
        ))}
      </div>
      <p className="mt-5 text-xs text-zinc-400">Pages that load their content with JavaScript can take up to a minute.</p>
    </section>
  );
}

/**
 * Step 1: confirm the job. Company and role can be corrected; nothing else is required (a JD is optional).
 * When the page couldn't be read, the same panel asks for company and role (prefilled only with what was found).
 */
export default function JobConfirm({ url, result, failure, busy, error, onBack, onContinue }) {
  const draft = result?.draft;
  const existing = result?.existing_job_id ?? null;
  const [company, setCompany] = useState(draft?.company?.name || failure?.partial?.company_name || '');
  const [title, setTitle] = useState(draft?.title || failure?.partial?.title || '');
  const [location, setLocation] = useState(draft ? '' : failure?.partial?.location || '');
  const ready = company.trim() && title.trim();
  const words = jdWordCount(draft?.description);
  const skills = [...(draft?.required_skills || []), ...(draft?.nice_to_have_skills || [])];
  const shownSkills = skills.slice(0, 10);
  const warnings = (result?.warnings || []).filter((w) => !/Company name|job title/i.test(w));

  function submit(e) {
    e.preventDefault();
    if (!ready) return;
    onContinue({ company: company.trim(), title: title.trim(), location: location.trim() });
  }

  return (
    <form onSubmit={submit} aria-label="Confirm job" className="rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <div className="p-5 sm:p-6">
        {failure ? (
          <div role="alert" className="mb-5 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-medium">{EXTRACT_FAILED_MESSAGE}</p>
              {failure.message && <p className="mt-0.5 text-xs opacity-80">Reason: {failure.message}</p>}
              <p className="mt-1 text-xs opacity-80">Enter the company and role below — that's enough to find people.</p>
            </div>
          </div>
        ) : (
          <p className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500">
            <Globe2 className="size-3.5" aria-hidden="true" /> Read from <span className="font-medium text-zinc-700 dark:text-zinc-300">{hostOf(url)}</span>
            <span aria-hidden="true">·</span> Check the company and role — fix anything that's off.
          </p>
        )}

        {existing && (
          <p className="mb-4 flex items-start gap-2 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800 dark:bg-sky-500/10 dark:text-sky-300">
            <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" /> You've saved this job before — we'll continue with it and keep the people already found.
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput id="confirm-company" label="Company" icon={Building2} value={company} onChange={setCompany} required disabled={!!existing} invalid={!company.trim()} placeholder="e.g. Acme" />
          <TextInput id="confirm-title" label="Role" icon={Briefcase} value={title} onChange={setTitle} required disabled={!!existing} invalid={!title.trim()} placeholder="e.g. Backend Engineer" />
          {failure && <TextInput id="confirm-location" label="Location (optional)" icon={MapPin} value={location} onChange={setLocation} placeholder="e.g. Pune, India" />}
        </div>

        {draft && (
          <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-zinc-500">Location</dt>
              <dd className={draft.location ? 'text-zinc-800 dark:text-zinc-200' : 'text-zinc-400'}>{draft.location || 'Not listed'}</dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">Work mode</dt>
              <dd className={draft.workplace_type ? 'text-zinc-800 dark:text-zinc-200' : 'text-zinc-400'}>
                {draft.workplace_type ? optionLabel(WORKPLACE_TYPES, draft.workplace_type) : 'Not listed'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">Job description</dt>
              <dd className="flex items-center gap-1.5 text-zinc-800 dark:text-zinc-200">
                <FileText className="size-3.5 text-zinc-400" aria-hidden="true" />
                {words ? `${words.toLocaleString()} words` : <span className="text-zinc-400">Not found — that's fine</span>}
              </dd>
            </div>
          </dl>
        )}

        {shownSkills.length > 0 && (
          <div className="mt-4">
            <p className="mb-1.5 text-xs text-zinc-500">Skills</p>
            <div className="flex flex-wrap gap-1.5">
              {shownSkills.map((s) => (
                <Badge key={s} tone="gray">
                  {s}
                </Badge>
              ))}
              {skills.length > shownSkills.length && <span className="self-center text-xs text-zinc-400">+{skills.length - shownSkills.length} more</span>}
            </div>
          </div>
        )}

        {warnings.length > 0 && (
          <ul className="mt-4 space-y-1 text-xs text-amber-700 dark:text-amber-400">
            {warnings.map((w, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" /> {w}
              </li>
            ))}
          </ul>
        )}

        {error && (
          <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-col-reverse gap-2 border-t border-zinc-200 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6 dark:border-zinc-800">
        <Button type="button" variant="ghost" icon={ArrowLeft} onClick={onBack}>
          Use another link
        </Button>
        <Button type="submit" disabled={!ready} loading={busy} className="sm:min-w-36">
          Find People <ArrowRight className="size-4" />
        </Button>
      </div>
    </form>
  );
}
