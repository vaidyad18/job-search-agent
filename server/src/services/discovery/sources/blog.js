import * as cheerio from 'cheerio';
import { fetchPage } from '../../../utils/http.js';
import { htmlToText } from '../../jobs/text.js';
import { noPeopleExtractor } from '../people.js';

const MAX_INDEXES = 2;
const MAX_ARTICLES = 6;

/** Article author(s) from JSON-LD / meta / rel=author. Returns [{ full_name, designation }]. */
export function articleAuthors(html) {
  const $ = cheerio.load(html);
  const out = [];
  const add = (name, designation = null) => {
    const n = String(name || '').trim();
    if (n.split(/\s+/).length >= 2 && n.length < 80 && !/\b(team|staff|editor|admin|engineering|blog)\b/i.test(n) && !out.some((x) => x.full_name === n)) out.push({ full_name: n, designation });
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const visit = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(visit);
        if (n['@graph']) visit(n['@graph']);
        if (/Article|BlogPosting|TechArticle/.test([].concat(n['@type'] || []).join(' '))) for (const a of [].concat(n.author || [])) add(typeof a === 'string' ? a : a.name, a?.jobTitle ? String([].concat(a.jobTitle)[0]) : null);
      };
      visit(JSON.parse($(el).contents().text()));
    } catch {
      /* ignore */
    }
  });
  if (!out.length) {
    add($('meta[name="author"]').attr('content'));
    $('a[rel="author"], [itemprop="author"] [itemprop="name"]').each((_, el) => add($(el).text()));
  }
  return out;
}

function articleLinks(html, baseUrl) {
  const $ = cheerio.load(html);
  const base = new URL(baseUrl);
  const links = new Set();
  $('article a[href], h2 a[href], h3 a[href], a[href*="/blog/"], a[href*="/engineering/"]').each((_, a) => {
    try {
      const u = new URL($(a).attr('href'), base);
      if (u.hostname === base.hostname && u.pathname.split('/').filter(Boolean).length >= 2 && u.pathname !== base.pathname && !/\/(tag|category|author|page)\//.test(u.pathname)) links.add(u.origin + u.pathname);
    } catch {
      /* bad href */
    }
  });
  return [...links].slice(0, MAX_ARTICLES);
}

/** Engineering blog authors: people who publicly write for the company, often with a job title. */
export default {
  type: 'blog',
  label: 'Engineering blog authors',
  async discover({ company, options = {} }) {
    if (!company.domain) return { candidates: [], notes: ['No company website — add it on the company page to scan its engineering blog'] };
    const d = company.domain;
    const indexes = [`https://${d}/engineering`, `https://engineering.${d}`, `https://${d}/blog/engineering`, `https://${d}/blog`, `https://blog.${d}`, `https://tech.${d}`];
    const notes = [];
    const found = [];
    for (const u of indexes) {
      if (found.length >= MAX_INDEXES) break;
      try {
        const page = await fetchPage(u, { timeoutMs: 10000 });
        if (/html/i.test(page.contentType) && !found.some((f) => f.url === page.url)) found.push(page);
      } catch (err) {
        if (err.code === 'ROBOTS_DISALLOWED') notes.push(`${u} skipped (robots.txt)`);
      }
    }
    if (!found.length) return { candidates: [], notes: [...notes, `No engineering blog found on ${d}`] };

    const candidates = [];
    let articles = 0;
    for (const index of found) {
      for (const url of articleLinks(index.body, index.url)) {
        if (articles >= MAX_ARTICLES) break;
        let page;
        try {
          page = await fetchPage(url, { timeoutMs: 10000 });
        } catch {
          continue;
        }
        articles++;
        let authors = articleAuthors(page.body);
        if (!authors.length) {
          // Byline in text, grounded by the AI helper (names must appear verbatim) — only when one is passed in.
          const text = htmlToText(page.body).slice(0, 3000);
          authors = (await (options.extractPeople || noPeopleExtractor)(text, company.name)).people.slice(0, 2);
        }
        for (const a of authors) {
          candidates.push({
            full_name: a.full_name,
            designation: a.designation || null,
            confidence: 0.7,
            notes: `Wrote "${cheerio.load(page.body)('title').text().trim().slice(0, 120)}" on the ${company.name} blog.`,
            source: { type: 'blog', url: page.url, evidence: `Author of ${page.url}`, fields: ['full_name', a.designation && 'designation'].filter(Boolean) },
          });
        }
      }
    }
    notes.push(`Checked ${articles} article(s) on ${found.map((f) => new URL(f.url).hostname + new URL(f.url).pathname).join(', ')}`);
    return { candidates, notes };
  },
};
