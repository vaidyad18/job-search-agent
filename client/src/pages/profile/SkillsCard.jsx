import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, Card, CardHeader } from '../../components/ui/index.jsx';
import { profileApi } from '../../api/profile.js';
import { useToast } from '../../context/ToastContext.jsx';

const CATEGORIES = ['language', 'framework', 'database', 'cloud', 'tool', 'other'];

export default function SkillsCard({ skills, onChange }) {
  const toast = useToast();
  const [input, setInput] = useState('');
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(false);

  async function add(e) {
    e.preventDefault();
    const names = input.split(',').map((s) => s.trim()).filter(Boolean);
    if (!names.length) return;
    setBusy(true);
    const added = [];
    for (const name of names) {
      try {
        added.push(await profileApi.createItem('skills', { name, category: category || null }));
      } catch (err) {
        toast.error(err.code === 'DUPLICATE' ? `"${name}" is already listed` : err.message);
      }
    }
    onChange([...skills, ...added]);
    setInput('');
    setBusy(false);
  }

  async function remove(skill) {
    try {
      await profileApi.deleteItem('skills', skill.id);
      onChange(skills.filter((s) => s.id !== skill.id));
    } catch (err) {
      toast.error(err.message);
    }
  }

  const grouped = Object.entries(
    skills.reduce((acc, s) => {
      (acc[s.category || 'uncategorised'] ||= []).push(s);
      return acc;
    }, {})
  );

  return (
    <Card>
      <CardHeader title="Technical skills" description="Only list skills you can discuss confidently — messages will reference them." />
      <div className="space-y-4 p-5">
        <form onSubmit={add} className="flex flex-wrap gap-2">
          <input className="input min-w-48 flex-1" placeholder="Add skills, comma-separated (e.g. React, Node.js)" value={input} onChange={(e) => setInput(e.target.value)} />
          <select className="input w-auto" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
            <option value="">Category…</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <Button type="submit" loading={busy}>
            Add
          </Button>
        </form>
        {skills.length === 0 ? (
          <p className="text-sm text-zinc-500">No skills yet.</p>
        ) : (
          grouped.map(([cat, list]) => (
            <div key={cat}>
              <div className="mb-1.5 text-[11px] font-medium tracking-wide text-zinc-400 uppercase">{cat}</div>
              <div className="flex flex-wrap gap-1.5">
                {list.map((s) => (
                  <span key={s.id} className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 py-0.5 pr-1 pl-2 text-xs dark:border-zinc-700 dark:bg-zinc-800">
                    {s.name}
                    <button onClick={() => remove(s)} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700" aria-label={`Remove ${s.name}`}>
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}
