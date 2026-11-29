import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button, Card, CardHeader, EmptyState } from '../../components/ui/index.jsx';
import Modal from '../../components/shared/Modal.jsx';
import { FormFields, toFormValue, fromFormValue, fieldErrors } from '../../components/shared/FormFields.jsx';
import { profileApi } from '../../api/profile.js';
import { useToast } from '../../context/ToastContext.jsx';

export default function SectionCard({ section, config, items, onChange }) {
  const toast = useToast();
  const [editing, setEditing] = useState(null); // null | 'new' | item
  const [values, setValues] = useState({});
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  function open(item) {
    const src = item === 'new' ? config.defaults || {} : item;
    setValues(Object.fromEntries(config.fields.map((f) => [f.name, toFormValue(f, src[f.name])])));
    setErrors({});
    setEditing(item);
  }

  async function save() {
    setSaving(true);
    const payload = Object.fromEntries(config.fields.map((f) => [f.name, fromFormValue(f, values[f.name])]));
    try {
      if (editing === 'new') {
        const created = await profileApi.createItem(section, payload);
        onChange([...items, created]);
      } else {
        const updated = await profileApi.updateItem(section, editing.id, payload);
        onChange(items.map((i) => (i.id === updated.id ? updated : i)));
      }
      setEditing(null);
      toast.success('Saved');
    } catch (err) {
      setErrors(fieldErrors(err));
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(item) {
    if (!confirm(`Delete this ${config.singular}?`)) return;
    try {
      await profileApi.deleteItem(section, item.id);
      onChange(items.filter((i) => i.id !== item.id));
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <Card>
      <CardHeader
        title={config.title}
        action={
          <Button size="sm" variant="secondary" icon={Plus} onClick={() => open('new')}>
            Add
          </Button>
        }
      />
      {items.length === 0 ? (
        <EmptyState title={`No ${config.title.toLowerCase()} yet`} description="Add entries manually or import them from your resume." />
      ) : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {items.map((item) => (
            <li key={item.id} className="group flex items-start justify-between gap-4 px-5 py-3">
              <div className="min-w-0">
                <div className="text-sm font-medium">{config.primary(item)}</div>
                {config.secondary(item) && <div className="mt-0.5 text-xs text-zinc-500">{config.secondary(item)}</div>}
                {item.bullets?.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-zinc-600 dark:text-zinc-400">
                    {item.bullets.slice(0, 4).map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex shrink-0 gap-1 opacity-60 group-hover:opacity-100">
                <Button size="sm" variant="ghost" icon={Pencil} onClick={() => open(item)} aria-label="Edit" />
                <Button size="sm" variant="ghost" icon={Trash2} onClick={() => remove(item)} aria-label="Delete" />
              </div>
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={`${editing === 'new' ? 'Add' : 'Edit'} ${config.singular}`}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={save} loading={saving}>
              Save
            </Button>
          </>
        }
      >
        <FormFields fields={config.fields} values={values} errors={errors} onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))} />
      </Modal>
    </Card>
  );
}
