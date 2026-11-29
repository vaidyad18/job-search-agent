import { detectAts } from '../../integrations/ats/index.js';
import { fetchPage } from '../../utils/http.js';
import { extractJsonLdJob } from './jsonld.js';
import { extractFromHtml } from './htmlExtract.js';
import { detectSkills, detectExperience } from './keywords.js';
import { generateStructured, getAiProvider } from '../../ai/index.js';
import { jobParseOutput, JOB_SYSTEM, buildJobPrompt } from '../../ai/prompts/jobParsing.js';
import { AppError } from '../../utils/errors.js';
import { domainFromUrl } from '../../utils/normalize.js';
import { logger } from '../../config/logger.js';

/** Sites whose terms or technical measures restrict automated access → paste-only. */
const RESTRICTED = [/(^|\.)linkedin\.com$/, /(^|\.)naukri\.com$/, /(^|\.)indeed\.[a-z.]+$/, /(^|\.)glassdoor\.[a-z.]+$/, /(^|\.)wellfound\.com$/, /(^|\.)instahyre\.com$/];

const titleCase = (slug) => slug?.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) ?? null;

/**
 * Multi-step extraction. Returns a DRAFT for user review — never saves.
 * Steps: restricted check → ATS API → fetch page → JSON-LD → HTML text → AI structuring (or keyword fallback).
 */
export async function extractJob({ url, text }) {
  const steps = [];
  const warnings = [];
  let base = {};

  if (url) {
    const host = domainFromUrl(url);
    if (!host) throw new AppError(400, 'Invalid URL', { code: 'INVALID_URL' });
    if (RESTRICTED.some((re) => re.test(host))) {
      if (!text) {
        throw new AppError(422, `${host} restricts automated access. Open the posting, copy the job description and paste it here.`, { code: 'PASTE_REQUIRED' });
      }
      steps.push({ step: 'restricted_site', status: 'skipped', note: `${host} is paste-only` });
    } else {
      const ats = detectAts(url);
      if (ats) {
        try {
          const job = await ats.adapter.fetchJob(ats.params);
          if (job) {
            base = job;
            steps.push({ step: `ats_${ats.adapter.name}`, status: 'ok' });
          } else {
            steps.push({ step: `ats_${ats.adapter.name}`, status: 'not_found', note: 'Job not found on the public board (it may be closed)' });
          }
        } catch (err) {
          steps.push({ step: `ats_${ats.adapter.name}`, status: 'error', note: err.message });
        }
      }
      if (!base.description) {
        try {
          const page = await fetchPage(url);
          const ld = extractJsonLdJob(page.body, page.url);
          if (ld?.description) {
            base = { ...ld, ...pickDefined(base) };
            steps.push({ step: 'jsonld', status: 'ok' });
          } else {
            steps.push({ step: 'jsonld', status: 'not_found' });
            const html = extractFromHtml(page.body, page.url);
            base = { ...html, ...pickDefined(base) };
            steps.push({ step: 'html', status: html.description?.length > 300 ? 'ok' : 'weak', note: html.description?.length > 300 ? undefined : 'Very little text found (page may require JavaScript)' });
          }
        } catch (err) {
          steps.push({ step: 'fetch_page', status: 'error', note: err.message });
          if (!text) throw err;
        }
      }
      base.job_url ||= url;
    }
  }

  if (text) {
    // Pasted text is the user's source of truth for the description.
    base = { ...base, description: text.trim(), source_type: base.source_type && base.description ? base.source_type : 'manual' };
    steps.push({ step: 'pasted_text', status: 'ok' });
  }
  if (!base.description || base.description.length < 50) {
    throw new AppError(422, 'Could not extract a job description from this URL. Paste the job description instead.', { code: 'PASTE_REQUIRED', details: { steps } });
  }

  // Structuring: AI if configured, else deterministic keywords.
  const kwSkills = detectSkills(base.description);
  const kwExp = detectExperience(base.description);
  let ai = null;
  if (getAiProvider().configured) {
    try {
      ai = await generateStructured({
        purpose: 'job_parsing',
        system: JOB_SYSTEM,
        prompt: buildJobPrompt({ text: base.description, known: { title: base.title, company: base.company_name, location: base.location } }),
        schema: jobParseOutput,
      });
      steps.push({ step: 'ai_structuring', status: 'ok' });
    } catch (err) {
      logger.warn({ code: err.code }, 'AI job parsing failed; using keyword fallback');
      steps.push({ step: 'ai_structuring', status: 'error', note: err.message });
      warnings.push('AI structuring failed — skills and experience were detected with keyword matching. Please review.');
    }
  } else {
    steps.push({ step: 'ai_structuring', status: 'skipped', note: 'AI provider not configured' });
    warnings.push('AI is not configured — skills were detected by keyword matching. Please review.');
  }

  // Guardrail: only keep AI skills that literally appear in the description.
  const inText = (skill) => base.description.toLowerCase().includes(skill.toLowerCase());
  const aiRequired = (ai?.required_skills || []).filter(inText);
  const aiNice = (ai?.nice_to_have_skills || []).filter(inText).filter((s) => !aiRequired.some((r) => r.toLowerCase() === s.toLowerCase()));
  const required = ai ? dedupe([...aiRequired, ...(base.skills_hint || [])]) : dedupe([...(base.skills_hint || []), ...kwSkills]);

  const companyName = base.company_name || ai?.company_name || titleCase(base.company_slug);
  if (!base.company_name && !ai?.company_name && base.company_slug) warnings.push(`Company name was guessed from the URL ("${companyName}"). Please confirm.`);
  if (!companyName) warnings.push('Company name not found — please enter it.');

  const draft = {
    company: { name: companyName, website: base.company_website || null },
    title: base.title || ai?.title || null,
    description: base.description,
    required_skills: required,
    nice_to_have_skills: aiNice,
    experience_text: base.experience_text || ai?.experience_text || kwExp.text,
    experience_min: ai?.experience_min ?? kwExp.min,
    experience_max: ai?.experience_max ?? kwExp.max,
    location: base.location || ai?.location || null,
    employment_type: base.employment_type || ai?.employment_type || null,
    workplace_type: base.workplace_type || ai?.workplace_type || null,
    department: base.department || ai?.department || null,
    job_url: base.job_url || null,
    application_url: base.application_url || null,
    source_type: base.source_type || 'manual',
    ats_job_id: base.ats_job_id || null,
    raw_extraction: { steps, raw: base.raw || null, ai_used: !!ai },
  };
  return { draft, steps, warnings };
}

const pickDefined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));
const dedupe = (arr) => {
  const seen = new Set();
  return arr.filter((s) => {
    const k = s.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
