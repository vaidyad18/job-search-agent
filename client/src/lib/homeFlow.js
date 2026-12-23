/**
 * Home page and dashboard decisions, kept free of React so they can be unit tested.
 */

/** Check a pasted job link before anything is sent to the server. Adds https:// when the scheme is missing. */
export function normalizeJobUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, error: 'Paste a job posting link to get started.' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, error: "That doesn't look like a link. Copy the full address of the job posting." };
  }
  if (!['http:', 'https:'].includes(url.protocol)) return { ok: false, error: 'Only http(s) job links are supported.' };
  if (!url.hostname.includes('.')) return { ok: false, error: "That doesn't look like a job posting address." };
  return { ok: true, url: url.href };
}

/**
 * Overview numbers for the dashboard, straight from GET /api/dashboard/summary (persisted data only).
 * A missing number stays null ("not available") — never a made-up zero or demo value.
 */
export const OVERVIEW_STATS = [
  { key: 'jobs', label: 'Jobs tracked' },
  { key: 'contacts', label: 'People discovered' },
  { key: 'emailsSent', label: 'Emails sent' },
  { key: 'replies', label: 'Replies received' },
  { key: 'followupsDue', label: 'Follow-ups due', alertWhenPositive: true },
];
export function overviewStats(summary) {
  const s = summary?.stats || {};
  return OVERVIEW_STATS.map((d) => ({ ...d, value: Number.isFinite(s[d.key]) ? s[d.key] : null }));
}

/** Dashboard sections (one page; ?section=<id> selects one). */
export const DASHBOARD_SECTIONS = [
  { id: 'jobs', label: 'Jobs' },
  { id: 'outreach', label: 'Email outreach' },
  { id: 'followups', label: 'Follow-ups' },
  { id: 'replies', label: 'Replies' },
  { id: 'performance', label: 'Performance' }, // M8.4
];
export const sectionOrDefault = (id) => (DASHBOARD_SECTIONS.some((s) => s.id === id) ? id : DASHBOARD_SECTIONS[0].id);

/* ───────────────────────── Home workflow (Milestone 2) ───────────────────────── */

/** The four steps shown above the workflow. */
export const FLOW_STEPS = [
  { id: 'job', label: 'Confirm job' },
  { id: 'people', label: 'Find people' },
  { id: 'select', label: 'Pick recipients' },
  { id: 'send', label: 'Review & send' },
];

/** Where a contact was found (contact_sources.source_type), in words. */
export const SOURCE_LABEL = {
  search_api: 'Web search',
  team_page: 'Team page',
  job_posting: 'Job posting',
  github: 'GitHub',
  blog: 'Eng. blog',
  manual: 'Added by you',
  company_website: 'Company website',
};

/**
 * Sources run when you press "Find People": every source that can run with the current setup, except the broad
 * "public pages" web search (slow and noisy — still available on the advanced discovery screen). Optional paid
 * email-finder providers are never switched on from Home.
 */
export function defaultDiscoverySources(meta) {
  return (meta?.sources || []).filter((s) => s.available && s.type !== 'web_search').map((s) => s.type);
}

/** Sources that exist but can't run (e.g. no search provider configured) — shown so the user knows why. */
/**
 * AI relevance ranking of contacts (M7.1, D6): off unless AI is configured AND you allowed AI processing of contact
 * data in Settings. Returns { available, reason }.
 */
export function aiRankAvailability(meta) {
  if (!meta?.ai?.configured) return { available: false, reason: 'AI not configured' };
  if (!meta.ai.contact_consent) return { available: false, reason: 'Off: allow AI processing of contact data in Settings first' };
  return { available: true, reason: null };
}

export const unavailableSources = (meta) => (meta?.sources || []).filter((s) => !s.available && s.type !== 'web_search');

/**
 * People to show for a job: executives/HR/sales (excluded roles) are hidden. The order is the server's (M7.5):
 * solid identity before weak, then current employees before possibly-former and former ones, then relevance to this
 * job. Without a server rank (older data), role priority then relevance.
 */
export function rankPeople(linked = []) {
  const people = linked
    .filter((c) => !c.excluded)
    .sort((a, b) =>
      a.rank != null && b.rank != null
        ? a.rank - b.rank
        : (a.priority ?? 9) - (b.priority ?? 9) || (b.relevance_score ?? 0) - (a.relevance_score ?? 0) || String(a.full_name).localeCompare(String(b.full_name))
    );
  return { people, hidden: linked.length - people.length };
}

/** Email statuses the backend will send to (server: SENDABLE_EMAIL_STATUSES). */
export const SENDABLE_EMAIL_STATUSES = ['verified_public', 'user_confirmed'];

/** What to say about a person's email. Never shows an address that wasn't found. */
export function emailInfo(c) {
  if (!c?.email) return { address: null, status: 'none', verified: false, note: c?.email_search_note || 'No email found yet' };
  const status = c.email_status || 'none';
  return { address: c.email, status, verified: SENDABLE_EMAIL_STATUSES.includes(status), note: null };
}

/** Source reliability (job_contacts.confidence_score 0..1) in words. */
export function confidenceLabel(score) {
  if (!Number.isFinite(score)) return null;
  if (score >= 0.8) return 'High';
  if (score >= 0.5) return 'Medium';
  return 'Low';
}

export function peopleCounts(people = []) {
  return {
    total: people.length,
    withEmail: people.filter((c) => c.email).length,
    verifiedEmail: people.filter((c) => c.email && SENDABLE_EMAIL_STATUSES.includes(c.email_status)).length,
    withLinkedIn: people.filter((c) => c.linkedin_url).length,
  };
}

/** Words in the extracted job description, or 0 when there is none (a JD is optional). */
export const jdWordCount = (text) => (String(text || '').trim() ? String(text).trim().split(/\s+/).length : 0);

/** Initials for an avatar. */
export const initials = (name) =>
  String(name || '?')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?';

/**
 * A people search is one long request. If the page is reloaded while it runs, the server keeps searching but the
 * browser forgets — so remember (for this tab only) when a search started, and treat it as possibly still running
 * for a few minutes. Nothing about the search itself is stored; a repeated search merges without duplicates anyway.
 */
export const SEARCH_GRACE_MS = 3 * 60 * 1000;
const searchKey = (jobId) => `people-search:${jobId}`;
const tabStore = () => (typeof sessionStorage === 'undefined' ? null : sessionStorage);

export function markSearchStarted(jobId, now = Date.now(), store = tabStore()) {
  store?.setItem(searchKey(jobId), String(now));
}

export function clearSearchMark(jobId, store = tabStore()) {
  store?.removeItem(searchKey(jobId));
}

/** When a search for this job started in this tab, if that was recent enough that it may still be running; else null. */
export function searchMaybeRunning(jobId, now = Date.now(), store = tabStore()) {
  const at = Number(store?.getItem(searchKey(jobId)));
  if (!at || now - at > SEARCH_GRACE_MS || at > now) return null;
  return at;
}
