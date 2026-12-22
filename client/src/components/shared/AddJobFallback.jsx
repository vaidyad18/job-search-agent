import { Download, Save, Sparkles } from 'lucide-react';
import { Button, Field } from '../ui/index.jsx';
import { EXTRACT_FAILED_MESSAGE, submitAction } from '../../lib/addJobFlow.js';

const AMBER = 'rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300';

/** Shown under the URL field when extraction fails. Always offers the basic-details path. */
export function ExtractFailureNotice({ failure, onContinue }) {
  if (!failure) return null;
  return (
    <div role="alert" className={AMBER} data-testid="extract-failure">
      <p className="font-medium">{EXTRACT_FAILED_MESSAGE}</p>
      {failure.message && <p className="mt-1 text-xs opacity-80">Reason: {failure.message}</p>}
      <Button className="mt-2" size="sm" variant="secondary" type="button" onClick={onContinue}>
        Continue with basic details
      </Button>
    </div>
  );
}

/**
 * Company + job title (required), job URL / location / full JD (optional).
 * Empty JD → "Save with basic details"; a pasted JD → "Extract details".
 */
export function BasicDetailsForm({ inputs, onField, onSubmit, onFetch, onUseUrl, busy, notice, failed }) {
  const action = submitAction(inputs);
  const hasJd = (inputs.description || '').trim().length > 0;
  return (
    <>
      {failed && (
        <div className="px-5 pt-5">
          <div role="status" className={AMBER}>
            {EXTRACT_FAILED_MESSAGE}
          </div>
        </div>
      )}
      <form onSubmit={onSubmit} className="space-y-4 p-5" data-testid="basic-details-form">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Company name *">
            <input className="input" name="company" required value={inputs.company} onChange={onField('company')} placeholder="e.g. Acme Payments" />
          </Field>
          <Field label="Job role *">
            <input className="input" name="title" required value={inputs.title} onChange={onField('title')} placeholder="e.g. Senior Backend Engineer" />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Job URL (optional)">
            <input className="input" name="url" type="url" value={inputs.url} onChange={onField('url')} placeholder="https://…" />
          </Field>
          <Field label="Location (optional)">
            <input className="input" name="location" value={inputs.location} onChange={onField('location')} placeholder="e.g. Pune, India" />
          </Field>
        </div>
        <Field
          label="Full job description (optional)"
          hint="Leave empty to save with basic details — you can paste it later from the job page. LinkedIn, Naukri and Indeed don't allow automated access, so copy the text from the page."
          error={action === 'jd_too_short' ? 'Paste the full description (at least 50 characters), or leave it empty' : null}
        >
          <textarea className="input" name="description" rows={10} value={inputs.description} onChange={onField('description')} />
        </Field>
        <div className="rounded-lg border border-dashed border-zinc-300 p-3 dark:border-zinc-700">
          <div className="label">Fetch the description from the job URL above (optional)</div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" icon={Download} disabled={!/^https?:\/\//.test(inputs.url.trim())} loading={busy === 'fetch'} onClick={onFetch}>
              Fetch
            </Button>
          </div>
          {notice && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">{notice}</p>}
        </div>
        <div className="flex items-center justify-between">
          <button type="button" onClick={onUseUrl} className="text-sm text-zinc-500 hover:text-zinc-800 hover:underline dark:hover:text-zinc-200">
            ← Use a job URL instead
          </button>
          <Button type="submit" icon={hasJd ? Sparkles : Save} disabled={action === 'incomplete' || action === 'jd_too_short'} loading={busy === 'extract' || busy === 'save'}>
            {hasJd ? 'Extract details' : 'Save with basic details'}
          </Button>
        </div>
      </form>
    </>
  );
}
