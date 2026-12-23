/**
 * M8.3 reply tracking (optional Gmail metadata permission).
 *
 * email_replies: one row per message found in a Gmail thread this app sent that isn't ours. Only what reply tracking
 *   needs is stored: Gmail ids, the sender's address, when it arrived, how it was classified and your decision. Never
 *   the subject, body, snippet or other headers. gmail_message_id is unique, so checking a thread again never adds a
 *   message twice.
 * gmail_sync_runs: each reply check (manual, on opening a page, or before a follow-up send) with counts and a safe error
 *   code (never Gmail's message text). One check at a time: a partial unique index allows a single "running" row.
 * outreach.reply_checked_at: when this conversation's thread was last checked (oldest first next time).
 */
export async function up(knex) {
  await knex.schema.createTable('email_replies', (t) => {
    t.increments('id');
    t.integer('outreach_id').notNullable().references('id').inTable('outreach').onDelete('CASCADE');
    t.string('gmail_message_id').notNullable().unique();
    t.string('gmail_thread_id').notNullable();
    t.string('from_email'); // lower-cased; null if the header had no address
    t.timestamp('received_at').notNullable(); // UTC, from Gmail's internalDate
    t.string('kind').notNullable(); // reply | other_sender | auto_reply | bounce
    t.string('status').notNullable(); // confirmed | needs_review | dismissed
    t.string('match_reason').notNullable(); // e.g. sender_matches_contact, different_sender, auto_submitted
    t.timestamp('reviewed_at'); // when you confirmed or dismissed it
    t.timestamps(true, true);
    t.index(['outreach_id', 'received_at'], 'email_replies_outreach_received');
    t.index(['status'], 'email_replies_status');
  });

  await knex.schema.createTable('gmail_sync_runs', (t) => {
    t.increments('id');
    t.string('trigger').notNullable(); // manual | on_open | pre_send
    t.string('status').notNullable(); // running | ok | partial | failed
    t.timestamp('started_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('finished_at');
    t.integer('threads_checked').notNullable().defaultTo(0);
    t.integer('replies_found').notNullable().defaultTo(0);
    t.integer('needs_review').notNullable().defaultTo(0);
    t.string('error_code');
  });
  await knex.raw("CREATE UNIQUE INDEX gmail_sync_runs_one_running ON gmail_sync_runs (status) WHERE status = 'running'");

  await knex.schema.alterTable('outreach', (t) => t.timestamp('reply_checked_at'));
}

export async function down(knex) {
  await knex.raw('ALTER TABLE outreach DROP COLUMN reply_checked_at');
  await knex.raw('DROP INDEX IF EXISTS gmail_sync_runs_one_running');
  await knex.schema.dropTableIfExists('gmail_sync_runs');
  await knex.schema.dropTableIfExists('email_replies');
}
