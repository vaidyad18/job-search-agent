import { formatDate } from './format.js';

export const PLATFORMS = [
  { value: 'greenhouse', label: 'Greenhouse', placeholder: 'acme or https://boards.greenhouse.io/acme' },
  { value: 'lever', label: 'Lever', placeholder: 'acme or https://jobs.lever.co/acme' },
  { value: 'ashby', label: 'Ashby', placeholder: 'acme or https://jobs.ashbyhq.com/acme' },
];
export const platformLabel = (p) => PLATFORMS.find((x) => x.value === p)?.label || p;

export const WORK_MODES = [
  { value: 'remote', label: 'Remote' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'onsite', label: 'On-site' },
];
export const EMPLOYMENT_TYPES = [
  { value: 'full_time', label: 'Full-time' },
  { value: 'part_time', label: 'Part-time' },
  { value: 'contract', label: 'Contract' },
  { value: 'internship', label: 'Internship' },
  { value: 'temporary', label: 'Temporary' },
];
export const INTERVALS = [6, 12, 24];

/** Relevance-score parts, in display order, with the server's defaults (server: services/matching/scorer.js). */
export const WEIGHT_FIELDS = [
  { key: 'title', label: 'Job title', hint: 'Target roles and related titles' },
  { key: 'skills', label: 'Skills', hint: 'Your preferred skills found in the posting' },
  { key: 'location', label: 'Location' },
  { key: 'work_mode', label: 'Work mode' },
  { key: 'employment', label: 'Employment type' },
  { key: 'experience', label: 'Experience', hint: 'Only when the posting states it' },
];
export const DEFAULT_WEIGHTS = Object.freeze({ title: 35, skills: 25, location: 15, work_mode: 10, employment: 5, experience: 10 });
/** Which preferences exclude jobs during discovery. All off by default (soft matching). */
export const DEFAULT_STRICT = Object.freeze({ title: false, location: false, work_mode: false, employment: false });

export const EMPTY_SOURCE = { platform: 'greenhouse', board: '', company_name: '' };

/** Client-side checks before sending (the server validates again and checks the host). */
export function validateSource(form) {
  const errors = {};
  if (!PLATFORMS.some((p) => p.value === form.platform)) errors.platform = 'Choose a platform';
  const board = (form.board || '').trim();
  if (!board) errors.board = 'Enter the board identifier or its public URL';
  else if (board.length > 500) errors.board = 'That is too long';
  if (!(form.company_name || '').trim()) errors.company_name = 'Company name is required';
  return errors;
}

