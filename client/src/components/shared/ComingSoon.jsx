import { Construction } from 'lucide-react';
import PageHeader from '../layout/PageHeader.jsx';
import { Card, EmptyState } from '../ui/index.jsx';

/** Placeholder for pages scheduled in later milestones (not mock data — just a notice). */
export default function ComingSoon({ title, description, milestone }) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <Card>
        <EmptyState icon={Construction} title="Not built yet" description={`This page is scheduled for Milestone ${milestone}.`} />
      </Card>
    </>
  );
}
