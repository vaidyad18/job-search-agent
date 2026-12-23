/**
 * M8.1 outreach timeline: which existing record owns each interaction, how it is labelled, and its logical rank.
 *
 * Every interaction is shown exactly once, from the one record that owns it:
 *   - email_messages (source 1): every Gmail send attempt and its outcome, one row per attempt (unique idempotency key).
 *   - outreach_events (source 2): drafting, editing, approval and the status changes you record on a message.
 *   - campaign_events (source 3): campaign-only facts (connection accepted, reply / not interested / closed actions).
 *   - email_replies (source 4, M8.3): messages reply detection found in a thread the app sent (confirmed, or awaiting
 *     your review; dismissed ones are not shown). A reply you recorded yourself is a different fact and is shown too.
 * Records that only mirror another source are never shown (listed in MIRRORS). Neither are internal or noisy events,
 * nor any payload field other than a note you typed.
 *
 * Rank orders entries that share a timestamp (to the second) by their logical stage, newest first: drafting and
 * approval 20 < send / marked sent 40 < connection accepted 50 < follow-up 60 < response or status mark 70 <
 * not interested 80 < closed 90. Within one stage of one source, the record id gives the real order (a draft edited
 * and approved again in the same second stays in that order), so steps that can repeat share a rank.
 */
export const SOURCES = { email: 1, outreach: 2, campaign: 3, reply: 4 };
export const SOURCE_PREFIX = { 1: 'email', 2: 'event', 3: 'campaign', 4: 'reply' };

/** outreach_events types shown, with their rank. Others are excluded (see MIRRORS and INTERNAL). */
export const OUTREACH_EVENT_RANK = {
  generated: 20,
  regenerated: 20,
  edited: 20,
  approved: 20,
  marked_sent_manually: 40,
  followup_sent: 60, // LinkedIn only: an email follow-up's send is owned by its email_messages row
  followup_completed: 60,
  followup_scheduled: 60, // M8.2: only when you scheduled it yourself (payload.source = 'you')
  followup_skipped: 60, // M8.2: only you skip (a reply closes follow-ups without an event)
  followup_reopened: 60, // M8.2
  marked_replied: 70,
  marked_no_response: 70,
  marked_unsuccessful: 70,
};
/** outreach_events types whose payload.note is a note you typed. */
export const OUTREACH_NOTE_TYPES = ['marked_sent_manually', 'marked_replied', 'marked_no_response', 'marked_unsuccessful'];

/** campaign_events shown, with their rank. */
export const CAMPAIGN_EVENT_RANK = { connection_accepted: 50, replied: 70, not_interested: 80, close: 90 };
/** campaign_events whose note is a note you typed (the others hold system text, some with an email address). */
export const CAMPAIGN_NOTE_EVENTS = ['replied', 'not_interested', 'close'];

/**
 * Mirrors: the same fact recorded twice. The owner is shown; the mirror never is.
 *   mirror                                              → owner
 *   outreach_events 'sent', 'send_failed', 'send_resolved' → email_messages row of that attempt
 *   outreach_events 'followup_sent' on an email outreach   → email_messages row of the follow-up
 *   campaign_events 'email_sent'                          → email_messages row
 *   campaign_events 'drafts_generated'                    → outreach_events 'generated'
 *   campaign_events 'reply_recorded' (sync of a reply)    → outreach_events 'marked_replied'
 *   outreach_events 'marked_replied' written by reply detection
 *     (payload.source = 'gmail', M8.3)                    → email_replies row of that reply
 *   campaign_events 'connection_sent'                     → outreach_events 'marked_sent_manually'
 *   campaign_events 'referral_sent'                       → outreach_events 'followup_sent' (LinkedIn)
 *   outreach_events 'marked_replied' / 'marked_unsuccessful' written by a campaign action
 *     (payload.source = 'campaign')                       → campaign_events 'replied' / 'not_interested'
 *   Records from before M8.1 have no payload.source: an untagged 'marked_replied' / 'marked_unsuccessful' is treated
 *     as a mirror when the same contact has the matching campaign event ('replied' / 'not_interested') for the same
 *     job's campaign. This is a relationship rule, not a time match.
 */