/** "a, b\nc" → ['a', 'b', 'c'] (trimmed, empty entries dropped). */
export const textToList = (s) => String(s || '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
export const listToText = (l) => (l || []).join(', ');

export function prefsToForm(p) {
  return {
    keywords: listToText(p.keywords),
    locations: listToText(p.locations),
    experience_keywords: listToText(p.experience_keywords),
    workplace_types: [...(p.workplace_types || [])],
    employment_types: [...(p.employment_types || [])],
    preferred_skills: listToText(p.preferred_skills),
    avoid_skills: listToText(p.avoid_skills),
    experience_min: p.experience_min ?? '',
    experience_max: p.experience_max ?? '',
    min_score: p.min_score ?? 0,
    weights: { ...DEFAULT_WEIGHTS, ...(p.weights || {}) },
    strict: { ...DEFAULT_STRICT, ...(p.strict || {}) },
    scheduled_enabled: !!p.scheduled_enabled,
    interval_hours: p.interval_hours || 12,
  };
}
export function formToPrefs(f) {
  return {
    keywords: textToList(f.keywords),
    locations: textToList(f.locations),
    experience_keywords: textToList(f.experience_keywords),
    workplace_types: f.workplace_types,
    employment_types: f.employment_types,
    preferred_skills: textToList(f.preferred_skills),
    avoid_skills: textToList(f.avoid_skills),
    experience_min: numberOrNull(f.experience_min),
    experience_max: numberOrNull(f.experience_max),
    min_score: Number(f.min_score) || 0,
    weights: Object.fromEntries(WEIGHT_FIELDS.map(({ key }) => [key, Number(f.weights?.[key]) || 0])),
    strict: Object.fromEntries(Object.keys(DEFAULT_STRICT).map((k) => [k, !!f.strict?.[k]])),
    scheduled_enabled: f.scheduled_enabled,
    interval_hours: Number(f.interval_hours),
  };
}
const numberOrNull = (v) => (v === '' || v == null ? null : Number(v));
export const toggleIn = (list, value) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

export function when(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return isNaN(d) ? null : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** A source's health for its badge. */
export function sourceHealth(s, { queued = false } = {}) {
  if (s.latest_run?.status === 'running') return { tone: 'blue', label: 'Running' };
  if (queued) return { tone: 'blue', label: 'Queued' };
  if (!s.enabled) return { tone: 'gray', label: 'Off' };
  if (s.consecutive_failures > 0) return { tone: 'red', label: s.consecutive_failures > 1 ? `Failing (${s.consecutive_failures}×)` : 'Last run failed' };
  if (!s.last_run_at) return { tone: 'amber', label: 'Not run yet' };
  return { tone: 'green', label: 'Healthy' };
}

/** Actions offered for a source. */
export function sourceActions(s) {
  const out = [];
  if (s.enabled) out.push('run');
  if (['failed', 'interrupted'].includes(s.latest_run?.status)) out.push('retry');
  out.push(s.enabled ? 'disable' : 'enable', 'history', 'delete');
  return out;
}

export const OVERALL = {
  ok: { tone: 'green', label: 'All sources healthy' },
  degraded: { tone: 'amber', label: 'Some sources failing' },
  failing: { tone: 'red', label: 'All sources failing' },
  paused: { tone: 'gray', label: 'All sources off' },
  no_sources: { tone: 'gray', label: 'No sources yet' },
};

export function runSummary(r) {
  if (!r) return 'Never run';
  if (r.status === 'running') return 'Running…';
  if (r.status === 'failed' || r.status === 'interrupted') return r.error || 'Failed';
  const parts = [`${r.jobs_seen} seen`, `${r.jobs_new} new`];
  if (r.jobs_updated) parts.push(`${r.jobs_updated} updated`);
  if (r.jobs_skipped) parts.push(`${r.jobs_skipped} skipped`);
  return parts.join(' · ');
}

export function scheduleText(st) {
  if (!st.scheduled_enabled) return 'Automatic discovery is off (turn it on in discovery preferences) · manual runs work';
  const base = `Checks every ${st.interval_hours} h`;
  if (!st.runner_running) return `${base} while the background runner is on (it is stopped)`;
  return st.next_check_at ? `${base} · next check ${when(st.next_check_at)}` : base;
}

const MESSAGES = {
  INVALID_BOARD: null, // the server's message explains what is wrong
  DUPLICATE_SOURCE: 'You already follow this board.',
  SOURCE_DISABLED: 'This source is turned off. Turn it on to run it.',
  NO_ACTIVE_SOURCES: 'Add or turn on a job board first.',
  NOT_RETRYABLE: 'Only a source whose last run failed can be retried.',
};
export function discoveryErrorMessage(err) {
  return (err?.code && MESSAGES[err.code]) || err?.message || 'Something went wrong';
}

export function queuedMessage(res, what = 'Discovery') {
  if (res.deduplicated) return `${what} is already queued`;
  return res.runner_running ? `${what} queued: it will run in a moment` : `${what} queued: it will run when the background runner is on`;
}

/** Discovery facts for a feed job (null for jobs added by hand). */
export function discoveryFacts(d) {
  if (!d) return null;
  return {
    via: `${d.platform_label} · ${d.source_company}`,
    posted: d.posted_at ? formatDate(d.posted_at) : null,
    lastSeen: d.last_seen_at ? formatDate(d.last_seen_at) : null,
    reasons: d.match_reasons || [],
  };
}
