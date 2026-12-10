
import { useState } from 'react';
import { Outlet } from 'react-router';
import { Menu } from 'lucide-react';
import Sidebar from './Sidebar.jsx';

export default function AppLayout() {
  const [open, setOpen] = useState(false);

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <Sidebar
        open={open}
        onClose={() => setOpen(false)}
      />

      <div className="lg:pl-60">
        <header className="sticky top-0 z-20 flex h-14 items-center border-b border-zinc-200 bg-white/90 px-4 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90 lg:hidden">
          <button
            onClick={() => setOpen(true)}
            aria-label="Open navigation menu"
            className="text-zinc-600 dark:text-zinc-300"
          >
            <Menu className="size-5" />
          </button>

          <span className="ml-3 text-sm font-semibold">
            Referral Agent
          </span>
        </header>

        <main className="mx-auto min-h-screen max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
