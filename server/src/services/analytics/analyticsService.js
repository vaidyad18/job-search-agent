import { analyticsRepository } from '../../repositories/analyticsRepository.js';
import { fromDbTime, localDay, toDbTime, zonedToUtc, zoneOrServer } from '../followups/schedule.js';
import { badRequest } from '../../utils/errors.js';

/**
 * M8.4 campaign analytics: read-only figures from stored records. Definitions (docs/HAPPPY_AGENT_REVERSE_ENGINEERING.md
 * section 6c, M8.4) live here, as pure functions over the repository's rows, so each one is written once.
 *
 * - Sent email: an email_messages row with status "sent" (dated by sent_at); first emails and follow-up emails apart.
 * - Failed attempts: rows with status "failed" (retries included). Not delivered: email conversations with a failed
 *   attempt and no sent email. "Needs your check": rows still "sending" (outcome unknown), never counted as either.
 * - Confirmed reply: per conversation (outreach), never per message; see analyticsRepository REPLIED (decision 3).
 *   Messages awaiting review and dismissed messages never count.
 * - Reply rate: replied ÷ email conversations whose first email was sent in the range; hidden below MIN_RATE_BASE.
 * - Opens, clicks and delivery are not observable through Gmail sending and are never reported.
 */
export const MIN_RATE_BASE = 5; // decision 4
export const MAX_BUCKETS = { day: 366, week: 260, month: 120 };
const OPEN_FU = ['pending', 'drafted', 'approved'];
const HOUR = 3_600_000;
const DEFAULT_SPAN = { day: 30, week: 7 * 12, month: 365 };

// ------------------------------------------------------------------------------------------------ dates and zones
const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return ymd(new Date(Date.UTC(y, m - 1, d + n)));
};
const dayStartUtc = (day, tz) => {
  const [y, m, d] = day.split('-').map(Number);
  return zonedToUtc({ y, m, d }, tz);
};
/** Monday of the week containing `day` (decision 5). */
export function weekStart(day) {
  const [y, m, d] = day.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sunday
  return addDays(day, -((dow + 6) % 7));
}
export function bucketKey(dbTime, interval, tz) {
  const day = localDay(fromDbTime(dbTime), tz);
  if (interval === 'week') return weekStart(day);
  if (interval === 'month') return day.slice(0, 7);
  return day;
}

/**
 * Local dates → stored-time bounds in `tz` (browser zone, else the server's: decision 6). `to` is inclusive.
 * Returns { tz, from, to, start, end } with start/end null when the side is open.
 */
export function resolveRange({ from, to, tz } = {}) {
  const zone = zoneOrServer(tz);
  if (from && to && from > to) throw badRequest('The start date is after the end date', { code: 'BAD_RANGE' });
  return { tz: zone, from: from ?? null, to: to ?? null, start: from ? toDbTime(dayStartUtc(from, zone)) : null, end: to ? toDbTime(dayStartUtc(addDays(to, 1), zone)) : null };
}
const inRange = (t, r) => !!t && (!r.start || t >= r.start) && (!r.end || t < r.end);

// ------------------------------------------------------------------------------------------------- calculations
const truthy = (v) => v === 1 || v === true || v === '1';
const rate = (num, base) => (base >= MIN_RATE_BASE ? num / base : null);
function stats(values) {
  if (!values.length) return { median_hours: null, mean_hours: null, n: 0 };
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const round = (h) => Math.round(h * 10) / 10;
  return { median_hours: round(median / HOUR), mean_hours: round(s.reduce((a, b) => a + b, 0) / s.length / HOUR), n: s.length };
}
const hoursBetween = (a, b) => Math.max(0, fromDbTime(b).getTime() - fromDbTime(a).getTime());

