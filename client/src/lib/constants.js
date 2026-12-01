export const APPLICATION_STATUSES = [
  { value: 'saved', label: 'Saved', tone: 'gray' },
  { value: 'applied', label: 'Applied', tone: 'blue' },
  { value: 'recruiter_contacted', label: 'Recruiter Contacted', tone: 'indigo' },
  { value: 'interviewing', label: 'Interviewing', tone: 'amber' },
  { value: 'offer', label: 'Offer', tone: 'green' },
  { value: 'rejected', label: 'Rejected', tone: 'red' },
  { value: 'withdrawn', label: 'Withdrawn', tone: 'gray' },
];
export const EMPLOYMENT_TYPES = [
  { value: 'full_time', label: 'Full-time' },
  { value: 'part_time', label: 'Part-time' },
  { value: 'contract', label: 'Contract' },
  { value: 'internship', label: 'Internship' },
  { value: 'temporary', label: 'Temporary' },
  { value: 'other', label: 'Other' },
];
export const WORKPLACE_TYPES = [
  { value: 'onsite', label: 'On-site' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'remote', label: 'Remote' },
];
export const optionLabel = (list, v) => list.find((o) => o.value === v)?.label ?? v;

export const VERIFICATION = {
  verified_public: { label: 'Verified public', tone: 'green', hint: 'Found on a public source (linked below)' },
  user_provided: { label: 'User provided', tone: 'blue', hint: 'Entered by you' },
  inferred: { label: 'Inferred', tone: 'amber', hint: 'Not verified — never used for sending' },
  none: { label: 'Unverified', tone: 'gray', hint: 'No verification' },
};
export const REVIEW = {
  pending: { label: 'Needs review', tone: 'amber' },
  approved: { label: 'Approved', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
};
export const ROLE_LABELS = {
  recruiter: 'Recruiter',
  talent_acquisition: 'Talent acquisition',
  hiring_manager: 'Hiring manager',
  engineering_manager: 'Engineering manager',
  tech_lead: 'Tech lead',
  senior_engineer: 'Senior engineer',
  engineer: 'Engineer',
  other: 'Other',
};

export const OUTREACH_STATUSES = [
  { value: 'draft', label: 'Draft', tone: 'gray' },
  { value: 'approved', label: 'Approved', tone: 'indigo' },
  { value: 'sent', label: 'Sent', tone: 'blue' },
  { value: 'replied', label: 'Replied', tone: 'green' },
  { value: 'no_response', label: 'No response', tone: 'amber' },
  { value: 'unsuccessful', label: 'Unsuccessful', tone: 'red' },
];
export const MESSAGE_TYPES = [
  { value: 'recruiter_outreach', label: 'Recruiter outreach', channels: ['email', 'linkedin'] },
  { value: 'hiring_manager', label: 'Hiring manager message', channels: ['email', 'linkedin'] },
  { value: 'referral_request', label: 'Referral request', channels: ['email', 'linkedin'] },
  { value: 'cold_email', label: 'Cold email', channels: ['email'] },
  { value: 'linkedin_connection', label: 'LinkedIn connection note', channels: ['linkedin'] },
  { value: 'linkedin_followup', label: 'LinkedIn follow-up (after connecting)', channels: ['linkedin'] },
  { value: 'followup', label: 'Follow-up', channels: [] },
];
export const TONES = ['professional', 'friendly', 'concise', 'enthusiastic'];
export const CHANNELS = [
  { value: 'email', label: 'Email' },
  { value: 'linkedin', label: 'LinkedIn' },
];
/** Suggest a message type from the contact's role. */
export function suggestType(role, channel) {
  if (channel === 'linkedin') return 'linkedin_connection';
  if (['recruiter', 'talent_acquisition'].includes(role)) return 'recruiter_outreach';
  if (['hiring_manager', 'engineering_manager'].includes(role)) return 'hiring_manager';
  return 'referral_request';
}

export const SENIORITY_LEVELS = ['intern', 'entry', 'mid', 'senior', 'staff', 'principal', 'lead', 'manager', 'director'];
export const JOB_CATEGORIES = ['backend', 'frontend', 'full_stack', 'mobile', 'data', 'machine_learning', 'devops', 'qa', 'security', 'software_engineering', 'other'];
export const EMAIL_STATUS = {
  verified_public: { label: 'Verified public email', short: 'Verified', tone: 'green', hint: 'Published by the company on its own site/posting' },
  user_confirmed: { label: 'Confirmed by you', short: 'Confirmed', tone: 'blue', hint: 'You entered or confirmed this email' },
  public_unverified: { label: 'Public, unverified', short: 'Unverified', tone: 'amber', hint: 'Publicly listed, but not confirmed — confirm before sending' },
  inferred: { label: 'Inferred pattern', short: 'Inferred', tone: 'red', hint: 'Guessed from a pattern — never used for sending' },
  none: { label: 'No email', short: 'None', tone: 'gray', hint: 'No email available' },
};
export const ROLE_LEVEL_LABELS = {
  engineering_manager: 'Engineering manager', hiring_manager: 'Hiring manager', tech_lead: 'Tech lead', engineering_director: 'Engineering director',
  senior_engineer: 'Senior engineer', engineer_ii: 'SDE II', engineer: 'Engineer', recruiter: 'Recruiter', engineer_i: 'SDE I',
  talent_acquisition: 'Talent acquisition', other: 'Other', executive: 'Executive', hr: 'HR', sales_marketing: 'Sales / marketing',
};
