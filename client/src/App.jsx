import { Routes, Route } from 'react-router';
import AppLayout from './components/layout/AppLayout.jsx';
import ComingSoon from './components/shared/ComingSoon.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import ProfilePage from './pages/ProfilePage.jsx';
import JobsPage from './pages/jobs/JobsPage.jsx';
import AddJobPage from './pages/jobs/AddJobPage.jsx';
import JobDetailPage from './pages/jobs/JobDetailPage.jsx';
import ApplicationsPage from './pages/ApplicationsPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';

const soon = (title, milestone, description) => <ComingSoon title={title} milestone={milestone} description={description} />;

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<DashboardPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="jobs" element={<JobsPage />} />
        <Route path="jobs/new" element={<AddJobPage />} />
        <Route path="jobs/:jobId" element={<JobDetailPage />} />
        <Route path="jobs/:jobId/discover" element={soon('Discover Contacts', 4)} />
        <Route path="companies" element={soon('Companies', 4)} />
        <Route path="companies/:companyId" element={soon('Company Details', 4)} />
        <Route path="contacts" element={soon('Contacts', 4)} />
        <Route path="contacts/:contactId" element={soon('Contact Details', 4)} />
        <Route path="applications" element={<ApplicationsPage />} />
        <Route path="outreach" element={soon('Outreach History', 5)} />
        <Route path="outreach/:outreachId" element={soon('Outreach Composer', 5)} />
        <Route path="followups" element={soon('Follow-ups', 7)} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
