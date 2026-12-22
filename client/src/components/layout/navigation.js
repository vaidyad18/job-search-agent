import { Home, LayoutDashboard, Rss } from 'lucide-react';

/** The primary destinations. Everything else is reached from them (or from the settings menu). */
export const PRIMARY_NAV = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/feed', label: 'Job Feed', icon: Rss },
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
];

/** Secondary panels opened from the settings menu (URL: ?panel=<id>), so they never become separate pages. */
export const PANELS = [
  { id: 'profile', label: 'Profile & resume', description: 'What every email is allowed to say about you.' },
  { id: 'settings', label: 'Settings & integrations', description: 'Gmail, AI provider, sending limits and defaults.' },
];
export const isPanel = (id) => PANELS.some((p) => p.id === id);

/** Where /settings and /profile now lead: Home with that panel open, keeping any other query parameters. */
export function panelUrl(panel, search = '') {
  const params = new URLSearchParams(search);
  params.set('panel', panel);
  return `/?${params}`;
}
