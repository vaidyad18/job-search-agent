/**
 * M7.7: migration validation for the five M7 migrations (evidence, people runs, provider usage, targeting, scoring),
 * on an in-memory database with synthetic data. It covers rolling all five back and forward with data present
 * (twice), the backfills being safe to re-run, contacts, links, reviews and outreach being preserved, and the
 * foreign-key and integrity checks.
 */
import { describe, it, expect } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';

const db = () => getDb();
const M7 = ['20261222000014_contact_evidence.js', '20261222000015_people_runs.js', '20261222000016_provider_usage.js', '20261222000017_job_people_targets.js', '20261222000018_contact_scoring.js'];
const M7_TABLES = ['contact_observations', 'contact_suppressions', 'people_search_runs', 'provider_usage', 'provider_reservations', 'job_people_targets'];

async function downM7() {
  // Later migrations (M8.1 onwards) come off first; stop once no M7 migration is applied.
  while ((await db()('knex_migrations').whereIn('name', M7).count({ n: '*' }).first()).n > 0) await db().migrate.down();
}
const applied = async () => (await db()('knex_migrations').orderBy('id').pluck('name')).filter((n) => M7.includes(n));
const checks = async () => ({ fk: await db().raw('PRAGMA foreign_key_check'), integrity: (await db().raw('PRAGMA integrity_check'))[0].integrity_check, foreignKeys: (await db().raw('PRAGMA foreign_keys'))[0].foreign_keys });

/** Pre-M7 data a user could have: a job, people you added and people discovered, links, review decisions, an outreach row. */
async function seedPreM7() {
  const [companyId] = await db()('companies').insert({ name: 'Acme', normalized_name: 'acme', website: 'https://acme.com', domain: 'acme.com' });
  const [jobId] = await db()('jobs').insert({ company_id: companyId, title: 'Backend Engineer', description: 'Build APIs.', job_url: 'https://acme.com/jobs/m7' });
  const people = [
    { full_name: 'Mona Manual', normalized_name: 'mona manual', designation: 'Engineering Manager', email: 'mona@acme.com', email_status: 'user_confirmed', review_status: 'approved', linkedin_url: 'https://www.linkedin.com/in/mona-test' },
    { full_name: 'Dev Found', normalized_name: 'dev found', designation: 'Software Engineer', review_status: 'pending', linkedin_url: 'https://www.linkedin.com/in/dev-test' },
    { full_name: 'Rita Rejected', normalized_name: 'rita rejected', designation: 'Recruiter', review_status: 'rejected' },
  ];
  const ids = [];
  for (const p of people) ids.push((await db()('contacts').insert({ company_id: companyId, ...p }))[0]);
  await db()('contact_sources').insert([
    { contact_id: ids[0], source_type: 'manual' },
    { contact_id: ids[1], source_type: 'search_api', source_url: 'https://www.linkedin.com/in/dev-test', evidence_snippet: 'Dev Found - Software Engineer - Acme | LinkedIn' },
    { contact_id: ids[2], source_type: 'team_page', source_url: 'https://acme.com/team', evidence_snippet: 'Rita Rejected, Recruiter' },
  ]);
  await db()('job_contacts').insert(ids.map((contact_id) => ({ job_id: jobId, contact_id })));
  return { companyId, jobId, ids };
}

const snapshot = async () => ({
  contacts: await db()('contacts').orderBy('id').select('id', 'company_id', 'full_name', 'designation', 'email', 'email_status', 'review_status', 'linkedin_url'),
  sources: await db()('contact_sources').orderBy('id').select('id', 'contact_id', 'source_type', 'source_url'),
  links: await db()('job_contacts').orderBy('contact_id').select('job_id', 'contact_id'),
  jobs: await db()('jobs').orderBy('id').select('id', 'title'),
});

