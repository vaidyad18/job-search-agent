import { useState } from 'react';
import { Link } from 'react-router';
import { FilterChip, RowsSkeleton, SectionHeader } from '../dashboard/shared.jsx';
import { ErrorState } from '../ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { analyticsApi } from '../../api/analytics.js';
import { RANGES, rangeQuery, rangeText, rateText, hoursText } from '../../lib/analytics.js';
import { ColumnChart, FunnelBars, StatTile } from './charts.jsx';
import CampaignTable from './CampaignTable.jsx';

const EMAIL_SERIES = [
  { key: 'first_emails', label: 'First emails', slot: 1 },
  { key: 'followup_emails', label: 'Follow-up emails', slot: 2 },
];
const REPLY_SERIES = [{ key: 'replies', label: 'Confirmed replies', slot: 1 }];

/**
 * F. Performance (M8.4): figures from stored records, in your time zone. Read-only: opening it sends nothing,
 * schedules nothing and checks nothing in Gmail.
 */
export default function PerformanceSection() {
  const [range, setRange] = useState(RANGES[0].id);
  const q = rangeQuery(range);
  const overview = useAsync(() => analyticsApi.overview(q.figures), [range]);
  const trends = useAsync(() => analyticsApi.trends(q.trend), [range]);
  return (
    <>
      <SectionHeader
        title="Performance"
        description="Counts from what this app recorded. Gmail sending does not report opens, clicks or delivery, so they are not shown."
        action={
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Date range">
            {RANGES.map((r) => (
              <FilterChip key={r.id} active={range === r.id} onClick={() => setRange(r.id)}>
                {r.label}
              </FilterChip>
            ))}
          </div>
        }
      />
      {overview.error ? (
        <ErrorState error={overview.error} onRetry={overview.reload} />
      ) : !overview.data ? (
        <RowsSkeleton rows={4} label="Loading performance" />
      ) : (
        <Figures o={overview.data} trends={trends} range={range} />
      )}
    </>
  );
}

