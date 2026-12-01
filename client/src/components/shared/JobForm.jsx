import { FormFields, toFormValue, fromFormValue } from './FormFields.jsx';
import { Badge } from '../ui/index.jsx';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, SENIORITY_LEVELS, JOB_CATEGORIES } from '../../lib/constants.js';
import { humanize } from '../../lib/format.js';

const opts = (list) => list.map((v) => ({ value: v, label: humanize(v) }));

export const JOB_SECTIONS = [
  {
    title: 'Role',
    fields: [
      { name: 'title', label: 'Job title', required: true },
      { name: 'location', label: 'Location' },
      { name: 'workplace_type', label: 'Work mode', type: 'select', options: WORKPLACE_TYPES },
      { name: 'employment_type', label: 'Employment type', type: 'select', options: EMPLOYMENT_TYPES },
      { name: 'seniority_level', label: 'Seniority', type: 'select', options: opts(SENIORITY_LEVELS) },
      { name: 'job_category', label: 'Category', type: 'select', options: opts(JOB_CATEGORIES) },
      { name: 'department', label: 'Department / team' },
    ],
  },
  {
    title: 'Experience & compensation',
    fields: [
      { name: 'experience_text', label: 'Experience requirement', placeholder: 'e.g. 2-4 years' },
      { name: 'experience_min', label: 'Min years', type: 'number' },
      { name: 'experience_max', label: 'Max years', type: 'number' },
      { name: 'salary_min', label: 'Salary min', type: 'number' },
      { name: 'salary_max', label: 'Salary max', type: 'number' },
      { name: 'salary_currency', label: 'Currency', placeholder: 'INR, USD…' },
      { name: 'salary_period', label: 'Per', type: 'select', options: opts(['year', 'month', 'hour']) },
    ],
  },
  {
    title: 'Skills',
    fields: [
      { name: 'required_skills', label: 'Required skills', type: 'tags', wide: true, hint: 'Comma-separated' },
      { name: 'nice_to_have_skills', label: 'Preferred skills', type: 'tags', wide: true },
      { name: 'tech_stack', label: 'Tech stack', type: 'tags', wide: true },
    ],
  },
  {
    title: 'Requirements & details',
    fields: [
      { name: 'key_requirements', label: 'Key requirements', type: 'lines', rows: 4, hint: 'One per line' },
      { name: 'responsibilities', label: 'Responsibilities', type: 'lines', rows: 5 },
      { name: 'qualifications', label: 'Required qualifications', type: 'lines', rows: 5 },
      { name: 'education_requirements', label: 'Education', type: 'lines', rows: 2 },
      { name: 'benefits', label: 'Benefits', type: 'lines', rows: 3 },
    ],
  },
  {
    title: 'Links & description',
    fields: [
      { name: 'job_url', label: 'Job posting URL' },
      { name: 'application_url', label: 'Application URL' },
      { name: 'description', label: 'Job description', type: 'textarea', rows: 10 },
    ],
  },
];
export const JOB_FIELDS = JOB_SECTIONS.flatMap((s) => s.fields);

export const jobToForm = (job) => Object.fromEntries(JOB_FIELDS.map((f) => [f.name, toFormValue(f, job?.[f.name])]));
export const formToJob = (values) => Object.fromEntries(JOB_FIELDS.map((f) => [f.name, fromFormValue(f, values[f.name])]));

const STATUS = { explicit: ['green', 'In JD'], inferred: ['amber', 'Inferred'], not_found: ['gray', 'Not found'] };

/** Small provenance badge: In JD / Inferred / Not found (+ confidence), or Edited. */
export function FieldStatus({ meta }) {
  if (!meta) return null;
  if (meta.source === 'user') return <Badge tone="blue">Edited</Badge>;
  const [tone, label] = STATUS[meta.status] || STATUS.not_found;
  return (
    <span title={`${label}${meta.source ? ` · source: ${humanize(meta.source)}` : ''}`}>
      <Badge tone={tone}>
        {label}
        {meta.status !== 'not_found' && ` · ${Math.round(meta.confidence * 100)}%`}
      </Badge>
    </span>
  );
}

export default function JobForm({ values, onChange, errors, meta }) {
  const badges = meta ? Object.fromEntries(JOB_FIELDS.map((f) => [f.name, <FieldStatus key={f.name} meta={meta[f.name]} />])) : {};
  return (
    <div className="space-y-6">
      {JOB_SECTIONS.map((s) => (
        <section key={s.title}>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{s.title}</h3>
          <FormFields fields={s.fields} values={values} errors={errors} onChange={onChange} badges={badges} />
        </section>
      ))}
    </div>
  );
}
