import { normalizePersonName } from '../../utils/normalize.js';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const NOISE = /^(no-?reply|donotreply|info|support|help|sales|privacy|press|media|marketing|billing|legal|abuse|security|webmaster|admin|contact|hello|team|office|partners?|feedback|newsletter)$/i;
export const HIRING_MAILBOX = /^(careers?|jobs?|recruit\w*|talent\w*|hiring|hr|people|join|joinus|apply|engineering-?jobs|tech-?jobs)$/i;

export const sameOrgDomain = (d, companyDomain) => !!companyDomain && !!d && (d === companyDomain || d.endsWith(`.${companyDomain}`));

/** Emails on the company's domain found in text (lower-cased, de-duplicated, image/asset names excluded). */
export function companyEmails(text, companyDomain) {
  const out = new Set();
  for (const m of String(text || '').matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase().replace(/\.+$/, '');
    const [local, domain] = e.split('@');
    if (/\.(png|jpe?g|gif|svg|webp)$/.test(domain) || NOISE.test(local)) continue;
    if (sameOrgDomain(domain, companyDomain)) out.add(e);
  }
  return [...out];
}

/** Count of emails on other domains (for "why" notes). */
export const otherDomainEmails = (text, companyDomain) => [...new Set((String(text || '').match(EMAIL_RE) || []).map((e) => e.toLowerCase()))].filter((e) => !sameOrgDomain(e.split('@')[1], companyDomain)).length;

/**
 * Does the email's local part plausibly belong to this person? (first.last, firstlast, flast, f.last, first, firstl, last.first, first_last…)
 * Used to attribute an email to a person — never to generate one.
 */
export function emailMatchesName(email, fullName) {
  const local = String(email).split('@')[0].toLowerCase().replace(/[0-9]+$/, '');
  const parts = normalizePersonName(fullName).split(' ').filter(Boolean);
  if (parts.length < 2) return false;
  const [f, l] = [parts[0], parts[parts.length - 1]];
  const flat = local.replace(/[._-]/g, '');
  const candidates = [`${f}${l}`, `${f[0]}${l}`, `${f}${l[0]}`, `${l}${f}`, `${l}${f[0]}`, f.length >= 4 ? f : null].filter(Boolean);
  return candidates.includes(flat);
}

/** Emails that appear within `radius` characters of the person's full name in the text. */
export function emailsNearName(text, fullName, companyDomain, radius = 160) {
  const t = String(text || '');
  const lower = t.toLowerCase();
  const name = fullName.toLowerCase();
  const out = new Set();
  let i = lower.indexOf(name);
  while (i >= 0) {
    for (const e of companyEmails(t.slice(Math.max(0, i - radius), i + name.length + radius), companyDomain)) out.add(e);
    i = lower.indexOf(name, i + name.length);
  }
  return [...out];
}


/** For an email with no known owner: find a capitalised name just before it whose tokens match the local part. */
export function nameForEmail(text, email) {
  const t = String(text || '');
  const idx = t.toLowerCase().indexOf(email);
  if (idx < 0) return null;
  const before = t.slice(Math.max(0, idx - 90), idx);
  // Runs of capitalised words before the email; try the 2- and 3-word windows nearest to it.
  const runs = [...before.matchAll(/[A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+)+/g)].map((m) => m[0].split(/\s+/)).reverse();
  for (const words of runs) {
    for (const n of [2, 3]) {
      if (words.length < n) continue;
      const name = words.slice(-n).join(' ');
      if (emailMatchesName(email, name)) return name;
    }
  }
  return null;
}
