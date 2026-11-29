import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary } from '../components/ui/index.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { profileApi } from '../api/profile.js';
import { systemApi } from '../api/system.js';
import ResumeCard from './profile/ResumeCard.jsx';
import BasicsCard from './profile/BasicsCard.jsx';
import SkillsCard from './profile/SkillsCard.jsx';
import SectionCard from './profile/SectionCard.jsx';
import { SECTIONS } from './profile/sections.js';

export default function ProfilePage() {
  const state = useAsync(async () => {
    const [profile, resumes, settings] = await Promise.all([profileApi.get(), profileApi.listResumes(), systemApi.getSettings()]);
    return { profile, resumes, aiConsent: settings.ai_data_consent };
  }, []);
  const setProfile = (patch) => state.setData((d) => ({ ...d, profile: { ...d.profile, ...patch } }));

  return (
    <>
      <PageHeader title="Profile & Resume" description="The single source of truth for every message the AI writes. Nothing outside this profile will be claimed." />
      <AsyncBoundary state={state}>
        {({ profile, resumes, aiConsent }) => (
          <div className="space-y-6">
            <ResumeCard
              resumes={resumes}
              aiConsent={aiConsent}
              onResumesChange={(r) => state.setData((d) => ({ ...d, resumes: r }))}
              onProfileImported={(p) => state.setData((d) => ({ ...d, profile: p }))}
            />
            <BasicsCard key={profile.basics.updated_at} basics={profile.basics} onChange={(b) => setProfile({ basics: b })} />
            <SkillsCard skills={profile.skills} onChange={(skills) => setProfile({ skills })} />
            {Object.entries(SECTIONS).map(([key, config]) => (
              <SectionCard key={key} section={key} config={config} items={profile[key]} onChange={(items) => setProfile({ [key]: items })} />
            ))}
          </div>
        )}
      </AsyncBoundary>
    </>
  );
}
