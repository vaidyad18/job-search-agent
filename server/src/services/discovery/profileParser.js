import { normalizeLinkedInProfile } from '../../utils/normalize.js';
import { sameCompany } from '../contacts/profileEvidence.js';

/**
 * Reads the text a search engine indexed for a public LinkedIn profile (linkedin.com itself is never requested) and
 * decides whether its work history shows a CURRENT job at one exact company. Pure functions, no network.
 *
 * Only dated work-history entries count. The headline, the "About" text, posts, "Liked by" activity and the search
 * query never place someone at a company. Anything unclear is refused with a reason (REJECTIONS), never guessed.
 */
export const REJECTIONS = {
  no_name: 'no readable name',
  no_history: 'no work history in the search result, so the current employer is unknown',
  other_company: 'work history does not list this company',
  past_job: 'worked there in the past, not now',
  undated: 'the job there has no start date, so it cannot be confirmed as current',
  newer_job_elsewhere: 'also lists a newer current job at another company',
  headline_conflict: 'the headline names a different current employer',
  other_company_page: 'a different company with the same name',
  second_profile: 'a second profile of someone already found (same name, job and start date)',
  role_not_relevant: 'role is not engineering or recruiting, or is unclear',
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const POINT = String.raw`(?:(?:[A-Za-z]{3,9}\.?\s+)?\d{4}|N\/A)`;
const RANGE_RE = new RegExp(String.raw`(${POINT})\s*(?:-|–|—|\bto\b)\s*(present|current|now|${POINT})`, 'i');
const plain = (s) => String(s || '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' ').replace(/\*\*|__/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

function point(text) {
  const m = String(text || '').match(/(?:([A-Za-z]{3})[a-z]*\.?\s+)?(\d{4})/);
  if (!m) return null;
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : 0;
  return month < 0 ? null : { text: m[0].trim(), value: Number(m[2]) * 12 + month };
}

/** "Aug 2025 to present" → { start: {text, value} | null, current }. null when the text holds no date range. */
export function parseDates(text) {
  const m = String(text || '').match(RANGE_RE);
  if (!m) return null;
  return { start: point(m[1]), current: /present|current|now/i.test(m[2]) };
}

const companyPage = (url) => {
  const m = String(url || '').match(/linkedin\.com\/company\/([^/?#)]+)/i);
  return m ? `linkedin.com/company/${m[1].toLowerCase()}` : null;
};

/** The lines of one "## Heading" section, or null. */
function section(text, heading) {
  const lines = String(text || '').split('\n');
  const from = lines.findIndex((l) => new RegExp(`^##\\s+${heading}\\s*$`, 'i').test(l.trim()));
  if (from < 0) return null;
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => /^##?\s+/.test(l.trim()));
  return to < 0 ? rest : rest.slice(0, to);
}

/**
 * Work-history entries: { title, company, company_page, start, current, dated }. Two layouts are known:
 *   - **Title** at Company (Aug 2025 to present)
 *   ### Title ⏎ [Company](https://…/company/x) ⏎ Aug 2025 - Present
 * Other layouts give no entries, which later means "unknown", not a guess.
 */
export function parseExperience(text) {
  const lines = section(text, 'Experience');
  if (!lines) return [];
  const out = [];
  const push = (title, company, page, dates) => {
    if (title && company && !/^(n\/a|none)$/i.test(company)) out.push({ title, company, company_page: page, start: dates?.start || null, current: !!dates?.current, dated: !!dates });
  };
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (/^###\s+/.test(line)) {
      const next = [];
      for (const l of lines.slice(i + 1)) {
        if (/^#{1,4}\s+/.test(l.trim())) break;
        if (l.trim()) next.push(l.trim());
        if (next.length === 3) break;
      }
      const head = line.replace(/^###\s+/, '');
      const LINK = /\[([^\]]+)\]\(([^)]*)\)/;
      // The company is the link in the heading itself or alone at the start of the next line, never one inside a description.
      const inHead = head.match(LINK);
      const m = inHead || (/^\**\[/.test(next[0] || '') ? next[0].match(LINK) : null);
      if (!m) continue;
      const title = plain(inHead ? head.slice(0, inHead.index) : head);
      push(title, plain(m[1]), companyPage(m[2]), next.map(parseDates).find(Boolean) || null);
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(?:\*\*(.+?)\*\*|(.+?))\s+at\s+(.+)$/);
    if (!bullet) continue;
    const tail = bullet[3].match(/^(.*?)\s*\(([^()]*)\)$/);
    const dates = tail ? parseDates(tail[2]) : null;
    push(plain(bullet[1] || bullet[2]), plain(dates ? tail[1] : bullet[3]), null, dates);
  }
  return out;
}

const NAME_RE = /^\p{L}[\p{L}\p{M}'’.-]*(?:\s+\p{L}[\p{L}\p{M}'’.-]*){1,4}$/u;
function cleanName(s) {
  const n = plain(s).replace(/,.*$/, '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^\p{L}\p{M}\d\s'’.-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return n.length <= 80 && NAME_RE.test(n) ? n : null;
}

/** Name, headline, location and work history from one search result ({ title, url, snippet, content }); null if it is no profile. */
export function parseProfile(item) {
  if (!normalizeLinkedInProfile(item.url)) return null;
  const text = String(item.content || item.snippet || '').replace(/\r/g, '');
  const title = /^https?:\/\//i.test(item.title) ? '' : item.title.replace(/\s*[|·-]\s*LinkedIn\s*$/i, '').trim();
  const parts = title.split(/\s+[-–—|]\s+/).map((p) => p.trim()).filter(Boolean);
  const top = text.split(/^##\s+/m)[0].split('\n').map((l) => l.trim()).filter(Boolean);
  const h1 = top.find((l) => /^#\s+/.test(l));
  const field = (label) => plain(top.find((l) => new RegExp(`^\\**${label}:\\**\\s+`, 'i').test(l))?.replace(new RegExp(`^\\**${label}:\\**\\s+`, 'i'), '')) || null;
  const bold = top.find((l) => /^\*\*[^*]+\*\*$/.test(l));
  let location = field('Location');
  if (!location) {
    const at = top.findIndex((l) => /\b\d[\d,.]*\+?\s+(connections|followers)\b/i.test(l));
    const prev = at > 0 ? plain(top[at - 1]) : '';
    if (/,/.test(prev) && prev.length <= 80 && !/[|@:]/.test(prev) && !/^[#*]/.test(top[at - 1])) location = prev;
  }
  if (!location) location = String(item.snippet || '').match(/\bLocation:\s*([^·|*\n]{2,60})/i)?.[1]?.trim() || null;
  if (location) {
    const p = location.split(/\s*,\s*/).filter(Boolean);
    if (p.length >= 4 && /^[A-Z]{2}$/.test(p[p.length - 1])) p.pop(); // "Bengaluru, Karnataka, India, IN"
    location = p.join(', ').slice(0, 80) || null;
  }
  return {
    full_name: cleanName(h1 ? h1.replace(/^#\s+/, '') : '') || cleanName(parts[0] || ''),
    linkedin_url: item.url.split(/[?#]/)[0],
    headline: field('Headline') || (bold ? plain(bold) : null),
    result_title: parts.slice(1).join(' - ') || null,
    function_hint: field('Seniority'),
    location: location && !/^(n\/a|none)$/i.test(location) ? location : null,
    experience: parseExperience(text),
  };
}

// Commitments people list beside their job; a newer one doesn't mean they changed employer.
const SIDE_ROLE = /\b(advis[oe]r|mentor|volunteer|freelance|guest|visiting|board|member|ambassador|speaker|author|creator|instructor|judge|investor)\b/i;
const ROLE_WORD = /\b(engineer|developer|sde|swe|manager|lead|leader|director|head|architect|recruiter|founder|specialist|analyst|consultant)\b[^|·•;@]{0,40}$/i;
const AT_NAME = /(?:\bat\b|@)\s*([\p{Lu}\d][\p{L}\p{N}&.'-]*(?:\s+[\p{Lu}\d][\p{L}\p{N}&.'-]*){0,3})/gu;

/** An employer the headline or result title names, when it names no job at the target and isn't one of their past employers. */
function headlineEmployer(profile, company) {
  const text = [profile.headline, profile.result_title].filter(Boolean).join(' | ').replace(/\b(ex|former(ly)?|previously|past)\b[^|·•]*/gi, ' ');
  const named = [...text.matchAll(AT_NAME)].filter((m) => ROLE_WORD.test(text.slice(0, m.index))).map((m) => m[1].trim());
  if (!named.length || named.some((n) => sameCompany(n, company) || sameCompany(n.split(' ')[0], company))) return null;
  const listed = (n) => profile.experience.some((e) => sameCompany(e.company, { name: n }));
  return named.find((n) => !listed(n)) || null;
}

/** { ok: true, job } when the work history shows a current job at exactly this company, else { ok: false, reason }. */
export function currentEmployment(profile, company) {
  const no = (reason) => ({ ok: false, reason });
  if (!profile.experience.length) return no('no_history');
  const here = profile.experience.filter((e) => sameCompany(e.company, company));
  if (!here.length) return no('other_company');
  const current = here.filter((e) => e.current);
  if (!current.length) return no(here.some((e) => e.dated) ? 'past_job' : 'undated');
  const dated = current.filter((e) => e.start).sort((a, b) => b.start.value - a.start.value);
  if (!dated.length) return no('undated');
  const job = dated[0];
  const newer = profile.experience.some((e) => e.current && !here.includes(e) && !SIDE_ROLE.test(e.title) && (!e.start || e.start.value > job.start.value));
  if (newer) return no('newer_job_elsewhere');
  if (headlineEmployer(profile, company)) return no('headline_conflict');
  return { ok: true, job };
}

/**
 * Two companies can share a name and differ only by their LinkedIn company page. When the matched jobs link to more
 * than one page and one is clearly the usual one (at least 3 profiles, and 3 times the next), the others are refused.
 */
export function mainCompanyPage(pages) {
  const n = new Map();
  for (const p of pages) if (p && !/\/\d+$/.test(p)) n.set(p, (n.get(p) || 0) + 1);
  const [first, second] = [...n].sort((a, b) => b[1] - a[1]);
  return first && second && first[1] >= 3 && first[1] >= second[1] * 3 ? first[0] : null;
}
