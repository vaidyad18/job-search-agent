import { Routes, Route } from 'react-router';
import AppLayout from './components/layout/AppLayout.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import ProfilePage from './pages/ProfilePage.jsx';
import JobsPage from './pages/jobs/JobsPage.jsx';
import AddJobPage from './pages/jobs/AddJobPage.jsx';
import JobDetailPage from './pages/jobs/JobDetailPage.jsx';
import ApplicationsPage from './pages/ApplicationsPage.jsx';
import DiscoverContactsPage from './pages/contacts/DiscoverContactsPage.jsx';
import ContactsPage from './pages/contacts/ContactsPage.jsx';
import ContactDetailPage from './pages/contacts/ContactDetailPage.jsx';
import CompaniesPage from './pages/companies/CompaniesPage.jsx';
import CompanyDetailPage from './pages/companies/CompanyDetailPage.jsx';
import OutreachPage from './pages/outreach/OutreachPage.jsx';
import FollowupsPage from './pages/FollowupsPage.jsx';
import CampaignPage from './pages/campaign/CampaignPage.jsx';
import OutreachComposerPage from './pages/outreach/OutreachComposerPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';


export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<DashboardPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="jobs" element={<JobsPage />} />
        <Route path="jobs/new" element={<AddJobPage />} />
        <Route path="jobs/:jobId" element={<JobDetailPage />} />
        <Route path="jobs/:jobId/discover" element={<DiscoverContactsPage />} />
        <Route path="jobs/:jobId/campaign" element={<CampaignPage />} />
        <Route path="companies" element={<CompaniesPage />} />
        <Route path="companies/:companyId" element={<CompanyDetailPage />} />
        <Route path="contacts" element={<ContactsPage />} />
        <Route path="contacts/:contactId" element={<ContactDetailPage />} />
        <Route path="applications" element={<ApplicationsPage />} />
        <Route path="outreach" element={<OutreachPage />} />
        <Route path="outreach/:outreachId" element={<OutreachComposerPage />} />
        <Route path="followups" element={<FollowupsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