export const MIRRORS = {
  outreach: ['sent', 'send_failed', 'send_resolved'],
  campaign: ['email_sent', 'drafts_generated', 'reply_recorded', 'connection_sent', 'referral_sent'],
};
/** Internal or noisy: claim text, scheduling (a later milestone), drafting of follow-ups, skipped follow-ups. */
export const INTERNAL = {
  // M8.2: automatic scheduling (source 'app', or no source before M8.2), reschedules and snoozes are recorded but not shown.
  outreach: ['claim_dismissed', 'followup_drafted', 'followup_rescheduled', 'followup_snoozed'],
  campaign: ['referral_drafted'],
};

const NOTE_MAX = 280;
export const cleanNote = (v) => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return t.length > NOTE_MAX ? `${t.slice(0, NOTE_MAX - 1)}…` : t;
};

const followupNoun = (kind) => (kind === 'referral' ? 'Referral message' : 'Follow-up');

/** Map one raw read-model row to { type, label, outcome }. */
export function describe(row) {
  if (row.src === SOURCES.email) {
    const followup = row.fu_kind != null;
    const what = followup ? `${followupNoun(row.fu_kind)} email` : 'Email';
    const base = followup ? 'followup_email' : 'email';
    if (row.raw_status === 'sent') return { type: `${base}_sent`, label: `${what} sent`, outcome: row.resolved ? 'confirmed_by_you' : 'sent' };
    if (row.raw_status === 'failed') return { type: `${base}_send_failed`, label: `${what} not sent`, outcome: row.resolved ? 'marked_not_sent' : 'failed' };
    return { type: `${base}_send_unknown`, label: `${what}: outcome needs your check`, outcome: 'needs_check' };
  }
  if (row.src === SOURCES.reply) {
    // M8.3: a message found in a thread the app sent (email_replies). Confirmed replies, and those awaiting your review.
    if (row.raw_status === 'confirmed') return { type: 'reply_received', label: 'Reply received', outcome: 'replied' };
    const label = { auto_reply: 'Automatic reply received', bounce: 'Delivery failure reported', other_sender: 'Message from someone else in the thread' }[row.raw_type] || 'Possible reply';
    return { type: 'reply_needs_review', label: `${label}: needs your review`, outcome: 'needs_review' };
  }
  if (row.src === SOURCES.outreach) {
    const connection = row.message_type === 'linkedin_connection';
    switch (row.raw_type) {
      case 'generated':
        return { type: 'draft_created', label: connection ? 'Connection note drafted' : 'Draft created', outcome: 'draft' };
      case 'regenerated':
        return { type: 'draft_regenerated', label: 'Draft regenerated', outcome: 'draft' };
      case 'edited':
        return { type: 'draft_edited', label: 'Draft edited', outcome: 'draft' };
      case 'approved':
        return { type: 'approved', label: 'Message approved', outcome: 'approved' };
      case 'marked_sent_manually':
        return { type: 'marked_sent', label: connection ? 'Connection request sent' : 'Marked as sent', outcome: 'sent' };
      case 'followup_sent':
        return { type: 'followup_recorded', label: `${followupNoun(row.fu_kind)} sent`, outcome: 'sent' };
      case 'followup_completed':
        return { type: 'followup_recorded', label: `${followupNoun(row.fu_kind)} handled`, outcome: 'completed' };
      case 'followup_scheduled':
        return { type: 'followup_scheduled', label: `${followupNoun(row.fu_kind)} scheduled`, outcome: 'scheduled' };
      case 'followup_skipped':
        return { type: 'followup_skipped', label: `${followupNoun(row.fu_kind)} skipped`, outcome: 'skipped' };
      case 'followup_reopened':
        return { type: 'followup_reopened', label: `${followupNoun(row.fu_kind)} reopened`, outcome: 'reopened' };
      case 'marked_replied':
        return { type: 'response_recorded', label: 'Reply recorded', outcome: 'replied' };
      case 'marked_no_response':
        return { type: 'no_response_recorded', label: 'No response recorded', outcome: 'no_response' };
      case 'marked_unsuccessful':
        return { type: 'marked_unsuccessful', label: 'Marked unsuccessful', outcome: 'unsuccessful' };
      default:
        return null;
    }
  }
  switch (row.raw_type) {
    case 'connection_accepted':
      return { type: 'connection_accepted', label: 'Connection accepted', outcome: 'accepted' };
    case 'replied':
      return { type: 'response_recorded', label: 'Reply recorded', outcome: 'replied' };
    case 'not_interested':
      return { type: 'not_interested', label: 'Not interested', outcome: 'not_interested' };
    case 'close':
      return { type: 'closed', label: 'Outreach closed', outcome: 'closed' };
    default:
      return null;
  }
}
