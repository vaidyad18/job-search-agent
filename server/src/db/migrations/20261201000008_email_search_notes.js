/** Records what email discovery tried for each contact, so the UI can explain why an email is unavailable. */
export async function up(knex) {
  await knex.schema.alterTable('contacts', (t) => {
    t.text('email_search_note');
    t.timestamp('email_searched_at');
  });
}
export async function down(knex) {
  await knex.raw('ALTER TABLE contacts DROP COLUMN email_search_note');
  await knex.raw('ALTER TABLE contacts DROP COLUMN email_searched_at');
}
