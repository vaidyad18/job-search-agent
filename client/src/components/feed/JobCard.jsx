import { Link } from 'react-router';
import { Bookmark, BookmarkCheck, Briefcase, Clock, ExternalLink, EyeOff, ListChecks, MapPin, RotateCcw } from 'lucide-react';
import { Badge, Button } from '../ui/index.jsx';
import { ApplicationStatusBadge } from '../shared/StatusBadge.jsx';
import { formatDate } from '../../lib/format.js';
import { employmentLabel, experienceLabel, feedActionsFor, hostOf, sourceLabel, workModeLabel } from '../../lib/jobFeed.js';
import { discoveryFacts } from '../../lib/jobDiscovery.js';
import { foundOnText } from '../../lib/jobMatch.js';
import { MatchBadge, MatchSummary, RankingNote } from './MatchDetails.jsx';

const ACTIONS = {
  save: { label: 'Save', icon: Bookmark, variant: 'secondary' },
  unsave: { label: 'Saved', icon: BookmarkCheck, variant: 'secondary', title: 'Remove from saved' },
  track: { label: 'Track', icon: ListChecks, variant: 'secondary', title: 'Move into your job tracker (applications)' },
  dismiss: { label: 'Dismiss', icon: EyeOff, variant: 'ghost' },
  restore: { label: 'Restore', icon: RotateCcw, variant: 'secondary' },
};

/** One job in the feed. Only stored details are shown; anything missing is simply left out. */
export default function JobCard({ job, busy, onAction, onOpen }) {
  const facts = [
    job.location && { icon: MapPin, text: job.location },
    workModeLabel(job.workplace_type) && { badge: workModeLabel(job.workplace_type) },
    employmentLabel(job.employment_type) && { icon: Briefcase, text: employmentLabel(job.employment_type) },
    experienceLabel(job) && { icon: Clock, text: experienceLabel(job) },
  ].filter(Boolean);
  const host = hostOf(job.job_url);
  const found = discoveryFacts(job.discovery);
  const scored = job.match?.score != null;
  const alsoOn = foundOnText(job.discovery);
  return (
    <article className="rounded-xl border border-zinc-200 bg-white p-4 transition-shadow hover:shadow-sm sm:p-5 dark:border-zinc-800 dark:bg-zinc-900" data-testid="job-card" aria-label={`${job.title} at ${job.company_name}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <button type="button" onClick={() => onOpen(job)} className="text-left text-base font-semibold text-zinc-900 hover:underline dark:text-zinc-100">
            {job.title}
          </button>
          <div className="text-sm text-zinc-600 dark:text-zinc-400">{job.company_name}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <MatchBadge match={job.match} />
          {job.tracked ? (
            <>
              <Badge tone="indigo">Tracked</Badge>
              <ApplicationStatusBadge status={job.application_status} />
            </>
          ) : job.feed_status === 'saved' ? (
            <Badge tone="green">Saved</Badge>
          ) : job.feed_status === 'dismissed' ? (
            <Badge tone="gray">Dismissed</Badge>
          ) : (
            <Badge tone="blue">New</Badge>
          )}
        </div>
      </div>

      {facts.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-600 dark:text-zinc-400">
          {facts.map((f, i) =>
            f.badge ? (
              <Badge key={i} tone="gray">
                {f.badge}
              </Badge>
            ) : (
              <span key={i} className="inline-flex items-center gap-1">
                <f.icon className="size-3.5 text-zinc-400" /> {f.text}
              </span>
            )
          )}
        </div>
      )}

      {scored ? (
        <>
          <MatchSummary match={job.match} />
          <RankingNote ranking={job.ranking} />
        </>
      ) : found && found.reasons.length > 0 && (
        <p className="mt-2 text-xs text-zinc-500" data-testid="match-reasons">
          <span className="font-medium text-zinc-600 dark:text-zinc-400">Why it matched:</span> {found.reasons.join(' · ')}
        </p>
      )}

      {job.description_preview ? (
        <p className="mt-3 line-clamp-3 text-sm text-zinc-700 dark:text-zinc-300">{job.description_preview}</p>
      ) : (
        <p className="mt-3 text-sm text-zinc-400 italic">No job description saved yet.</p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-3 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
          <span>{found ? `Found on ${found.via}` : sourceLabel(job)}</span>
          {alsoOn && <span title={job.discovery.found_on.map((f) => `${f.platform_label} · ${f.source_company}`).join('\n')}>{alsoOn}</span>}
          {found?.posted && <span>Posted {found.posted}</span>}
          {job.job_url && (
            <a href={job.job_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-zinc-800 hover:underline dark:hover:text-zinc-200">
              {host || 'Original posting'} <ExternalLink className="size-3" />
            </a>
          )}
          <span>Discovered {formatDate(job.created_at)}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {feedActionsFor(job).map((a) =>
            a === 'open_tracker' ? (
              <Link key={a} to={`/jobs/${job.id}`}>
                <Button size="sm" variant="secondary" icon={ListChecks}>
                  Open in tracker
                </Button>
              </Link>
            ) : (
              <Button key={a} size="sm" variant={ACTIONS[a].variant} icon={ACTIONS[a].icon} title={ACTIONS[a].title} loading={busy === a} disabled={!!busy && busy !== a} onClick={() => onAction(job, a)}>
                {ACTIONS[a].label}
              </Button>
            )
          )}
          <Button size="sm" variant="ghost" onClick={() => onOpen(job)}>
            Details
          </Button>
        </div>
      </div>
    </article>
  );
}
