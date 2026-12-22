import { Link } from 'react-router';
import { ArrowRight, Briefcase, ExternalLink, MapPin } from 'lucide-react';
import { Badge, EmptyState, ErrorState } from '../ui/index.jsx';
import { RowsSkeleton, SectionHeader } from './shared.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { systemApi } from '../../api/system.js';
import { formatDate } from '../../lib/format.js';
import { jobContinueUrl, jobStage } from '../../lib/dashboardFlow.js';

function Count({ value, label, alert }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-zinc-500">{label}</dt>
      <dd className={`text-sm font-medium tabular-nums ${alert && value > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-900 dark:text-white'}`}>{value}</dd>
    </div>
  );
}

/** B. Job tracking: every saved job with its progress, counted from stored rows. */
export default function JobsSection() {
  const state = useAsync(() => systemApi.dashboardJobs(), []);
  return (
    <>
      <SectionHeader title="Job tracking" description="Every job you've saved, with people found, emails sent, replies and follow-ups." />
      {state.loading && !state.data ? (
        <RowsSkeleton label="Loading jobs" />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : !state.data.length ? (
        <EmptyState
          icon={Briefcase}
          title="No jobs yet"
          description="Paste a job link on Home to find people and send referral requests."
          action={
            <Link to="/" className="text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              Go to Home
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {state.data.map((j) => {
            const stage = jobStage(j);
            return (
              <li key={j.id} className="grid gap-3 px-5 py-4 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1.4fr)_auto] md:items-center md:gap-6">
                <div className="min-w-0">
                  <p className="flex items-center gap-2">
                    <Link to={`/?job=${j.id}`} className="truncate font-medium text-zinc-900 hover:underline dark:text-white">
                      {j.title}
                    </Link>
                    <Badge tone={stage.tone}>{stage.label}</Badge>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-zinc-500">
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">{j.company_name}</span>
                    {j.location && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="size-3" aria-hidden="true" /> {j.location}
                      </span>
                    )}
                    <span>Saved {formatDate(j.created_at)}</span>
                    {j.job_url && (
                      <a href={j.job_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-indigo-600 dark:hover:text-indigo-400">
                        <ExternalLink className="size-3" aria-hidden="true" /> Posting
                      </a>
                    )}
                  </p>
                </div>
                <dl className="grid grid-cols-5 gap-3">
                  <Count label="People" value={j.people} />
                  <Count label="Drafts" value={j.drafts} />
                  <Count label="Sent" value={j.emails_sent} />
                  <Count label="Replies" value={j.replies} />
                  <Count label="Due" value={j.followups_due} alert />
                </dl>
                <Link to={jobContinueUrl(j)} className="inline-flex items-center gap-1 justify-self-start text-sm font-medium text-indigo-600 hover:underline md:justify-self-end dark:text-indigo-400">
                  Open <ArrowRight className="size-3.5" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
