import { getDb } from '../../db/connection.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { normalizePersonName, normalizeLinkedInProfile, normalizeEmail } from '../../utils/normalize.js';
import { SENDABLE_EMAIL_STATUSES } from '../../db/enums.js';
import { notFound, conflict, badRequest } from '../../utils/errors.js';
import { classifyLevel, ROLE_LEVELS, isExcludedLevel, levelPriority } from './roles.js';
import { scoreContact } from './ranking.js';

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
    const [sources, jobs] = await Promise.all([contactRepository.sources(id), contactRepository.jobLinks(id)]);
    return { ...decorate(c), sources, jobs: jobs.map(({ required_skills, ...j }) => j) };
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
      await contactRepository.addSource(
        { contact_id: newId, source_type: 'manual', source_url: source_url || data.linkedin_url || null, evidence_snippet: 'Added manually by you', fields_supported: Object.keys(fields).filter((k) => fields[k]) },
        trx
      );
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
    if (data.designation !== undefined) {
      const roles = roleFields(data.designation);
      data.role_level = roles.role_level;
      if (!patch.role_category) data.role_category = roles.role_category;
    }
    const strong = await contactRepository.findStrongMatch(current.company_id, { linkedin_url_normalized: data.linkedin_url_normalized, email: data.email, github_username: data.github_username });
    if (strong && strong.id !== id) throw conflict(`Another contact ("${strong.full_name}") already has this LinkedIn/email`, { code: 'DUPLICATE_CONTACT', details: { contact_id: strong.id } });
    await contactRepository.update(id, data);
    await this.rescoreContact(id);
    return this.get(id);
  },

  async remove(id) {
    if (!(await contactRepository.findById(id))) throw notFound('Contact');
    try {
      await contactRepository.delete(id);
    } catch (err) {
      if (String(err.code).startsWith('SQLITE_CONSTRAINT')) throw conflict('This contact has sent emails and cannot be deleted. Reject it instead.');
      throw err;
    }
  },

  /**
   * Save a discovered candidate. Dedupes by LinkedIn URL, normalized email, GitHub username, then name within the company.
   * Merging only fills blank fields or upgrades an email's status — never overwrites better data with weaker data.
   */
  async upsertDiscovered(companyId, cand, trx = getDb()) {
    const data = normalizeFields({
      full_name: cand.full_name,
      designation: cand.designation ?? null,
      department: cand.department ?? null,
      linkedin_url: cand.linkedin_url ?? null,
      email: cand.email ?? null,
      github_username: cand.github_username ?? null,
    });
    const emailStatus = data.email ? cand.email_status || 'public_unverified' : 'none';
    let existing = await contactRepository.findStrongMatch(companyId, data, trx);
    if (!existing) existing = (await contactRepository.findByName(companyId, data.normalized_name, trx))[0];
    const source = { source_type: cand.source.type, source_url: cand.source.url ?? null, evidence_snippet: cand.source.evidence?.slice(0, 1000) ?? null, fields_supported: cand.source.fields ?? [] };
    const now = trx.fn.now();

    if (existing) {
      const fill = { last_discovered_at: now };
      for (const k of ['designation', 'department', 'linkedin_url', 'linkedin_url_normalized', 'github_username']) if (!existing[k] && data[k]) fill[k] = data[k];
      if (!existing.location && cand.location) fill.location = cand.location;
      if (data.email && !existing.email) Object.assign(fill, { email: data.email, email_status: emailStatus, email_source_url: cand.email_source_url ?? source.source_url });
      else if (data.email && data.email === existing.email && EMAIL_RANK[emailStatus] > EMAIL_RANK[existing.email_status || 'none']) Object.assign(fill, { email_status: emailStatus, email_source_url: cand.email_source_url ?? source.source_url });
      if (fill.designation) Object.assign(fill, roleFields(fill.designation));
      if ((cand.confidence ?? 0) > (existing.confidence_score ?? 0)) fill.confidence_score = cand.confidence;
      await contactRepository.update(existing.id, fill, trx);
      if (!(await contactRepository.hasSource(existing.id, source.source_type, source.source_url, trx))) await contactRepository.addSource({ ...source, contact_id: existing.id }, trx);
      return { id: existing.id, created: false };
    }
    const id = await contactRepository.create(
      {
        ...data,
        ...roleFields(data.designation),
        company_id: companyId,
        location: cand.location ?? null,
        verification_status: cand.verification_status || 'verified_public',
        email_status: emailStatus,
        email_source_url: data.email ? cand.email_source_url ?? source.source_url : null,
        confidence_score: cand.confidence ?? null,
        review_status: 'pending',
        notes: cand.notes ?? null,
        last_discovered_at: now,
      },
      trx
    );
    await contactRepository.addSource({ ...source, contact_id: id }, trx);
    return { id, created: true };
  },

  async linkToJob(jobId, contactId, override = null) {
    const [job, contact] = await Promise.all([jobRepository.findById(jobId), contactRepository.findById(contactId)]);
    if (!job) throw notFound('Job');
    if (!contact) throw notFound('Contact');
    if (contact.company_id !== job.company_id) throw badRequest('Contact belongs to a different company than this job');
    const sources = await contactRepository.sources(contactId);
    const score = { ...scoreContact(contact, job, sources), ...(override || {}) };
    await contactRepository.linkToJob({ job_id: jobId, contact_id: contactId, ...score, updated_at: getDb().fn.now() });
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
