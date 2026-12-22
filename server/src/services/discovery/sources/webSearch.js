import { search, searchErrorNote } from '../../../integrations/search/index.js';
import { fetchPage } from '../../../utils/http.js';
import { htmlToText } from '../../jobs/text.js';
import { evidenceAround, NO_AI_MESSAGE, AI_CONTACT_CONSENT_MESSAGE } from '../people.js';
import { targetContexts, quote } from '../targeting/queries.js';

const MAX_PAGES = 4;

/**
 * Conference speaker pages, technical publications and other public professional pages,
 * found via the search API, then read (robots.txt-aware) and grounded: a person is kept only if their
 * name appears on the page near the company name.
 */
export default {
  type: 'web_search',
  label: 'Conference talks, publications & public pages (web search)',
  needsSearch: true,
  async discover({ company, options = {} }) {
    if (!search.configured()) return { candidates: [], notes: ['No search provider configured'] };
    // Reading names from arbitrary pages needs the AI extractor, which only the interactive endpoint passes in.
    if (!options.extractPeople) return { candidates: [], notes: [`${NO_AI_MESSAGE}. This source needs it, so it was skipped.`] };
    const extract = options.extractPeople;
    const aiStatus = (await extract.status?.()) ?? 'ok';
    if (aiStatus === 'not_configured') return { candidates: [], notes: ['Needs the AI provider to read names from pages — configure an AI provider (Ollama or Gemini) in .env'] };
    if (aiStatus === 'no_consent') return { candidates: [], notes: [AI_CONTACT_CONSENT_MESSAGE] };
    const c = `"${company.name}"`;
    // M7.4: a talk or post about the job's team comes first when the team is known.
    const ctx = targetContexts(options.targeting)[0];
    const queries = [...(ctx ? [`${c} ${quote(ctx)} engineering talk OR blog OR podcast -site:linkedin.com`] : []), `${c} engineering manager speaker conference`, `${c} "software engineer" talk OR podcast OR paper -site:linkedin.com`];
    const { results, errors } = await search.many(queries, { num: 6 });
    const notes = errors.map(searchErrorNote);
    const urls = [...new Set(results.flatMap((r) => r.items.map((i) => i.url)))].filter((u) => !/linkedin\.com|facebook\.com|twitter\.com|x\.com|instagram\.com/.test(u)).slice(0, MAX_PAGES);
    const candidates = [];
    for (const url of urls) {
      let page;
      try {
        page = await fetchPage(url, { timeoutMs: 10000 });
      } catch (err) {
        notes.push(`Skipped ${new URL(url).hostname}: ${err.code === 'ROBOTS_DISALLOWED' ? 'robots.txt' : 'unavailable'}`);
        continue;
      }
      const text = htmlToText(page.body).slice(0, 15000);
      const { people } = await extract(text, company.name);
      for (const p of people) {
        const ev = evidenceAround(text, p.full_name, 200) || '';
        if (!ev.toLowerCase().includes(company.name.toLowerCase())) continue; // must be tied to the company on the page
        candidates.push({ ...p, confidence: 0.55, source: { type: 'search_api', origin: 'third_party', url: page.url, evidence: ev, fields: ['full_name', p.designation && 'designation'].filter(Boolean) } });
      }
    }
    notes.push(`Read ${urls.length} public page(s)`);
    return { candidates, notes, partial: errors.length > 0 };
  },
};
