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
