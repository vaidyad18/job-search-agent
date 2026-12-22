/**
 * Job Feed (M2): one column on the existing jobs table, no new table and no copied job rows.
 * feed_status: new | saved | dismissed (validated in code, no CHECK constraint, so the table is never rebuilt).
 * Every job that exists before this migration was added through "Add job" and is already tracked (it has an
 * application), so the column defaults to "saved" for existing rows and for any insert that does not set it; the feed
 * sets "new" explicitly. "Date discovered" is the existing created_at column.
 */
export async function up(knex) {
  await knex.schema.alterTable('jobs', (t) => {
    t.string('feed_status', 16).notNullable().defaultTo('saved');
  });
  await knex.schema.alterTable('jobs', (t) => {
    t.index(['feed_status', 'created_at'], 'jobs_feed_status_created_at_index');
    t.index(['created_at'], 'jobs_created_at_index');
    t.index(['workplace_type'], 'jobs_workplace_type_index');
    t.index(['employment_type'], 'jobs_employment_type_index');
  });
}

export async function down(knex) {
  for (const i of ['jobs_feed_status_created_at_index', 'jobs_created_at_index', 'jobs_workplace_type_index', 'jobs_employment_type_index']) await knex.raw(`DROP INDEX IF EXISTS ${i}`);
  await knex.raw('ALTER TABLE jobs DROP COLUMN feed_status');
}
