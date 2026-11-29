import { Routes, Route } from 'react-router';
import AppLayout from './components/layout/AppLayout.jsx';
import ComingSoon from './components/shared/ComingSoon.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';

const soon = (title, milestone, description) => <ComingSoon title={title} milestone={milestone} description={description} />;

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<DashboardPage />} />
        <Route path="profile" element={soon('Profile & Resume', 2, 'Your professional profile — the source of truth for outreach.')} />
        <Route path="jobs" element={soon('Jobs', 3)} />
        <Route path="jobs/new" element={soon('Add Job', 3)} />
        <Route path="jobs/:jobId" element={soon('Job Details', 3)} />
        <Route path="jobs/:jobId/discover" element={soon('Discover Contacts', 4)} />
        <Route path="companies" element={soon('Companies', 4)} />
        <Route path="companies/:companyId" element={soon('Company Details', 4)} />
        <Route path="contacts" element={soon('Contacts', 4)} />
        <Route path="contacts/:contactId" element={soon('Contact Details', 4)} />
        <Route path="applications" element={soon('Applications', 3)} />
        <Route path="outreach" element={soon('Outreach History', 5)} />
        <Route path="outreach/:outreachId" element={soon('Outreach Composer', 5)} />
        <Route path="followups" element={soon('Follow-ups', 7)} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
