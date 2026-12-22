/**
 * M8.1: indexes for the outreach timeline, a read model over the existing outreach_events, email_messages and
 * campaign_events tables. No new table is created and no existing row is changed.
 *
 * It also adds a database rule: an outreach's first email is recorded as "sent" at most once. The send path already
 * refuses a second send (ALREADY_SENT, unique idempotency key). If an older database somehow has two "sent" events
 * for one outreach, the migration stops and names them instead of hiding or deleting anything.
 */
const INDEXES = [
  ['outreach_events', 'outreach_events_outreach_created', ['outreach_id', 'created_at']],
  ['email_messages', 'email_messages_outreach_created', ['outreach_id', 'created_at']],
  ['campaign_events', 'campaign_events_cc_created', ['campaign_contact_id', 'created_at']],
  ['campaign_contacts', 'campaign_contacts_contact', ['contact_id']],
];
const ONE_SENT = 'outreach_events_one_sent_per_outreach';

export async function up(knex) {
  const dupes = await knex('outreach_events').where({ event_type: 'sent' }).groupBy('outreach_id').havingRaw('COUNT(*) > 1').select('outreach_id', knex.raw('COUNT(*) as n'));
  if (dupes.length) {
    const list = dupes.map((d) => `outreach ${d.outreach_id} (${d.n} "sent" events)`).join(', ');
    throw new Error(`M8.1 migration stopped: these outreach records have more than one "sent" event: ${list}. Nothing was changed. Review them (keep the event that matches the sent row in email_messages) and run the migration again.`);
  }
  for (const [table, name, cols] of INDEXES) await knex.schema.alterTable(table, (t) => t.index(cols, name));
  await knex.raw(`CREATE UNIQUE INDEX ${ONE_SENT} ON outreach_events (outreach_id) WHERE event_type = 'sent'`);
}

export async function down(knex) {
  await knex.raw(`DROP INDEX IF EXISTS ${ONE_SENT}`);
  for (const [, name] of [...INDEXES].reverse()) await knex.raw(`DROP INDEX IF EXISTS ${name}`);
}