export function Figures({ o, trends, range }) {
  const e = o.email;
  const f = o.followups;
  const empty = o.campaigns.total === 0 && e.sent === 0;
  return (
    <div className="space-y-6 p-5">
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{rangeText(o.range)}</p>
      {empty && (
        <p className="rounded-xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-300">
          No campaigns or sent emails yet. Start a campaign from a job’s page and its figures will appear here.
        </p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label="Campaigns" value={o.campaigns.total} hint={`${o.campaigns.active} active · ${o.campaigns.draft} draft`} />
        <StatTile label="Contacts enrolled" value={o.totals.contacts_enrolled} />
        <StatTile label="Emails sent" value={e.sent} hint={`${e.first_emails} first · ${e.followup_emails} follow-up`} />
        <StatTile label="Confirmed replies" value={o.totals.confirmed_replies} hint={o.totals.pending_review ? `${o.totals.pending_review} awaiting your review (not counted)` : undefined} />
        <StatTile label="Reply rate" value={rateText(e.reply_rate, e.reply_rate_hidden)} hint={e.reply_rate_hidden ? `${e.conversations_sent} emailed so far` : `${e.replied_conversations} of ${e.conversations_sent} people emailed`} />
        <StatTile label="Median time to reply" value={hoursText(e.time_to_first_reply.median_hours)} hint={e.time_to_first_reply.n ? `from ${e.time_to_first_reply.n} ${e.time_to_first_reply.n === 1 ? 'reply' : 'replies'}` : undefined} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Campaign funnel" description="People added to a campaign in this period. People you rejected are left out.">
          <FunnelBars stages={o.funnel.stages} note={funnelNote(o.funnel)} />
        </Panel>
        <Panel title="Email and replies" description="A reply counts once per person, however many messages they sent.">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <Row k="People emailed" v={e.conversations_sent} />
            <Row k="Replied" v={e.replied_conversations} />
            <Row k="Found by reply detection" v={e.replies_detected} />
            <Row k="Recorded by you" v={e.replies_recorded} />
            <Row k="Failed attempts" v={e.failed_attempts} />
            <Row k="Not delivered (no attempt succeeded)" v={e.not_delivered} />
            <Row k="Needs your check (outcome unknown)" v={e.needs_check} />
            <Row k="Average time to reply" v={hoursText(e.time_to_first_reply.mean_hours)} />
            <Row k="LinkedIn messages sent" v={o.linkedin.messages_sent} />
            <Row k="LinkedIn replies (your marks)" v={o.linkedin.replies_recorded} />
          </dl>
          {e.time_to_first_reply.approximate_n > 0 && (
            <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
              {e.time_to_first_reply.approximate_n} reply {e.time_to_first_reply.approximate_n === 1 ? 'time is' : 'times are'} approximate: recorded without a reply date, so dated when you marked it.
            </p>
          )}
        </Panel>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Follow-ups">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <Row k="Scheduled" v={f.scheduled} />
            <Row k="Sent" v={f.sent} />
            <Row k="Marked done" v={f.completed} />
            <Row k="Skipped by you" v={f.skipped} />
            <Row k="Closed by a reply" v={f.closed_by_reply} />
            <Row k="Completion rate" v={rateText(f.completion_rate, f.completion_rate == null)} />
            <Row k="Open now" v={f.open} />
            <Row k="Overdue now" v={f.overdue} />
            <Row k="Median time to complete" v={hoursText(f.time_to_complete.median_hours)} />
          </dl>
          <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">Completion rate: sent or done ÷ (sent, done and skipped by you). Follow-ups closed by a reply aren’t counted against you.</p>
        </Panel>
        <Panel title="Outcomes">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <Row k="Not interested" v={o.outcomes.not_interested} />
            <Row k="Applications interviewing" v={o.outcomes.applications_interviewing} />
            <Row k="Applications with an offer" v={o.outcomes.applications_offer} />
          </dl>
          <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
            Applications are counted for jobs that have a campaign, at their current stage. The app can’t tell whether the campaign led to the interview or offer, so they are not part of the funnel.
          </p>
        </Panel>
      </div>

      <Panel title="Over time" description={o.range.tz ? `Days in ${o.range.tz}. Weeks start on Monday.` : 'Weeks start on Monday.'}>
        {trends.error ? (
          <ErrorState error={trends.error} onRetry={trends.reload} />
        ) : !trends.data ? (
          <RowsSkeleton rows={2} label="Loading trends" />
        ) : (
          <div className="grid gap-6 lg:grid-cols-2">
            <ColumnChart title="Emails sent" buckets={trends.data.buckets} series={EMAIL_SERIES} interval={trends.data.interval} />
            <ColumnChart title="Confirmed replies" buckets={trends.data.buckets} series={REPLY_SERIES} interval={trends.data.interval} />
          </div>
        )}
        {range === 'all' && <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">The charts show the last 12 months.</p>}
      </Panel>

      <Panel title="Campaigns" description="Rates appear once 5 or more people have been emailed.">
        <CampaignTable figures={rangeQuery(range).figures} />
      </Panel>

      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        Not tracked: opens, clicks, delivery, paused or completed campaigns. Replies awaiting your review and dismissed messages are never counted.{' '}
        <Link to="/dashboard?section=replies" className="text-indigo-600 hover:underline dark:text-indigo-400">
          Review replies
        </Link>
      </p>
    </div>
  );
}

export function funnelNote(funnel) {
  const parts = ['“Approved now” is each person’s current review state: the app keeps no approval history.'];
  if (!funnel.nested) parts.push(`${funnel.exceptions.sent_not_currently_approved} emailed ${funnel.exceptions.sent_not_currently_approved === 1 ? 'person is' : 'people are'} no longer approved, so the stages are not strict subsets.`);
  if (funnel.rejected_excluded) parts.push(`${funnel.rejected_excluded} rejected left out.`);
  return parts.join(' ');
}

function Panel({ title, description, children }) {
  return (
    <section className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <h3 className="text-sm font-medium text-zinc-900 dark:text-white">{title}</h3>
      {description && <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{description}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

const Row = ({ k, v }) => (
  <>
    <dt className="text-zinc-600 dark:text-zinc-300">{k}</dt>
    <dd className="text-right font-semibold tabular-nums text-zinc-900 dark:text-white">{v}</dd>
  </>
);

