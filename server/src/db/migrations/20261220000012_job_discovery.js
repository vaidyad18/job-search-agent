/**
 * Automated job discovery (M4): public Greenhouse / Lever / Ashby boards the user follows.
 *
 * job_sources          — one row per followed board (platform + board identifier; API URLs are built in code, never stored).
 * job_source_runs      — one row per discovery run of a source (history, health, overlap lock).
 * job_source_postings  — which board posting produced or matched which job: posting date, first/last seen, content
 *                        hash (skip unchanged postings) and why it matched the user's preferences.
 *
 * The existing jobs table is not changed: discovered jobs are ordinary Job Feed jobs (feed_status "new").
 * Times are ISO-8601 UTC strings, like the tasks tables. down() drops only these three tables; jobs created by
 * discovery stay (they are the user's Job Feed data).
 */
export async function up(knex) {
  await knex.schema.createTable('job_sources', (t) => {
    t.increments('id');
    t.string('platform', 16).notNullable(); // greenhouse | lever | ashby (validated in code)
    t.string('board_token', 100).notNullable(); // the board identifier (e.g. "stripe")
    t.string('region', 8).notNullable().defaultTo(''); // '' or 'eu' (Lever's EU site)
    t.string('company_name', 200).notNullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.string('last_run_at');
    t.string('last_success_at');
    t.text('last_error');
    t.string('last_error_at');
    t.integer('consecutive_failures').notNullable().defaultTo(0);
    t.integer('last_job_count');
    t.string('created_at').notNullable();
    t.string('updated_at').notNullable();
    t.unique(['platform', 'region', 'board_token'], { indexName: 'job_sources_board_unique' });
    t.index(['enabled'], 'job_sources_enabled_index');
  });

  await knex.schema.createTable('job_source_runs', (t) => {
    t.increments('id');
    t.integer('source_id').notNullable().references('id').inTable('job_sources').onDelete('CASCADE');
    t.integer('task_id'); // the background task that ran it (no FK: task history is pruned independently)
    t.string('trigger', 16).notNullable(); // scheduled | manual | retry
    t.string('status', 16).notNullable(); // running | succeeded | failed | interrupted
    t.string('started_at').notNullable();
    t.string('finished_at');
    t.integer('jobs_seen').notNullable().defaultTo(0);
    t.integer('jobs_matched').notNullable().defaultTo(0);
    t.integer('jobs_new').notNullable().defaultTo(0);
    t.integer('jobs_updated').notNullable().defaultTo(0);
    t.integer('jobs_unchanged').notNullable().defaultTo(0);
    t.integer('jobs_skipped').notNullable().defaultTo(0);
    t.text('error');
    t.index(['source_id', 'started_at'], 'job_source_runs_source_started_index');
    t.index(['status'], 'job_source_runs_status_index');
  });

  await knex.schema.createTable('job_source_postings', (t) => {
    t.increments('id');
    t.integer('source_id').notNullable().references('id').inTable('job_sources').onDelete('CASCADE');
    t.integer('job_id').notNullable().references('id').inTable('jobs').onDelete('CASCADE');
    t.string('external_id', 100).notNullable(); // the platform's posting id
    t.string('posted_at'); // only when the platform provides it
    t.string('first_seen_at').notNullable();
    t.string('last_seen_at').notNullable();
    t.string('content_hash', 64).notNullable();
    t.text('match_reasons').notNullable().defaultTo('[]'); // JSON list of strings
    t.unique(['source_id', 'external_id'], { indexName: 'job_source_postings_source_external_unique' });
    t.index(['job_id'], 'job_source_postings_job_index');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('job_source_postings');
  await knex.schema.dropTableIfExists('job_source_runs');
  await knex.schema.dropTableIfExists('job_sources');
}
