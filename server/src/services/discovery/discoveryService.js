import { getDb } from '../../db/connection.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { contactService } from '../contacts/contactService.js';
import { isExcludedLevel, levelPriority } from '../contacts/roles.js';
import { scoreContact } from '../contacts/ranking.js';
import { DISCOVERY_SOURCES } from './sources/index.js';
import { search, REMOVED_PROVIDER_MESSAGE } from '../../integrations/search/index.js';
import { env } from '../../config/env.js';
import { EMAIL_PROVIDERS, configuredEmailProviders, findEmailWithProviders } from '../../integrations/emailProviders/index.js';
import { generateStructured, getAiProvider } from '../../ai/index.js';
import { relevanceOutput, RELEVANCE_SYSTEM, buildRelevancePrompt } from '../../ai/prompts/contactRelevance.js';
import { notFound } from '../../utils/errors.js';
import { aiPeople, aiContactConsent, AI_CONTACT_CONSENT_MESSAGE } from './aiPeople.js';
import { runDiscoverySources } from './runCore.js';
import { peopleRunService } from './peopleRunService.js';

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
   * Interactive discovery (POST /api/jobs/:id/discover, kept for compatibility; the app now prefers background runs,
   * POST /api/jobs/:id/people/runs). Runs the same core as the background task (same per-job cap of 25 discovered
   * contacts, rejected and "Delete and forget" people skipped), recorded as an interactive run so it never overlaps a
   * background run for the same job (409 PEOPLE_RUN_ACTIVE). Only this path may use AI name reading and ranking (with
   * consent, D6) and Hunter/Tomba (email_lookup: true, D5).
   */
  async discoverForJob(jobId, { sources: sourceTypes, include_excluded = false, email_lookup = false, ai_rank = false }) {
    const job = await jobRepository.findById(jobId);
    if (!job) throw notFound('Job');
    const run = await peopleRunService.create(jobId, { trigger: 'interactive', options: { sources: sourceTypes, include_excluded, email_lookup, ai_rank } });
    let out;
    try {
      out = await runDiscoverySources(job, {
        sources: sourceTypes,
        include_excluded,
        extractPeople: aiPeople, // consent and configuration are checked inside, per call
        onProgress: ({ progress, totals, cap }) => peopleRunService.update(run.id, { source_progress: JSON.stringify(progress), contacts_created: totals.created, contacts_linked: totals.linked, cap_reached: cap.discovery_links >= cap.limit }),
      });
    } catch (err) {
      await peopleRunService.close(run.id, { status: 'failed', error: String(err?.message || err).slice(0, 1000) });
      throw err;
    }
    const results = [...out.results];
    try {
      if (email_lookup) results.push(await this.lookupEmails(job, out.touched));
      // D6: off by default, and contact details reach an AI only with your separate consent.
      if (ai_rank && getAiProvider().configured && out.touched.length) {
        if (await aiContactConsent()) results.push(await this.aiRank(job));
        else results.push({ source: 'ai_rank', label: 'AI relevance ranking', status: 'unavailable', found: 0, created: 0, notes: [`${AI_CONTACT_CONSENT_MESSAGE}. Rule-based ranking kept.`] });
      }
    } catch (err) {
      await peopleRunService.close(run.id, { status: 'failed', error: String(err?.message || err).slice(0, 1000), extra: peopleRunService.outcomePatch(out) });
      throw err;
    }
    await peopleRunService.close(run.id, { status: 'succeeded', extra: peopleRunService.outcomePatch({ ...out, results }) });
    return { results, domain: out.domain, cap: out.cap, run_id: run.id, contacts: await contactService.forJob(jobId) };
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
