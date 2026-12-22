/**
 * Job discovery intelligence (M5).
 *
 * job_matches  — the stored relevance score of each job against the current discovery preferences: score (0–100 or
 *                NULL when there is nothing to compare), quality label, coverage, and the full explanation (JSON).
 *                prefs_hash says which preferences (and scoring version) produced it; a row whose hash differs from
 *                the current one is stale and is recalculated. A row is deleted when a field that affects the score
 *                changes on its job (title, description, location, …), so edited jobs are rescored. Derived data only: dropping the table loses nothing the user entered.
 * job_source_postings.link_reason — why a board posting was linked to its job: created | url | posting_id | similar.
 *
 * The jobs table is not changed.
 */
export async function up(knex) {
  await knex.schema.createTable('job_matches', (t) => {
    t.integer('job_id').primary().references('id').inTable('jobs').onDelete('CASCADE');
    t.integer('score'); // 0–100, NULL = no preferences to compare against
    t.string('quality', 24).notNullable();
    t.float('coverage');
    t.text('details').notNullable(); // JSON: components, reasons, matched skills, gaps, mismatches
    t.string('prefs_hash', 64).notNullable();
    t.string('scored_at').notNullable();
    t.index(['score'], 'job_matches_score_index');
    t.index(['prefs_hash'], 'job_matches_prefs_hash_index');
  });
  await knex.schema.alterTable('job_source_postings', (t) => {
    t.string('link_reason', 16);
  });
}

export async function down(knex) {
  await knex.raw('ALTER TABLE job_source_postings DROP COLUMN link_reason');
  await knex.schema.dropTableIfExists('job_matches');
}
