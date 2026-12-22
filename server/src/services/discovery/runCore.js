import { getDb } from '../../db/connection.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { contactService } from '../contacts/contactService.js';
import { classifyLevel, isExcludedLevel } from '../contacts/roles.js';
import { DISCOVERY_SOURCES } from './sources/index.js';
import { resolveCompanyDomain } from '../companies/domainResolver.js';
import { logger } from '../../config/logger.js';

/**
 * The people-discovery core shared by the background task (discover_people, M7.2) and the interactive compatibility
 * endpoint (POST /api/jobs/:id/discover). It runs the chosen public sources, merges people into contacts (evidence
 * model, M7.1) and links them to the job.
 *
 * It deliberately imports no AI, email-finder (Hunter/Tomba), Gmail, outreach or campaign code (the import-graph test
 * proves it). AI name reading only happens if a caller passes options.extractPeople; the background task never does.
 *
 * Rules applied here, whichever path runs it:
 *  - at most PEOPLE_DISCOVERY_CAP (25) discovery-linked contacts per job in total, across all runs; contacts you
 *    linked or added yourself don't count, and existing links are only refreshed;
 *  - people you rejected are skipped (left untouched, never re-linked); people you deleted with "Delete and forget"
 *    are skipped;
 *  - executives / HR / sales are excluded unless include_excluded;
 *  - cancellation is checked between sources; work already saved is kept.
 */
export const PEOPLE_DISCOVERY_CAP = 25;

export const discoveryLinkCount = async (jobId, db = getDb()) => Number((await db('job_contacts').where({ job_id: jobId, link_source: 'discovery' }).count({ n: '*' }).first()).n);

export async function runDiscoverySources(job, { sources: sourceTypes, include_excluded = false, extractPeople = null, isCancelled = async () => false, onProgress = async () => {}, cap = PEOPLE_DISCOVERY_CAP } = {}) {
  const dom = await resolveCompanyDomain(await companyRepository.findById(job.company_id), job);
  // People-finding sources first; email search last so it can look up emails for the people just found.
  const ordered = [...sourceTypes.filter((t) => t !== 'email_search'), ...sourceTypes.filter((t) => t === 'email_search')];
  const progress = ordered.map((type) => ({ source: type, label: DISCOVERY_SOURCES[type]?.label || type, status: 'pending', found: 0, created: 0, linked: 0, notes: [] }));
  const totals = { created: 0, linked: 0, rejected: 0, suppressed: 0, capped: 0 };
  const linkedIds = new Set((await getDb()('job_contacts').where({ job_id: job.id }).pluck('contact_id')).map(Number));
  let discoveryLinks = await discoveryLinkCount(job.id);
  const touched = new Set();
  let cancelled = false;

  for (const [i, type] of ordered.entries()) {
    const row = progress[i];
    if (await isCancelled()) {
      cancelled = true;
      for (const r of progress.slice(i)) r.status = 'cancelled';
      break;
    }
    const src = DISCOVERY_SOURCES[type];
    if (!src) {
      Object.assign(row, { status: 'unavailable', notes: ['This source is not implemented'] });
      continue;
    }
    row.status = 'running';
    await onProgress({ progress, totals, cap: { limit: cap, discovery_links: discoveryLinks } });
    const company = await companyRepository.findById(job.company_id); // re-read: a source may update it (e.g. github_org)
    try {
      const { candidates, notes, partial, emailNotes } = await src.discover({ job, company, options: { include_excluded, ...(extractPeople ? { extractPeople } : {}) } });
      let excluded = 0;
      const toLink = [];
      const s = { created: 0, rejected: 0, suppressed: 0, capped: 0 };
      await getDb().transaction(async (trx) => {
        for (const c of candidates) {
          if (!c.full_name?.trim()) continue;
          if (!include_excluded && isExcludedLevel(classifyLevel(c.designation))) {
            excluded++;
            continue;
          }
          const room = discoveryLinks + toLink.length < cap;
          const r = await contactService.upsertDiscovered(company.id, c, trx, { skipRejected: true, allowCreate: room });
          if (r.suppressed) s.suppressed++;
          else if (r.rejected) s.rejected++;
          else if (r.capped) s.capped++;
          else {
            if (r.created) s.created++;
            touched.add(r.id);
            if (linkedIds.has(r.id) || toLink.includes(r.id)) continue; // already linked: refreshed below, not counted
            if (room) toLink.push(r.id);
            else s.capped++; // an existing company contact the cap leaves unlinked
          }
        }
      });
      // Link right away, so progress and the cap stay exact even if the run is cancelled or interrupted next.
      for (const id of toLink) {
        await contactService.linkToJob(job.id, id, null, { linkSource: 'discovery' });
        linkedIds.add(id);
        discoveryLinks++;
      }
      for (const [cid, note] of Object.entries(emailNotes || {})) {
        await contactRepository.update(Number(cid), { email_search_note: note, email_searched_at: getDb().fn.now() });
      }
      if (s.suppressed) notes.push(`${s.suppressed} person(s) you deleted with "Delete and forget" were skipped`);
      if (s.rejected) notes.push(`${s.rejected} person(s) you rejected were skipped`);
      if (s.capped) notes.push(`${s.capped} person(s) not added: this job already has ${cap} discovered contacts (the limit)`);
      if (excluded) notes.push(`${excluded} executive/HR/sales contact(s) excluded (enable "Include executives & non-engineering" to keep them)`);
      Object.assign(row, { status: partial ? 'partial' : 'ok', found: candidates.length - excluded - s.suppressed - s.rejected, created: s.created, linked: toLink.length, notes });
      totals.created += s.created;
      totals.linked += toLink.length;
      totals.rejected += s.rejected;
      totals.suppressed += s.suppressed;
      totals.capped += s.capped;
    } catch (err) {
      logger.warn({ source: type, code: err.code }, 'discovery source failed');
      Object.assign(row, { status: 'error', notes: [err.message] });
    }
    await onProgress({ progress, totals, cap: { limit: cap, discovery_links: discoveryLinks } });
  }

  // Re-score every contact this run touched that is linked to the job (new links were scored when linked).
  for (const id of touched) if (linkedIds.has(id)) await contactService.linkToJob(job.id, id, null, { linkSource: 'discovery' });
  // Explain missing emails for linked contacts no email step looked at.
  const searched = ordered.includes('email_search');
  for (const id of touched) {
    if (!linkedIds.has(id)) continue;
    const c = await contactRepository.findById(id);
    if (c && !c.email && !c.email_search_note) {
      await contactRepository.update(id, { email_search_note: searched ? 'No public email found on the sources searched.' : 'Email search not run — enable "Public professional emails" in discovery.' });
    }
  }
  return {
    results: progress,
    touched: [...touched].filter((id) => linkedIds.has(id)),
    totals,
    cap: { limit: cap, discovery_links: discoveryLinks, reached: discoveryLinks >= cap },
    cancelled,
    domain: { domain: dom.domain, source: dom.source, note: dom.note || null },
  };
}
