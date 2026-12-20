import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, optionLabel } from './constants.js';

/** Tabs: which feed states each view shows (mirrors the server's view parameter). */
export const FEED_VIEWS = [
  { value: 'active', label: 'Feed', statuses: ['new', 'saved'] },
  { value: 'new', label: 'New', statuses: ['new'] },
  { value: 'saved', label: 'Saved', statuses: ['saved'] },
  { value: 'dismissed', label: 'Dismissed', statuses: ['dismissed'] },
];
export const SINCE_OPTIONS = [
  { value: '', label: 'Any time' },
  { value: '1', label: 'Past 24 hours' },
  { value: '3', label: 'Past 3 days' },
  { value: '7', label: 'Past week' },
  { value: '14', label: 'Past 2 weeks' },
  { value: '30', label: 'Past month' },
  { value: '90', label: 'Past 3 months' },
];
export const PAGE_SIZE = 20;
export const EMPTY_FILTERS = Object.freeze({ search: '', location: '', workplace_type: '', employment_type: '', since_days: '', sort: 'newest' });

/** Filters + view + page → query parameters for GET /api/job-feed (blank values are dropped by the API client). */
export function feedParams({ view = 'active', page = 1, filters = EMPTY_FILTERS }) {
  const f = { ...EMPTY_FILTERS, ...filters };
  return { view, page, page_size: PAGE_SIZE, search: f.search.trim(), location: f.location.trim(), workplace_type: f.workplace_type, employment_type: f.employment_type, since_days: f.since_days, sort: f.sort };
}

export const hasActiveFilters = (filters) => Object.entries(EMPTY_FILTERS).some(([k, v]) => k !== 'sort' && (filters?.[k] ?? v) !== v);

export const workModeLabel = (v) => (v ? optionLabel(WORKPLACE_TYPES, v) : null);
export const employmentLabel = (v) => (v ? optionLabel(EMPLOYMENT_TYPES, v) : null);

/** Only what the posting stated: the text, or a range built from the stored years. Never a guess. */
export function experienceLabel(job) {
  if (job.experience_text) return job.experience_text;
  const { experience_min: min, experience_max: max } = job;
  if (min == null && max == null) return null;
  if (min != null && max != null && Number(min) !== Number(max)) return `${Number(min)}–${Number(max)} years`;
  if (min != null && max == null) return `${Number(min)}+ years`;
  return `${Number(min ?? max)} years`;
}

const SOURCES = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', jsonld: 'Company site', html: 'Company site', manual: 'Added manually' };
export const sourceLabel = (job) => SOURCES[job.source_type] || 'Added manually';
export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * The actions a job card offers. A tracked job (it has an application) is managed in the tracking workflow, so it
 * cannot be unsaved or dismissed from the feed.
 */
export function feedActionsFor(job) {
  const tracked = job.tracked ?? job.application_id != null;
  if (tracked) return ['open_tracker'];
  if (job.feed_status === 'dismissed') return ['restore', 'track'];
  return [job.feed_status === 'saved' ? 'unsave' : 'save', 'track', 'dismiss'];
}

const DONE = { save: 'Job saved', unsave: 'Removed from saved', dismiss: 'Job dismissed', restore: 'Job restored to your feed', track: 'Now tracking this job' };
export const actionMessage = (action) => DONE[action] || 'Done';

/**
 * Merge the job returned by an action into the current page: it stays (updated) if it still belongs to the view,
 * otherwise it is removed and the total shrinks. Counts are adjusted for the state change.
 */
export function applyFeedUpdate(page, updated, view) {
  if (!page) return page;
  const before = page.items.find((j) => j.id === updated.id);
  if (!before) return page;
  const merged = { ...before, feed_status: updated.feed_status, application_id: updated.application_id ?? null, application_status: updated.application_status ?? null, tracked: updated.application_id != null };
  const statuses = FEED_VIEWS.find((v) => v.value === view)?.statuses;
  const keep = !statuses || statuses.includes(merged.feed_status);
  const counts = { ...page.counts };
  if (before.feed_status !== merged.feed_status) {
    counts[before.feed_status] = Math.max(0, (counts[before.feed_status] ?? 0) - 1);
    counts[merged.feed_status] = (counts[merged.feed_status] ?? 0) + 1;
  }
  return {
    ...page,
    counts,
    items: keep ? page.items.map((j) => (j.id === updated.id ? merged : j)) : page.items.filter((j) => j.id !== updated.id),
    total: keep ? page.total : Math.max(0, page.total - 1),
  };
}

/** What to tell the user when an add hits an existing job (409 DUPLICATE_JOB details). */
export function duplicateMessage(details = {}) {
  if (details.tracked) return 'This job is already being tracked.';
  if (details.feed_status === 'dismissed') return 'You dismissed this job earlier. Restore it from the job details.';
  return 'This job is already in your feed.';
}

/** A friendly message for a failed feed request (the API client already turns responses into { message, code }). */
export function feedErrorMessage(err) {
  if (!err) return null;
  if (err.code === 'JOB_TRACKED') return "This job is being tracked — change its application status instead.";
  if (err.code === 'NOT_FOUND') return 'This job no longer exists. Refresh the feed.';
  if (err.code === 'VALIDATION_ERROR') return 'Some filters are invalid. Reset the filters and try again.';
  return err.message || 'Something went wrong. Try again.';
}
