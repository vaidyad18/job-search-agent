import { Link } from 'react-router';
import { Check, X, Unlink, FileSearch, PenLine, RotateCcw } from 'lucide-react';
import { Button } from '../../components/ui/index.jsx';
import { VerificationBadge, ReviewBadge, ScoreBar, ContactLinks } from '../../components/shared/ContactBits.jsx';
import { ROLE_LABELS } from '../../lib/constants.js';
import { humanize } from '../../lib/format.js';

export default function ContactRow({ contact: c, onReview, onUnlink, onCompose, showScores = true }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/contacts/${c.id}`} className="text-sm font-medium hover:underline">
            {c.full_name}
          </Link>
          <ReviewBadge status={c.review_status} />
          <VerificationBadge status={c.verification_status} />
        </div>
        <div className="text-xs text-zinc-500">
          {[c.designation, ROLE_LABELS[c.role_category]].filter(Boolean).join(' · ')}
        </div>
        {c.relevance_reason && <div className="text-xs text-zinc-600 dark:text-zinc-400">{c.relevance_reason}</div>}
        <ContactLinks contact={c} />
        {c.sources?.length > 0 && (
          <div className="flex flex-wrap gap-2 text-xs text-zinc-500">
            <FileSearch className="size-3.5" />
            {c.sources.map((s, i) =>
              s.source_url ? (
                <a key={i} href={s.source_url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                  {humanize(s.source_type)}
                </a>
              ) : (
                <span key={i}>{humanize(s.source_type)}</span>
              )
            )}
          </div>
        )}
      </div>
      <div className="flex flex-col items-end gap-2">
        {showScores && c.relevance_score != null && (
          <div className="space-y-1">
            <ScoreBar value={c.relevance_score} label="Relevance" />
          </div>
        )}
        <div className="flex gap-1">
          {onCompose && c.review_status !== 'rejected' && (
            <Button size="sm" icon={PenLine} onClick={() => onCompose(c)}>
              Write message
            </Button>
          )}
          {c.review_status === 'pending' && (
            <Button size="sm" variant="secondary" icon={Check} onClick={() => onReview(c, 'approved')}>
              Approve
            </Button>
          )}
          {c.review_status === 'rejected' ? (
            <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => onReview(c, 'pending')} title="Back to “Needs review”">
              Restore
            </Button>
          ) : (
            <Button size="sm" variant="ghost" icon={X} onClick={() => onReview(c, 'rejected')} aria-label="Reject" title="Reject" />
          )}
          {onUnlink && <Button size="sm" variant="ghost" icon={Unlink} onClick={() => onUnlink(c)} aria-label="Remove from job" title="Remove from this job" />}
        </div>
      </div>
    </li>
  );
}
