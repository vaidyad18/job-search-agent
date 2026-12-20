import { getDb } from '../../db/connection.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { applicationRepository } from '../../repositories/applicationRepository.js';
import { jobService } from './jobService.js';
import { conflict } from '../../utils/errors.js';
import { jobSourceRepository } from '../../repositories/jobSourceRepository.js';
import { boardPublicUrl, platformLabel } from '../jobDiscovery/boards.js';
import { matchService, parseMatch } from '../matching/matchService.js';

const DAY_MS = 86_400_000;
const VIEW_STATUSES = { active: ['new', 'saved'], new: ['new'], saved: ['saved'], dismissed: ['dismissed'], all: null };

/** A tracked job (it has an application) is managed in the tracking workflow; the feed cannot unsave or dismiss it. */
function assertNotTracked(job, action) {
  if (job.application_id != null) {
    throw conflict(`This job is being tracked, so it can't be ${action} from the feed. Change its application status instead (e.g. withdrawn).`, { code: 'JOB_TRACKED', details: { job_id: job.id } });
  }
}

/** Where automated discovery found a job (M4), or null for jobs added by hand. */
function discoveryMeta(p) {
  if (!p) return null;
  return {
    source_id: p.source_id,
    platform: p.platform,
    platform_label: platformLabel(p.platform),
    source_company: p.company_name,
    board_url: boardPublicUrl(p),
    posted_at: p.posted_at,
    first_seen_at: p.first_seen_at,
    last_seen_at: p.last_seen_at,
    match_reasons: p.match_reasons,
    link_reason: p.link_reason ?? null,
    // Every board this job was found on (a job listed on two boards is one job, M5 duplicate detection).
    found_on: (p.postings || []).map((x) => ({ source_id: x.source_id, platform: x.platform, platform_label: platformLabel(x.platform), source_company: x.company_name, link_reason: x.link_reason ?? null })),
  };
}

/**
 * Job Feed: discover, save, dismiss and track jobs. Jobs live in the existing `jobs` table; the feed state is
 * jobs.feed_status. Reading, editing, extraction and deletion reuse the existing /api/jobs endpoints.
 * Nothing here contacts anyone or sends email.
 */
export const jobFeedService = {
  async list({ view = 'active', search, location, workplace_type, employment_type, since_days, min_score, sort = 'newest', page = 1, page_size = 20 }, { now = new Date() } = {}) {
    const since = since_days ? new Date(now.getTime() - since_days * DAY_MS) : null;
    await matchService.refreshStale(); // only jobs whose score is missing or stale (cheap when nothing changed)
    const { items: rows, total } = await jobRepository.feedPage({ statuses: VIEW_STATUSES[view], search, location, workplace_type, employment_type, since, min_score, sort, limit: page_size, offset: (page - 1) * page_size, now });
    const items = rows.map(({ match_details, age_adjustment, ...r }) => {
      const match = parseMatch({ match_details });
      const item = { ...r, match };
      // "Most relevant" only: how the raw score was adjusted for recency to rank this job (computed now, never stored).
      if (sort === 'relevance' && match?.score != null) {
        const adjustment = Math.round(Number(age_adjustment) * 10) / 10;
        item.ranking = { match_score: match.score, age_adjustment: adjustment, ranking_score: Math.round((match.score - adjustment) * 10) / 10 };
      }
      return item;
    });
    const counts = { new: 0, saved: 0, dismissed: 0, ...(await jobRepository.feedCounts()) };
    const meta = await jobSourceRepository.metaForJobs(items.map((j) => j.id));
    for (const item of items) item.discovery = discoveryMeta(meta.get(item.id));
    return { items, total, page, page_size, pages: Math.max(1, Math.ceil(total / page_size)), counts };
  },

  async match(id) {
    await jobService.get(id);
    return { job_id: id, match: await matchService.forJob(id) };
  },

  /** Add a reviewed job (from URL extraction or manual entry) to the feed inbox; duplicates are refused (409 DUPLICATE_JOB). */
  add: (input) => jobService.create(input, { track: false }),

  async save(id) {
    await jobService.get(id);
    await jobRepository.update(id, { feed_status: 'saved' });
    return jobService.get(id);
  },

  async unsave(id) {
    const job = await jobService.get(id);
    assertNotTracked(job, 'unsaved');
    if (job.feed_status === 'saved') await jobRepository.update(id, { feed_status: 'new' });
    return jobService.get(id);
  },

  async dismiss(id) {
    const job = await jobService.get(id);
    assertNotTracked(job, 'dismissed');
    if (job.feed_status !== 'dismissed') await jobRepository.update(id, { feed_status: 'dismissed' });
    return jobService.get(id);
  },

  async restore(id) {
    const job = await jobService.get(id);
    if (job.feed_status === 'dismissed') await jobRepository.update(id, { feed_status: 'new' });
    return jobService.get(id);
  },

  /** Move a job into the existing tracking workflow: create its application (status "saved") if it has none. Idempotent. */
  async track(id) {
    const job = await jobService.get(id);
    if (job.application_id == null || job.feed_status !== 'saved') {
      await getDb().transaction(async (trx) => {
        if (!(await applicationRepository.findByJobId(id, trx))) await applicationRepository.create(id, trx);
        await jobRepository.update(id, { feed_status: 'saved' }, trx);
      });
    }
    return jobService.get(id);
  },
};
