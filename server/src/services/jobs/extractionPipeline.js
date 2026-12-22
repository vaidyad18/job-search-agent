import { detectAts } from '../../integrations/ats/index.js';
import { fetchJob as fetchOracleJob, oracleRefsFromPage } from '../../integrations/ats/oracle.js';
import { JOB_SOURCE_TYPES } from '../../db/enums.js';
import { fetchPage } from '../../utils/http.js';
import { renderJobPage, browserRenderingEnabled } from './browserRender.js';
import { extractJsonLdJob } from './jsonld.js';
import { extractFromHtml, parsePageTitle } from './htmlExtract.js';
import { detectSkills, detectExperience } from './keywords.js';
import { parseSections } from './sections.js';
import { detectSalary, detectEducation, detectWorkMode, detectEmploymentType, detectLocation, detectCompany, inferSeniority, inferJobCategory, detectApplyUrl } from './facts.js';
import { generateStructured, getAiProvider } from '../../ai/index.js';
import { jobParseOutput, JOB_SYSTEM, buildJobPrompt } from '../../ai/prompts/jobParsing.js';
import { AppError } from '../../utils/errors.js';
import { domainFromUrl, normalizeLinkedInProfile } from '../../utils/normalize.js';
import { logger } from '../../config/logger.js';
import { rootDomain, domainMatchesCompany } from '../companies/domainResolver.js';

/** Sites whose terms or technical measures restrict automated access → paste-only. */
const RESTRICTED = [/(^|\.)linkedin\.com$/, /(^|\.)naukri\.com$/, /(^|\.)indeed\.[a-z.]+$/, /(^|\.)glassdoor\.[a-z.]+$/, /(^|\.)wellfound\.com$/, /(^|\.)instahyre\.com$/];

/** Every field the review form shows, with whether it is factual (never inferred) or a classification. */
export const JOB_FIELDS = {
  title: 'fact', company_name: 'fact', location: 'fact', department: 'fact', employment_type: 'fact', workplace_type: 'fact',
  experience_text: 'fact', experience_min: 'fact', experience_max: 'fact', salary_min: 'fact', salary_max: 'fact', salary_currency: 'fact', salary_period: 'fact',
  seniority_level: 'class', job_category: 'class',
  required_skills: 'list', nice_to_have_skills: 'list', tech_stack: 'list', responsibilities: 'list', qualifications: 'list', education_requirements: 'list',
  key_requirements: 'list', benefits: 'list', hiring_contacts: 'list', application_url: 'fact', job_url: 'fact',
};
const CONF = { structured: 0.95, rules: 0.85, ai: 0.8, ai_inferred: 0.6, rules_inferred: 0.55, guess: 0.4 };