/** Email and reply figures for a set of conversations and their email rows. */
export function emailMetrics(conversations, emails, range) {
  const email = conversations.filter((c) => c.channel === 'email');
  const sentRows = emails.filter((e) => e.status === 'sent');
  const sentInRange = sentRows.filter((e) => inRange(e.sent_at, range));
  const hasSent = new Set(sentRows.map((e) => e.outreach_id));
  const failedInRange = emails.filter((e) => e.status === 'failed' && inRange(e.created_at, range));
  const notDelivered = new Set(failedInRange.filter((e) => !hasSent.has(e.outreach_id)).map((e) => e.outreach_id));
  const cohort = email.filter((c) => c.first_sent_at && inRange(c.first_sent_at, range));
  const replied = cohort.filter((c) => truthy(c.replied));
  const detected = replied.filter((c) => c.reply_source === 'gmail');
  const timed = replied.filter((c) => c.replied_at);
  // A reply you recorded without picking a day is dated at the moment you marked it: its time is approximate.
  const approximate = timed.filter((c) => c.reply_source !== 'gmail' && c.reply_marked_at && c.reply_marked_at === c.replied_at);
  return {
    sent: sentInRange.length,
    first_emails: sentInRange.filter((e) => !truthy(e.is_followup)).length,
    followup_emails: sentInRange.filter((e) => truthy(e.is_followup)).length,
    failed_attempts: failedInRange.length,
    not_delivered: notDelivered.size,
    needs_check: emails.filter((e) => e.status === 'sending' && inRange(e.created_at, range)).length,
    conversations_sent: cohort.length,
    replied_conversations: replied.length,
    reply_rate: rate(replied.length, cohort.length),
    reply_rate_hidden: cohort.length < MIN_RATE_BASE,
    replies_detected: detected.length,
    replies_recorded: replied.length - detected.length,
    time_to_first_reply: { ...stats(timed.map((c) => hoursBetween(c.first_sent_at, c.replied_at))), approximate_n: approximate.length },
    missing_reply_time: replied.length - timed.length,
  };
}

export function followupMetrics(followups, range, now = new Date()) {
  const closed = followups.filter((f) => !OPEN_FU.includes(f.status) && inRange(f.completed_at, range));
  const done = closed.filter((f) => ['sent', 'completed'].includes(f.status));
  // Open and overdue are "now" figures; people you rejected are left out, as in the M8.2 sections.
  const open = followups.filter((f) => OPEN_FU.includes(f.status) && f.review_status !== 'rejected');
  const nowDb = toDbTime(now);
  const skippedOther = closed.filter((f) => f.status === 'skipped' && !truthy(f.by_reply)).length;
  return {
    scheduled: followups.filter((f) => inRange(f.created_at, range)).length,
    sent: closed.filter((f) => f.status === 'sent').length,
    completed: closed.filter((f) => f.status === 'completed').length,
    skipped: skippedOther,
    closed_by_reply: closed.filter((f) => truthy(f.by_reply)).length,
    open: open.length,
    overdue: open.filter((f) => f.due_at && f.due_at < nowDb).length,
    // Done ÷ (done + skipped by you); follow-ups closed by a reply needed no action, so they're not counted against you.
    completion_rate: rate(done.length, done.length + skippedOther),
    time_to_complete: stats(done.filter((f) => f.created_at && f.completed_at).map((f) => hoursBetween(f.created_at, f.completed_at))),
  };
}

/**
 * Funnel of campaign contacts enrolled in the range (rejected people left out and counted). Stage 2 is the CURRENT
 * approval state: no approval history is stored. The send guard has required approval at send time since Gmail sending
 * was added, but a contact can be moved back to pending later, so the funnel is reported as nested only when the data
 * shows it (no exceptions).
 */
export function funnelMetrics(enrolments, conversations, emails, range) {
  const inCohort = enrolments.filter((e) => inRange(e.created_at, range));
  const rejected = inCohort.filter((e) => e.review_status === 'rejected').length;
  const cohort = inCohort.filter((e) => e.review_status !== 'rejected');
  const key = (jobId, contactId) => `${jobId}:${contactId}`;
  const emailConv = new Map(conversations.filter((c) => c.channel === 'email').map((c) => [key(c.job_id, c.contact_id), c]));
  const hasSent = new Set(emails.filter((e) => e.status === 'sent').map((e) => e.outreach_id));
  let approved = 0;
  let sent = 0;
  let replied = 0;
  let sentNotApproved = 0;
  let repliedWithoutSent = 0;
  for (const e of cohort) {
    const isApproved = e.review_status === 'approved';
    const c = emailConv.get(key(e.job_id, e.contact_id));
    const didSend = !!c && hasSent.has(c.id);
    const didReply = !!c && truthy(c.replied);
    if (isApproved) approved += 1;
    if (didSend) sent += 1;
    if (didSend && didReply) replied += 1;
    if (didSend && !isApproved) sentNotApproved += 1;
    if (didReply && !didSend) repliedWithoutSent += 1;
  }
  return {
    stages: [
      { key: 'enrolled', label: 'Enrolled', count: cohort.length },
      { key: 'approved_now', label: 'Approved now (current state)', count: approved },
      { key: 'email_sent', label: 'Email sent', count: sent },
      { key: 'confirmed_reply', label: 'Confirmed reply', count: replied },
    ],
    nested: sentNotApproved === 0,
    exceptions: { sent_not_currently_approved: sentNotApproved, replied_without_sent_email: repliedWithoutSent },
    rejected_excluded: rejected,
    not_interested: cohort.filter((e) => e.state === 'not_interested').length,
  };
}