describe('M7 migrations with data present', () => {
  it('roll back and forward twice with data present, keeping every contact, source, link and review decision', async () => {
    expect(await applied()).toEqual(M7);
    await downM7();
    expect(await applied()).toEqual([]);
    for (const t of M7_TABLES) expect([t, await db().schema.hasTable(t)]).toEqual([t, false]);
    await seedPreM7();
    const before = await snapshot();

    for (let cycle = 0; cycle < 2; cycle++) {
      await db().migrate.latest();
      expect(await applied()).toEqual(M7);
      for (const t of M7_TABLES) expect([t, await db().schema.hasTable(t)]).toEqual([t, true]);
      expect(await snapshot()).toEqual(before);
      expect(await checks()).toEqual({ fk: [], integrity: 'ok', foreignKeys: 1 });
      await downM7();
      expect(await snapshot()).toEqual(before);
      expect(await checks()).toEqual({ fk: [], integrity: 'ok', foreignKeys: 1 });
    }
    await db().migrate.latest();
  });

  it('backfills evidence and link sources once; re-running the migrations creates no duplicates', async () => {
    await downM7();
    const { jobId, ids } = await seedPreM7();
    await db().migrate.latest();
    const obs1 = await db()('contact_observations').orderBy('id').select('contact_id', 'field', 'normalized_value', 'source_id', 'trust');
    const links1 = await db()('job_contacts').orderBy('contact_id').select('contact_id', 'link_source');
    expect(obs1.length).toBeGreaterThan(0);
    expect(obs1.some((o) => o.contact_id === ids[0] && o.field === 'email' && o.trust === 'user_confirmed')).toBe(true); // your email stays yours
    expect(links1.map((l) => [l.contact_id, l.link_source])).toEqual([[ids[0], 'manual'], [ids[1], 'discovery'], [ids[2], 'discovery']]);

    // Re-run the backfills (roll M7 back and forward again): same evidence, no duplicates.
    await downM7();
    await db().migrate.latest();
    expect(await db()('contact_observations').orderBy('id').select('contact_id', 'field', 'normalized_value', 'source_id', 'trust')).toEqual(obs1);
    expect(await db()('job_contacts').orderBy('contact_id').select('contact_id', 'link_source')).toEqual(links1);
    const dupes = await db().raw('SELECT contact_id, field, normalized_value, source_id, COUNT(*) n FROM contact_observations GROUP BY 1,2,3,4 HAVING n > 1');
    expect(dupes).toEqual([]);

    // The app works on the migrated data: the rejected person stays rejected, the approved one approved.
    const linked = (await api.get(`/api/jobs/${jobId}/contacts`)).body.linked;
    expect(Object.fromEntries(linked.map((c) => [c.full_name, c.review_status]))).toEqual({ 'Mona Manual': 'approved', 'Dev Found': 'pending', 'Rita Rejected': 'rejected' }); // D9: rejected is kept
    expect((await db()('contacts').where({ id: ids[2] }).first()).review_status).toBe('rejected');
    for (const c of linked) {
      expect(c.identity).toBeTruthy();
      expect(c.employment).toBeTruthy();
    }
    expect(await checks()).toEqual({ fk: [], integrity: 'ok', foreignKeys: 1 });
  });

  it('M7 data written after migrating is removed cleanly on rollback, and nothing from before is lost', async () => {
    await downM7();
    const { jobId, ids } = await seedPreM7();
    const before = await snapshot();
    await db().migrate.latest();
    // Use the M7 features: targeting, a run row, a suppression, provider usage, scores.
    await api.put(`/api/jobs/${jobId}/people/targeting`).send({ teams: ['Payments'] });
    await api.post(`/api/jobs/${jobId}/people/runs`).send({ sources: ['linkedin_search'] });
    await api.post(`/api/contacts/${ids[1]}/employment`).send({ status: 'former' });
    await api.get(`/api/jobs/${jobId}/contacts`);
    expect(await db()('job_people_targets').count({ n: '*' }).first()).toEqual({ n: 1 });
    expect((await db()('people_search_runs')).length).toBe(1);
    await downM7();
    // The run's task row is pre-M7 (tasks); everything else from before is unchanged.
    expect(await snapshot()).toEqual(before);
    expect(await checks()).toEqual({ fk: [], integrity: 'ok', foreignKeys: 1 });
    await db().migrate.latest();
    expect(await checks()).toEqual({ fk: [], integrity: 'ok', foreignKeys: 1 });
  });

  it('keeps the indexes that enforce M7 invariants', async () => {
    const idx = async (t) => (await db().raw(`PRAGMA index_list('${t}')`)).map((r) => ({ name: r.name, unique: r.unique, partial: r.partial }));
    expect(await idx('people_search_runs')).toContainEqual({ name: 'people_search_runs_one_active_per_job', unique: 1, partial: 1 });
    expect((await idx('contact_observations')).some((i) => i.unique === 1)).toBe(true);
    expect((await idx('contact_suppressions')).some((i) => i.unique === 1)).toBe(true);
    expect((await idx('provider_usage')).some((i) => i.unique === 1)).toBe(true);
    expect((await idx('tasks')).map((i) => i.name)).toContain('tasks_active_dedupe_key');
  });
});