const titleCase = (slug) => slug?.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) ?? null;
const norm = (s) => String(s ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9+#.$₹€£%' ]+/g, ' ').replace(/\s+/g, ' ').trim();
const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/** Grounding checks: AI output is only accepted when the JD supports it. */
function makeGround(text) {
  const hay = norm(text);
  const words = new Set(hay.split(' '));
  return {
    has: (s) => !!s && norm(s).length > 1 && hay.includes(norm(s)),
    mostly: (s, ratio = 0.6) => {
      const w = norm(s).split(' ').filter((x) => x.length > 3);
      return w.length > 0 && w.filter((x) => words.has(x)).length / w.length >= ratio;
    },
    digitsIn: (s) => /\d/.test(String(s || '')) && hay.includes(norm(s)),
  };
}

async function gather({ url, text }) {
  const steps = [];
  let base = {};
  let htmlWeak = false; // only a page <title>/<h1> was found — not trustworthy as job details
  let jsShell = false;
  if (url) {
    const host = domainFromUrl(url);
    if (!host) throw new AppError(400, 'Invalid URL', { code: 'INVALID_URL' });
    if (RESTRICTED.some((re) => re.test(host))) {
      if (!text) throw new AppError(422, `${host} restricts automated access. Open the posting, copy the job description and paste it here.`, { code: 'PASTE_REQUIRED' });
      steps.push({ step: 'restricted_site', status: 'skipped', note: `${host} is paste-only` });
    } else {
      const ats = detectAts(url);
      if (ats) {
        try {
          const job = await ats.adapter.fetchJob(ats.params);
          if (job) {
            base = job;
            steps.push({ step: `ats_${ats.adapter.name}`, status: 'ok' });
          } else steps.push({ step: `ats_${ats.adapter.name}`, status: 'not_found', note: 'Job not found on the public board (it may be closed)' });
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
            await supplementFromOracle(base, page.body, steps);
          } else {
            steps.push({ step: 'jsonld', status: 'not_found' });
            const html = extractFromHtml(page.body, page.url);
            base = { ...html, ...pickDefined(base) };
            const ok = html.description?.length > 300;
            steps.push({ step: 'html', status: ok ? 'ok' : 'weak', note: ok ? undefined : 'Very little text found (page may require JavaScript) — paste the description instead' });
            if (!ok) {
              htmlWeak = true;
              if (isClientRenderedShell(page.body)) {
                jsShell = true;
                steps.push({ step: 'page_rendering', status: 'requires_javascript', note: 'The site returned an empty page shell; the job is loaded later by JavaScript in the browser, so there are no job details or structured data to read' });
              }
            }
            await supplementFromOracle(base, page.body, steps);
          }
          // Last resort: static extraction found no usable job details → render with a headless browser.
          if (String(base.description || '').length < 300 && browserRenderingEnabled()) {
            const rendered = await renderStep(page.url, steps);
            if (rendered) {
              base = rendered;
              htmlWeak = false;
              jsShell = false;
              await supplementFromOracle(base, rendered.rendered_html, steps);
              delete base.rendered_html;
            }
          }
        } catch (err) {
          steps.push({ step: 'fetch_page', status: 'error', note: err.message });
          if (!text) throw err;
        }
      }
      base.job_url ||= url;
      if (!base.company_name && base.source_type && ['lever', 'ashby', 'greenhouse'].includes(base.source_type)) {
        try {
          const page = await fetchPage(base.job_url || url, { timeoutMs: 10000 });
          const h = extractFromHtml(page.body, page.url);
          const p = parsePageTitle(h.raw?.pageTitle);
          base.company_name = h.company_name || p.company || null;
          if (base.company_name) steps.push({ step: 'posting_page_title', status: 'ok', note: 'Company name read from the posting page' });
        } catch {
          /* best effort */
        }
      }
    }
  }
  if (text) {
    base = { ...base, description: text.trim(), source_type: base.source_type && base.description ? base.source_type : 'manual' };
    steps.push({ step: 'pasted_text', status: 'ok' });
  }
  if (!base.description || base.description.length < 50) {
    // Recoverable: whatever was found (never guessed) is returned so the user can save the job with basic details.
    // A weak HTML result's title is usually the site's own <title> ("Jobs | Acme"), not the job — don't offer it as one.
    const trusted = htmlWeak && base.source_type === 'html' ? {} : { title: base.title, company_name: base.company_name, location: base.location };
    const partial = pickDefined({ ...trusted, job_url: base.job_url || url });
    const message = jsShell
      ? 'This job page is loaded by JavaScript in the browser, so the server received an empty page without the job details. Paste the job description instead, or save the job with basic details.'
      : 'Could not extract a job description from this URL. Paste the job description instead, or save the job with basic details.';
    throw new AppError(422, message, { code: 'PASTE_REQUIRED', details: { steps, partial } });
  }
  return { base, steps };
}

/**
 * Multi-step extraction → DRAFT for review (never saved here).
 * Order of trust per field: structured source (ATS / JSON-LD) → deterministic rules on the JD text →
 * AI output that is grounded in the JD → AI/rule classifications (marked "inferred"). Anything else is "not_found".
 */