const campaignCounts = (campaigns) => ({
  total: campaigns.length,
  draft: campaigns.filter((c) => c.status === 'draft').length,
  active: campaigns.filter((c) => c.status === 'active').length,
  tracked_statuses: ['draft', 'active'], // decision 1: paused and completed are not tracked
});

async function load(scope) {
  const [conversations, emails, followups, enrolments, campaigns] = await Promise.all([
    analyticsRepository.conversations(scope),
    analyticsRepository.emails(scope),
    analyticsRepository.followups(scope),
    analyticsRepository.enrolments(scope),
    analyticsRepository.campaigns(scope),
  ]);
  const firstSent = new Map();
  for (const e of emails) if (e.status === 'sent' && e.sent_at && (!firstSent.has(e.outreach_id) || e.sent_at < firstSent.get(e.outreach_id))) firstSent.set(e.outreach_id, e.sent_at);
  for (const c of conversations) c.first_sent_at = firstSent.get(c.id) ?? null;
  return { conversations, emails, followups, enrolments, campaigns };
}

function campaignRow(c, data, range) {
  const conv = data.conversations.filter((x) => x.campaign_id === c.id);
  const ids = new Set(conv.map((x) => x.id));
  const email = emailMetrics(conv, data.emails.filter((e) => ids.has(e.outreach_id)), range);
  const fu = followupMetrics(data.followups.filter((f) => ids.has(f.outreach_id)), range);
  const enrolled = data.enrolments.filter((e) => e.campaign_id === c.id && e.review_status !== 'rejected' && inRange(e.created_at, range)).length;
  const activity = [...data.emails.filter((e) => ids.has(e.outreach_id) && e.status === 'sent').map((e) => e.sent_at), ...conv.map((x) => (truthy(x.replied) ? x.replied_at : null))].filter(Boolean).sort();
  const last = activity.at(-1);
  return {
    campaign_id: c.id,
    job: { id: c.job_id, title: c.job_title },
    company: c.company_name,
    status: c.status,
    created_at: iso(c.created_at),
    started_at: iso(c.started_at),
    enrolled,
    emails_sent: email.sent,
    conversations_sent: email.conversations_sent,
    replied: email.replied_conversations,
    reply_rate: email.reply_rate,
    reply_rate_hidden: email.reply_rate_hidden,
    followups_done: fu.sent + fu.completed,
    followup_completion_rate: fu.completion_rate,
    duration_days: c.started_at && last && last >= c.started_at ? Math.floor(hoursBetween(c.started_at, last) / (24 * HOUR)) : null,
  };
}
const iso = (t) => (t ? `${String(t).replace(' ', 'T')}Z` : null);

