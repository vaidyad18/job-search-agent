import { getDb } from '../../db/connection.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { normalizePersonName, normalizeLinkedInProfile, normalizeEmail } from '../../utils/normalize.js';
import { SENDABLE_EMAIL_STATUSES } from '../../db/enums.js';
import { notFound, conflict, badRequest } from '../../utils/errors.js';
import { classifyLevel, ROLE_LEVELS, isExcludedLevel, levelPriority } from './roles.js';
import { scoreContact } from './ranking.js';
import { evidence, suppressions, identityKeys } from './evidence.js';
import { deriveOrigin, fieldTrust, emailObservation, legacyVerificationFor } from './trust.js';

/** Contact fields you can type that carry their own provenance (see evidence.js). */
const OBSERVED_INPUT_FIELDS = ['full_name', 'designation', 'department', 'location', 'email', 'linkedin_url', 'github_username'];

/** Trust order for an email's status. Never replace a higher-trust value with a lower one. */
export const EMAIL_RANK = { user_confirmed: 5, verified_public: 4, public_unverified: 3, inferred: 1, none: 0 };

/** Email eligibility (Module D). Only verified-public or user-confirmed emails of approved contacts can be sent to. */
export function emailEligibility(c) {
  if (!c.email) return { can_email: false, email_block_reason: 'No email address' };
  if (!SENDABLE_EMAIL_STATUSES.includes(c.email_status)) {
    const why = { public_unverified: 'publicly listed but not verified — confirm it yourself first', inferred: 'inferred from a pattern — never used for sending', none: 'not verified' }[c.email_status] || c.email_status;
    return { can_email: false, email_block_reason: `Email is ${why}` };
  }
  if (c.review_status !== 'approved') return { can_email: false, email_block_reason: 'Contact is not approved yet' };
  return { can_email: true, email_block_reason: null };
}
const decorate = (c) => {
  if (!c) return c;
  const level = c.role_level || classifyLevel(c.designation);
  return { ...c, role_level: level, priority: levelPriority(level), excluded: isExcludedLevel(level), ...emailEligibility(c) };
};

const roleFields = (designation) => {
  const role_level = classifyLevel(designation);
  return { role_level, role_category: ROLE_LEVELS[role_level].category };
};

function normalizeFields(input) {
  const out = { ...input };
  if ('full_name' in input) out.normalized_name = normalizePersonName(input.full_name);
  if ('linkedin_url' in input) {
    out.linkedin_url_normalized = normalizeLinkedInProfile(input.linkedin_url);
    if (input.linkedin_url && !out.linkedin_url_normalized) throw badRequest('LinkedIn URL must be a public profile (linkedin.com/in/…)');
  }
  if ('email' in input) out.email = normalizeEmail(input.email);
  if ('github_username' in input && input.github_username) out.github_username = input.github_username.toLowerCase();
  return out;
}

