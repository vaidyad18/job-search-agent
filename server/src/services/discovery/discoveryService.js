import { getDb } from '../../db/connection.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { contactService } from '../contacts/contactService.js';
import { classifyLevel, isExcludedLevel, levelPriority } from '../contacts/roles.js';
import { scoreContact } from '../contacts/ranking.js';
import { DISCOVERY_SOURCES } from './sources/index.js';
import { search, REMOVED_PROVIDER_MESSAGE } from '../../integrations/search/index.js';
import { env } from '../../config/env.js';
import { EMAIL_PROVIDERS, configuredEmailProviders, findEmailWithProviders } from '../../integrations/emailProviders/index.js';
import { generateStructured, getAiProvider } from '../../ai/index.js';
import { relevanceOutput, RELEVANCE_SYSTEM, buildRelevancePrompt } from '../../ai/prompts/contactRelevance.js';
import { notFound } from '../../utils/errors.js';
import { resolveCompanyDomain } from '../companies/domainResolver.js';
import { logger } from '../../config/logger.js';
import { aiContactConsent, AI_CONTACT_CONSENT_MESSAGE } from './people.js';

const MAX_EMAIL_LOOKUPS = 5;
const MAX_AI_RANK = 20;

export const discoveryService = {
  sources: () => ({
    sources: Object.values(DISCOVERY_SOURCES).map(({ type, label, needsSearch }) => ({ type, label, available: !needsSearch || search.configured() })),
    search: { provider: search.provider(), configured: search.configured(), ...(env.SEARCH_PROVIDER_REMOVED ? { notice: REMOVED_PROVIDER_MESSAGE } : {}) },
    email_lookup: { configured: configuredEmailProviders().length > 0, providers: EMAIL_PROVIDERS.map((p) => ({ name: p.name, label: p.label, configured: p.configured() })) },
    ai: { configured: getAiProvider().configured },
  }),

  /** Sources plus whether you've allowed AI processing of contact data (D6). */
  async sourcesWithConsent() {
    return { ...this.sources(), ai: { configured: getAiProvider().configured, contact_consent: await aiContactConsent() } };
  },

  /**
   * Run selected sources for a job, merge candidates into contacts (dedupe, never downgrade), link and rank them.
   * Sources fail independently; partial results are kept. Re-running merges without duplicates.
   */
  async discoverForJob(jobId, { sources: sourceTypes, include_excluded = false, email_lookup = false, ai_rank = false }) {
    const job = await jobRepository.findById(jobId);
    if (!job) throw notFound('Job');
    const options = { include_excluded };
    const results = [];
    // Email/blog/GitHub discovery all need the company's domain — resolve it first if unknown.
    const dom = await resolveCompanyDomain(await companyRepository.findById(job.company_id), job);

    const touched = new Set();
    // People-finding sources first; email search last so it can look up emails for the people just found.
    const ordered = [...sourceTypes.filter((t) => t !== 'email_search'), ...sourceTypes.filter((t) => t === 'email_search')];

    for (const type of ordered) {
      const src = DISCOVERY_SOURCES[type];
      if (!src) {
        results.push({ source: type, status: 'unavailable', found: 0, created: 0, notes: ['This source is not implemented'] });
        continue;
      }
      const company = await companyRepository.findById(job.company_id); // re-read: a source may update it (e.g. github_org)
      try {
        const { candidates, notes, partial, emailNotes } = await src.discover({ job, company, options });
        let created = 0;
        let excluded = 0;
        let suppressed = 0;
        await getDb().transaction(async (trx) => {
          for (const c of candidates) {
            if (!c.full_name?.trim()) continue;
            if (!include_excluded && isExcludedLevel(classifyLevel(c.designation))) {
              excluded++;
              continue;
            }
            const r = await contactService.upsertDiscovered(company.id, c, trx);
            if (r.suppressed) {
              suppressed++;
              continue;
            }
            touched.add(r.id);
            if (r.created) created++;
          }
        });
        for (const [cid, note] of Object.entries(emailNotes || {})) {
          await contactRepository.update(Number(cid), { email_search_note: note, email_searched_at: getDb().fn.now() });
          touched.add(Number(cid));
        }
        if (suppressed) notes.push(`${suppressed} person(s) you deleted with "Delete and forget" were skipped`);
        if (excluded) notes.push(`${excluded} executive/HR/sales contact(s) excluded (enable "Include executives & non-engineering" to keep them)`);
        results.push({ source: type, label: src.label, status: partial ? 'partial' : 'ok', found: candidates.length - excluded - suppressed, created, notes });
      } catch (err) {
        logger.warn({ source: type, code: err.code }, 'discovery source failed');
        results.push({ source: type, label: src.label, status: 'error', found: 0, created: 0, notes: [err.message] });
      }
    }
    for (const id of touched) await contactService.linkToJob(jobId, id);

    if (email_lookup) results.push(await this.lookupEmails(job, [...touched]));
    // Explain missing emails for contacts no email step looked at.
    const searched = ordered.includes('email_search');
    for (const id of touched) {
      const c = await contactRepository.findById(id);
      if (c && !c.email && !c.email_search_note) {
        await contactRepository.update(id, { email_search_note: searched ? 'No public email found on the sources searched.' : 'Email search not run — enable "Public professional emails" in discovery.' });
      }
    }
    // D6: off by default, and contact details reach an AI only with your separate consent.
    if (ai_rank && getAiProvider().configured && touched.size) {
      if (await aiContactConsent()) results.push(await this.aiRank(job));
      else results.push({ source: 'ai_rank', label: 'AI relevance ranking', status: 'unavailable', found: 0, created: 0, notes: [`${AI_CONTACT_CONSENT_MESSAGE}. Rule-based ranking kept.`] });
    }
    return { results, domain: { domain: dom.domain, source: dom.source, note: dom.note || null }, contacts: await contactService.forJob(jobId) };
  },

  /** Optional email-finder providers (Hunter / Tomba) for the highest-priority contacts still without an email. */
  async lookupEmails(job, ids) {
    const providers = configuredEmailProviders();
    const result = { source: 'email_lookup', label: `Email finder (${providers.map((p) => p.label).join(', ') || 'none'})`, status: 'ok', found: 0, created: 0, notes: [] };
    if (!providers.length) return { ...result, status: 'unavailable', notes: ['No email-finder provider configured (HUNTER_API_KEY or TOMBA_API_KEY/SECRET) — optional'] };
    const company = await companyRepository.findById(job.company_id);
    if (!company.domain) return { ...result, status: 'unavailable', notes: ['Company website/domain is required for email lookup'] };
    const contacts = (await Promise.all(ids.map((id) => contactRepository.findById(id))))
      .filter((c) => c && !c.email && c.review_status !== 'rejected' && !isExcludedLevel(c.role_level) && !/inbox/i.test(c.full_name))
      .sort((a, b) => levelPriority(a.role_level) - levelPriority(b.role_level))
      .slice(0, MAX_EMAIL_LOOKUPS);
    for (const c of contacts) {
      const { result: r, errors } = await findEmailWithProviders({ domain: company.domain, fullName: c.full_name });
      if (errors.length) {
        result.status = 'partial';
        result.notes.push(`${c.full_name}: ${errors.join('; ')}`);
      }
      if (!r) {
        await contactRepository.update(c.id, { email_search_note: [c.email_search_note, `${providers.map((p) => p.label).join('/')} found no email.`].filter(Boolean).join(' '), email_searched_at: getDb().fn.now() });
        continue;
      }
      await getDb().transaction((trx) =>
        contactService.upsertDiscovered(company.id, { full_name: c.full_name, email: r.email, email_status: r.email_status, email_source_url: r.source_url, source: { type: 'search_api', origin: 'data_provider', url: r.source_url, evidence: `${r.provider} email finder (score ${r.score ?? 'n/a'}, status ${r.email_status})`, fields: ['email'] } }, trx)
      );
      result.found++;
    }
    result.notes.unshift(`Looked up ${contacts.length} contact(s); ${result.found} email(s) found. Pattern-based results are marked "inferred" and can't be used for sending.`);
    return result;
  },

  /** Gemini relevance analysis, blended with the rule score (60/40). Uses only public professional details. */
  async aiRank(job) {
    const result = { source: 'ai_rank', label: 'AI relevance ranking', status: 'ok', found: 0, created: 0, notes: [] };
    try {
      const { linked } = await contactService.forJob(job.id);
      const top = linked.filter((c) => c.review_status !== 'rejected').slice(0, MAX_AI_RANK);
      const input = top.map((c) => ({ ...c, evidence: c.sources?.[0]?.evidence_snippet }));
      const out = await generateStructured({ purpose: 'contact_relevance', system: RELEVANCE_SYSTEM, prompt: buildRelevancePrompt(job, input), schema: relevanceOutput });
      for (const r of out.contacts) {
        const c = top.find((x) => x.id === r.id);
        if (!c) continue;
        const rule = scoreContact(c, job, c.sources || []);
        const blended = Math.round((0.6 * rule.relevance_score + 0.4 * r.relevance) * 100) / 100;
        await contactService.linkToJob(job.id, c.id, { relevance_score: blended, relevance_reason: r.reason ? `${rule.relevance_reason}. AI: ${r.reason}` : rule.relevance_reason });
        result.found++;
      }
      result.notes.push(`Re-ranked ${result.found} contact(s) with AI`);
    } catch (err) {
      result.status = 'error';
      result.notes.push(`AI ranking skipped: ${err.message} (rule-based ranking kept)`);
    }
    return result;
  },
};