const SORTS = {
  started_at: (r) => r.started_at ?? r.created_at ?? '',
  enrolled: (r) => r.enrolled,
  emails_sent: (r) => r.emails_sent,
  replied: (r) => r.replied,
  reply_rate: (r) => (r.reply_rate == null ? -1 : r.reply_rate), // hidden rates sort last
};
export const SORT_KEYS = Object.keys(SORTS);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const analyticsService = {
  /** Totals, funnel, email and reply, follow-up and outcome figures. job_id narrows to that job's campaign. */
  async overview({ from, to, tz, job_id } = {}) {
    const range = resolveRange({ from, to, tz });
    const scope = { jobId: job_id };
    const data = await load(scope);
    const [pending, advanced] = await Promise.all([analyticsRepository.pendingReview(scope), analyticsRepository.applicationsAdvanced(scope)]);
    const email = emailMetrics(data.conversations, data.emails, range);
    const funnel = funnelMetrics(data.enrolments, data.conversations, data.emails, range);
    const linkedin = data.conversations.filter((c) => c.channel === 'linkedin');
    const repliedInRange = data.conversations.filter((c) => truthy(c.replied) && inRange(c.replied_at, range));
    const adv = Object.fromEntries(advanced.map((r) => [r.status, Number(r.n)]));
    return {
      range: { from: range.from, to: range.to, tz: range.tz },
      scope: { job_id: job_id ?? null },
      campaigns: campaignCounts(data.campaigns),
      totals: {
        contacts_enrolled: funnel.stages[0].count,
        emails_sent: email.sent,
        confirmed_replies: repliedInRange.length,
        pending_review: pending,
      },
      funnel,
      email: { ...email, pending_review: pending },
      linkedin: {
        messages_sent: linkedin.filter((c) => c.sent_at && inRange(c.sent_at, range)).length,
        replies_recorded: linkedin.filter((c) => truthy(c.replied) && inRange(c.replied_at, range)).length,
      },
      followups: followupMetrics(data.followups, range),
      outcomes: { not_interested: funnel.not_interested, applications_interviewing: adv.interviewing || 0, applications_offer: adv.offer || 0, attribution: 'unavailable' },
      data_notes: {
        not_tracked: ['opens', 'clicks', 'delivery', 'paused_campaigns', 'completed_campaigns'],
        approval_stage: 'current_state',
        replies_without_time: email.missing_reply_time,
        approximate_reply_times: email.time_to_first_reply.approximate_n,
        sent_without_time: data.emails.filter((e) => e.status === 'sent' && !e.sent_at).length,
      },
    };
  },

  /** Buckets (day / week from Monday / month) in your zone: emails, follow-up emails, replies, follow-ups done. */
  async trends({ from, to, tz, interval = 'day', job_id } = {}) {
    const zone = zoneOrServer(tz);
    const end = to ?? localDay(new Date(), zone);
    const start = from ?? addDays(end, -(DEFAULT_SPAN[interval] - 1));
    const range = resolveRange({ from: start, to: end, tz: zone });
    const keys = [];
    const starts = []; // stored-time start of each bucket in your zone (the first local day of it inside the range)
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const k = interval === 'week' ? weekStart(d) : interval === 'month' ? d.slice(0, 7) : d;
      if (keys.at(-1) !== k) {
        keys.push(k);
        starts.push(toDbTime(dayStartUtc(d, zone)));
      }
      if (keys.length > MAX_BUCKETS[interval]) throw badRequest(`At most ${MAX_BUCKETS[interval]} ${interval}s per chart. Choose a shorter range or a larger interval.`, { code: 'TOO_MANY_BUCKETS' });
    }
    // Binary search on the bucket starts: one zone conversion per bucket, not per record.
    const keyOf = (t) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= t) lo = mid;
        else hi = mid - 1;
      }
      return keys[lo];
    };
    const data = await load({ jobId: job_id });
    const series = { first_emails: {}, followup_emails: {}, replies: {}, followups_done: {} };
    const add = (name, t) => {
      if (!inRange(t, range)) return;
      const k = keyOf(t);
      series[name][k] = (series[name][k] || 0) + 1;
    };
    for (const e of data.emails) if (e.status === 'sent') add(truthy(e.is_followup) ? 'followup_emails' : 'first_emails', e.sent_at);
    for (const c of data.conversations) if (truthy(c.replied)) add('replies', c.replied_at);
    for (const f of data.followups) if (['sent', 'completed'].includes(f.status)) add('followups_done', f.completed_at);
    return {
      range: { from: start, to: end, tz: zone },
      interval,
      week_starts: 'monday',
      buckets: keys.map((k) => ({ key: k, first_emails: series.first_emails[k] || 0, followup_emails: series.followup_emails[k] || 0, replies: series.replies[k] || 0, followups_done: series.followups_done[k] || 0 })),
    };
  },

  /** One row per campaign, sorted, keyset-paged on (sort value, campaign id). */
  async campaigns({ from, to, tz, sort = 'started_at', dir = 'desc', cursor, limit = 20 } = {}) {
    const range = resolveRange({ from, to, tz });
    const data = await load({});
    const value = SORTS[sort];
    const sign = dir === 'asc' ? 1 : -1;
    const rows = data.campaigns.map((c) => campaignRow(c, data, range)).sort((a, b) => sign * (cmp(value(a), value(b)) || cmp(a.campaign_id, b.campaign_id)));
    let startAt = 0;
    if (cursor) {
      startAt = rows.findIndex((r) => sign * (cmp(value(r), cursor.v) || cmp(r.campaign_id, cursor.i)) > 0);
      if (startAt < 0) startAt = rows.length;
    }
    const page = rows.slice(startAt, startAt + limit);
    const more = startAt + limit < rows.length;
    const last = page.at(-1);
    return {
      range: { from: range.from, to: range.to, tz: range.tz },
      sort,
      dir,
      total: rows.length,
      items: page,
      next_cursor: more && last ? Buffer.from(JSON.stringify({ v: value(last), i: last.campaign_id })).toString('base64url') : null,
    };
  },
};
