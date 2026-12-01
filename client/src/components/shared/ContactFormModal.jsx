import { useEffect, useState } from 'react';
import { Button } from '../ui/index.jsx';
import Modal from './Modal.jsx';
import { FormFields, fieldErrors, toFormValue, fromFormValue } from './FormFields.jsx';
import { contactsApi } from '../../api/contacts.js';
import { useToast } from '../../context/ToastContext.jsx';
import { ROLE_LABELS, VERIFICATION, EMAIL_STATUS } from '../../lib/constants.js';

const FIELDS = [
  { name: 'full_name', label: 'Full name', required: true },
  { name: 'designation', label: 'Designation', placeholder: 'e.g. Technical Recruiter' },
  { name: 'linkedin_url', label: 'LinkedIn profile URL', placeholder: 'https://www.linkedin.com/in/…', wide: true },
  { name: 'email', label: 'Professional email', hint: 'Only add an email you know is correct — never a guessed pattern.' },
  { name: 'department', label: 'Department' },
  { name: 'location', label: 'Location' },
  { name: 'role_category', label: 'Role (auto-detected if empty)', type: 'select', options: Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label })) },
  { name: 'notes', label: 'Notes', type: 'textarea', rows: 3 },
];
const EDIT_FIELDS = [
  ...FIELDS,
  { name: 'email_status', label: 'Email status', type: 'select', required: true, hint: 'Only “Verified public email” or “Confirmed by you” can be used for sending.', options: Object.entries(EMAIL_STATUS).map(([value, v]) => ({ value, label: v.label })) },
  { name: 'verification_status', label: 'Profile details verification', type: 'select', required: true, options: Object.entries(VERIFICATION).map(([value, v]) => ({ value, label: v.label })) },
];

/** Create (companyId + optional jobId) or edit (contact) a contact. */
export default function ContactFormModal({ open, onClose, onSaved, companyId, jobId, contact }) {
  const toast = useToast();
  const fields = contact ? EDIT_FIELDS : FIELDS;
  const [values, setValues] = useState({});
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [dupe, setDupe] = useState(null);

  useEffect(() => {
    if (open) {
      setValues(Object.fromEntries(fields.map((f) => [f.name, toFormValue(f, contact?.[f.name])])));
      setErrors({});
      setDupe(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, contact]);

  async function save(force = false) {
    setSaving(true);
    setErrors({});
    try {
      const payload = Object.fromEntries(fields.map((f) => [f.name, fromFormValue(f, values[f.name])]));
      if (!payload.role_category) delete payload.role_category;
      const saved = contact ? await contactsApi.update(contact.id, payload) : await contactsApi.create({ ...payload, company_id: companyId, ...(jobId ? { job_id: jobId } : {}), force });
      toast.success(contact ? 'Contact updated' : 'Contact added');
      onSaved(saved);
      onClose();
    } catch (err) {
      if (err.code === 'POSSIBLE_DUPLICATE') setDupe(err.message);
      else {
        setErrors(fieldErrors(err));
        toast.error(err.message);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={contact ? 'Edit contact' : 'Add contact'}
      description={contact ? null : 'Paste details from a profile you looked up yourself. Manually added contacts are marked "user provided".'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {dupe ? (
            <Button onClick={() => save(true)} loading={saving}>
              Add anyway
            </Button>
          ) : (
            <Button onClick={() => save(false)} loading={saving}>
              Save
            </Button>
          )}
        </>
      }
    >
      {dupe && <div className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">{dupe}. Is this a different person?</div>}
      <FormFields fields={fields} values={values} errors={errors} onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))} />
    </Modal>
  );
}
