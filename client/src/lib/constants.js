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
