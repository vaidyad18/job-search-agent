/**
 * Evidence line for a current job read from a public profile's own work history, e.g.
 *   Current job on LinkedIn: Priya Rao — Engineering Manager at Acme (Jan 2024 – Present) · Company page: linkedin.com/company/acme
 *
 * One fixed format, written by discovery and read back by the employment score. It holds only what the profile text
 * showed; never the search query (a query always names the company, so storing it would "prove" employment by itself).
 */
const PREFIX = 'Current job on LinkedIn: ';
const LINE_RE = /^Current job on LinkedIn: (.+?) — (.+) at (.+?) \(([^()]+ – Present)\)(?: · Company page: (\S+))?$/;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export function profileEvidence({ name, title, company, start, companyPage = null }) {
  return `${PREFIX}${oneLine(name)} — ${oneLine(title)} at ${oneLine(company)} (${oneLine(start)} – Present)${companyPage ? ` · Company page: ${oneLine(companyPage)}` : ''}`;
}

/** { name, title, company, dates, company_page } or null when the text is any other kind of evidence. */
export function readProfileEvidence(text) {
  const m = String(text || '').match(LINE_RE);
  return m ? { name: m[1], title: m[2], company: m[3], dates: m[4], company_page: m[5] || null } : null;
}

const LEGAL = /\s+(?:inc|incorporated|llc|llp|ltd|limited|pvt|private|corp|corporation|gmbh|plc)$/;

/** Company name for exact comparison. Only legal endings are dropped: "Apna Technologies" and "Apna Mart" stay different from "Apna". */
export function exactCompanyName(name) {
  let s = String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  while (LEGAL.test(s)) s = s.replace(LEGAL, '');
  return s;
}

/** Is `name` this company? Its exact name (legal endings aside), or its website ("apna.co"), also in brackets after the name. */
export function sameCompany(name, company) {
  const target = exactCompanyName(company?.name);
  if (!target) return false;
  const domain = exactCompanyName(company.domain);
  const is = (s) => {
    const n = exactCompanyName(s);
    return !!n && (n === target || (!!domain && n === domain));
  };
  if (is(name)) return true;
  const m = String(name || '').match(/^(.*?)\s*\(([^()]*)\)\s*$/); // "Apna (apna.co)", "Apna (Pvt Ltd)"
  return !!m && is(m[1]) && (is(m[2]) || exactCompanyName(` x ${m[2]}`) === 'x');
}
