import { Link } from 'react-router';
import { useAsync } from '../../hooks/useAsync.js';
import { analyticsApi } from '../../api/analytics.js';
import { browserTimeZone } from '../../lib/followups.js';
import { hoursText, rateText } from '../../lib/analytics.js';
import { StatTile } from './charts.jsx';

/**
 * Campaign page (M8.4): this campaign's performance, all time, from GET /api/analytics/overview?job_id. Read-only; it
 * sits beside the campaign's own stats strip and changes nothing.
 */
export default function CampaignPerformanceStrip({ jobId }) {
  const { data, error } = useAsync(() => analyticsApi.overview({ job_id: jobId, tz: browserTimeZone() }), [jobId]);
  if (error || !data) return null; // the campaign page works without it
  const e = data.email;
  return (
    <section aria-label="Campaign performance" className="mb-6">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Performance (all time)</h2>
        <Link to="/dashboard?section=performance" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
          All campaigns
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <StatTile label="People emailed" value={e.conversations_sent} />
        <StatTile label="Confirmed replies" value={e.replied_conversations} hint={e.pending_review ? `${e.pending_review} awaiting review` : undefined} />
        <StatTile label="Reply rate" value={rateText(e.reply_rate, e.reply_rate_hidden)} />
        <StatTile label="Median time to reply" value={hoursText(e.time_to_first_reply.median_hours)} />
        <StatTile label="Follow-ups done" value={data.followups.sent + data.followups.completed} hint={data.followups.overdue ? `${data.followups.overdue} overdue` : undefined} />
      </div>
    </section>
  );
}
