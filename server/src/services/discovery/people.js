import * as cheerio from 'cheerio';
import { generateStructured, getAiProvider } from '../../ai/index.js';
import { peopleOutput, PEOPLE_SYSTEM, buildPeoplePrompt } from '../../ai/prompts/peopleExtraction.js';
import { normalizeLinkedInProfile } from '../../utils/normalize.js';
import { logger } from '../../config/logger.js';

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
 * AI-assisted people extraction, then grounded: a person is kept only if the name appears verbatim
 * in the text; a designation is kept only if it also appears verbatim.
 */
export async function aiPeople(text, company) {
  if (!getAiProvider().configured || text.length < 40) return { people: [], aiUsed: false };
  try {
    const { people } = await generateStructured({ purpose: 'people_extraction', system: PEOPLE_SYSTEM, prompt: buildPeoplePrompt({ text, company }), schema: peopleOutput });
    const hay = norm(text);
    const grounded = people
      .filter((p) => p.full_name.trim().split(/\s+/).length >= 2 && hay.includes(norm(p.full_name)))
      .map((p) => ({ full_name: p.full_name.trim(), designation: p.designation && hay.includes(norm(p.designation)) ? p.designation.trim() : null, department: p.department && hay.includes(norm(p.department)) ? p.department.trim() : null }));
    return { people: grounded, aiUsed: true, dropped: people.length - grounded.length };
  } catch (err) {
    logger.warn({ code: err.code }, 'AI people extraction failed');
    return { people: [], aiUsed: false, error: err.message };
  }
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
