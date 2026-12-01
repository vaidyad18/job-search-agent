import { Field } from '../ui/index.jsx';

/**
 * Config-driven form fields. Field types:
 *  text | textarea | select (options) | lines (string[] one per line) | tags (string[] comma-separated) | number
 */
export function toFormValue(field, value) {
  if (field.type === 'lines') return (value || []).join('\n');
  if (field.type === 'tags') return (value || []).join(', ');
  return value ?? '';
}

export function fromFormValue(field, value) {
  if (field.type === 'lines') return String(value).split('\n').map((s) => s.trim()).filter(Boolean);
  if (field.type === 'tags') return String(value).split(',').map((s) => s.trim()).filter(Boolean);
  if (field.type === 'number') return value === '' ? null : Number(value);
  return value === '' ? null : value;
}

export function FormFields({ fields, values, onChange, errors = {}, badges = {} }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((f) => {
        const common = { className: 'input', value: values[f.name] ?? '', onChange: (e) => onChange(f.name, e.target.value), placeholder: f.placeholder };
        const wide = ['textarea', 'lines'].includes(f.type) || f.wide;
        return (
          <div key={f.name} className={wide ? 'sm:col-span-2' : ''}>
            <Field label={<>{f.label + (f.required ? ' *' : '')}{badges[f.name] && <span className="ml-1.5 align-middle">{badges[f.name]}</span>}</>} hint={f.hint} error={errors[f.name]}>
              {f.type === 'textarea' || f.type === 'lines' ? (
                <textarea rows={f.rows || 4} {...common} />
              ) : f.type === 'select' ? (
                <select {...common}>
                  {!f.required && <option value="">—</option>}
                  {f.options.map((o) => (
                    <option key={o.value ?? o} value={o.value ?? o}>
                      {o.label ?? o}
                    </option>
                  ))}
                </select>
              ) : (
                <input type={f.type === 'number' ? 'number' : 'text'} step="any" {...common} />
              )}
            </Field>
          </div>
        );
      })}
    </div>
  );
}

/** Map API validation details ({path,message}[]) to { field: message }. */
export const fieldErrors = (err) => Object.fromEntries((err?.details || []).map((d) => [String(d.path).split('.')[0], d.message]));
