/**
 * Richer job extraction fields + per-field provenance, and contact discovery metadata.
 * New contact columns are plain strings validated in code (no CHECK constraints) so the
 * contacts table never has to be rebuilt (rebuilding a parent table in SQLite risks cascading deletes).
 */
export async function up(knex) {
  await knex.schema.alterTable('jobs', (t) => {
    t.text('original_description'); // the JD exactly as extracted/pasted, kept for reference
    t.json('responsibilities').notNullable().defaultTo('[]');
    t.json('qualifications').notNullable().defaultTo('[]');
    t.json('education_requirements').notNullable().defaultTo('[]');
    t.json('tech_stack').notNullable().defaultTo('[]');
    t.json('key_requirements').notNullable().defaultTo('[]');
    t.json('benefits').notNullable().defaultTo('[]');
    t.json('hiring_contacts').notNullable().defaultTo('[]'); // [{name,title,email,linkedin_url}] only if explicitly in the JD
    t.string('seniority_level');
    t.string('job_category');
    t.decimal('salary_min', 14, 2);
    t.decimal('salary_max', 14, 2);
    t.string('salary_currency', 8);
    t.string('salary_period', 10); // year | month | hour
    t.json('field_meta'); // { field: { status: explicit|inferred|not_found, confidence: 0..1, source } }
  });
  await knex.raw('UPDATE jobs SET original_description = description WHERE original_description IS NULL');

  await knex.schema.alterTable('contacts', (t) => {
    t.string('role_level'); // fine-grained role (see services/contacts/roles.js)
    t.string('location');
    // Email-specific status: verified_public | public_unverified | inferred | user_confirmed | none
    t.string('email_status').notNullable().defaultTo('none');
    t.string('email_source_url');
    t.float('confidence_score');
    t.timestamp('last_discovered_at');
  });
  await knex.raw(`UPDATE contacts SET email_status = CASE
      WHEN email IS NULL THEN 'none'
      WHEN verification_status = 'verified_public' THEN 'verified_public'
      WHEN verification_status = 'user_provided' THEN 'user_confirmed'
      WHEN verification_status = 'inferred' THEN 'inferred'
      ELSE 'public_unverified' END`);
  await knex.schema.alterTable('contacts', (t) => t.index(['company_id', 'role_level']));
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS contacts_company_id_role_level_index');
  for (const c of ['role_level', 'location', 'email_status', 'email_source_url', 'confidence_score', 'last_discovered_at']) await knex.raw(`ALTER TABLE contacts DROP COLUMN ${c}`);
  for (const c of ['original_description', 'responsibilities', 'qualifications', 'education_requirements', 'tech_stack', 'key_requirements', 'benefits', 'hiring_contacts', 'seniority_level', 'job_category', 'salary_min', 'salary_max', 'salary_currency', 'salary_period', 'field_meta'])
    await knex.raw(`ALTER TABLE jobs DROP COLUMN ${c}`);
}
