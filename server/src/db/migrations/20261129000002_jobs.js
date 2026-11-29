import { APPLICATION_STATUSES, JOB_SOURCE_TYPES, EMPLOYMENT_TYPES, WORKPLACE_TYPES } from '../enums.js';

export async function up(knex) {
  await knex.schema.createTable('companies', (t) => {
    t.increments('id');
    t.string('name').notNullable();
    t.string('normalized_name').notNullable().unique();
    t.string('domain').unique(); // nullable; SQLite allows multiple NULLs
    t.string('website');
    t.string('linkedin_url');
    t.string('github_org');
    t.text('description');
    t.string('industry');
    t.string('size');
    t.string('hq_location');
    t.timestamps(true, true);
  });

  await knex.schema.createTable('jobs', (t) => {
    t.increments('id');
    t.integer('company_id').notNullable().references('id').inTable('companies').onDelete('RESTRICT');
    t.string('title').notNullable();
    t.text('description');
    t.json('required_skills').notNullable().defaultTo('[]');
    t.json('nice_to_have_skills').notNullable().defaultTo('[]');
    t.string('experience_text');
    t.decimal('experience_min', 4, 1);
    t.decimal('experience_max', 4, 1);
    t.string('location');
    t.enu('employment_type', EMPLOYMENT_TYPES);
    t.enu('workplace_type', WORKPLACE_TYPES);
    t.string('department');
    t.string('job_url');
    t.string('job_url_normalized').unique();
    t.string('application_url');
    t.enu('source_type', JOB_SOURCE_TYPES).notNullable().defaultTo('manual');
    t.string('ats_job_id');
    t.json('raw_extraction'); // what the pipeline extracted before user review
    t.timestamps(true, true);
    t.index(['company_id']);
  });

  await knex.schema.createTable('applications', (t) => {
    t.increments('id');
    t.integer('job_id').notNullable().unique().references('id').inTable('jobs').onDelete('CASCADE');
    t.enu('status', APPLICATION_STATUSES).notNullable().defaultTo('saved');
    t.date('applied_at');
    t.text('notes');
    t.timestamps(true, true);
    t.index(['status']);
  });

  await knex.schema.createTable('application_status_history', (t) => {
    t.increments('id');
    t.integer('application_id').notNullable().references('id').inTable('applications').onDelete('CASCADE');
    t.enu('from_status', APPLICATION_STATUSES);
    t.enu('to_status', APPLICATION_STATUSES).notNullable();
    t.text('note');
    t.timestamp('changed_at').notNullable().defaultTo(knex.fn.now());
    t.index(['application_id']);
  });

  await knex.schema.createTable('interviews', (t) => {
    t.increments('id');
    t.integer('application_id').notNullable().references('id').inTable('applications').onDelete('CASCADE');
    t.timestamp('scheduled_at').notNullable();
    t.string('round');
    t.string('kind'); // phone, technical, onsite, hr ...
    t.text('notes');
    t.timestamps(true, true);
    t.index(['application_id']);
    t.index(['scheduled_at']);
  });
}

export async function down(knex) {
  for (const name of ['interviews', 'application_status_history', 'applications', 'jobs', 'companies']) {
    await knex.schema.dropTableIfExists(name);
  }
}
