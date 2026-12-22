import { ExternalLink, Mail } from 'lucide-react';
import { Badge } from '../ui/index.jsx';
import { VERIFICATION, REVIEW, EMAIL_STATUS } from '../../lib/constants.js';

export const VerificationBadge = ({ status }) => (
  <Badge tone={VERIFICATION[status]?.tone} className="cursor-help" >
    <span title={VERIFICATION[status]?.hint}>{VERIFICATION[status]?.label ?? status}</span>
  </Badge>
);
export const ReviewBadge = ({ status }) => <Badge tone={REVIEW[status]?.tone}>{REVIEW[status]?.label ?? status}</Badge>;

/** Simple bar for 0..1 scores. */
export function ScoreBar({ value, label }) {
  const pct = Math.round(Math.max(0, Math.min(100, value || 0))); // relevance is 0–100 (M7.5)
  return (
    <div className="flex items-center gap-2" title={`${label}: ${pct}%`}>
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
        <div className="h-full rounded-full bg-indigo-500" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs text-zinc-500 tabular-nums">{pct}</span>
    </div>
  );
}

export function ContactLinks({ contact }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs">
      {contact.linkedin_url && (
        <a href={contact.linkedin_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400">
          <ExternalLink className="size-3" /> LinkedIn
        </a>
      )}
      {contact.email && (
        <span className="inline-flex items-center gap-1 text-zinc-600 dark:text-zinc-400">
          <Mail className="size-3" /> {contact.email}
        </span>
      )}
    </div>
  );
}

export function EmailBadge({ status }) {
  const s = EMAIL_STATUS[status] || EMAIL_STATUS.none;
  return (
    <span title={s.hint}>
      <Badge tone={s.tone}>{s.short}</Badge>
    </span>
  );
}
