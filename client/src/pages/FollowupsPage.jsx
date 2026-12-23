import { useSearchParams } from 'react-router';
import { X } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { Card } from '../components/ui/index.jsx';
import FollowupEditor from '../components/shared/FollowupEditor.jsx';
import FollowupBoard from '../components/followups/FollowupBoard.jsx';
import { notifyFollowupsChanged, sectionOrDefault } from '../lib/followups.js';

const idParam = (v) => (/^\d+$/.test(v || '') ? Number(v) : undefined);

/** M8.2 follow-up reminders. Filters come from the URL: ?section=&contact_id=&job_id=&channel=&open=<follow-up id>. */
export default function FollowupsPage() {
  const [params, setParams] = useSearchParams();
  const filters = { contact_id: idParam(params.get('contact_id')), job_id: idParam(params.get('job_id')), channel: ['email', 'linkedin'].includes(params.get('channel')) ? params.get('channel') : undefined };
  const openId = idParam(params.get('open'));
  const update = (changes) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) (v == null || v === '' ? next.delete(k) : next.set(k, String(v)));
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader title="Follow-ups" description="Reminders for who to follow up with, and when. Nothing is sent automatically: you review, approve and send each one yourself." />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-2 text-zinc-500">
          Channel
          <select className="rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200" value={filters.channel || ''} onChange={(e) => update({ channel: e.target.value })} aria-label="Filter by channel">
            <option value="">All</option>
            <option value="email">Email</option>
            <option value="linkedin">LinkedIn</option>
          </select>
        </label>
        {(filters.contact_id || filters.job_id) && (
          <button onClick={() => update({ contact_id: null, job_id: null })} className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
            {filters.contact_id ? 'One contact' : 'One job'} <X className="size-3" aria-label="Clear filter" />
          </button>
        )}
      </div>
      <Card className="overflow-hidden">
        <FollowupBoard key={JSON.stringify(filters)} initialSection={sectionOrDefault(params.get('section'))} filters={filters} onSectionChange={(section) => update({ section })} onOpen={(id) => update({ open: id })} />
      </Card>
      {openId && <FollowupEditor id={openId} onClose={() => update({ open: null })} onChanged={notifyFollowupsChanged} />}
    </>
  );
}
