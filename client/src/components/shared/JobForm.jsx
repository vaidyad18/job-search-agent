import { FormFields, toFormValue, fromFormValue } from './FormFields.jsx';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from '../../lib/constants.js';

export const JOB_FIELDS = [
  { name: 'title', label: 'Job title', required: true },
  { name: 'location', label: 'Location' },
  { name: 'employment_type', label: 'Employment type', type: 'select', options: EMPLOYMENT_TYPES },
  { name: 'workplace_type', label: 'Workplace', type: 'select', options: WORKPLACE_TYPES },
  { name: 'department', label: 'Department / team' },
  { name: 'experience_text', label: 'Experience requirement', placeholder: 'e.g. 2-4 years' },
  { name: 'experience_min', label: 'Min years', type: 'number' },
  { name: 'experience_max', label: 'Max years', type: 'number' },
  { name: 'required_skills', label: 'Required skills', type: 'tags', wide: true, hint: 'Comma-separated' },
  { name: 'nice_to_have_skills', label: 'Nice-to-have skills', type: 'tags', wide: true },
  { name: 'job_url', label: 'Job posting URL' },
  { name: 'application_url', label: 'Application URL' },
  { name: 'description', label: 'Job description', type: 'textarea', rows: 12 },
];

export const jobToForm = (job) => Object.fromEntries(JOB_FIELDS.map((f) => [f.name, toFormValue(f, job?.[f.name])]));
export const formToJob = (values) => Object.fromEntries(JOB_FIELDS.map((f) => [f.name, fromFormValue(f, values[f.name])]));

export default function JobForm({ values, onChange, errors }) {
  return <FormFields fields={JOB_FIELDS} values={values} errors={errors} onChange={onChange} />;
}
