import { useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router';
import { LogOut, Moon, Settings, Sparkles, Sun, UserCircle, Plug } from 'lucide-react';
import { PRIMARY_NAV } from './navigation.js';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { cn } from '../../lib/cn.js';
import { useFollowupDueCount } from '../../hooks/useFollowupDueCount.js';

const PANEL_ICONS = { profile: UserCircle, settings: Plug };

/** Small settings menu: profile, settings and theme live here instead of in the primary navigation. */
function SettingsMenu({ onOpenPanel }) {
  const { theme, toggle } = useTheme();
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const item = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800';
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Settings menu"
        className="flex size-9 items-center justify-center rounded-full text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        <Settings className="size-[18px]" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-60 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
          {['profile', 'settings'].map((id) => {
            const Icon = PANEL_ICONS[id];
            return (
              <button
                key={id}
                role="menuitem"
                className={item}
                onClick={() => {
                  setOpen(false);
                  onOpenPanel(id);
                }}
              >
                <Icon className="size-4 text-zinc-400" />
                {id === 'profile' ? 'Profile & resume' : 'Settings & integrations'}
              </button>
            );
          })}
          <div className="my-1 h-px bg-zinc-100 dark:bg-zinc-800" />
          <button role="menuitem" className={item} onClick={toggle}>
            {theme === 'dark' ? <Sun className="size-4 text-zinc-400" /> : <Moon className="size-4 text-zinc-400" />}
            {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          {auth.required && (
            <>
              <div className="my-1 h-px bg-zinc-100 dark:bg-zinc-800" />
              <button
                role="menuitem"
                className={item}
                onClick={() => {
                  setOpen(false);
                  auth.signOut();
                }}
              >
                <LogOut className="size-4 text-zinc-400" />
                Sign out
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function TopBar({ onOpenPanel }) {
  const due = useFollowupDueCount();
  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-white/85 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-950/85">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-6">
        <NavLink to="/" className="flex items-center gap-2 font-semibold tracking-tight text-zinc-900 dark:text-white">
          <span className="flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm">
            <Sparkles className="size-3.5" />
          </span>
          <span className="hidden sm:inline">Referral Agent</span>
        </NavLink>

        <nav aria-label="Primary" className="mx-auto flex items-center gap-1 rounded-full bg-zinc-100 p-1 dark:bg-zinc-900">
          {PRIMARY_NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              title={label}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors sm:px-3.5',
                  isActive ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                )
              }
            >
              {/* M8.5: room for the badge so it never covers the label beside it */}
              <span className={cn('relative', to === '/dashboard' && due > 0 && 'sm:mr-2')}>
                <Icon className="size-4" />
                {/* M8.2: follow-ups overdue or due today */}
                {to === '/dashboard' && due > 0 && <span className="absolute -top-1.5 -right-2 flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] leading-4 font-semibold text-white">{due > 99 ? '99+' : due}</span>}
              </span>
              {/* Icons only on narrow phones (three pills + settings must fit); the label stays for screen readers. */}
              <span className="max-sm:sr-only">
                {label}
                {to === '/dashboard' && due > 0 && <span className="sr-only">{` (${due} follow-up${due === 1 ? '' : 's'} due)`}</span>}
              </span>
            </NavLink>
          ))}
        </nav>

        <SettingsMenu onOpenPanel={onOpenPanel} />
      </div>
    </header>
  );
}
