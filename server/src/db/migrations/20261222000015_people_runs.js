/**
 * M7.2 — Background people-discovery runs. Additive only.
 *
 *  - people_search_runs: one row per discovery run for a job, background (an M3 task, linked by task_id; its attempts
 *    are in task_runs) or interactive (the compatibility endpoint POST /api/jobs/:id/discover). A partial unique index
 *    allows at most one active (queued or running) run per job.
 *  - job_contacts.link_source: how a contact came to be linked to a job ("discovery" or "manual"), so the per-job cap
 *    of 25 counts discovery-linked contacts only. Existing links are backfilled: "manual" when the contact's only
 *    sources are manual, otherwise "discovery" (the conservative choice for the cap).
 *
 * Times are ISO-8601 UTC strings, like the tasks tables, so a test clock works.
 */
export async function up(knex) {
  await knex.schema.createTable('people_search_runs', (t) => {
    t.increments('id');
    t.integer('job_id').notNullable().references('id').inTable('jobs').onDelete('CASCADE');
    t.integer('task_id').references('id').inTable('tasks').onDelete('SET NULL'); // background runs only
    t.string('trigger').notNullable(); // background | interactive
    t.string('status').notNullable().defaultTo('queued'); // queued | running | succeeded | failed | cancelled
    t.text('options').notNullable().defaultTo('{}'); // JSON: { sources, include_excluded }
    t.text('source_progress').notNullable().defaultTo('[]'); // JSON: [{ source, label, status, found, created, linked, notes }]
    t.integer('attempt').notNullable().defaultTo(0);
    t.integer('contacts_created').notNullable().defaultTo(0);
    t.integer('contacts_linked').notNullable().defaultTo(0); // newly linked to the job by this run
    t.integer('skipped_rejected').notNullable().defaultTo(0);
    t.integer('skipped_suppressed').notNullable().defaultTo(0);
    t.integer('skipped_cap').notNullable().defaultTo(0);
    t.boolean('cap_reached').notNullable().defaultTo(false);
    t.text('error');
    t.string('cancel_requested_at');
    t.string('created_at').notNullable();
    t.string('updated_at').notNullable();
    t.string('started_at');
    t.string('finished_at');
    t.index(['job_id', 'id']);
    t.index(['task_id']);
  });
  await knex.raw("CREATE UNIQUE INDEX people_search_runs_one_active_per_job ON people_search_runs (job_id) WHERE status IN ('queued', 'running')");

  await knex.schema.alterTable('job_contacts', (t) => {
    t.string('link_source'); // discovery | manual
  });
  await knex.raw(`UPDATE job_contacts SET link_source = CASE
      WHEN EXISTS (SELECT 1 FROM contact_sources s WHERE s.contact_id = job_contacts.contact_id AND s.source_type <> 'manual') THEN 'discovery'
      WHEN EXISTS (SELECT 1 FROM contact_sources s WHERE s.contact_id = job_contacts.contact_id) THEN 'manual'
      ELSE 'discovery' END`);
}

export async function down(knex) {
  await knex.raw('ALTER TABLE job_contacts DROP COLUMN link_source');
  await knex.schema.dropTableIfExists('people_search_runs');
}
