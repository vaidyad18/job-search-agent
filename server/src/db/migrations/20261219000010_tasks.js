/**
 * Persistent background tasks (see server/src/tasks/).
 *
 * tasks      — one row per unit of work: what to run, when, its current state and lease.
 * task_runs  — one row per attempt (history): when it started/ended, how it ended, the error.
 *
 * Times are ISO-8601 UTC strings (e.g. 2026-12-19T10:00:00.000Z): they sort correctly as text and work with a fake
 * clock in tests. Nothing here references other tables, so it can be rolled back without touching user data.
 */
export async function up(knex) {
  await knex.schema.createTable('tasks', (t) => {
    t.increments('id');
    t.string('type').notNullable();
    t.text('payload').notNullable().defaultTo('{}'); // JSON
    t.string('status').notNullable().defaultTo('pending'); // pending | running | succeeded | failed | cancelled
    t.string('run_at').notNullable(); // due time
    t.integer('attempts').notNullable().defaultTo(0); // attempts started so far
    t.integer('max_attempts').notNullable().defaultTo(3);
    t.text('last_error');
    t.text('result'); // JSON, small summary from the handler
    t.string('dedupe_key'); // at most one pending/running task per key (see the partial index below)
    t.string('locked_by'); // worker id holding the lease
    t.string('lease_expires_at');
    t.string('created_at').notNullable();
    t.string('updated_at').notNullable();
    t.string('started_at'); // latest attempt
    t.string('completed_at');
    t.index(['status', 'run_at']);
    t.index(['type', 'created_at']);
  });
  // Partial unique index: SQLite supports WHERE on indexes; knex has no builder for it.
  await knex.raw("CREATE UNIQUE INDEX tasks_active_dedupe_key ON tasks (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running')");

  await knex.schema.createTable('task_runs', (t) => {
    t.increments('id');
    t.integer('task_id').notNullable().references('id').inTable('tasks').onDelete('CASCADE');
    t.integer('attempt').notNullable();
    t.string('worker_id');
    t.string('status').notNullable(); // running | succeeded | failed | interrupted
    t.text('error');
    t.string('started_at').notNullable();
    t.string('finished_at');
    t.integer('duration_ms');
    t.index(['task_id']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('task_runs');
  await knex.schema.dropTableIfExists('tasks');
}
