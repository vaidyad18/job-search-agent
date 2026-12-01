/** Outreach campaigns (per job) with a per-contact state machine, and company domain provenance. */
export async function up(knex) {
  await knex.schema.alterTable('companies', (t) => t.string('domain_source')); // url | jsonld | jd | search | user
  await knex.schema.alterTable('followups', (t) => t.string('kind').notNullable().defaultTo('followup')); // followup | referral

  await knex.schema.createTable('campaigns', (t) => {
    t.increments('id');
    t.integer('job_id').notNullable().unique().references('id').inTable('jobs').onDelete('CASCADE');
    t.string('status').notNullable().defaultTo('draft'); // draft | active | completed
    t.json('settings'); // { channels, tone }
    t.timestamp('started_at');
    t.timestamps(true, true);
  });

  await knex.schema.createTable('campaign_contacts', (t) => {
    t.increments('id');
    t.integer('campaign_id').notNullable().references('id').inTable('campaigns').onDelete('CASCADE');
    t.integer('contact_id').notNullable().references('id').inTable('contacts').onDelete('CASCADE');
    // discovered | draft_ready | connection_pending | connected | referral_pending | referral_sent | email_sent | replied | not_interested | closed
    t.string('state').notNullable().defaultTo('discovered');
    t.integer('linkedin_outreach_id'); // soft refs to outreach (connection note / message thread)
    t.integer('email_outreach_id');
    t.integer('referral_followup_id');
    t.string('next_action');
    t.date('next_action_at');
    t.text('last_error');
    t.timestamp('last_activity_at');
    t.timestamps(true, true);
    t.unique(['campaign_id', 'contact_id']);
    t.index(['state']);
  });

  await knex.schema.createTable('campaign_events', (t) => {
    t.increments('id');
    t.integer('campaign_contact_id').notNullable().references('id').inTable('campaign_contacts').onDelete('CASCADE');
    t.string('event').notNullable();
    t.string('from_state');
    t.string('to_state');
    t.text('note');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['campaign_contact_id']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('campaign_events');
  await knex.schema.dropTableIfExists('campaign_contacts');
  await knex.schema.dropTableIfExists('campaigns');
  await knex.raw('ALTER TABLE followups DROP COLUMN kind');
  await knex.raw('ALTER TABLE companies DROP COLUMN domain_source');
}
