import { getDb } from '../db/connection.js';
import { SOURCES, OUTREACH_EVENT_RANK, OUTREACH_NOTE_TYPES, CAMPAIGN_EVENT_RANK, CAMPAIGN_NOTE_EVENTS } from '../services/timeline/interactionTypes.js';

/**
 * M8.1 timeline read model: one UNION ALL over the records that own each interaction (see interactionTypes.js), with
 * keyset pagination on (occurred_at, rank, source, id), newest first. Only sort keys, ids, statuses and typed notes are
 * selected: never a body, subject, recipient, error, Gmail id or other payload field.
 */
const caseRank = (col, ranks) => `CASE ${col} ${Object.entries(ranks).map(([k, r]) => `WHEN '${k}' THEN ${r}`).join(' ')} END`;
const inList = (values) => values.map((v) => `'${v}'`).join(', ');

// The campaign of an outreach's job that this contact is part of (campaigns are one per job).
const CAMPAIGN_OF_OUTREACH = `(SELECT ca.id FROM campaigns ca JOIN campaign_contacts cc ON cc.campaign_id = ca.id WHERE ca.job_id = o.job_id AND cc.contact_id = o.contact_id)`;
// Pre-M8.1 records have no payload.source: an untagged reply / unsuccessful mark is a mirror when this contact has the
// matching campaign event in the same job's campaign (a relationship rule; no time matching).
const CAMPAIGN_MIRROR_EXISTS = `EXISTS (SELECT 1 FROM campaign_events ce2 JOIN campaign_contacts cc2 ON cc2.id = ce2.campaign_contact_id JOIN campaigns ca2 ON ca2.id = cc2.campaign_id
  WHERE ca2.job_id = o.job_id AND cc2.contact_id = o.contact_id AND ce2.event = CASE oe.event_type WHEN 'marked_replied' THEN 'replied' ELSE 'not_interested' END)`;

/** filter: { contactId?, jobId?, campaignId? } (campaignId also needs the campaign's jobId). */
function branches({ contactId, jobId, campaignId }) {
  const oWhere = [];
  const oBind = [];
  const cWhere = [];
  const cBind = [];
  if (contactId) {
    oWhere.push('o.contact_id = ?');
    oBind.push(contactId);
    cWhere.push('cc.contact_id = ?');
    cBind.push(contactId);
  }
  if (jobId) {
    oWhere.push('o.job_id = ?');
    oBind.push(jobId);
    cWhere.push('ca.job_id = ?');
    cBind.push(jobId);
  }
  if (campaignId) {
    oWhere.push('EXISTS (SELECT 1 FROM campaign_contacts x WHERE x.campaign_id = ? AND x.contact_id = o.contact_id)');
    oBind.push(campaignId);
    cWhere.push('ca.id = ?');
    cBind.push(campaignId);
  }
  const and = (w) => (w.length ? ` AND ${w.join(' AND ')}` : '');

  const email = `SELECT em.created_at AS occurred_at, CASE WHEN em.followup_id IS NULL THEN 40 ELSE 60 END AS rnk, ${SOURCES.email} AS src, em.id AS src_id,
      'email' AS raw_type, em.status AS raw_status,
      (SELECT f.kind FROM followups f WHERE f.id = em.followup_id) AS fu_kind,
      EXISTS (SELECT 1 FROM outreach_events r WHERE r.outreach_id = em.outreach_id AND r.event_type = 'send_resolved' AND json_extract(r.payload, '$.email_id') = em.id) AS resolved,
      o.contact_id AS contact_id, o.job_id AS job_id, o.id AS outreach_id, ${CAMPAIGN_OF_OUTREACH} AS campaign_id, o.channel AS channel, o.message_type AS message_type, NULL AS note
    FROM email_messages em JOIN outreach o ON o.id = em.outreach_id
    WHERE 1 = 1${and(oWhere)}`;

  const outreach = `SELECT oe.created_at, ${caseRank('oe.event_type', OUTREACH_EVENT_RANK)}, ${SOURCES.outreach}, oe.id,
      oe.event_type, NULL,
      CASE WHEN oe.event_type IN ('followup_sent', 'followup_completed', 'followup_scheduled', 'followup_skipped', 'followup_reopened') THEN (SELECT f.kind FROM followups f WHERE f.id = json_extract(oe.payload, '$.followup_id')) END,
      0,
      o.contact_id, o.job_id, o.id, ${CAMPAIGN_OF_OUTREACH}, o.channel, o.message_type,
      CASE WHEN oe.event_type IN (${inList(OUTREACH_NOTE_TYPES)}) THEN json_extract(oe.payload, '$.note') END
    FROM outreach_events oe JOIN outreach o ON o.id = oe.outreach_id
    WHERE oe.event_type IN (${inList(Object.keys(OUTREACH_EVENT_RANK))})
      AND NOT (oe.event_type = 'followup_sent' AND o.channel = 'email')
      AND NOT (oe.event_type = 'followup_scheduled' AND COALESCE(json_extract(oe.payload, '$.source'), '') <> 'you')
      AND NOT (oe.event_type = 'marked_replied' AND COALESCE(json_extract(oe.payload, '$.source'), '') = 'gmail')
      AND NOT (oe.event_type IN ('marked_replied', 'marked_unsuccessful') AND (
        COALESCE(json_extract(oe.payload, '$.source'), '') = 'campaign'
        OR (json_extract(oe.payload, '$.source') IS NULL AND ${CAMPAIGN_MIRROR_EXISTS})))${and(oWhere)}`;

  const campaign = `SELECT ce.created_at, ${caseRank('ce.event', CAMPAIGN_EVENT_RANK)}, ${SOURCES.campaign}, ce.id,
      ce.event, NULL, NULL, 0,
      cc.contact_id, ca.job_id, NULL, ca.id, CASE ce.event WHEN 'connection_accepted' THEN 'linkedin' END, NULL,
      CASE WHEN ce.event IN (${inList(CAMPAIGN_NOTE_EVENTS)}) THEN ce.note END
    FROM campaign_events ce JOIN campaign_contacts cc ON cc.id = ce.campaign_contact_id JOIN campaigns ca ON ca.id = cc.campaign_id
    WHERE ce.event IN (${inList(Object.keys(CAMPAIGN_EVENT_RANK))})${and(cWhere)}`;

  // M8.3: messages reply detection found (never the sender's address, subject or Gmail ids: only kind and status).
  const replies = `SELECT er.received_at, 70, ${SOURCES.reply}, er.id,
      er.kind, er.status, NULL, 0,
      o.contact_id, o.job_id, o.id, ${CAMPAIGN_OF_OUTREACH}, o.channel, o.message_type, NULL
    FROM email_replies er JOIN outreach o ON o.id = er.outreach_id
    WHERE er.status IN ('confirmed', 'needs_review')${and(oWhere)}`;

  return { sql: `${email}\n UNION ALL\n ${outreach}\n UNION ALL\n ${campaign}\n UNION ALL\n ${replies}`, bindings: [...oBind, ...oBind, ...cBind, ...oBind] };
}