export async function extractJob({ url, text, company_name, title }) {
  const { base, steps } = await gather({ url, text });
  const warnings = [];
  for (const c of base.conflicts || []) warnings.push(`Sources disagree on ${c.label}: ${c.values.map((v) => `${v.value} (${v.source})`).join(' vs ')}. Please confirm.`);
  const jd = base.description;
  const ground = makeGround(jd);
  const draft = {};
  const meta = {};
  const set = (field, value, status, confidence, source) => {
    if (isEmpty(value) || !isEmpty(draft[field])) return;
    draft[field] = value;
    meta[field] = { status, confidence, source };
  };

  // 0. What the user typed is authoritative.
  set('company_name', company_name?.trim(), 'explicit', 1, 'user');
  set('title', title?.trim(), 'explicit', 1, 'user');

  // 1. Structured sources (ATS APIs / JSON-LD).
  const structSrc = base.source_type === 'manual' ? null : base.rendered ? `${base.source_type}_rendered` : base.source_type;
  if (structSrc) {
    const c = base.source_type === 'html' ? 0.7 : CONF.structured; // page <h1>/og tags are weaker than ATS/JSON-LD
    const conflicted = new Set((base.conflicts || []).map((x) => x.field));
    for (const f of ['title', 'location', 'department', 'employment_type', 'workplace_type', 'experience_text', 'application_url'])
      set(f, base[f], 'explicit', conflicted.has(f) ? CONF.guess : base.field_sources?.[f] ? CONF.structured : c, base.field_sources?.[f] || structSrc);
    set('company_name', base.company_name, 'explicit', c, structSrc);
    if (base.salary) {
      set('salary_min', base.salary.min, 'explicit', CONF.structured, structSrc);
      set('salary_max', base.salary.max, 'explicit', CONF.structured, structSrc);
      set('salary_currency', base.salary.currency, 'explicit', CONF.structured, structSrc);
      set('salary_period', base.salary.period, 'explicit', CONF.structured, structSrc);
    }
    set('education_requirements', base.education, 'explicit', CONF.structured, structSrc);
    set('responsibilities', base.responsibilities_hint, 'explicit', CONF.structured, base.field_sources?.responsibilities || structSrc);
    set('qualifications', base.qualifications_hint, 'explicit', CONF.structured, base.field_sources?.qualifications || structSrc);
    set('benefits', base.benefits_hint, 'explicit', CONF.structured, structSrc);
  }
  set('job_url', base.job_url, 'explicit', CONF.structured, url ? 'url' : 'text');

  // 2. Deterministic rules on the JD text (verbatim).
  const sections = parseSections(jd);
  set('responsibilities', sections.responsibilities, 'explicit', CONF.rules, 'jd_sections');
  set('qualifications', sections.qualifications, 'explicit', CONF.rules, 'jd_sections');
  set('benefits', sections.benefits, 'explicit', CONF.rules, 'jd_sections');
  set('education_requirements', sections.education.length ? sections.education : detectEducation(jd), 'explicit', CONF.rules, 'jd_text');
  const salary = detectSalary(jd);
  if (salary) {
    set('salary_min', salary.min, 'explicit', CONF.rules, 'jd_text');
    set('salary_max', salary.max, 'explicit', CONF.rules, 'jd_text');
    set('salary_currency', salary.currency, 'explicit', CONF.rules, 'jd_text');
    set('salary_period', salary.period, 'explicit', CONF.rules, 'jd_text');
  }
  const exp = detectExperience(jd);
  set('experience_text', exp.text, 'explicit', CONF.rules, 'jd_text');
  set('experience_min', exp.min, 'explicit', CONF.rules, 'jd_text');
  set('experience_max', exp.max, 'explicit', CONF.rules, 'jd_text');
  set('workplace_type', detectWorkMode(jd), 'explicit', CONF.rules, 'jd_text');
  set('employment_type', detectEmploymentType(jd), 'explicit', CONF.rules, 'jd_text');
  set('location', detectLocation(jd), 'explicit', CONF.rules, 'jd_text');
  set('application_url', detectApplyUrl(jd), 'explicit', CONF.rules, 'jd_text');
  const kwSkills = detectSkills(jd);
  const prefSkills = detectSkills(sections.preferred.join('\n'));
  const hint = base.skills_hint || [];

  // 3. AI structuring, grounded.
  let ai = null;
  if (getAiProvider().configured) {
    try {
      ai = await generateStructured({
        purpose: 'job_parsing',
        system: JOB_SYSTEM,
        prompt: buildJobPrompt({ text: jd, known: pickDefined({ title: draft.title, company: draft.company_name, location: draft.location }) }),
        schema: jobParseOutput,
      });
      steps.push({ step: 'ai_structuring', status: 'ok' });
    } catch (err) {
      logger.warn({ code: err.code }, 'AI job parsing failed; using rule-based extraction');
      steps.push({ step: 'ai_structuring', status: 'error', note: err.message });
      warnings.push('AI structuring failed — fields were filled from structured data and text rules only. Please review.');
    }
  } else {
    steps.push({ step: 'ai_structuring', status: 'skipped', note: 'AI provider not configured' });
    warnings.push('AI is not configured — fields were filled from structured data and text rules. Configure an AI provider (Ollama is the default) for fuller extraction.');
  }

  let rejected = 0;
  if (ai) {
    const ev = (f) => ai.evidence?.[f] ?? (f.startsWith('salary') ? ai.evidence?.salary : f.startsWith('experience') ? ai.evidence?.experience : undefined);
    const evOk = (f) => ground.has(ev(f));
    const accept = (f, ok) => {
      if (isEmpty(ai[f])) return;
      if (ok) set(f, ai[f], 'explicit', CONF.ai, 'ai');
      else rejected++;
    };
    accept('title', ground.has(ai.title) || ground.mostly(ai.title, 0.75));
    accept('company_name', ground.has(ai.company_name));
    accept('location', ground.has(ai.location) || String(ai.location).split(/[,|/]/).every((p) => ground.has(p.trim())));
    accept('department', ground.has(ai.department));
    accept('employment_type', evOk('employment_type'));
    accept('workplace_type', evOk('workplace_type'));
    accept('experience_text', ground.has(ai.experience_text));
    for (const f of ['experience_min', 'experience_max']) accept(f, (ground.digitsIn(ev(f)) || ground.has(ai.experience_text)) && ground.has(String(ai[f])));
    for (const f of ['salary_min', 'salary_max', 'salary_currency', 'salary_period']) accept(f, ground.digitsIn(ev(f)) || ground.digitsIn(ai.evidence?.salary));
    accept('application_url', ground.has(ai.application_url));
    const groundedList = (f, ratio) => ai[f].filter((x) => ground.mostly(x, ratio));
    for (const f of ['responsibilities', 'qualifications', 'education_requirements', 'benefits']) set(f, groundedList(f, 0.6), 'explicit', CONF.ai, 'ai');
    set('key_requirements', groundedList('key_requirements', 0.5), 'explicit', CONF.ai, 'ai');
    for (const f of ['seniority_level', 'job_category']) {
      const inferred = ai.inferred_fields.includes(f) || !evOk(f);
      set(f, ai[f], inferred ? 'inferred' : 'explicit', inferred ? CONF.ai_inferred : CONF.ai, 'ai');
    }
    const lit = (arr) => arr.filter((x) => ground.has(x));
    const aiReq = lit(ai.required_skills);
    set('required_skills', dedupe([...hint, ...aiReq]), 'explicit', CONF.ai, 'ai');
    set('nice_to_have_skills', lit(ai.nice_to_have_skills).filter((x) => !aiReq.some((r) => r.toLowerCase() === x.toLowerCase())), 'explicit', CONF.ai, 'ai');
    set('tech_stack', dedupe([...lit(ai.tech_stack), ...kwSkills]), 'explicit', CONF.ai, 'ai');
    const contacts = ai.hiring_contacts
      .filter((c) => (c.name && ground.has(c.name)) || (c.email && ground.has(c.email)))
      .map((c) => ({ name: c.name && ground.has(c.name) ? c.name : null, title: c.title && ground.has(c.title) ? c.title : null, email: c.email && ground.has(c.email) ? c.email.toLowerCase() : null, linkedin_url: c.linkedin_url && ground.has(c.linkedin_url) && normalizeLinkedInProfile(c.linkedin_url) ? c.linkedin_url : null }));
    set('hiring_contacts', contacts, 'explicit', CONF.ai, 'ai');
    rejected += ai.hiring_contacts.length - contacts.length;
  }

  // 4. Rule fallbacks (after AI), then classifications.
  set('company_name', detectCompany(jd), 'explicit', 0.7, 'jd_text');
  const firstLine = jd.split('\n').map((l) => l.trim()).find(Boolean) || '';
  if (firstLine.length < 90 && /\b(engineer|developer|manager|lead|architect|scientist|analyst|designer|intern|sde|swe)\b/i.test(firstLine))
    set('title', firstLine.replace(/\s+(at|@|-|–|\|)\s+.*$/i, '').trim(), 'explicit', 0.6, 'jd_first_line');
  const nonPreferred = kwSkills.filter((x) => !prefSkills.includes(x));
  set('required_skills', dedupe([...hint, ...nonPreferred]), 'explicit', CONF.rules, 'jd_keywords');
  set('nice_to_have_skills', prefSkills, 'explicit', CONF.rules, 'jd_keywords');
  set('tech_stack', kwSkills, 'explicit', CONF.rules, 'jd_keywords');
  set('key_requirements', (draft.qualifications || []).slice(0, 5), 'explicit', CONF.rules, 'jd_sections');
  const emails = [...new Set((jd.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map((e) => e.toLowerCase()))];
  set('hiring_contacts', emails.map((email) => ({ name: null, title: null, email, linkedin_url: null })), 'explicit', CONF.rules, 'jd_text');
  set('seniority_level', inferSeniority(draft.title, draft.experience_min), 'inferred', CONF.rules_inferred, 'rules');
  set('job_category', inferJobCategory(draft.title, draft.required_skills || []), 'inferred', CONF.rules_inferred, 'rules');
  if (isEmpty(draft.company_name) && base.company_slug) {
    set('company_name', titleCase(base.company_slug), 'inferred', CONF.guess, 'url');
    warnings.push(`Company name was guessed from the URL ("${draft.company_name}"). Please confirm.`);
  }
  if (rejected) warnings.push(`${rejected} AI-suggested value(s) were discarded because the job description doesn't support them.`);
  if (isEmpty(draft.company_name)) warnings.push('Company name not found — please enter it.');

  for (const f of Object.keys(JOB_FIELDS)) if (!meta[f]) meta[f] = { status: 'not_found', confidence: 0, source: null };

  const result = {
    company: { name: draft.company_name || null, website: base.company_website || guessWebsite(base.job_url, draft.company_name) },
    title: draft.title || null,
    description: jd,
    original_description: jd,
    // Stored source_type is a fixed DB enum; adapters without their own value (Oracle HCM) are stored as 'html'
    // ("read from the public posting") and keep their real provenance in field_meta / raw_extraction.
    source_type: JOB_SOURCE_TYPES.includes(base.source_type) ? base.source_type : 'html',
    ats_job_id: base.ats_job_id || null,
    field_meta: meta,
    raw_extraction: { steps, raw: base.raw || null, ai_used: !!ai, source: base.source_type || 'manual' },
  };
  for (const f of Object.keys(JOB_FIELDS)) if (!['title', 'company_name'].includes(f)) result[f] = draft[f] ?? (JOB_FIELDS[f] === 'list' ? [] : null);
  return { draft: result, steps, warnings };
}

/** URL → JD text (+ title/company if the page states them). No AI; used to pre-fill the 3-field form. */
export async function fetchJobDescription(url) {
  const { base, steps } = await gather({ url });
  return { description: base.description, title: base.title || null, company_name: base.company_name || null, company_website: base.company_website || null, job_url: base.job_url || url, application_url: base.application_url || null, source_type: base.source_type, ats_job_id: base.ats_job_id || null, steps };
}

const sameTitle = (a, b) => norm(a) && norm(a) === norm(b);

/**
 * A non-Oracle career page (e.g. a DirectEmployers ".jobs" site) that links to an Oracle Candidate Experience site and
 * publishes the requisition id: read the public Oracle requisition for the fields the page lacks (separate
 * responsibilities/qualifications, workplace type, schedule). Accepted only when the Oracle title matches the page's title.
 * Values already on the page are kept; disagreements are surfaced as conflicts, never silently resolved.
 */
async function supplementFromOracle(base, html, steps) {
  const reqId = base.raw?.identifier ?? requisitionIdFromPage(html);
  const refs = oracleRefsFromPage(html, reqId);
  if (!refs.length) {
    const hasLink = /oraclecloud\.com\/hcmUI\/CandidateExperience\//i.test(html || '');
    if (hasLink || reqId) {
      const missing = hasLink ? 'no requisition ID' : 'no Oracle HCM Candidate Experience link';
      steps.push({ step: 'oracle_bridge', status: 'not_found', note: `The page has ${missing}, so the matching Oracle HCM job couldn't be looked up` });
    } else {
      steps.push({ step: 'oracle_bridge', status: 'not_found', note: 'The page HTML has no Oracle HCM link or requisition ID to look up' });
    }
    return;
  }
  for (const ref of refs) {
    let job;
    try {
      job = await fetchOracleJob(ref);
    } catch (err) {
      steps.push({ step: 'ats_oracle_hcm', status: 'error', note: err.message });
      return; // network/format failure: keep the JSON-LD result
    }
    if (!job) continue;
    if (!sameTitle(job.title, base.title)) {
      steps.push({ step: 'ats_oracle_hcm', status: 'not_found', note: `Requisition ${ref.jobId} on site ${ref.siteNumber} has a different title — ignored` });
      continue;
    }
    base.field_sources ||= {};
    base.conflicts ||= [];
    const fill = (field, hintField = field) => {
      if (isEmpty(job[hintField])) return;
      if (isEmpty(base[hintField])) {
        base[hintField] = job[hintField];
        base.field_sources[field] = 'oracle_hcm';
      }
    };
    // A thin HTML page (no JSON-LD) gets its description from the matched public requisition.
    if (String(base.description || '').length < 300 && job.description?.length > String(base.description || '').length) {
      base.description = job.description;
      base.field_sources.description = 'oracle_hcm';
    }
    fill('responsibilities', 'responsibilities_hint');
    fill('qualifications', 'qualifications_hint');
    fill('workplace_type');
    fill('department');
    fill('location');
    if (!isEmpty(job.employment_type)) {
      if (isEmpty(base.employment_type)) fill('employment_type');
      else if (job.employment_type !== base.employment_type)
        base.conflicts.push({ field: 'employment_type', label: 'employment type', values: [{ value: humanizeEnum(base.employment_type), source: 'job page' }, { value: humanizeEnum(job.employment_type), source: 'Oracle HCM' }] });
    }
    base.raw = { ...(base.raw || {}), oracle: job.raw };
    steps.push({ step: 'ats_oracle_hcm', status: 'ok', note: `Matched Oracle HCM requisition ${ref.jobId} (site ${ref.siteNumber})` });
    return;
  }
}
/** A requisition number the page itself labels ("ReqID 2443207", "Requisition ID: 2443207", "Job ID #2443207"). */
function requisitionIdFromPage(html) {
  const text = String(html || '').replace(/<[^>]+>/g, ' ').replace(/\\u003C[^>]*>/gi, ' ').replace(/&nbsp;|\s+/g, ' ');
  const m = text.match(/\b(?:Req(?:uisition)?\.?\s*(?:ID|No\.?|Number|#)|ReqID|Job\s*(?:ID|Requisition))\s*[:#]?\s*(\d{4,20})\b/i);
  return m ? m[1] : null;
}

/** Single-page-app shell: an empty mount point and (almost) no text, e.g. Nuxt with data-ssr="false". */
function isClientRenderedShell(html) {
  const h = String(html || '');
  const emptyMount = /<div id="(?:__nuxt|__next|root|app)"[^>]*>\s*<\/div>/i.test(h);
  const csrFlag = /data-ssr="false"/i.test(h) || /window\.__NUXT__\s*=\s*\{\s*\}/.test(h);
  const bodyText = (h.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] || '').replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '').trim();
  return (emptyMount || csrFlag) && bodyText.length < 200;
}

/**
 * Render the page in a headless browser and re-run the same static extractors (JSON-LD, then HTML) on the rendered DOM.
 * Returns the new base (marked rendered) or null, always recording a `browser_render` step with the outcome.
 */
async function renderStep(url, steps) {
  let r;
  try {
    r = await renderJobPage(url);
  } catch (e) {
    const status = { BROWSER_TIMEOUT: 'timeout', BROWSER_UNAVAILABLE: 'unavailable', BROWSER_BLOCKED: 'blocked', BROWSER_NAVIGATION_FAILED: 'navigation_failed', INVALID_URL: 'blocked' }[e.code] || 'error';
    steps.push({ step: 'browser_render', status, note: e.message });
    return null;
  }
  const ld = extractJsonLdJob(r.html, r.url);
  if (ld?.description?.length >= 50) {
    steps.push({ step: 'browser_render', status: 'ok', note: `Rendered with a headless browser; job details read from the page's structured data (${r.requests.allowed} requests, ${r.requests.blocked} blocked)` });
    return { ...ld, rendered: true, rendered_html: r.html, raw: { ...(ld.raw || {}), rendered: true } };
  }
  const html = extractFromHtml(r.html, r.url);
  if (html.description?.length > 300 && r.contentFound) {
    steps.push({ step: 'browser_render', status: 'ok', note: `Rendered with a headless browser; job details read from the visible page text (${r.requests.allowed} requests, ${r.requests.blocked} blocked)` });
    return { ...html, rendered: true, rendered_html: r.html, raw: { ...(html.raw || {}), rendered: true } };
  }
  steps.push({ step: 'browser_render', status: 'no_job_details', note: 'The page was rendered, but it still showed no job details' });
  return null;
}

const humanizeEnum = (v) => String(v).replace(/_/g, ' ');

/** The job URL's own domain is the company website only when it's not an ATS and its name matches the company. */
function guessWebsite(jobUrl, companyName) {
  const d = rootDomain(domainFromUrl(jobUrl));
  return d && companyName && domainMatchesCompany(d, companyName) ? `https://${d}` : null;
}

const pickDefined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));
const dedupe = (arr) => {
  const seen = new Set();
  return arr.filter((s) => {
    const k = String(s).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
