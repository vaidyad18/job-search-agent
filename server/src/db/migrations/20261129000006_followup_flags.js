// Follow-up drafts get the same fact-check as outreach; dismissed flags are stored per follow-up.
export async function up(knex) {
  await knex.schema.alterTable('followups', (t) => {
    t.json('dismissed_flags').notNullable().defaultTo('[]');
    t.string('skip_reason');
  });
}

export async function down(knex) {
  // Native DROP COLUMN (SQLite ≥ 3.35). knex's dropColumn rebuilds the table, which fails with FK references.
  await knex.raw('ALTER TABLE followups DROP COLUMN dismissed_flags');
  await knex.raw('ALTER TABLE followups DROP COLUMN skip_reason');
}
