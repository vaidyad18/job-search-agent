import { CHANNELS, MESSAGE_TYPES, OUTREACH_STATUSES, FOLLOWUP_STATUSES, EMAIL_STATUSES, CLAIM_STATUSES } from '../enums.js';

export async function up(knex) {
  await knex.schema.createTable('outreach', (t) => {
    t.increments('id');
    t.integer('job_id').notNullable().references('id').inTable('jobs').onDelete('CASCADE');
    t.integer('contact_id').notNullable().references('id').inTable('contacts').onDelete('CASCADE');
    t.enu('channel', CHANNELS).notNullable();
    t.enu('message_type', MESSAGE_TYPES).notNullable();
    t.string('tone');
    t.string('subject');
    t.text('body');
    t.enu('status', OUTREACH_STATUSES).notNullable().defaultTo('draft');
    t.integer('current_version_id'); // soft ref to outreach_versions (avoids circular FK)
    t.timestamp('approved_at');
    t.timestamp('sent_at');
    t.timestamp('replied_at');
    t.date('next_followup_at');
    t.timestamps(true, true);
    t.unique(['job_id', 'contact_id', 'channel']);
    t.index(['contact_id']);
    t.index(['status']);
  });

  await knex.schema.createTable('outreach_versions', (t) => {
    t.increments('id');
    t.integer('outreach_id').notNullable().references('id').inTable('outreach').onDelete('CASCADE');
    t.string('subject');
    t.text('body').notNullable();
    t.enu('origin', ['ai', 'edit', 'regenerate']).notNullable();
    t.string('tone');
    t.string('model');
    t.string('prompt_version');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['outreach_id']);
  });

  await knex.schema.createTable('message_claims', (t) => {
    t.increments('id');
    t.integer('version_id').notNullable().references('id').inTable('outreach_versions').onDelete('CASCADE');
    t.text('claim_text').notNullable();
    t.enu('status', CLAIM_STATUSES).notNullable();
    t.enu('evidence_source', ['profile', 'job', 'contact', 'none']).notNullable().defaultTo('none');
    t.text('evidence_ref');
    t.timestamp('dismissed_at');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['version_id']);
  });

  await knex.schema.createTable('outreach_events', (t) => {
    t.increments('id');
    t.integer('outreach_id').notNullable().references('id').inTable('outreach').onDelete('CASCADE');
    t.string('event_type').notNullable();
    t.json('payload');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['outreach_id']);
  });

  await knex.schema.createTable('followups', (t) => {
    t.increments('id');
    t.integer('outreach_id').notNullable().references('id').inTable('outreach').onDelete('CASCADE');
    t.integer('sequence_no').notNullable();
    t.date('due_date').notNullable();
    t.enu('status', FOLLOWUP_STATUSES).notNullable().defaultTo('pending');
    t.string('subject');
    t.text('body');
    t.timestamp('completed_at');
    t.timestamps(true, true);
    t.unique(['outreach_id', 'sequence_no']);
    t.index(['status', 'due_date']);
  });

  await knex.schema.createTable('email_messages', (t) => {
    t.increments('id');
    t.integer('outreach_id').notNullable().references('id').inTable('outreach').onDelete('RESTRICT');
    t.integer('followup_id').references('id').inTable('followups').onDelete('RESTRICT');
    t.string('idempotency_key').notNullable().unique();
    t.string('to_email').notNullable();
    t.string('from_email');
    t.string('subject');
    t.text('body').notNullable();
    t.enu('status', EMAIL_STATUSES).notNullable();
    t.string('gmail_message_id').unique();
    t.string('gmail_thread_id');
    t.text('error');
    t.timestamp('sent_at');
    t.timestamps(true, true);
    t.index(['status', 'sent_at']);
  });
}

export async function down(knex) {
  for (const name of ['email_messages', 'followups', 'outreach_events', 'message_claims', 'outreach_versions', 'outreach']) {
    await knex.schema.dropTableIfExists(name);
  }
}
