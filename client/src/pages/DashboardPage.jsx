import { Link } from 'react-router';
import { Briefcase, ClipboardList, Users, Mail, Share2, MessageSquareReply, CalendarCheck, Trophy, CalendarClock, Send, UserCheck, Plus } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary, Button, Card } from '../components/ui/index.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { systemApi } from '../api/system.js';

const STATS = [
  { key: 'jobs', label: 'Jobs saved', icon: Briefcase },
  { key: 'applications', label: 'Applications', icon: ClipboardList },
  { key: 'applied', label: 'Applications submitted', icon: Send },
  { key: 'recruitersContacted', label: 'Recruiters contacted', icon: UserCheck },
  { key: 'contacts', label: 'Contacts discovered', icon: Users },
  { key: 'emailsSent', label: 'Emails sent', icon: Mail },
  { key: 'linkedinSent', label: 'LinkedIn messages sent', icon: Share2 },
  { key: 'replies', label: 'Replies received', icon: MessageSquareReply },
  { key: 'interviews', label: 'Interviews scheduled', icon: CalendarCheck },
  { key: 'offers', label: 'Offers', icon: Trophy },
  { key: 'followupsDue', label: 'Follow-ups due', icon: CalendarClock, highlight: true },
];

export default function DashboardPage() {
  const state = useAsync(() => systemApi.dashboardSummary(), []);
  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Your job search at a glance."
        actions={
          <Link to="/jobs/new">
            <Button icon={Plus}>Add job</Button>
          </Link>
        }
      />
      <AsyncBoundary state={state}>
        {(s) => (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {STATS.map(({ key, label, icon: Icon, highlight }) => (
              <Card key={key} className="p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</span>
                  <Icon className={highlight && s[key] > 0 ? 'size-4 text-amber-500' : 'size-4 text-zinc-400'} />
                </div>
                <div className="mt-2 text-2xl font-semibold tabular-nums">{s[key] ?? 0}</div>
              </Card>
            ))}
          </div>
        )}
      </AsyncBoundary>
    </>
  );
}
