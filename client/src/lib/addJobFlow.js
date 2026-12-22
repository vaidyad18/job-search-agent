/**
 * Add Job flow decisions, kept free of React so they can be unit tested:
 * extraction failure → "continue with basic details" → save without a JD (or extract when a JD is pasted).
 */

export const EXTRACT_FAILED_MESSAGE = "Couldn't automatically extract this job. You can continue with basic details and paste the full job description later.";

export const MIN_JD_LENGTH = 50;

export const emptyInputs = () => ({ company: '', title: '', description: '', url: '', location: '' });

/**
 * Normalised API error (see api/client.js toApiError) → failure state. Every failure offers the basic-details path,
 * whatever its code or status (422 PASTE_REQUIRED, 400 INVALID_URL, network errors…). `partial` holds only what the
 * server actually found (title, company_name, location, job_url) — never guessed values.
 */
export function failureFromError(err, url) {
  const p = err?.details?.partial && typeof err.details.partial === 'object' ? err.details.partial : {};
  const partial = {};
  for (const k of ['title', 'company_name', 'location', 'job_url']) if (typeof p[k] === 'string' && p[k].trim()) partial[k] = p[k].trim();
  if (!partial.job_url && url?.trim()) partial.job_url = url.trim();
  return { message: err?.message || 'Extraction failed', code: err?.code || null, partial };
}

/** Prefill the basic-details form from a failure: keep what the user already typed, fill gaps with what was found. */
export function prefillFromFailure(inputs, failure) {
  const p = failure?.partial || {};
  return {
    ...inputs,
    url: inputs.url?.trim() ? inputs.url : p.job_url || '',
    company: inputs.company || p.company_name || '',
    title: inputs.title || p.title || '',
    location: inputs.location || p.location || '',
  };
}

/** What the basic-details form's submit button does for the current inputs. */
export function submitAction(inputs) {
  const jd = (inputs.description || '').trim().length;
  if (!inputs.company?.trim() || !inputs.title?.trim()) return 'incomplete';
  if (jd === 0) return 'save_basic';
  if (jd < MIN_JD_LENGTH) return 'jd_too_short';
  return 'extract';
}

/** POST /api/jobs payload for a job saved without a JD. Only what the user entered; nothing inferred client-side. */
export function basicJobPayload(inputs) {
  const userMeta = { status: 'explicit', confidence: 1, source: 'user' };
  const url = inputs.url?.trim() || null;
  const location = inputs.location?.trim() || null;
  return {
    title: inputs.title.trim(),
    company: { name: inputs.company.trim() },
    job_url: url,
    location,
    description: null,
    source_type: 'manual',
    field_meta: { title: userMeta, company_name: userMeta, ...(url && { job_url: userMeta }), ...(location && { location: userMeta }) },
  };
}

/**
 * POST /api/jobs payload for a job read from its page (or a pasted JD). `fields` is formToJob() of the (possibly edited)
 * extracted form; company and title are what the user confirmed. Everything else comes from the extraction as-is.
 */
export function extractedJobPayload({ fields, draft, company, title, fetched = null, meta = null, description = null }) {
  return {
    ...fields,
    title: title.trim(),
    company: { name: company.trim(), website: draft.company?.website || fetched?.company_website || null },
    source_type: draft.source_type,
    ats_job_id: draft.ats_job_id ?? fetched?.ats_job_id ?? null,
    raw_extraction: draft.raw_extraction ?? null,
    original_description: draft.original_description ?? description,
    hiring_contacts: draft.hiring_contacts ?? [],
    field_meta: meta,
  };
}