export const timelineRepository = {
  /** One page, newest first. `after` is a decoded cursor { t, r, s, i }. Returns raw rows with job title and company. */
  async page(filter, { after = null, limit = 25 } = {}, db = getDb()) {
    const { sql, bindings } = branches(filter);
    const where = [];
    const bind = [...bindings];
    if (after) {
      where.push('(t.occurred_at < ? OR (t.occurred_at = ? AND (t.rnk < ? OR (t.rnk = ? AND (t.src < ? OR (t.src = ? AND t.src_id < ?))))))');
      bind.push(after.t, after.t, after.r, after.r, after.s, after.s, after.i);
    }
    bind.push(limit);
    return db.raw(
      `SELECT t.*, j.title AS job_title, co.name AS company_name
       FROM (${sql}) t JOIN jobs j ON j.id = t.job_id JOIN companies co ON co.id = j.company_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY t.occurred_at DESC, t.rnk DESC, t.src DESC, t.src_id DESC
       LIMIT ?`,
      bind
    );
  },

  /** The jobs this contact has outreach or a campaign place for, with per-channel status and campaign state. */
  async contactJobs(contactId, db = getDb()) {
    const outreach = await db('outreach as o').join('jobs as j', 'j.id', 'o.job_id').join('companies as co', 'co.id', 'j.company_id').where('o.contact_id', contactId).select('o.job_id', 'o.channel', 'o.status', 'j.title as job_title', 'co.name as company_name');
    const campaigns = await db('campaign_contacts as cc').join('campaigns as ca', 'ca.id', 'cc.campaign_id').join('jobs as j', 'j.id', 'ca.job_id').join('companies as co', 'co.id', 'j.company_id').where('cc.contact_id', contactId).select('ca.job_id', 'ca.id as campaign_id', 'cc.state', 'j.title as job_title', 'co.name as company_name');
    return { outreach, campaigns };
  },
};
