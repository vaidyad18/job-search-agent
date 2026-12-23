/**
 * M8.2: the moment a follow-up is due. `due_at` is UTC ("YYYY-MM-DD HH:MM:SS"); existing rows are backfilled to 09:00
 * local time (the server's time zone) on their `due_date`. `due_date` stays, as the calendar day of `due_at`.
 * Reversible: rolling back drops only the new column and its index; every follow-up and its due_date are kept.
 */
export async function up(knex) {
  await knex.schema.alterTable('followups', (t) => t.timestamp('due_at'));
  await knex.raw(`UPDATE followups SET due_at = datetime(due_date || ' 09:00:00', 'utc') WHERE due_at IS NULL`);
  await knex.schema.alterTable('followups', (t) => t.index(['status', 'due_at'], 'followups_status_due_at'));
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS followups_status_due_at');
  await knex.raw('ALTER TABLE followups DROP COLUMN due_at');
}
