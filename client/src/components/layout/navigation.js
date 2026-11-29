import { LayoutDashboard, Briefcase, Users, UserCircle, Send, ClipboardList, CalendarClock, Settings, Building2 } from 'lucide-react';

export const NAV_SECTIONS = [
  {
    items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true }],
  },
  {
    title: 'Pipeline',
    items: [
      { to: '/jobs', label: 'Jobs', icon: Briefcase },
      { to: '/companies', label: 'Companies', icon: Building2 },
      { to: '/contacts', label: 'Contacts', icon: Users },
      { to: '/applications', label: 'Applications', icon: ClipboardList },
    ],
  },
  {
    title: 'Outreach',
    items: [
      { to: '/outreach', label: 'Outreach', icon: Send },
      { to: '/followups', label: 'Follow-ups', icon: CalendarClock },
    ],
  },
  {
    title: 'You',
    items: [
      { to: '/profile', label: 'Profile & Resume', icon: UserCircle },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];
