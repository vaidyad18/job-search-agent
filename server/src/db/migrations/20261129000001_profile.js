import { EXPERIENCE_TYPES } from '../enums.js';

export async function up(knex) {
  await knex.schema.createTable('profile', (t) => {
    t.increments('id');
    t.string('full_name');
    t.string('headline');
    t.text('summary');
    t.string('email');
    t.string('phone');
    t.string('location');
    t.json('links').notNullable().defaultTo('[]'); // [{label,url}]
    t.json('preferred_roles').notNullable().defaultTo('[]');
    t.json('preferred_locations').notNullable().defaultTo('[]');
    t.string('experience_level');
    t.decimal('years_of_experience', 4, 1);
    t.timestamps(true, true);
  });

  await knex.schema.createTable('profile_skills', (t) => {
    t.increments('id');
    t.string('name').notNullable();
    t.string('category');
    t.integer('sort_order').notNullable().defaultTo(0);
    t.timestamps(true, true);
  });
  await knex.raw('CREATE UNIQUE INDEX profile_skills_name_unique ON profile_skills(lower(name))');

  await knex.schema.createTable('profile_experiences', (t) => {
    t.increments('id');
    t.enu('type', EXPERIENCE_TYPES).notNullable().defaultTo('work');
    t.string('company').notNullable();
    t.string('title').notNullable();
    t.string('location');
    t.string('start_date'); // YYYY-MM (partial dates are common on resumes)
    t.string('end_date'); // null = current
    t.json('bullets').notNullable().defaultTo('[]');
    t.json('technologies').notNullable().defaultTo('[]');
    t.integer('sort_order').notNullable().defaultTo(0);
    t.timestamps(true, true);
  });

  await knex.schema.createTable('profile_projects', (t) => {
    t.increments('id');
    t.string('name').notNullable();
    t.text('description');
    t.json('technologies').notNullable().defaultTo('[]');
    t.json('bullets').notNullable().defaultTo('[]');
    t.string('url');
    t.string('repo_url');
    t.integer('sort_order').notNullable().defaultTo(0);
    t.timestamps(true, true);
  });

  await knex.schema.createTable('profile_education', (t) => {
    t.increments('id');
    t.string('institution').notNullable();
    t.string('degree');
    t.string('field');
    t.string('start_date');
    t.string('end_date');
    t.string('grade');
    t.integer('sort_order').notNullable().defaultTo(0);
    t.timestamps(true, true);
  });

  await knex.schema.createTable('profile_achievements', (t) => {
    t.increments('id');
    t.string('title').notNullable();
    t.text('description');
    t.string('date');
    t.string('url');
    t.integer('sort_order').notNullable().defaultTo(0);
    t.timestamps(true, true);
  });

  await knex.schema.createTable('resume_files', (t) => {
    t.increments('id');
    t.string('original_name').notNullable();
    t.string('mime_type').notNullable();
    t.integer('size_bytes').notNullable();
    t.string('stored_path').notNullable();
    t.text('extracted_text');
    t.boolean('is_active').notNullable().defaultTo(false);
    t.timestamps(true, true);
  });
}

export async function down(knex) {
  for (const name of ['resume_files', 'profile_achievements', 'profile_education', 'profile_projects', 'profile_experiences', 'profile_skills', 'profile']) {
    await knex.schema.dropTableIfExists(name);
  }
}
