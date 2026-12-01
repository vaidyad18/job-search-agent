import { env } from '../../../config/env.js';
import { search } from '../../../integrations/search/index.js';
import { fetchPage } from '../../../utils/http.js';
import { htmlToText } from '../../jobs/text.js';
import { contactRepository } from '../../../repositories/contactRepository.js';
import { domainFromUrl } from '../../../utils/normalize.js';
import { levelPriority, isExcludedLevel } from '../../contacts/roles.js';
import { companyEmails, otherDomainEmails, emailMatchesName, emailsNearName, nameForEmail, HIRING_MAILBOX, sameOrgDomain } from '../emailFinder.js';

const MAX_PAGE_FETCHES = 5;
const SOCIAL = /linkedin\.com|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com/;

/**
 * Finds publicly published professional emails on the company's domain — independently of LinkedIn.
 * 1) company-wide queries ("@acme.com" + engineering roles), 2) per-person queries for the top contacts without an email.
 * Emails are only attributed to a person when the address matches their name or appears right next to it.
 * Nothing is generated or guessed.
 */
export default {
  type: 'email_search',
  label: 'Public professional emails (web search & company pages)',
  needsSearch: true,
  async discover({ job, company }) {
    const notes = [];
    if (!company.domain) return { candidates: [], notes: ['Company website/domain unknown — add it on the company page so emails can be matched to the company'], emailNotes: {} };
    if (!search.configured()) return { candidates: [], notes: ['No search provider configured'], emailNotes: {} };
    const d = company.domain;
    const c = `"${company.name}"`;

    const existing = (await contactRepository.list({ company_id: company.id }))
      .filter((x) => !x.email && x.review_status !== 'rejected' && !isExcludedLevel(x.role_level))
      .sort((a, b) => levelPriority(a.role_level) - levelPriority(b.role_level))
      .slice(0, env.EMAIL_SEARCH_MAX_CONTACTS);

    const companyQueries = [`"@${d}" ${c} "engineering manager"`, `"@${d}" ${c} "software engineer"`, `"@${d}" ${c} "tech lead" OR "team lead"`, `"@${d}" careers OR recruiting OR hiring`, `site:${d} "@${d}"`];
    const personQueries = existing.flatMap((p) => [`"${p.full_name}" "@${d}"`, `"${p.full_name}" ${c} email`]);
    // Interleave so per-person searches aren't starved by the limit.
    const queries = [];
    for (let i = 0; i < Math.max(companyQueries.length, personQueries.length); i++) {
      if (companyQueries[i]) queries.push(companyQueries[i]);
      if (personQueries[i]) queries.push(personQueries[i]);
    }
    const { results, errors, skipped } = await search.many(queries, { num: 8, raw: true, limit: env.EMAIL_SEARCH_MAX_QUERIES });
    for (const e of errors) notes.push(`Query failed (${e.query}): ${e.error}`);
    if (skipped) notes.push(`${skipped} email queries skipped (EMAIL_SEARCH_MAX_QUERIES limit)`);

    // Collect texts: snippets/raw content, then fetch a few pages that look promising but had no raw content.
    const docs = [];
    const toFetch = [];
    for (const { items } of results) {
      for (const it of items) {
        if (SOCIAL.test(it.url)) continue;
        const text = `${it.title}\n${it.snippet}\n${it.content || ''}`;
        docs.push({ url: it.url, text });
        if (!it.content && !toFetch.includes(it.url) && (sameOrgDomain(domainFromUrl(it.url), d) || text.includes(`@${d}`))) toFetch.push(it.url);
      }
    }
    let fetched = 0;
    for (const url of toFetch.slice(0, MAX_PAGE_FETCHES)) {
      try {
        const page = await fetchPage(url, { timeoutMs: 10000 });
        docs.push({ url: page.url, text: htmlToText(page.body).slice(0, 60000) });
        fetched++;
      } catch {
        /* robots.txt / unavailable: skip */
      }
    }

    const statusFor = (url) => (sameOrgDomain(domainFromUrl(url), d) ? 'verified_public' : 'public_unverified');
    const candidates = [];
    const found = new Map(); // email → candidate
    let unattributed = 0;
    let foreign = 0;
    for (const doc of docs) {
      foreign += otherDomainEmails(doc.text, d);
      for (const email of companyEmails(doc.text, d)) {
        if (found.has(email)) continue;
        const local = email.split('@')[0];
        const owner = existing.find((p) => emailMatchesName(email, p.full_name) || emailsNearName(doc.text, p.full_name, d).includes(email));
        const name = owner?.full_name || nameForEmail(doc.text, email);
        let cand = null;
        if (name) {
          cand = { full_name: name, designation: owner ? undefined : null, email, email_status: statusFor(doc.url), email_source_url: doc.url, verification_status: 'verified_public', confidence: 0.6 };
        } else if (HIRING_MAILBOX.test(local)) {
          cand = { full_name: `${company.name} hiring inbox`, designation: 'Recruiting team inbox (not an individual)', email, email_status: statusFor(doc.url), email_source_url: doc.url, verification_status: 'verified_public', confidence: 0.7, notes: 'Team mailbox published publicly.' };
        } else {
          unattributed++;
          continue;
        }
        cand.source = { type: 'search_api', url: doc.url, evidence: `Email ${email} published at ${doc.url}`, fields: ['email', !owner && 'full_name'].filter(Boolean) };
        found.set(email, cand);
        candidates.push(cand);
      }
    }

    // Why-notes for each searched contact.
    const emailNotes = {};
    for (const p of existing) {
      const got = [...found.values()].find((x) => x.full_name === p.full_name);
      const ran = results.filter((r) => r.query.includes(`"${p.full_name}"`)).length;
      emailNotes[p.id] = got
        ? null
        : ran
          ? `Searched ${ran} public quer${ran === 1 ? 'y' : 'ies'} and company pages; no published @${d} address for this person.`
          : `Not searched this run (limit of ${env.EMAIL_SEARCH_MAX_CONTACTS} contacts / ${env.EMAIL_SEARCH_MAX_QUERIES} queries reached).`;
    }
    notes.push(`Ran ${results.length} email quer${results.length === 1 ? 'y' : 'ies'}, read ${docs.length} result(s)${fetched ? ` and ${fetched} page(s)` : ''}; found ${found.size} @${d} address(es)`);
    if (unattributed) notes.push(`${unattributed} @${d} address(es) found but not clearly tied to a named person — ignored`);
    if (foreign) notes.push(`${foreign} address(es) on other domains ignored (company association check)`);
    return { candidates, notes, emailNotes, partial: errors.length > 0 };
  },
};
