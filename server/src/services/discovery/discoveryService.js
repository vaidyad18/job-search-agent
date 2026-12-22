import { jobRepository } from '../../repositories/jobRepository.js';
import { contactService } from '../contacts/contactService.js';
import { scoreContact } from '../contacts/ranking.js';
import { DISCOVERY_SOURCES } from './sources/index.js';
import { search, REMOVED_PROVIDER_MESSAGE } from '../../integrations/search/index.js';
import { env } from '../../config/env.js';
import { providerService } from '../providers/providerService.js';
import { generateStructured, getAiProvider } from '../../ai/index.js';
import { relevanceOutput, RELEVANCE_SYSTEM, buildRelevancePrompt } from '../../ai/prompts/contactRelevance.js';
import { notFound } from '../../utils/errors.js';
import { aiPeople, aiContactConsent, AI_CONTACT_CONSENT_MESSAGE } from './aiPeople.js';
import { runDiscoverySources } from './runCore.js';
import { peopleRunService } from './peopleRunService.js';

export const EMAIL_LOOKUP_MOVED = 'Email finders are no longer run during discovery. Open a contact and use “Find email” to look one up with the provider you choose (needs its consent in Settings).';
const MAX_AI_RANK = 20;

export const discoveryService = {
  sources: () => ({
    sources: Object.values(DISCOVERY_SOURCES).map(({ type, label, needsSearch }) => ({ type, label, available: !needsSearch || search.configured() })),
    search: { provider: search.provider(), configured: search.configured(), ...(env.SEARCH_PROVIDER_REMOVED ? { notice: REMOVED_PROVIDER_MESSAGE } : {}) },
    ai: { configured: getAiProvider().configured },
  }),

  /**
   * Sources plus whether you've allowed AI processing of contact data (D6) and the paid providers' status (M7.3): key
   * configured (never the key), consent, this month's budget and usage, and why a provider is blocked.
   */
  async sourcesWithConsent() {
    const providers = await providerService.list();
    const searchUsage = providers.find((p) => p.name === search.provider()) || null;
    return {
      ...this.sources(),
      search: { ...this.sources().search, usage: searchUsage?.usage ?? null, available: search.configured() && (searchUsage ? !searchUsage.usage.exhausted : true), message: searchUsage?.blocked_reason === 'budget_exhausted' ? searchUsage.message : null },
      ai: { configured: getAiProvider().configured, contact_consent: await aiContactConsent() },
      providers,
    };
  },

  /**
   * Interactive discovery (POST /api/jobs/:id/discover, kept for compatibility; the app now prefers background runs,
   * POST /api/jobs/:id/people/runs). Runs the same core as the background task (same per-job cap of 25 discovered
   * contacts, rejected and "Delete and forget" people skipped), recorded as an interactive run so it never overlaps a
   * background run for the same job (409 PEOPLE_RUN_ACTIVE). Only this path may use AI name reading and ranking (with
   * consent, D6). Hunter and Tomba are never called here (D5, M7.3): email finding is a per-contact action
   * (POST /api/contacts/:id/find-email); email_lookup is still accepted for old clients and only reports that.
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
        targeting: run.targeting, // M7.4: the snapshot taken when the run was created
        extractPeople: aiPeople, // consent and configuration are checked inside, per call
        onProgress: ({ progress, totals, cap }) => peopleRunService.update(run.id, { source_progress: JSON.stringify(progress), contacts_created: totals.created, contacts_linked: totals.linked, cap_reached: cap.discovery_links >= cap.limit }),
      });
    } catch (err) {
      await peopleRunService.close(run.id, { status: 'failed', error: String(err?.message || err).slice(0, 1000) });
      throw err;
    }
    const results = [...out.results];
    try {
      if (email_lookup) results.push({ source: 'email_lookup', label: 'Email finder (Hunter / Tomba)', status: 'unavailable', found: 0, created: 0, notes: [EMAIL_LOOKUP_MOVED] });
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
