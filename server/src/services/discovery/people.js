import * as cheerio from 'cheerio';
import { normalizeLinkedInProfile } from '../../utils/normalize.js';

/**
 * Deterministic people helpers (no AI). AI name extraction lives in aiPeople.js and reaches a source only as
 * options.extractPeople, so code that doesn't pass it in (background discovery, M7.2) cannot call the AI at all.
 */
export const AI_CONTACT_CONSENT_MESSAGE = 'AI processing of contact data is off — turn it on in Settings to let AI read names from pages and rank contacts';
export const NO_AI_MESSAGE = 'AI name reading is not used in background discovery: names come from structured page data, search results and the job';
/** The extractor a source uses when none is passed in: finds nothing and never calls an AI. */
export const noPeopleExtractor = async () => ({ people: [], aiUsed: false, unavailable: true });

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** schema.org Person entries in JSON-LD (deterministic, no AI). */
export function jsonLdPeople(html) {
  const $ = cheerio.load(html);
  const out = [];
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    if ([].concat(n['@type'] || []).includes('Person') && n.name) {
      const sameAs = [].concat(n.sameAs || []);
      out.push({ full_name: String(n.name).trim(), designation: n.jobTitle ? String([].concat(n.jobTitle)[0]) : null, linkedin_url: sameAs.find((u) => normalizeLinkedInProfile(u)) || null, email: n.email ? String(n.email).replace(/^mailto:/, '') : null });
    }
    Object.values(n).forEach((v) => typeof v === 'object' && visit(v));
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      visit(JSON.parse($(el).contents().text()));
    } catch {
      /* ignore */
    }
  });
  return out;
}

/**
 * Find a linkedin.com/in/ anchor in the same "card" as the person: the nearest ancestor that mentions
 * this person's name and none of the other people's names on the page. Prevents mis-attribution.
 */
export function linkedInNear(html, fullName, otherNames = []) {
  const $ = cheerio.load(html);
  const target = norm(fullName);
  const others = otherNames.map(norm).filter((n) => n && n !== target);
  let found = null;
  $('a[href*="linkedin.com/in/"]').each((_, a) => {
    if (found) return;
    let el = $(a);
    for (let i = 0; i < 4 && el.length; i++) {
      el = el.parent();
      const text = norm(el.text());
      if (others.some((o) => text.includes(o))) return; // container spans another person → stop
      if (text.includes(target)) {
        found = $(a).attr('href');
        return;
      }
    }
  });
  return found && normalizeLinkedInProfile(found) ? found : null;
}

/** Text snippet around a match, used as evidence. */
export function evidenceAround(text, needle, radius = 120) {
  const i = text.toLowerCase().indexOf(String(needle).toLowerCase());
  if (i < 0) return null;
  return text.slice(Math.max(0, i - radius), i + needle.length + radius).replace(/\s+/g, ' ').trim();
}
