import { useState } from 'react';
import { Button, Card, CardHeader } from '../../components/ui/index.jsx';
import { FormFields, toFormValue, fromFormValue, fieldErrors } from '../../components/shared/FormFields.jsx';
import { profileApi } from '../../api/profile.js';
import { useToast } from '../../context/ToastContext.jsx';

const FIELDS = [
  { name: 'full_name', label: 'Full name' },
  { name: 'headline', label: 'Headline', placeholder: 'Full-stack developer (React, Node.js)' },
  { name: 'email', label: 'Email' },
  { name: 'phone', label: 'Phone' },
  { name: 'location', label: 'Location' },
  {
    name: 'experience_level',
    label: 'Experience level',
    type: 'select',
    options: ['student', 'fresher', 'junior', 'mid', 'senior', 'lead'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
  },
  { name: 'years_of_experience', label: 'Years of experience', type: 'number' },
  { name: 'preferred_roles', label: 'Preferred roles', type: 'tags', hint: 'Comma-separated' },
  { name: 'preferred_locations', label: 'Preferred locations', type: 'tags', wide: true, hint: 'Comma-separated (e.g. Bengaluru, Remote)' },
  { name: 'summary', label: 'Professional summary', type: 'textarea', rows: 5 },
];

const linksToText = (links) => (links || []).map((l) => `${l.label} | ${l.url}`).join('\n');
const textToLinks = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, url] = line.includes('|') ? line.split('|').map((s) => s.trim()) : ['Link', line];
      return { label: label || 'Link', url };
    });

export default function BasicsCard({ basics, onChange }) {
  const toast = useToast();
  const [values, setValues] = useState(() => ({ ...Object.fromEntries(FIELDS.map((f) => [f.name, toFormValue(f, basics[f.name])])), links: linksToText(basics.links) }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      const payload = Object.fromEntries(FIELDS.map((f) => [f.name, fromFormValue(f, values[f.name])]));
      payload.links = textToLinks(values.links);
      onChange(await profileApi.updateBasics(payload));
      toast.success('Profile saved');
    } catch (err) {
      setErrors(fieldErrors(err));
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader title="Basics & preferences" />
      <form onSubmit={save} className="space-y-3 p-5">
        <FormFields fields={FIELDS} values={values} errors={errors} onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))} />
        <FormFields
          fields={[{ name: 'links', label: 'Links', type: 'lines', rows: 3, hint: 'One per line as "Label | https://url"' }]}
          values={values}
          errors={errors}
          onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
        />
        <div className="flex justify-end">
          <Button type="submit" loading={saving}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}
