/**
 * M7.3 — Paid-provider usage and budgets. Additive only.
 *
 *  - provider_usage: one row per provider and calendar month (UTC, "YYYY-MM"): credits used (settled), credits reserved
 *    by calls in flight, and call counters. Unique per (provider, month).
 *  - provider_reservations: one row per metered call. Credits are reserved before the call (an atomic check against the
 *    budget) and then settled with the provider's actual charge, or refunded when the provider certainly did not
 *    charge. A reservation left open by a crash is settled at its full amount later (never under-counted).
 *
 * Credits are stored as REAL: providers charge in whole or half credits (Hunter: 0.5 per verification), which are exact.
 * No personal data is stored: only the provider, the month, amounts and a short purpose label.
 */
export async function up(knex) {
  await knex.schema.createTable('provider_usage', (t) => {
    t.increments('id');
    t.string('provider').notNullable();
    t.string('month').notNullable(); // YYYY-MM, UTC
    t.float('used').notNullable().defaultTo(0);
    t.float('reserved').notNullable().defaultTo(0);
    t.integer('calls').notNullable().defaultTo(0); // calls that reached the provider (settled)
    t.integer('refunded_calls').notNullable().defaultTo(0); // calls the provider certainly did not charge for
    t.integer('blocked_calls').notNullable().defaultTo(0); // calls refused locally because the budget was used up
    t.string('updated_at').notNullable();
    t.unique(['provider', 'month']);
  });
  await knex.schema.createTable('provider_reservations', (t) => {
    t.increments('id');
    t.string('provider').notNullable();
    t.string('month').notNullable();
    t.float('amount').notNullable();
    t.float('charged'); // set when settled
    t.string('status').notNullable().defaultTo('open'); // open | settled | refunded | expired
    t.string('purpose'); // e.g. search, find_email, verify_email
    t.string('created_at').notNullable();
    t.string('settled_at');
    t.index(['status', 'created_at']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('provider_reservations');
  await knex.schema.dropTableIfExists('provider_usage');
}
