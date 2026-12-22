/**
 * M7.4 — Company and team targeting. Additive only.
 *
 *  - job_people_targets: one row per job (unique job_id, deleted with the job). Two separate halves:
 *      suggested_* — what the deterministic extractor found in the job (each list item carries its evidence: the exact
 *                    text, where it came from, and whether it was stated or inferred). Refreshing suggestions rewrites
 *                    only these columns.
 *      the user columns (teams, departments, roles, locations, location_mode, include_*) — your edits. NULL means "not
 *                    edited: use the suggestion (or the default)". A refresh never touches them.
 *    suggestions_hash records which job content the suggestions were computed from, so they are refreshed when the job
 *    changes.
 *  - people_search_runs.targeting_snapshot: the effective targeting a run uses, copied when the run is created, so
 *    editing targeting affects future runs only.
 *
 * Times are ISO-8601 UTC strings, like the M7.2 tables.
 */
const MODES = ['filter', 'signal', 'any'];

export async function up(knex) {
  await knex.schema.createTable('job_people_targets', (t) => {
    t.increments('id');
    t.integer('job_id').notNullable().unique().references('id').inTable('jobs').onDelete('CASCADE');
    // Suggestions (JSON lists of { name, explicit, source, evidence, ... })
    t.text('suggested_teams').notNullable().defaultTo('[]');
    t.text('suggested_departments').notNullable().defaultTo('[]');
    t.text('suggested_roles').notNullable().defaultTo('[]');
    t.text('suggested_locations').notNullable().defaultTo('[]');
    t.string('suggested_location_mode').notNullable().defaultTo('any').checkIn(MODES);
    t.text('suggested_location_mode_reason');
    t.text('suggested_work_mode'); // JSON { value, explicit, source, evidence } or null
    t.text('suggested_seniority'); // JSON { value, explicit, source, evidence } or null
    t.text('suggestion_notes').notNullable().defaultTo('[]'); // JSON: ambiguities and what was not found
    t.integer('suggestions_version').notNullable().defaultTo(1);
    t.string('suggestions_hash');
    t.string('suggested_at');
    // Your edits (NULL = not edited)
    t.text('teams');
    t.text('departments');
    t.text('roles');
    t.text('locations');
    t.string('location_mode').checkIn(MODES); // NULL allowed (not edited)
    t.boolean('include_recruiters');
    t.boolean('include_hr_generalists');
    t.boolean('include_executives');
    t.string('user_updated_at');
    t.string('created_at').notNullable();
    t.string('updated_at').notNullable();
  });
  await knex.schema.alterTable('people_search_runs', (t) => {
    t.text('targeting_snapshot'); // JSON; NULL for runs created before M7.4 (they use the original queries)
  });
}

export async function down(knex) {
  await knex.raw('ALTER TABLE people_search_runs DROP COLUMN targeting_snapshot');
  await knex.schema.dropTableIfExists('job_people_targets');
}
