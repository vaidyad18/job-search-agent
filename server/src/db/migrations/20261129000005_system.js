export async function up(knex) {
  await knex.schema.createTable('user_settings', (t) => {
    t.string('key').primary();
    t.json('value').notNullable();
    t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('oauth_tokens', (t) => {
    t.increments('id');
    t.string('provider').notNullable().unique();
    t.string('account_email');
    t.text('refresh_token_enc').notNullable(); // AES-256-GCM ciphertext (iv:tag:data, base64)
    t.string('scopes');
    t.timestamps(true, true);
  });

  await knex.schema.createTable('oauth_states', (t) => {
    t.string('state').primary();
    t.text('code_verifier_enc').notNullable();
    t.timestamp('expires_at').notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('ai_requests', (t) => {
    t.increments('id');
    t.string('provider').notNullable();
    t.string('model');
    t.string('purpose').notNullable();
    t.integer('input_tokens');
    t.integer('output_tokens');
    t.integer('latency_ms');
    t.enu('status', ['ok', 'error']).notNullable();
    t.text('error');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['created_at']);
  });

  await knex.schema.createTable('audit_log', (t) => {
    t.increments('id');
    t.string('entity_type').notNullable();
    t.integer('entity_id');
    t.string('action').notNullable();
    t.json('changes');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['entity_type', 'entity_id']);
  });
}

export async function down(knex) {
  for (const name of ['audit_log', 'ai_requests', 'oauth_states', 'oauth_tokens', 'user_settings']) {
    await knex.schema.dropTableIfExists(name);
  }
}
