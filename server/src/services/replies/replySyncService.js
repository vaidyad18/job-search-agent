import { getDb } from '../../db/connection.js';
import { gmailService } from '../gmail/gmailService.js';
import { gmailThreadMetadata, isGmailId } from '../../integrations/google.js';
import { outreachRepository } from '../../repositories/outreachRepository.js';
import { followupRepository } from '../../repositories/followupRepository.js';
import { syncNextDue } from '../followups/followupRecording.js';
import { toDbTime, fromDbTime } from '../followups/schedule.js';
import { classifyMessage } from './replyMatching.js';
import { encodeCursor } from '../../schemas/timeline.js';
import { AppError, conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';

/**
 * M8.3 reply detection (optional gmail.metadata permission).
 *
 * Only the Gmail threads of emails this app sent are read, as metadata (never message text), and only when you ask:
 * "Check for replies", opening the dashboard or a contact when the last check is over 15 minutes old, or just before a
 * follow-up email is sent. There is no background job. A detected reply can mark a conversation replied and close its
 * open follow-ups; it never sends, drafts, generates or schedules anything. Uncertain messages wait for your review.
 *
 * One check at a time (a partial unique index on gmail_sync_runs). Each thread is recorded in its own transaction, and
 * a Gmail message id is stored once, so a repeated or overlapping check never adds a message or a status change twice.
 */
export const STALE_MS = 15 * 60_000;
export const COOLDOWN_MS = 60_000;
export const MAX_THREADS = 200;
export const WINDOW_DAYS = 90; // emails sent in the last 90 days
export const REPLIED_WINDOW_DAYS = 30; // conversations replied in the last 30 days are still checked for later replies
const RUN_TIMEOUT_MS = 10 * 60_000; // a "running" check older than this was interrupted
const KEEP_RUNS = 50;
const ABORT_CODES = ['GMAIL_RECONNECT_REQUIRED', 'READ_SCOPE_MISSING', 'GMAIL_RATE_LIMITED', 'GMAIL_UNAVAILABLE', 'GMAIL_READ_FAILED', 'GMAIL_NOT_CONNECTED'];
const db = () => getDb();
const iso = (t) => (t ? `${String(t).replace(' ', 'T')}Z` : null);
const safeCode = (err) => (ABORT_CODES.includes(err?.code) || err?.code === 'THREAD_NOT_FOUND' ? err.code : 'GMAIL_READ_FAILED');

async function detectionAvailable() {
  const s = await gmailService.status();
  if (!s.connected) return { available: false, reason: 'not_connected', account_email: null };
  if (!s.can_read_replies) return { available: false, reason: 'send_only', account_email: s.account_email };
  return { available: true, reason: null, account_email: s.account_email };
}

/**
 * A reply was confirmed (by its sender, or by you): the conversation becomes "replied" at the time the reply arrived,
 * and its open follow-ups close as "Closed by reply". Only from sent / no_response: a status you set since (replied,
 * unsuccessful) is never changed. Never creates, reschedules or reopens a follow-up. Runs inside the caller's transaction.
 */
async function markReplied(outreachId, receivedAt, replyId, trx) {
  const o = await trx('outreach').where({ id: outreachId }).first('id', 'status');
  if (!o || !['sent', 'no_response'].includes(o.status)) return false;
  await trx('outreach').where({ id: outreachId }).update({ status: 'replied', replied_at: receivedAt, updated_at: trx.fn.now() });
  await followupRepository.closeOpen(outreachId, 'skipped', trx, { reason: 'reply' });
  // Mirror of the email_replies row (which the timeline shows): recorded for the outreach's history, never shown.
  await outreachRepository.addEvent(outreachId, 'marked_replied', { source: 'gmail', reply_id: replyId }, trx);
  await syncNextDue(outreachId, trx);
  return true;
}

/**
 * Record one thread's messages. Returns { confirmed, review, newIds } for messages stored by THIS call (a message
 * already stored is left as it is: your earlier decision stands, and nothing is changed twice).
 */
async function recordThread({ outreachId, threadId, firstSentAt }, messages, accountEmail) {
  return db().transaction(async (trx) => {
    const o = await outreachRepository.findById(outreachId, trx);
    if (!o) return { confirmed: 0, review: 0, newIds: [] };
    const ids = messages.map((m) => m.id);
    const ours = await trx('email_messages').whereIn('gmail_message_id', ids.length ? ids : ['-']).pluck('gmail_message_id');
    const shared = (await trx('email_messages').where({ gmail_thread_id: threadId }).countDistinct({ n: 'outreach_id' }).first()).n > 1;
    const known = new Set(await trx('email_replies').whereIn('gmail_message_id', ids.length ? ids : ['-']).pluck('gmail_message_id'));
    const ctx = { accountEmail, ownMessageIds: new Set(ours), contactEmail: o.contact_email, firstSentAt: fromDbTime(firstSentAt)?.getTime(), sharedThread: shared };
    const out = { confirmed: 0, review: 0, newIds: [] };
    for (const m of [...messages].sort((a, b) => a.internalDate - b.internalDate)) {
      if (known.has(m.id)) continue;
      const c = classifyMessage(m, ctx);
      if (!c) continue;
      const receivedAt = toDbTime(new Date(c.received_at));
      const [id] = await trx('email_replies').insert({ outreach_id: outreachId, gmail_message_id: m.id, gmail_thread_id: threadId, from_email: c.from_email, received_at: receivedAt, kind: c.kind, status: c.status, match_reason: c.match_reason });
      known.add(m.id);
      out.newIds.push(id);
      if (c.status === 'confirmed') {
        out.confirmed += 1;
        await markReplied(outreachId, receivedAt, id, trx);
      } else out.review += 1;
    }
    await trx('outreach').where({ id: outreachId }).update({ reply_checked_at: trx.fn.now() });
    return out;
  });
}

/** The threads to check: sent emails with a thread id (newest 90 days), oldest-checked first, at most MAX_THREADS. */
async function threadsToCheck(limit = MAX_THREADS) {
  return db().raw(
    `SELECT o.id AS outreachId, e.gmail_thread_id AS threadId, MIN(e.sent_at) AS firstSentAt
     FROM email_messages e JOIN outreach o ON o.id = e.outreach_id
     WHERE e.status = 'sent' AND e.gmail_thread_id IS NOT NULL AND e.sent_at >= datetime('now', '-${WINDOW_DAYS} days')
       AND (o.status IN ('sent', 'no_response') OR (o.status = 'replied' AND o.replied_at >= datetime('now', '-${REPLIED_WINDOW_DAYS} days')))
     GROUP BY o.id, e.gmail_thread_id
     ORDER BY o.reply_checked_at IS NOT NULL, o.reply_checked_at, o.id
     LIMIT ?`,
    [limit]
  );
}

function runView(r) {
  if (!r) return null;
  return { id: r.id, trigger: r.trigger, status: r.status, started_at: iso(r.started_at), finished_at: iso(r.finished_at), threads_checked: r.threads_checked, replies_found: r.replies_found, needs_review: r.needs_review, error_code: r.error_code };
}

async function expireInterrupted() {
  await db()('gmail_sync_runs')
    .where({ status: 'running' })
    .where('started_at', '<', toDbTime(new Date(Date.now() - RUN_TIMEOUT_MS)))
    .update({ status: 'failed', error_code: 'INTERRUPTED', finished_at: toDbTime(new Date()) });
}

export const replySyncService = {
  async status() {
    const avail = await detectionAvailable();
    const [last, lastOk, pending] = await Promise.all([
      db()('gmail_sync_runs').whereNot({ trigger: 'pre_send' }).orderBy('id', 'desc').first(),
      db()('gmail_sync_runs').whereIn('status', ['ok', 'partial']).orderBy('finished_at', 'desc').first('finished_at'),
      db()('email_replies as r').join('outreach as o', 'o.id', 'r.outreach_id').join('contacts as k', 'k.id', 'o.contact_id').where('r.status', 'needs_review').whereNot('k.review_status', 'rejected').count({ n: '*' }).first(),
    ]);
    return { available: avail.available, reason: avail.reason, last_run: runView(last), last_success_at: iso(lastOk?.finished_at), pending_review: Number(pending.n) };
  },

  /**
   * One check. trigger 'manual' (your button: refused for a minute after the last check) or 'on_open' (only if the last
   * successful check is over 15 minutes old; otherwise nothing happens). Returns { ran, reason?, run? }.
   */
  async sync({ trigger = 'manual' } = {}) {
    const avail = await detectionAvailable();
    if (!avail.available) {
      if (trigger === 'on_open') return { ran: false, reason: avail.reason };
      throw new AppError(400, avail.reason === 'not_connected' ? 'Gmail isn’t connected' : 'Reply detection is off: Gmail is connected with send-only permission', { code: avail.reason === 'not_connected' ? 'GMAIL_NOT_CONNECTED' : 'READ_SCOPE_MISSING' });
    }
    await expireInterrupted();
    // An interrupted check never finished, so it doesn't start the cooldown.
    const last = await db()('gmail_sync_runs').whereNot({ trigger: 'pre_send' }).where((w) => w.whereNull('error_code').orWhereNot('error_code', 'INTERRUPTED')).orderBy('id', 'desc').first();
    if (last?.status === 'running') {
      if (trigger === 'on_open') return { ran: false, reason: 'running' };
      throw conflict('A check for replies is already running', { code: 'SYNC_RUNNING' });
    }
    if (trigger === 'on_open') {
      const ok = await db()('gmail_sync_runs').whereIn('status', ['ok', 'partial']).orderBy('finished_at', 'desc').first('finished_at');
      if (ok && Date.now() - fromDbTime(ok.finished_at).getTime() < STALE_MS) return { ran: false, reason: 'fresh' };
    } else if (last?.finished_at && Date.now() - fromDbTime(last.finished_at).getTime() < COOLDOWN_MS) {
      throw new AppError(429, 'Replies were just checked. Try again in a minute.', { code: 'SYNC_COOLDOWN' });
    }

    let runId;
    try {
      [runId] = await db()('gmail_sync_runs').insert({ trigger, status: 'running', started_at: toDbTime(new Date()) });
    } catch (err) {
      if (!String(err.code).startsWith('SQLITE_CONSTRAINT')) throw err;
      if (trigger === 'on_open') return { ran: false, reason: 'running' };
      throw conflict('A check for replies is already running', { code: 'SYNC_RUNNING' });
    }

    const counts = { threads_checked: 0, replies_found: 0, needs_review: 0 };
    let errorCode = null;
    try {
      const token = await gmailService.getAccessToken();
      for (const t of await threadsToCheck()) {
        let messages;
        try {
          messages = await gmailThreadMetadata(token, t.threadId);
        } catch (err) {
          if (err.code === 'THREAD_NOT_FOUND') {
            // Deleted from Gmail: nothing to read. Mark it checked so it doesn't hold up the others.
            await db()('outreach').where({ id: t.outreachId }).update({ reply_checked_at: db().fn.now() });
            counts.threads_checked += 1;
            continue;
          }
          throw err;
        }
        const r = await recordThread(t, messages, avail.account_email);
        counts.threads_checked += 1;
        counts.replies_found += r.confirmed;
        counts.needs_review += r.review;
      }
    } catch (err) {
      errorCode = safeCode(err);
      logger.warn({ code: errorCode }, 'Reply check stopped'); // the code only: never a header, address or token
    }
    const status = !errorCode ? 'ok' : counts.threads_checked > 0 ? 'partial' : 'failed';
    await db()('gmail_sync_runs').where({ id: runId }).update({ ...counts, status, error_code: errorCode, finished_at: toDbTime(new Date()) });
    const old = await db()('gmail_sync_runs').orderBy('id', 'desc').offset(KEEP_RUNS).pluck('id');
    if (old.length) await db()('gmail_sync_runs').whereIn('id', old).del();
    return { ran: true, run: runView(await db()('gmail_sync_runs').where({ id: runId }).first()) };
  },

  /**
   * Just before a follow-up email is sent (M8.3): check its thread. Blocks the send (409, nothing reserved or sent) if
   * this check found a new message from the thread, or a message there still waits for your review. It can only stop a
   * send, never start one. Skipped when reply detection is off or the thread id is unknown. If Gmail can't be read
   * (other than a revoked connection, which the send would hit too), the send goes ahead as before M8.3.
   */
  async preSendCheck(outreachId, threadId) {
    if (!isGmailId(threadId)) return { checked: false };
    const avail = await detectionAvailable();
    if (!avail.available) return { checked: false };
    const first = await db()('email_messages').where({ outreach_id: outreachId, gmail_thread_id: threadId, status: 'sent' }).min({ t: 'sent_at' }).first();
    let r = { confirmed: 0, review: 0 };
    let errorCode = null;
    try {
      const messages = await gmailThreadMetadata(await gmailService.getAccessToken(), threadId);
      r = await recordThread({ outreachId, threadId, firstSentAt: first?.t }, messages, avail.account_email);
    } catch (err) {
      errorCode = safeCode(err);
      if (errorCode === 'GMAIL_RECONNECT_REQUIRED') throw err;
    }
    await db()('gmail_sync_runs').insert({ trigger: 'pre_send', status: errorCode ? 'failed' : 'ok', started_at: toDbTime(new Date()), finished_at: toDbTime(new Date()), threads_checked: errorCode ? 0 : 1, replies_found: r.confirmed, needs_review: r.review, error_code: errorCode });
    if (r.confirmed) throw conflict('They replied, so this follow-up was not sent. Their reply closed the follow-up.', { code: 'REPLY_DETECTED' });
    // A message awaiting review that arrived after your last email: you may be about to follow up on an answer.
    const lastSent = await db()('email_messages').where({ outreach_id: outreachId, status: 'sent' }).max({ t: 'sent_at' }).first();
    const pending = await db()('email_replies').where({ outreach_id: outreachId, status: 'needs_review' }).where('received_at', '>=', lastSent?.t ?? '0').first('id');
    if (r.review || pending) throw conflict('A message in this thread needs your review before a follow-up can be sent. Nothing was sent.', { code: 'REPLY_NEEDS_REVIEW' });
    return { checked: !errorCode };
  },

  /** Your decision: this message is their reply. Repeating it changes nothing. */
  async confirm(id) {
    await db().transaction(async (trx) => {
      const r = await trx('email_replies').where({ id }).first();
      if (!r) throw notFound('Reply');
      if (r.status === 'confirmed') return;
      await trx('email_replies').where({ id }).update({ status: 'confirmed', reviewed_at: trx.fn.now(), updated_at: trx.fn.now() });
      await markReplied(r.outreach_id, r.received_at, id, trx);
    });
    return this.get(id);
  },

  /** Your decision: not a reply. A confirmed reply can't be dismissed (change the conversation's status instead). */
  async dismiss(id) {
    const r = await db()('email_replies').where({ id }).first();
    if (!r) throw notFound('Reply');
    if (r.status === 'confirmed') throw conflict('This reply is confirmed. To undo it, change the conversation’s status.', { code: 'REPLY_CONFIRMED' });
    if (r.status === 'needs_review') await db()('email_replies').where({ id }).update({ status: 'dismissed', reviewed_at: db().fn.now(), updated_at: db().fn.now() });
    return this.get(id);
  },

  async get(id) {
    const row = await listQuery().where('r.id', id).first();
    if (!row) throw notFound('Reply');
    return toItem(row);
  },

  /** Newest first. status: needs_review | confirmed | dismissed (default: needs_review and confirmed). */
  async list({ status, contact_id, outreach_id, cursor, limit = 25 }) {
    const q = listQuery();
    if (status) q.where('r.status', status);
    else q.whereIn('r.status', ['needs_review', 'confirmed']);
    if (status === 'needs_review' && !contact_id) q.whereNot('k.review_status', 'rejected'); // rejected people aren't in your to-do list
    if (contact_id) q.where('o.contact_id', contact_id);
    if (outreach_id) q.where('r.outreach_id', outreach_id);
    if (cursor) q.where((w) => w.where('r.received_at', '<', cursor.t).orWhere((x) => x.where('r.received_at', cursor.t).where('r.id', '<', cursor.i)));
    const rows = await q.orderBy('r.received_at', 'desc').orderBy('r.id', 'desc').limit(limit + 1);
    const more = rows.length > limit;
    const shown = more ? rows.slice(0, limit) : rows;
    const last = shown.at(-1);
    return { items: shown.map(toItem), next_cursor: more && last ? encodeCursor({ t: last.received_at, r: 0, s: 4, i: last.id }) : null };
  },
};

function listQuery() {
  return db()('email_replies as r')
    .join('outreach as o', 'o.id', 'r.outreach_id')
    .join('contacts as k', 'k.id', 'o.contact_id')
    .join('jobs as j', 'j.id', 'o.job_id')
    .join('companies as c', 'c.id', 'j.company_id')
    .select('r.id', 'r.outreach_id', 'r.gmail_thread_id', 'r.from_email', 'r.received_at', 'r.kind', 'r.status', 'r.match_reason', 'r.reviewed_at', 'o.contact_id', 'o.status as outreach_status', 'k.full_name as contact_name', 'j.id as job_id', 'j.title as job_title', 'c.name as company_name');
}

/** Listed fields only: no Gmail message id, subject, header or message text (none of which are stored anyway). */
function toItem(r) {
  return {
    id: r.id,
    outreach_id: r.outreach_id,
    contact_id: r.contact_id,
    contact_name: r.contact_name,
    company: r.company_name,
    job: { id: r.job_id, title: r.job_title },
    kind: r.kind,
    status: r.status,
    match_reason: r.match_reason,
    from_email: r.from_email,
    received_at: iso(r.received_at),
    reviewed_at: iso(r.reviewed_at),
    outreach_status: r.outreach_status,
    gmail_thread_id: r.gmail_thread_id,
  };
}

export const __test = { recordThread, threadsToCheck, markReplied };
