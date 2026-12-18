import { useEffect } from 'react';
import { X } from 'lucide-react';
import { PANELS } from './navigation.js';
import ProfilePage from '../../pages/ProfilePage.jsx';
import SettingsPage from '../../pages/SettingsPage.jsx';
import { cn } from '../../lib/cn.js';

const CONTENT = { profile: ProfilePage, settings: SettingsPage };

/**
 * Slide-over that hosts the existing Profile & Resume and Settings screens (unchanged), so they stay one click away
 * without being primary pages. `panel` is the open panel id or null.
 */
export default function SettingsPanel({ panel, onSelect, onClose }) {
  useEffect(() => {
    if (!panel) return;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [panel, onClose]);

  if (!panel) return null;
  const Content = CONTENT[panel];
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-zinc-950/30 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <aside role="dialog" aria-modal="true" aria-label={PANELS.find((p) => p.id === panel)?.label} className="relative flex h-full w-full max-w-3xl flex-col bg-zinc-50 shadow-2xl dark:bg-zinc-950">
        <div className="flex items-center gap-2 border-b border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
          <div role="tablist" className="flex gap-1 rounded-full bg-zinc-100 p-1 dark:bg-zinc-800">
            {PANELS.map((p) => (
              <button
                key={p.id}
                role="tab"
                aria-selected={panel === p.id}
                onClick={() => onSelect(p.id)}
                className={cn(
                  'rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
                  panel === p.id ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-900 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <button onClick={onClose} className="ml-auto flex size-9 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">{Content && <Content />}</div>
      </aside>
    </div>
  );
}
