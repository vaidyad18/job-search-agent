import { VERIFICATION_STATUSES, REVIEW_STATUSES, ROLE_CATEGORIES, CONTACT_SOURCE_TYPES } from '../enums.js';

export async function up(knex) {
  await knex.schema.createTable('contacts', (t) => {
    t.increments('id');
    t.integer('company_id').notNullable().references('id').inTable('companies').onDelete('CASCADE');
    t.string('full_name').notNullable();
    t.string('normalized_name').notNullable();
    t.string('designation');
    t.string('department');
    t.enu('role_category', ROLE_CATEGORIES).notNullable().defaultTo('other');
    t.string('linkedin_url');
    t.string('linkedin_url_normalized');
    t.string('email'); // stored lower-cased
    t.enu('verification_status', VERIFICATION_STATUSES).notNullable().defaultTo('none');
    t.enu('review_status', REVIEW_STATUSES).notNullable().defaultTo('pending');
    t.string('github_username');
    t.text('notes');
    t.timestamps(true, true);
    t.unique(['company_id', 'linkedin_url_normalized']);
    t.unique(['company_id', 'email']);
    t.index(['company_id', 'normalized_name']);
  });

  // Every contact must be traceable to at least one source.
  await knex.schema.createTable('contact_sources', (t) => {
    t.increments('id');
    t.integer('contact_id').notNullable().references('id').inTable('contacts').onDelete('CASCADE');
    t.enu('source_type', CONTACT_SOURCE_TYPES).notNullable();
    t.string('source_url');
    t.text('evidence_snippet');
    t.json('fields_supported').notNullable().defaultTo('[]'); // e.g. ["full_name","designation","email"]
    t.timestamp('retrieved_at').notNullable().defaultTo(knex.fn.now());
    t.index(['contact_id']);
  });

  await knex.schema.createTable('job_contacts', (t) => {
    t.increments('id');
    t.integer('job_id').notNullable().references('id').inTable('jobs').onDelete('CASCADE');
    t.integer('contact_id').notNullable().references('id').inTable('contacts').onDelete('CASCADE');
    t.float('relevance_score').notNullable().defaultTo(0); // 0..1
    t.float('confidence_score').notNullable().defaultTo(0); // 0..1
    t.text('relevance_reason');
    t.timestamps(true, true);
    t.unique(['job_id', 'contact_id']);
    t.index(['contact_id']);
  });
}

export async function down(knex) {
  for (const name of ['job_contacts', 'contact_sources', 'contacts']) await knex.schema.dropTableIfExists(name);
}
