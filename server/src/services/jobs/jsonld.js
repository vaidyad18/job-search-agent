import * as cheerio from 'cheerio';
import { htmlToText, decodeEntities } from './text.js';

function* walk(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) yield* walk(n);
    return;
  }
  yield node;
  if (node['@graph']) yield* walk(node['@graph']);
}

const isJobPosting = (n) => [].concat(n['@type'] || []).some((t) => String(t).toLowerCase() === 'jobposting');
const first = (v) => (Array.isArray(v) ? v[0] : v);

function formatLocation(jobLocation, applicantLocationRequirements) {
  const locs = [].concat(jobLocation || []).map((l) => {
    const a = l?.address || l;
    if (typeof a === 'string') return a;
    return [a?.addressLocality, a?.addressRegion, typeof a?.addressCountry === 'object' ? a.addressCountry?.name : a?.addressCountry].filter(Boolean).join(', ');
  });
  const req = [].concat(applicantLocationRequirements || []).map((r) => r?.name).filter(Boolean);
  return [...new Set([...locs, ...req].filter(Boolean))].join(' | ') || null;
}

function mapEmploymentType(v) {
  const s = [].concat(v || []).join(' ').toLowerCase();
  if (!s) return null;
  if (s.includes('intern')) return 'internship';
  if (s.includes('contract') || s.includes('contractor')) return 'contract';
  if (s.includes('part')) return 'part_time';
  if (s.includes('temp')) return 'temporary';
  if (s.includes('full')) return 'full_time';
  return 'other';
}

/**
 * occupationalCategory: a plain string is kept as before. A CategoryCode object ({ codeValue, name, inCodeSet }) is an
 * occupation classification such as an O*NET code ("Software Developers"), not the hiring team, so it is not used as
 * the department — and an object is never stringified into "[object Object]".
 */
const categoryName = (c) => (typeof c === 'string' && c.trim() ? decodeEntities(c).trim() : null);

const listOf = (v) =>
  [].concat(v || []).flatMap((x) => (typeof x === 'string' ? htmlToText(decodeEntities(x)).split('\n') : [x?.name || x?.credentialCategory || ''])).map((x) => x.replace(/^•\s*/, '').trim()).filter(Boolean);

function salaryOf(bs) {
  const s = first(bs);
  if (!s || typeof s !== 'object') return null;
  const v = s.value || {};
  const min = Number(v.minValue ?? v.value ?? NaN);
  const max = Number(v.maxValue ?? v.value ?? NaN);
  if (!Number.isFinite(min) && !Number.isFinite(max)) return null;
  const unit = String(v.unitText || '').toLowerCase();
  return { min: Number.isFinite(min) ? min : null, max: Number.isFinite(max) ? max : null, currency: s.currency || null, period: unit.startsWith('year') ? 'year' : unit.startsWith('month') ? 'month' : unit.startsWith('hour') ? 'hour' : null };
}

/** Find a schema.org JobPosting in JSON-LD script tags. Returns normalized fields or null. */
export function extractJsonLdJob(html, pageUrl) {
  const $ = cheerio.load(html);
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    let data;
    try {
      data = JSON.parse($(el).contents().text().trim());
    } catch {
      continue;
    }
    for (const node of walk(data)) {
      if (!isJobPosting(node)) continue;
      const org = first(node.hiringOrganization) || {};
      const exp = node.experienceRequirements;
      return {
        source_type: 'jsonld',
        title: decodeEntities(node.title || '').trim() || null,
        company_name: (typeof org === 'string' ? org : org.name) || null,
        company_website: org.sameAs ? first(org.sameAs) : org.url || null,
        location: formatLocation(node.jobLocation, node.applicantLocationRequirements),
        workplace_type: String(node.jobLocationType || '').toUpperCase() === 'TELECOMMUTE' ? 'remote' : null,
        employment_type: mapEmploymentType(node.employmentType),
        description: htmlToText(decodeEntities(node.description || '')),
        experience_text:
          typeof exp === 'string' ? exp : exp?.monthsOfExperience ? `${Math.round(Number(exp.monthsOfExperience) / 12)}+ years` : null,
        skills_hint: [].concat(node.skills || []).flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean),
        salary: salaryOf(node.baseSalary || node.estimatedSalary),
        education: listOf(node.educationRequirements),
        responsibilities_hint: listOf(node.responsibilities),
        qualifications_hint: listOf(node.qualifications),
        benefits_hint: listOf(node.jobBenefits),
        department: categoryName(first(node.occupationalCategory)),
        job_url: node.url || pageUrl,
        application_url: node.directApply === true ? node.url || pageUrl : null,
        raw: { datePosted: node.datePosted, validThrough: node.validThrough, identifier: node.identifier?.value ?? node.identifier ?? null },
      };
    }
  }
  return null;
}
