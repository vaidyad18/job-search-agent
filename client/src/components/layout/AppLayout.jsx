import { useCallback } from 'react';
import { Outlet, useSearchParams } from 'react-router';
import TopBar from './TopBar.jsx';
import SettingsPanel from './SettingsPanel.jsx';
import { isPanel } from './navigation.js';

/** App shell: top bar with the two primary pages, and the settings slide-over (opened with ?panel=profile|settings). */
export default function AppLayout() {
  const [params, setParams] = useSearchParams();
  const panel = isPanel(params.get('panel')) ? params.get('panel') : null;
  const setPanel = useCallback(
    (id) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (id) next.set('panel', id);
          else next.delete('panel');
          return next;
        },
        { replace: !!panel === !!id }
      ),
    [setParams, panel]
  );

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <TopBar onOpenPanel={setPanel} />
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
        <Outlet />
      </main>
      <SettingsPanel panel={panel} onSelect={setPanel} onClose={() => setPanel(null)} />
    </div>
  );
}
