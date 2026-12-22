import { fetchPage } from '../../../utils/http.js';
import { htmlToText } from '../../jobs/text.js';
import { jsonLdPeople, linkedInNear, evidenceAround, noPeopleExtractor, AI_CONTACT_CONSENT_MESSAGE, NO_AI_MESSAGE } from '../people.js';
import { publicEmailStatus } from '../email.js';
import { emailsNearName, emailMatchesName } from '../emailFinder.js';

const PATHS = ['/team', '/about', '/about-us', '/people', '/our-team', '/company', '/leadership', '/company/team'];
const MAX_PAGES = 3;

export default {
  type: 'team_page',
  label: 'Company team / about pages',
  async discover({ company, options = {} }) {
    const notes = [];
    const base = company.website || (company.domain ? `https://${company.domain}` : null);
    if (!base) return { candidates: [], notes: ['No company website — add it on the company page to scan its team pages'] };

    const origin = new URL(base).origin;
    const pages = [];
    for (const p of PATHS) {
      if (pages.length >= MAX_PAGES) break;
      try {
        const page = await fetchPage(origin + p);
        if (/html/i.test(page.contentType) && !pages.some((x) => x.url === page.url)) pages.push(page);
      } catch (err) {
        if (err.code === 'ROBOTS_DISALLOWED') notes.push(`${p} skipped (disallowed by robots.txt)`);
      }
    }
    if (!pages.length) return { candidates: [], notes: [...notes, `No team/about pages found on ${origin}`] };

    const candidates = [];
    for (const page of pages) {
      const text = htmlToText(page.body);
      const people = [...jsonLdPeople(page.body)];
      const ai = await (options.extractPeople || noPeopleExtractor)(text, company.name);
      if (ai.error) notes.push(`AI extraction failed on ${page.url}: ${ai.error}`);
      if (ai.consentMissing && !notes.includes(AI_CONTACT_CONSENT_MESSAGE)) notes.push(AI_CONTACT_CONSENT_MESSAGE);
      if (ai.unavailable && !notes.includes(NO_AI_MESSAGE)) notes.push(NO_AI_MESSAGE);
      for (const p of ai.people) if (!people.some((x) => x.full_name.toLowerCase() === p.full_name.toLowerCase())) people.push(p);
      for (const p of people) {
        const linkedin_url = p.linkedin_url || linkedInNear(page.body, p.full_name, people.map((x) => x.full_name));
        // An email printed next to this person's name (or matching their name) on the company's own page.
        if (!p.email) p.email = emailsNearName(text, p.full_name, company.domain, 120).find((e) => emailMatchesName(e, p.full_name) || people.length === 1) || null;
        candidates.push({
          ...p,
          linkedin_url,
          email: p.email || null,
          email_status: publicEmailStatus(p.email, { companyDomain: company.domain, sourceUrl: page.url, companyControlled: true }),
          confidence: 0.8,
          source: { type: 'team_page', url: page.url, evidence: evidenceAround(text, p.full_name), fields: ['full_name', p.designation && 'designation', linkedin_url && 'linkedin_url', p.email && 'email'].filter(Boolean) },
        });
      }
      notes.push(`Scanned ${page.url} — ${people.length} people`);
    }
    if (!candidates.length) notes.push('No named people found (pages may load content with JavaScript, or AI is not configured)');
    return { candidates, notes };
  },
};
