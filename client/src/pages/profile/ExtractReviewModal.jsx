import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/index.jsx';
import Modal from '../../components/shared/Modal.jsx';
import { profileApi } from '../../api/profile.js';
import { useToast } from '../../context/ToastContext.jsx';
import { SECTIONS } from './sections.js';

const LIST_SECTIONS = ['skills', 'experiences', 'projects', 'education', 'achievements'];
const label = { skills: (s) => s.name, ...Object.fromEntries(Object.entries(SECTIONS).map(([k, v]) => [k, v.primary])) };
const BASIC_LABELS = { full_name: 'Name', headline: 'Headline', email: 'Email', phone: 'Phone', location: 'Location', summary: 'Summary', years_of_experience: 'Years of experience' };

/** Review AI-extracted data item by item before anything is written to the profile. */
export default function ExtractReviewModal({ proposal, onClose, onImported }) {
  const toast = useToast();
  const [selected, setSelected] = useState({});
  const [mode, setMode] = useState('merge');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!proposal) return;
    const sel = { basics: Object.fromEntries(Object.keys(BASIC_LABELS).map((k) => [k, proposal.basics[k] != null])) };
    sel.links = true;
    for (const s of LIST_SECTIONS) sel[s] = proposal[s].map(() => true);
    setSelected(sel);
  }, [proposal]);

  if (!proposal || !selected.basics) return null;
  const toggle = (section, i) => setSelected((s) => ({ ...s, [section]: s[section].map((v, j) => (j === i ? !v : v)) }));

  async function apply() {
    setSaving(true);
    try {
      const basics = Object.fromEntries(Object.keys(BASIC_LABELS).filter((k) => selected.basics[k]).map((k) => [k, proposal.basics[k]]));
      if (selected.links) basics.links = proposal.basics.links;
      const payload = { mode, basics, ...Object.fromEntries(LIST_SECTIONS.map((s) => [s, proposal[s].filter((_, i) => selected[s][i])])) };
      const res = await profileApi.importProfile(payload);
      const added = LIST_SECTIONS.map((s) => res.summary[s]).reduce((a, b) => a + b, 0);
      toast.success(`Profile updated (${added} items added)`);
      onImported(res.profile);
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Review extracted profile"
      description="AI extraction can make mistakes. Untick anything wrong — you can edit details after import."
      footer={
        <>
          <select className="input mr-auto w-auto" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Import mode">
            <option value="merge">Merge (add new, keep existing)</option>
            <option value="replace">Replace sections with these items</option>
          </select>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={apply} loading={saving}>
            Import selected
          </Button>
        </>
      }
    >
      <div className="max-h-[60vh] space-y-5 overflow-y-auto pr-1">
        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">Basics</h3>
          <div className="space-y-1.5">
            {Object.entries(BASIC_LABELS).map(([k, l]) =>
              proposal.basics[k] != null ? (
                <label key={k} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={selected.basics[k]} onChange={() => setSelected((s) => ({ ...s, basics: { ...s.basics, [k]: !s.basics[k] } }))} />
                  <span>
                    <span className="text-zinc-500">{l}:</span> <span className="line-clamp-3">{String(proposal.basics[k])}</span>
                  </span>
                </label>
              ) : null
            )}
            {proposal.basics.links?.length > 0 && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={selected.links} onChange={() => setSelected((s) => ({ ...s, links: !s.links }))} />
                <span>
                  <span className="text-zinc-500">Links:</span> {proposal.basics.links.map((l) => l.url).join(', ')}
                </span>
              </label>
            )}
          </div>
        </section>
        {LIST_SECTIONS.map((s) =>
          proposal[s].length ? (
            <section key={s}>
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                {s} ({proposal[s].length})
              </h3>
              <div className={s === 'skills' ? 'flex flex-wrap gap-x-4 gap-y-1.5' : 'space-y-1.5'}>
                {proposal[s].map((item, i) => (
                  <label key={i} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={selected[s][i]} onChange={() => toggle(s, i)} />
                    <span>{label[s](item)}</span>
                  </label>
                ))}
              </div>
            </section>
          ) : null
        )}
      </div>
    </Modal>
  );
}
