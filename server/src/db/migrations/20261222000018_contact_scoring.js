/**
 * M7.5 — relevance and confidence v2. Additive and reversible; no existing value is rewritten.
 *
 * The identity and employment columns on contacts (identity_confidence, identity_reasons, employment_status,
 * employment_confidence, employment_checked_at) and job_contacts.relevance_components already exist (M7.1). This adds:
 *
 *  contacts
 *   - employment_reasons: why the employment status was given (JSON list of sentences).
 *   - employment_user_status / employment_user_marked_at: your own "still works here" / "left the company" mark.
 *     It always wins over automated evidence (null = not marked).
 *   - scores_version / scores_computed_at: cache stamp of identity and employment. NULL computed_at = recompute.
 *
 *  contact_sources
 *   - match_basis: how this source was attached to the contact. 'strong' (shared LinkedIn / email / GitHub),
 *     'name' (same full name only, never counted as independent identity agreement), 'new' (it created the contact)
 *     or 'manual'. NULL for sources recorded before M7.5.
 *
 *  job_contacts
 *   - relevance_version / relevance_inputs_hash / relevance_computed_at: cache stamp of the per-job relevance.
 *     relevance_score is 0–100 from M7.5 on (it was 0–1); rows without relevance_version are recomputed on read.
 *   - ai_relevance / ai_relevance_reason: the opt-in AI ranking result (D6), kept apart from the rule-based
 *     components so a recalculation keeps it and it stays visible as its own component.
 *   - selection / selection_updated_at: per-job shortlist ('shortlisted' | 'skipped'; NULL = not decided).
 */
export async function up(knex) {
  await knex.schema.alterTable('contacts', (t) => {
    t.json('employment_reasons');
    t.string('employment_user_status'); // 'current' | 'former' | NULL
    t.timestamp('employment_user_marked_at');
    t.integer('scores_version');
    t.timestamp('scores_computed_at');
  });
  await knex.schema.alterTable('contact_sources', (t) => {
    t.string('match_basis'); // 'strong' | 'name' | 'new' | 'manual' | NULL (before M7.5)
  });
  await knex.schema.alterTable('job_contacts', (t) => {
    t.integer('relevance_version');
    t.string('relevance_inputs_hash');
    t.timestamp('relevance_computed_at');
    t.float('ai_relevance'); // 0..100, opt-in AI ranking only
    t.text('ai_relevance_reason');
    t.string('selection'); // 'shortlisted' | 'skipped' | NULL
    t.timestamp('selection_updated_at');
  });
}

export async function down(knex) {
  const drop = async (table, cols) => {
    for (const c of cols) await knex.raw(`ALTER TABLE ${table} DROP COLUMN ${c}`);
  };
  await drop('job_contacts', ['relevance_version', 'relevance_inputs_hash', 'relevance_computed_at', 'ai_relevance', 'ai_relevance_reason', 'selection', 'selection_updated_at']);
  await drop('contact_sources', ['match_basis']);
  await drop('contacts', ['employment_reasons', 'employment_user_status', 'employment_user_marked_at', 'scores_version', 'scores_computed_at']);
}
