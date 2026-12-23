import { getDb } from '../db/connection.js';

/**
 * M8.4 analytics: read-only queries over the records each fact belongs to. Nothing here writes, sends, schedules or
 * calls Gmail, and nothing reads campaign_contacts.state for facts that live elsewhere (that state is synced lazily
 * when a campaign page opens). Only ids, statuses, timestamps and flags are selected: never a name, address, subject,
 * body, note or Gmail id.
 *
 * Scope: { jobId?: number } narrows everything to that job's campaign. Without it, conversation, email and follow-up
 * figures cover all outreach and the funnel covers every campaign.
 */

// Decision 3 (M8.4): a conversation counts as replied when its status is "replied", or "unsuccessful" after a reply
// (they answered, then declined) with no "no response" mark since that reply. A change to "no response" is a correction.
const REPLIED = `(o.status = 'replied' OR (o.status = 'unsuccessful' AND o.replied_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM outreach_events n WHERE n.outreach_id = o.id AND n.event_type = 'marked_no_response'
      AND n.id > COALESCE((SELECT MAX(r.id) FROM outreach_events r WHERE r.outreach_id = o.id AND r.event_type = 'marked_replied'), 0))))`;

const CAMPAIGN_OF = `(SELECT cc.campaign_id FROM campaign_contacts cc JOIN campaigns ca ON ca.id = cc.campaign_id WHERE ca.job_id = o.job_id AND cc.contact_id = o.contact_id)`;

function scoped(q, { jobId } = {}, alias = 'o') {
  if (jobId) {
    q.where(`${alias}.job_id`, jobId).whereExists(function () {
      this.select(1).from('campaign_contacts as sc').join('campaigns as sca', 'sca.id', 'sc.campaign_id').whereRaw(`sca.job_id = ${alias}.job_id AND sc.contact_id = ${alias}.contact_id`);
    });
  }
  return q;
}

export const analyticsRepository = {
  /**
   * One row per conversation (outreach) in scope, with the reply facts computed from its own records. The first send
   * time is worked out by the service from the email rows (a per-row MIN here scans every sent email: O(n²)).
   */
  conversations(scope, db = getDb()) {
    return scoped(
      db('outreach as o')
        .join('contacts as k', 'k.id', 'o.contact_id')
        .select(
          'o.id',
          'o.job_id',
          'o.contact_id',
          'o.channel',
          'o.status',
          'o.sent_at',
          'o.replied_at',
          'k.review_status',
          db.raw(`${CAMPAIGN_OF} AS campaign_id`),
          db.raw(`${REPLIED} AS replied`),
          db.raw("(SELECT json_extract(r.payload, '$.source') FROM outreach_events r WHERE r.outreach_id = o.id AND r.event_type = 'marked_replied' ORDER BY r.id LIMIT 1) AS reply_source"),
          db.raw("(SELECT r.created_at FROM outreach_events r WHERE r.outreach_id = o.id AND r.event_type = 'marked_replied' ORDER BY r.id LIMIT 1) AS reply_marked_at")
        ),
      scope
    );
  },

  /** Every email attempt in scope: status, whether it is a follow-up, and its times. */
  emails(scope, db = getDb()) {
    return scoped(
      db('email_messages as e').join('outreach as o', 'o.id', 'e.outreach_id').select('e.outreach_id', 'e.status', db.raw('e.followup_id IS NOT NULL AS is_followup'), 'e.sent_at', 'e.created_at', db.raw(`${CAMPAIGN_OF} AS campaign_id`)),
      scope
    );
  },

  /** Every follow-up in scope (one row each: reschedules and snoozes move the same row). */
  followups(scope, db = getDb()) {
    return scoped(
      db('followups as f')
        .join('outreach as o', 'o.id', 'f.outreach_id')
        .join('contacts as k', 'k.id', 'o.contact_id')
        .select('f.outreach_id', 'f.status', db.raw("(f.status = 'skipped' AND f.skip_reason = 'reply') AS by_reply"), 'f.created_at', 'f.completed_at', 'f.due_at', 'k.review_status', db.raw(`${CAMPAIGN_OF} AS campaign_id`)),
      scope
    );
  },

  /** Campaign enrolments (campaign_contacts) with the contact's current review state. */
  enrolments({ jobId } = {}, db = getDb()) {
    const q = db('campaign_contacts as cc')
      .join('campaigns as ca', 'ca.id', 'cc.campaign_id')
      .join('contacts as k', 'k.id', 'cc.contact_id')
      .select('cc.campaign_id', 'cc.contact_id', 'cc.state', 'cc.created_at', 'ca.job_id', 'k.review_status');
    if (jobId) q.where('ca.job_id', jobId);
    return q;
  },

  campaigns({ jobId } = {}, db = getDb()) {
    const q = db('campaigns as ca')
      .join('jobs as j', 'j.id', 'ca.job_id')
      .join('companies as c', 'c.id', 'j.company_id')
      .select('ca.id', 'ca.job_id', 'ca.status', 'ca.created_at', 'ca.started_at', 'j.title as job_title', 'c.name as company_name');
    if (jobId) q.where('ca.job_id', jobId);
    return q;
  },

  /** Messages reply detection holds for your review (M8.3), people you rejected left out, as on the Replies tab. */
  async pendingReview(scope, db = getDb()) {
    const q = scoped(db('email_replies as er').join('outreach as o', 'o.id', 'er.outreach_id').join('contacts as k', 'k.id', 'o.contact_id').where('er.status', 'needs_review').whereNot('k.review_status', 'rejected'), scope);
    return Number((await q.count({ n: '*' }).first()).n);
  },

  /** Applications at interviewing or offer for jobs that have a campaign (decision 2: no attribution to a campaign). */
  async applicationsAdvanced({ jobId } = {}, db = getDb()) {
    const q = db('applications as a').whereIn('a.status', ['interviewing', 'offer']).whereExists(db('campaigns as ca').whereRaw('ca.job_id = a.job_id'));
    if (jobId) q.where('a.job_id', jobId);
    return q.select('a.status').count({ n: '*' }).groupBy('a.status');
  },
};
