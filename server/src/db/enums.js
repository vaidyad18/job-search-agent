// Single source of truth for enum values (used by migrations, zod schemas and services).
export const APPLICATION_STATUSES = ['saved', 'applied', 'recruiter_contacted', 'interviewing', 'offer', 'rejected', 'withdrawn'];
export const OUTREACH_STATUSES = ['draft', 'approved', 'sent', 'replied', 'no_response', 'unsuccessful'];
export const VERIFICATION_STATUSES = ['verified_public', 'user_provided', 'inferred', 'none'];
export const SENDABLE_VERIFICATION = ['verified_public', 'user_provided'];
export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'];
export const ROLE_CATEGORIES = ['recruiter', 'talent_acquisition', 'engineering_manager', 'hiring_manager', 'tech_lead', 'senior_engineer', 'engineer', 'other'];
export const CONTACT_SOURCE_TYPES = ['job_posting', 'company_website', 'team_page', 'blog', 'github', 'search_api', 'manual'];
export const JOB_SOURCE_TYPES = ['greenhouse', 'lever', 'ashby', 'jsonld', 'html', 'manual'];
export const CHANNELS = ['email', 'linkedin'];
export const MESSAGE_TYPES = ['cold_email', 'referral_request', 'recruiter_outreach', 'linkedin_connection', 'linkedin_followup', 'hiring_manager', 'followup'];
export const FOLLOWUP_STATUSES = ['pending', 'drafted', 'approved', 'sent', 'completed', 'skipped'];
export const EMAIL_STATUSES = ['sending', 'sent', 'failed'];
export const CLAIM_STATUSES = ['supported', 'unsupported', 'dismissed'];
export const EXPERIENCE_TYPES = ['work', 'internship'];
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'contract', 'internship', 'temporary', 'other'];
export const WORKPLACE_TYPES = ['onsite', 'hybrid', 'remote'];
/** Job Feed state: new (inbox), saved, dismissed. A job with an application (tracked) is always "saved". */
export const FEED_STATUSES = ['new', 'saved', 'dismissed'];
export const CONTACT_EMAIL_STATUSES = ['verified_public', 'public_unverified', 'inferred', 'user_confirmed', 'none'];
export const SENDABLE_EMAIL_STATUSES = ['verified_public', 'user_confirmed'];
export const SENIORITY_LEVELS = ['intern', 'entry', 'mid', 'senior', 'staff', 'principal', 'lead', 'manager', 'director'];
export const SALARY_PERIODS = ['year', 'month', 'hour'];
export const FIELD_STATUSES = ['explicit', 'inferred', 'not_found'];

// M7.1 evidence model. Each displayed contact field resolves to one observation with its own origin and trust.
/** Contact fields that carry their own provenance (contact_observations.field). */
export const OBSERVED_FIELDS = ['full_name', 'designation', 'department', 'company', 'location', 'email', 'linkedin_url', 'github_username'];
/**
 * Where a source's information comes from (contact_sources.origin / contact_observations.origin):
 *  company_controlled — the employer's own site or job posting; self_published — the person's own profile (e.g. GitHub);
 *  third_party — someone else's page; search_snippet — a search engine's result text; data_provider — Hunter/Tomba;
 *  user — entered or confirmed by you; inferred — produced by the app (patterns, labels), never observed;
 *  legacy — recorded before M7, original source not certain.
 */
export const CONTACT_ORIGINS = ['company_controlled', 'self_published', 'third_party', 'search_snippet', 'data_provider', 'user', 'inferred', 'legacy'];
/** Trust label of one observed value. Only user_confirmed and verified emails map to sendable email statuses. */
export const FIELD_TRUST = ['user_confirmed', 'verified', 'public', 'inferred'];
export const OBSERVATION_STATES = ['active', 'superseded', 'user_rejected'];
export const EMPLOYMENT_STATUSES = ['current', 'possibly_former', 'former', 'unknown'];
export const EMAIL_DELIVERABILITY = ['unknown', 'deliverable', 'risky', 'undeliverable'];