export const contactService = {
  emailEligibility,

  async list(query) {
    return (await contactRepository.list(query)).map(decorate);
  },

  async get(id) {
    const c = await contactRepository.findById(id);
    if (!c) throw notFound('Contact');
    const [sources, jobs, fields] = await Promise.all([contactRepository.sources(id), contactRepository.jobLinks(id), evidence.view(id)]);
    return { ...decorate(c), sources, fields, jobs: jobs.map(({ required_skills, ...j }) => j) };
  },

  /** Manually added contact: user-provided, approved, with a "manual" source row. A typed email counts as user-confirmed. */
  async createManual(input) {
    const { job_id, source_url, force, company_id, email_status, ...fields } = input;
    if (!(await companyRepository.findById(company_id))) throw notFound('Company');
    const data = normalizeFields(fields);
    const strong = await contactRepository.findStrongMatch(company_id, data);
    if (strong) throw conflict(`This person already exists as "${strong.full_name}"`, { code: 'DUPLICATE_CONTACT', details: { contact_id: strong.id } });
    if (!force) {
      const sameName = await contactRepository.findByName(company_id, data.normalized_name);
      if (sameName.length) throw conflict(`A contact named "${sameName[0].full_name}" already exists at this company`, { code: 'POSSIBLE_DUPLICATE', details: { contact_id: sameName[0].id } });
    }
    const roles = roleFields(data.designation);
    const id = await getDb().transaction(async (trx) => {
      const newId = await contactRepository.create(
        {
          ...data,
          company_id,
          role_level: roles.role_level,
          role_category: data.role_category || roles.role_category,
          verification_status: 'user_provided',
          review_status: 'approved',
          email_status: data.email ? email_status || 'user_confirmed' : 'none',
          confidence_score: 1,
        },
        trx
      );
      const sourceId = await contactRepository.addSource(
        { contact_id: newId, source_type: 'manual', origin: 'user', source_url: source_url || data.linkedin_url || null, evidence_snippet: 'Added manually by you', fields_supported: Object.keys(fields).filter((k) => fields[k]) },
        trx
      );
      // Every value you typed is your own observation (user-confirmed); the email keeps the status you gave it.
      const company = await trx('companies').where({ id: company_id }).first('name');
      for (const field of OBSERVED_INPUT_FIELDS) {
        if (data[field]) await evidence.recordUser(newId, field, data[field], field === 'email' ? { email_status: email_status || 'user_confirmed' } : {}, trx);
      }
      await evidence.record({ contact_id: newId, field: 'company', value: company.name, source_id: sourceId, origin: 'user', trust: 'user_confirmed' }, trx);
      // You added this person yourself, so an earlier "Delete and forget" no longer applies to them. This manual action
      // is the only place a suppression is lifted (discovery and merging only check them), and it is audit-logged
      // with counts only: no names, emails or hashes.
      const lifted = await suppressions.lift(company_id, data, trx);
      if (lifted) await trx('audit_log').insert({ entity_type: 'contact', entity_id: newId, action: 'suppression_lifted', changes: JSON.stringify({ reason: 'manual_add', keys_lifted: lifted }) });
      return newId;
    });
    if (job_id) await this.linkToJob(job_id, id);
    return this.get(id);
  },

  async update(id, patch) {
    const current = await contactRepository.findById(id);
    if (!current) throw notFound('Contact');
    const data = normalizeFields(patch);
    if (data.full_name === undefined) delete data.normalized_name;
    // An email typed/changed by the user is user-confirmed unless they set a status in the same request.
    if (data.email !== undefined && data.email !== current.email && !patch.email_status) data.email_status = data.email ? 'user_confirmed' : 'none';
    if (data.email === null) data.email_status = 'none';
    if (data.email_status && data.email_status !== 'none' && !(data.email ?? current.email)) throw badRequest('Add an email before setting its status');
    // A deliverability result belongs to the address that was checked (M7.3).
    if (data.email !== undefined && data.email !== current.email) Object.assign(data, { email_deliverability: 'unknown', email_deliverability_checked_at: null, email_deliverability_provider: null });
    if (data.designation !== undefined) {
      const roles = roleFields(data.designation);
      data.role_level = roles.role_level;
      if (!patch.role_category) data.role_category = roles.role_category;
    }
    const strong = await contactRepository.findStrongMatch(current.company_id, { linkedin_url_normalized: data.linkedin_url_normalized, email: data.email, github_username: data.github_username });
    if (strong && strong.id !== id) throw conflict(`Another contact ("${strong.full_name}") already has this LinkedIn/email`, { code: 'DUPLICATE_CONTACT', details: { contact_id: strong.id } });
    await getDb().transaction(async (trx) => {
      await contactRepository.update(id, data, trx);
      // What you changed becomes your own observation, which automated discovery never overwrites.
      for (const field of OBSERVED_INPUT_FIELDS) {
        if (field === 'email') continue;
        if (field in data && (data[field] ?? null) !== (current[field] ?? null)) await evidence.recordUser(id, field, data[field], {}, trx);
      }
      const emailChanged = data.email !== undefined && data.email !== current.email;
      const statusChanged = data.email_status !== undefined && data.email_status !== current.email_status;
      if (emailChanged || statusChanged) {
        const email = data.email !== undefined ? data.email : current.email;
        await evidence.recordUser(id, 'email', email, { email_status: data.email_status ?? current.email_status }, trx);
      }
    });
    await this.rescoreContact(id);
    return this.get(id);
  },

  /**
   * Delete a contact. With forget, the person's readable data (contact, sources, observations, job links) is removed
   * and only keyed hashes of their identity keys are kept, so discovery won't bring them back.
   */
  async remove(id, { forget = false } = {}) {
    const contact = await contactRepository.findById(id);
    if (!contact) throw notFound('Contact');
    try {
      await getDb().transaction(async (trx) => {
        if (forget) {
          const seen = await trx('contact_observations').where({ contact_id: id }).whereIn('field', ['full_name', 'email', 'linkedin_url', 'github_username']).select('field', 'value');
          const keys = [contact, ...seen.map((o) => ({ [o.field]: o.value }))].flatMap((p) => identityKeys(p));
          await suppressions.add(contact.company_id, keys, trx);
        }
        await contactRepository.delete(id, trx);
      });
    } catch (err) {
      if (String(err.code).startsWith('SQLITE_CONSTRAINT')) throw conflict('This contact has sent emails and cannot be deleted. Reject it instead.');
      throw err;
    }
  },

  /**
   * Save a discovered candidate. Dedupes by LinkedIn URL, normalized email, GitHub username, then name within the company.
   * Each value the source showed is recorded as an observation (with the source's origin and its own trust); the
   * contact's displayed values are then re-resolved from the evidence (see evidence.js). People you deleted with
   * "Delete and forget" are skipped. Returns { id, created } or { id: null, suppressed: true }.
   *
   * Options (M7.2): skipRejected — a match you rejected is left untouched and reported as { id, rejected: true };
   * allowCreate — false when the job's discovery cap is reached: no new contact is created ({ id: null, capped: true }).
   */
  async upsertDiscovered(companyId, cand, trx = getDb(), { skipRejected = false, allowCreate = true } = {}) {
    const data = normalizeFields({
      full_name: cand.full_name,
      designation: cand.designation ?? null,
      department: cand.department ?? null,
      linkedin_url: cand.linkedin_url ?? null,
      email: cand.email ?? null,
      github_username: cand.github_username ?? null,
    });
    if (await suppressions.isSuppressed(companyId, data, trx)) return { id: null, created: false, suppressed: true };
    const company = await trx('companies').where({ id: companyId }).first();
    const origin = deriveOrigin(cand.source, company);
    const values = { ...data, location: cand.location ?? null, company: company.name };
    // Labels the app writes itself (e.g. "Acme hiring inbox") are not observed names.
    const originFor = (field) => (cand.synthetic_name && (field === 'full_name' || field === 'designation') ? 'inferred' : origin);
    const email = data.email ? emailObservation(origin, data.email, cand.email_status, company) : null;
    const nameTrust = fieldTrust('full_name', originFor('full_name'), data.full_name, company);

    let existing = await contactRepository.findStrongMatch(companyId, data, trx);
    if (!existing) existing = (await contactRepository.findByName(companyId, data.normalized_name, trx))[0];
    if (existing && skipRejected && existing.review_status === 'rejected') return { id: existing.id, created: false, rejected: true };
    if (!existing && !allowCreate) return { id: null, created: false, capped: true };
    const source = { source_type: cand.source.type, source_url: cand.source.url ?? null, evidence_snippet: cand.source.evidence?.slice(0, 1000) ?? null, fields_supported: cand.source.fields ?? [], origin };
    const now = trx.fn.now();

    let id = existing?.id;
    if (!existing) {
      id = await contactRepository.create(
        {
          ...data,
          ...roleFields(data.designation),
          company_id: companyId,
          location: cand.location ?? null,
          verification_status: legacyVerificationFor(nameTrust),
          email_status: email ? email.email_status : 'none',
          email_source_url: data.email ? cand.email_source_url ?? source.source_url : null,
          confidence_score: cand.confidence ?? null,
          review_status: 'pending',
          notes: cand.notes ?? null,
          last_discovered_at: now,
        },
        trx
      );
    } else {
      const fill = { last_discovered_at: now };
      if ((cand.confidence ?? 0) > (existing.confidence_score ?? 0)) fill.confidence_score = cand.confidence;
      await contactRepository.update(id, fill, trx);
    }
    const sourceId = (await contactRepository.findSource(id, source.source_type, source.source_url, trx))?.id ?? (await contactRepository.addSource({ ...source, contact_id: id }, trx));

    // Only the fields this source actually showed (its "fields" list); a new contact's name always comes from it.
    const shown = new Set(source.fields_supported.length ? source.fields_supported : Object.keys(values));
    if (!existing) shown.add('full_name');
    if (shown.has('full_name')) shown.add('company');
    for (const field of ['full_name', 'designation', 'department', 'location', 'linkedin_url', 'github_username', 'company']) {
      if (!shown.has(field) || !values[field]) continue;
      const o = originFor(field);
      await evidence.record({ contact_id: id, field, value: values[field], source_id: sourceId, origin: o, trust: fieldTrust(field, o, values[field], company) }, trx);
    }
    if (email && shown.has('email')) await evidence.record({ contact_id: id, field: 'email', value: data.email, source_id: sourceId, origin, trust: email.trust, email_status: email.email_status }, trx);
    const changed = await evidence.resolve(id, trx);
    if (existing && 'email' in changed && changed.email) await contactRepository.update(id, { email_source_url: cand.email_source_url ?? source.source_url }, trx);
    return { id, created: !existing };
  },

  /**
   * Record an email an email provider (Hunter/Tomba) returned for this contact, from a per-contact action you confirmed
   * (M7.3). Stored as data_provider evidence: at most Public (public_unverified), Inferred when the provider found no
   * public source. The resolver decides what is shown, so it never replaces an email you confirmed or a stronger one,
   * and never takes an address another contact holds. Returns { changed, observation }.
   */
  async addProviderEmail(contactId, { provider, label, email, email_status, source_url, evidence: snippet }, trx = getDb()) {
    const contact = await trx('contacts').where({ id: contactId }).first();
    if (!contact) throw notFound('Contact');
    const company = await trx('companies').where({ id: contact.company_id }).first();
    const address = normalizeEmail(email);
    const obs = emailObservation('data_provider', address, email_status, company);
    const url = source_url || `https://${provider}.io/`; // the provider itself when it names no public page
    const source = { source_type: 'search_api', source_url: url, evidence_snippet: String(snippet || `${label} email finder`).slice(0, 1000), fields_supported: ['email'], origin: 'data_provider' };
    const sourceId = (await contactRepository.findSource(contactId, source.source_type, source.source_url, trx))?.id ?? (await contactRepository.addSource({ ...source, contact_id: contactId }, trx));
    await evidence.record({ contact_id: contactId, field: 'email', value: address, source_id: sourceId, origin: 'data_provider', trust: obs.trust, email_status: obs.email_status }, trx);
    const changed = await evidence.resolve(contactId, trx);
    return { changed, observation: { email: address, trust: obs.trust, email_status: obs.email_status } };
  },

  /** Link (or re-score) a contact for a job. linkSource is recorded only when the link is created: discovery | manual. */
  async linkToJob(jobId, contactId, override = null, { linkSource = 'manual' } = {}) {
    const [job, contact] = await Promise.all([jobRepository.findById(jobId), contactRepository.findById(contactId)]);
    if (!job) throw notFound('Job');
    if (!contact) throw notFound('Contact');
    if (contact.company_id !== job.company_id) throw badRequest('Contact belongs to a different company than this job');
    const sources = await contactRepository.sources(contactId);
    const score = { ...scoreContact(contact, job, sources), ...(override || {}) };
    await contactRepository.linkToJob({ job_id: jobId, contact_id: contactId, ...score, link_source: linkSource, updated_at: getDb().fn.now() });
  },

  unlinkFromJob: (jobId, contactId) => contactRepository.unlinkFromJob(jobId, contactId),

  async rescoreContact(contactId) {
    for (const link of await contactRepository.jobLinks(contactId)) await this.linkToJob(link.job_id, contactId);
  },

  /** Ranked contacts for a job (with sources), plus company contacts not yet linked. */
  async forJob(jobId) {
    const job = await jobRepository.findById(jobId);
    if (!job) throw notFound('Job');
    const linked = (await contactRepository.forJob(jobId)).map(decorate);
    const linkedIds = new Set(linked.map((c) => c.id));
    const others = (await contactRepository.list({ company_id: job.company_id })).filter((c) => !linkedIds.has(c.id) && c.review_status !== 'rejected').map(decorate);
    const sources = await getDb()('contact_sources').whereIn('contact_id', [...linkedIds]).select('contact_id', 'source_type', 'source_url', 'evidence_snippet');
    const byContact = sources.reduce((a, s) => ((a[s.contact_id] ||= []).push(s), a), {});
    return { linked: linked.map((c) => ({ ...c, sources: byContact[c.id] || [] })), others };
  },
};
