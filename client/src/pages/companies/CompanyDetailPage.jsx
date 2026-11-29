import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Button, Card, CardHeader } from '../../components/ui/index.jsx';
import { FormFields, fieldErrors, toFormValue, fromFormValue } from '../../components/shared/FormFields.jsx';
import { ApplicationStatusBadge } from '../../components/shared/StatusBadge.jsx';
import { ReviewBadge } from '../../components/shared/ContactBits.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { companiesApi, jobsApi } from '../../api/jobs.js';
import { contactsApi } from '../../api/contacts.js';
import { useToast } from '../../context/ToastContext.jsx';

const FIELDS = [
  { name: 'name', label: 'Name', required: true },
  { name: 'website', label: 'Website', placeholder: 'https://company.com', hint: 'Used for team-page discovery and to match jobs to this company' },
  { name: 'linkedin_url', label: 'LinkedIn company page', placeholder: 'https://www.linkedin.com/company/…' },
  { name: 'github_org', label: 'GitHub organization', placeholder: 'org-name', hint: 'Enables GitHub discovery' },
  { name: 'industry', label: 'Industry' },
  { name: 'size', label: 'Size', placeholder: 'e.g. 51-200' },
  { name: 'hq_location', label: 'Headquarters' },
  { name: 'description', label: 'Notes / description', type: 'textarea', rows: 3 },
];

function CompanyForm({ company, onSaved }) {
  const toast = useToast();
  const [values, setValues] = useState(() => Object.fromEntries(FIELDS.map((f) => [f.name, toFormValue(f, company[f.name])])));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      onSaved(await companiesApi.update(company.id, Object.fromEntries(FIELDS.map((f) => [f.name, fromFormValue(f, values[f.name])]))));
      toast.success('Company saved');
    } catch (err) {
      setErrors(fieldErrors(err));
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form onSubmit={save} className="space-y-3 p-5">
      <FormFields fields={FIELDS} values={values} errors={errors} onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))} />
      <div className="flex justify-end">
        <Button type="submit" loading={saving}>
          Save
        </Button>
      </div>
    </form>
  );
}

export default function CompanyDetailPage() {
  const { companyId } = useParams();
  const state = useAsync(async () => {
    const [company, jobs, contacts] = await Promise.all([companiesApi.get(companyId), jobsApi.list({ company_id: companyId }), contactsApi.list({ company_id: companyId })]);
    return { company, jobs, contacts };
  }, [companyId]);

  return (
    <AsyncBoundary state={state}>
      {({ company, jobs, contacts }) => (
        <>
          <PageHeader title={company.name} description={company.domain}>
            <Link to="/companies" className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800">
              <ArrowLeft className="size-3" /> Companies
            </Link>
          </PageHeader>
          <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
            <Card>
              <CardHeader title="Company information" />
              <CompanyForm key={company.updated_at} company={company} onSaved={(c) => state.setData((d) => ({ ...d, company: c }))} />
            </Card>
            <div className="space-y-6">
              <Card>
                <CardHeader title={`Jobs (${jobs.length})`} />
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {jobs.map((j) => (
                    <li key={j.id} className="flex items-center justify-between gap-2 px-5 py-2.5 text-sm">
                      <Link to={`/jobs/${j.id}`} className="truncate hover:underline">
                        {j.title}
                      </Link>
                      <ApplicationStatusBadge status={j.application_status} />
                    </li>
                  ))}
                </ul>
              </Card>
              <Card>
                <CardHeader title={`Contacts (${contacts.length})`} />
                {contacts.length === 0 ? (
                  <p className="p-5 text-sm text-zinc-500">No contacts yet.</p>
                ) : (
                  <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {contacts.map((c) => (
                      <li key={c.id} className="flex items-center justify-between gap-2 px-5 py-2.5 text-sm">
                        <Link to={`/contacts/${c.id}`} className="truncate hover:underline">
                          {c.full_name}
                        </Link>
                        <ReviewBadge status={c.review_status} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
    </AsyncBoundary>
  );
}
