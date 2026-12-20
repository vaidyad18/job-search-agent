import { Routes, Route, Navigate, useLocation } from 'react-router';
import AppLayout from './components/layout/AppLayout.jsx';
import { panelUrl } from './components/layout/navigation.js';
import HomePage from './pages/HomePage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import JobFeedPage from './pages/JobFeedPage.jsx';
import JobDiscoveryPage from './pages/JobDiscoveryPage.jsx';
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

/**
 * /settings and /profile are no longer pages: they open the settings panel on Home. Query parameters are kept, so
 * the Gmail OAuth return (/settings?gmail=connected) still reaches the Gmail card.
 */
function PanelRedirect({ panel }) {
  const { search } = useLocation();
  return <Navigate to={panelUrl(panel, search)} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        {/* Primary pages */}
        <Route index element={<HomePage />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="feed" element={<JobFeedPage />} />
        <Route path="feed/new" element={<AddJobPage target="feed" />} />
        <Route path="feed/discovery" element={<JobDiscoveryPage />} />
        <Route path="settings" element={<PanelRedirect panel="settings" />} />
        <Route path="profile" element={<PanelRedirect panel="profile" />} />

        {/* Existing screens, kept reachable from links while the two pages take over their roles (not in the navigation). */}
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
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
