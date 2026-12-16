import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { toApiError } from '../../../api/client.js';
import { ExtractFailureNotice, BasicDetailsForm } from '../../../components/shared/AddJobFallback.jsx';
import { EXTRACT_FAILED_MESSAGE, emptyInputs, failureFromError, prefillFromFailure, submitAction, basicJobPayload } from '../../../lib/addJobFlow.js';

const CUMMINS_URL = 'https://cummins.jobs/pune-ind/software-engineer/0BDB00F6E8D14C57A2ACD6CA65B816D4/job/?vs=1606';
const noop = () => () => {};

/** An axios-style error exactly as the backend sends a failed extraction (422 PASTE_REQUIRED with details.partial). */
const axiosError = (status, error) => ({ response: { status, data: { error } } });
const PASTE_REQUIRED = axiosError(422, {
  code: 'PASTE_REQUIRED',
  message: 'Could not extract a job description from this URL. Paste the job description instead, or save the job with basic details.',
  details: { steps: [{ step: 'fetch_page', status: 'error' }], partial: { job_url: CUMMINS_URL, title: 'Software Engineer' } },
});

const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');
/** The whole opening tag of an element, so assertions don't depend on attribute order. */
const tag = (html, re) => (html.match(/<(?:input|textarea|button)\b[^>]*>/g) || []).find((t) => re.test(t)) || '';
const submitTag = (html) => tag(html, /type="submit"/);
const renderForm = (inputs, failed = true) => renderToStaticMarkup(<BasicDetailsForm inputs={inputs} onField={noop} onSubmit={() => {}} onFetch={() => {}} onUseUrl={() => {}} busy={null} notice={null} failed={failed} />);

describe('Add Job: extraction failure → basic details (regression)', () => {
  it('shows the new failure message and a "Continue with basic details" action', () => {
    const failure = failureFromError(toApiError(PASTE_REQUIRED), CUMMINS_URL);
    expect(failure).toMatchObject({ code: 'PASTE_REQUIRED', partial: { job_url: CUMMINS_URL, title: 'Software Engineer' } });
    const text = textOf(renderToStaticMarkup(<ExtractFailureNotice failure={failure} onContinue={() => {}} />));
    expect(text).toContain(EXTRACT_FAILED_MESSAGE);
    expect(text).toContain("Couldn't automatically extract this job. You can continue with basic details and paste the full job description later.");
    expect(text).toContain('Continue with basic details');
    // The old dead-end UI must not come back.
    expect(text).not.toContain("Couldn't extract the job from this URL.");
    expect(text).not.toMatch(/Paste the job description instead\s*$/);
  });

  it('offers the basic-details path for every kind of failure, including errors without details', () => {
    for (const err of [
      axiosError(400, { code: 'INVALID_URL', message: 'URLs pointing to local or private networks are not allowed' }),
      axiosError(422, { code: 'FETCH_FAILED', message: 'Could not resolve host cummins.jobs' }),
      axiosError(422, { code: 'PASTE_REQUIRED', message: 'x', details: { partial: null } }),
      { code: 'ECONNABORTED' }, // timeout, no response
      {}, // backend down
    ]) {
      const failure = failureFromError(toApiError(err), CUMMINS_URL);
      expect(failure.partial.job_url).toBe(CUMMINS_URL);
      expect(textOf(renderToStaticMarkup(<ExtractFailureNotice failure={failure} onContinue={() => {}} />))).toContain('Continue with basic details');
    }
  });

  it('prefills the basic-details form with only what was found, and renders all fields', () => {
    const failure = failureFromError(toApiError(PASTE_REQUIRED), CUMMINS_URL);
    const inputs = prefillFromFailure({ ...emptyInputs(), url: CUMMINS_URL }, failure);
    expect(inputs).toEqual({ company: '', title: 'Software Engineer', description: '', url: CUMMINS_URL, location: '' }); // company not found → left empty
    const html = renderForm(inputs);
    const text = textOf(html);
    for (const label of ['Company name *', 'Job role *', 'Job URL (optional)', 'Location (optional)', 'Full job description (optional)']) expect(text).toContain(label);
    expect(text).toContain(EXTRACT_FAILED_MESSAGE);
    expect(tag(html, /name="company"/)).toContain('required');
    expect(tag(html, /name="title"/)).toContain('required');
    for (const optional of ['url', 'location', 'description']) expect(tag(html, new RegExp(`name="${optional}"`))).not.toContain('required');
    expect(html).toContain('value="Software Engineer"');
    expect(html).toContain(`value="${CUMMINS_URL.replace(/&/g, '&amp;')}"`);
    // Company still missing → submit disabled until the user types it
    expect(submitAction(inputs)).toBe('incomplete');
    expect(submitTag(html)).toMatch(/\sdisabled=""/);
  });

  it('saves with basic details when no JD is given, and extracts when a full JD is pasted', () => {
    const basics = { ...emptyInputs(), company: 'Cummins Inc.', title: 'Software Engineer', url: CUMMINS_URL, location: 'Pune, India' };
    expect(submitAction(basics)).toBe('save_basic');
    const html = renderForm(basics);
    expect(textOf(html)).toContain('Save with basic details');
    expect(submitTag(html)).toMatch(/type="submit"/);
    expect(submitTag(html)).not.toMatch(/\sdisabled=""/);
    expect(basicJobPayload(basics)).toEqual({
      title: 'Software Engineer',
      company: { name: 'Cummins Inc.' },
      job_url: CUMMINS_URL,
      location: 'Pune, India',
      description: null,
      source_type: 'manual',
      field_meta: {
        title: { status: 'explicit', confidence: 1, source: 'user' },
        company_name: { status: 'explicit', confidence: 1, source: 'user' },
        job_url: { status: 'explicit', confidence: 1, source: 'user' },
        location: { status: 'explicit', confidence: 1, source: 'user' },
      },
    });
    expect(basicJobPayload({ ...basics, url: ' ', location: '' })).toMatchObject({ job_url: null, location: null });

    expect(submitAction({ ...basics, description: 'too short' })).toBe('jd_too_short');
    expect(textOf(renderForm({ ...basics, description: 'too short' }))).toContain('at least 50 characters');
    const withJd = { ...basics, description: 'Build high-quality software. Key Responsibilities: develop solutions, document and demonstrate them.' };
    expect(submitAction(withJd)).toBe('extract');
    expect(textOf(renderForm(withJd))).toContain('Extract details');
  });
});
