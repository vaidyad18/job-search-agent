import { env } from '../../../config/env.js';
import { search, searchErrorNote } from '../../../integrations/search/index.js';
import { fetchPage } from '../../../utils/http.js';
import { htmlToText } from '../../jobs/text.js';
import { contactRepository } from '../../../repositories/contactRepository.js';
import { domainFromUrl } from '../../../utils/normalize.js';
import { levelPriority, isExcludedLevel, classifyLevel } from '../../contacts/roles.js';
import { targetContexts, quote } from '../targeting/queries.js';
import { companyEmails, otherDomainEmails, emailMatchesName, emailsNearName, nameForEmail, HIRING_MAILBOX, sameOrgDomain } from '../emailFinder.js';

const MAX_PAGE_FETCHES = 8;
const SOCIAL = /linkedin\.com|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com/;
// Company-owned pages that often list people and their emails (fetched directly; no search provider needed).
const DIRECTORY_PATHS = ['/team', '/about', '/about-us', '/people', '/contact', '/contact-us', '/leadership', '/speakers', '/authors', '/engineering', '/press'];
const ROLES = ['engineering manager', 'hiring manager', 'tech lead', 'senior software engineer', 'software engineer'];

/** "Name, Engineering Manager" / "Name — Senior Engineer" / "Name (Tech Lead)" → designation (only if it reads as a role). */
export function designationNear(text, name) {
  const i = String(text).indexOf(name);
  if (i < 0) return null;
  const after = text.slice(i + name.length, i + name.length + 70);
  const m = after.match(/^\s*(?:[,(–—|-]|is|is an?|is the)\s*([A-Z][A-Za-z/&,.' -]{2,60}?)(?:\)|\s+at\s|\s*[,.;|<\n—–]|\s+-\s|$)/);
  const d = m?.[1]?.trim();
  return d && classifyLevel(d) !== 'other' ? d : null;
}

export function buildEmailQueries(company, d, people, targeting = null) {
  const c = `"${company.name}"`;
  // M7.4: the job's first team (or specific department) narrows one company-wide search. Places are not used here:
  // an address is matched by the company's domain, not by where someone sits.
  const ctx = targetContexts(targeting)[0];
  const companyQs = [
    ...(ctx ? [`"@${d}" ${c} ${quote(ctx)}`] : []),
    ...ROLES.map((r) => `"@${d}" ${c} "${r}"`),
    `site:${d} "@${d}"`,
    `"@${d}" speaker OR author OR talk OR podcast`,
    `"@${d}" ${c} github OR paper OR arxiv OR publication`,
    `"@${d}" careers OR recruiting OR hiring`,
  ];
  const personQs = people.flatMap((p) => [`"${p.full_name}" "@${d}"`, `"${p.full_name}" ${c} email`, `"${p.full_name}" ${c} speaker OR author`]);
  const out = [];
  for (let i = 0; i < Math.max(companyQs.length, personQs.length); i++) {
    if (personQs[i]) out.push(personQs[i]); // people first: per-person searches are the most productive
    if (companyQs[i]) out.push(companyQs[i]);
  }
  return out;
}

/**
 * Independent email discovery (does not depend on LinkedIn results or on Hunter/Tomba):
 *  1. company directory pages on the company's own domain (works without any search provider);
 *  2. web search: per-person queries for the top contacts without an email + company-wide role/speaker/author/publication queries;
 *  3. reads result text (Tavily raw content) or fetches up to 8 promising pages (robots.txt-aware).
 * Keeps only addresses on the company's domain; attributes an address to a person only by name match or proximity.
 */
export default {
  type: 'email_search',
  label: 'Public professional emails (company pages & web search)',
  async discover({ company, options = {} }) {
    const notes = [];
    if (!company.domain) return { candidates: [], notes: ['Company website/domain unknown — emails can only be matched to a known company domain. Add the website on the company page.'], emailNotes: {} };
    const d = company.domain;

    const people = (await contactRepository.list({ company_id: company.id }))
      .filter((x) => !x.email && x.review_status !== 'rejected' && !isExcludedLevel(x.role_level) && !/inbox/i.test(x.full_name))
      .sort((a, b) => levelPriority(a.role_level) - levelPriority(b.role_level))
      .slice(0, env.EMAIL_SEARCH_MAX_CONTACTS);

    const docs = [];
    // 1. Company directory pages
    let dirPages = 0;
    for (const p of DIRECTORY_PATHS) {
      try {
        const page = await fetchPage(`https://${d}${p}`, { timeoutMs: 8000 });
        if (!/html/i.test(page.contentType) || docs.some((x) => x.url === page.url)) continue;
        docs.push({ url: page.url, text: htmlToText(page.body).slice(0, 60000) });
        dirPages++;
      } catch {
        /* missing page or robots.txt */
      }
    }

    // 2. Web search
    let queriesRun = 0;
    const searchedNames = new Set();
    if (search.configured()) {
      const queries = buildEmailQueries(company, d, people, options.targeting || null);
      const { results, errors, skipped } = await search.many(queries, { num: 8, raw: true, limit: env.EMAIL_SEARCH_MAX_QUERIES });
      queriesRun = results.length;
      for (const r of results) for (const p of people) if (r.query.includes(`"${p.full_name}"`)) searchedNames.add(p.full_name);
      for (const e of errors) notes.push(searchErrorNote(e));
      if (skipped) notes.push(`${skipped} email queries skipped (EMAIL_SEARCH_MAX_QUERIES=${env.EMAIL_SEARCH_MAX_QUERIES})`);
      const toFetch = [];
      for (const { items } of results) {
        for (const it of items) {
          if (SOCIAL.test(it.url)) continue;
          const text = `${it.title}\n${it.snippet}\n${it.content || ''}`;
          docs.push({ url: it.url, text, snippetOnly: !it.content }); // without page content this is only the search engine's text
          const promising = sameOrgDomain(domainFromUrl(it.url), d) || text.includes(`@${d}`) || /speaker|author|team|people|contact/i.test(`${it.title} ${it.url}`);
          if (!it.content && promising && !toFetch.includes(it.url) && !docs.some((x) => x.url === it.url && x.full)) toFetch.push(it.url);
        }
      }
      for (const url of toFetch.slice(0, MAX_PAGE_FETCHES)) {
        try {
          const page = await fetchPage(url, { timeoutMs: 10000 });
          docs.push({ url: page.url, text: htmlToText(page.body).slice(0, 60000), full: true });
        } catch {
          /* robots.txt / unavailable */
        }
      }
    } else {
      notes.push('No search provider configured — only company pages were scanned (set SEARCH_PROVIDER for much better email coverage)');
    }

    // 3. Extract + attribute. Full page text first, so an address is attributed from the page rather than from a
    // search snippet of it when both are available (the stronger source decides its status).
    docs.sort((a, b) => Number(!!a.snippetOnly) - Number(!!b.snippetOnly));
    const statusFor = (url) => (sameOrgDomain(domainFromUrl(url), d) ? 'verified_public' : 'public_unverified');
    const found = new Map();
    const candidates = [];
    let unattributed = 0;
    let foreign = 0;
    let onDomain = 0;
    for (const doc of docs) {
      foreign += otherDomainEmails(doc.text, d);
      for (const email of companyEmails(doc.text, d)) {
        onDomain++;
        if (found.has(email)) continue;
        const local = email.split('@')[0];
        const owner = people.find((p) => emailMatchesName(email, p.full_name) || emailsNearName(doc.text, p.full_name, d).includes(email));
        const name = owner?.full_name || nameForEmail(doc.text, email);
        let cand;
        if (name) {
          cand = { full_name: name, designation: owner ? undefined : designationNear(doc.text, name), email, email_status: statusFor(doc.url), email_source_url: doc.url, confidence: 0.6 };
        } else if (HIRING_MAILBOX.test(local)) {
          cand = { full_name: `${company.name} hiring inbox`, designation: 'Recruiting team inbox (not an individual)', synthetic_name: true, email, email_status: statusFor(doc.url), email_source_url: doc.url, confidence: 0.7, notes: 'Team mailbox published publicly.' };
        } else {
          unattributed++;
          continue;
        }
        // A search result's text is a snippet even when the URL is the company's; only fetched page text counts as the page.
        cand.source = { type: sameOrgDomain(domainFromUrl(doc.url), d) ? 'company_website' : 'search_api', ...(doc.snippetOnly ? { origin: 'search_snippet' } : {}), url: doc.url, evidence: `Email ${email} published at ${doc.url}`, fields: ['email', !owner && 'full_name', cand.designation && 'designation'].filter(Boolean) };
        found.set(email, cand);
        candidates.push(cand);
      }
    }

    const emailNotes = {};
    for (const p of people) {
      if ([...found.values()].some((x) => x.full_name === p.full_name)) {
        emailNotes[p.id] = null;
        continue;
      }
      const where = [dirPages ? `${dirPages} company page(s)` : null, searchedNames.has(p.full_name) ? 'web searches for their name with @' + d : null].filter(Boolean).join(' and ');
      emailNotes[p.id] = where
        ? `Checked ${where}; no published @${d} address for this person (most companies don't publish individual emails).`
        : search.configured()
          ? `Not searched this run (limit of ${env.EMAIL_SEARCH_MAX_CONTACTS} contacts / ${env.EMAIL_SEARCH_MAX_QUERIES} queries reached).`
          : `No company page lists this person's email, and no search provider is configured for a web search.`;
    }
    notes.unshift(`Domain ${d}: scanned ${dirPages} company page(s), ran ${queriesRun} search quer${queriesRun === 1 ? 'y' : 'ies'}, read ${docs.length} document(s); ${onDomain} @${d} mention(s), ${found.size} usable address(es)`);
    if (unattributed) notes.push(`${unattributed} @${d} address(es) not clearly tied to a named person — ignored (never guessed)`);
    if (foreign) notes.push(`${foreign} address(es) on other domains ignored (company association check)`);
    return { candidates, notes, emailNotes };
  },
};
