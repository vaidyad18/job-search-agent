import { Link } from 'react-router';
import { Check, ChevronDown, ChevronUp, ExternalLink, PenLine, RotateCcw, Star, StarOff, Unlink, X, AlertTriangle } from 'lucide-react';
import { Badge, Button } from '../ui/index.jsx';
import { ReviewBadge } from '../shared/ContactBits.jsx';
import { MeasureSummary, MeasureDetails } from './Measures.jsx';
import { PossibleDuplicates } from './DuplicateReview.jsx';
import { SELECTION } from '../../lib/peopleReview.js';
import { ROLE_LEVEL_LABELS } from '../../lib/constants.js';
import { SOURCE_LABEL } from '../../lib/homeFlow.js';
import { humanize } from '../../lib/format.js';
import { cn } from '../../lib/cn.js';

/**
 * One of a job's people: who they are, the four measures in one line, review and shortlist status, and actions.
 * Expanding shows every measure's explanation, the sources with their evidence, and possible duplicates.
 * `busy` is the action running for this person (its button shows a spinner), if any.
 */
export default function PersonReviewRow({ person: p, company, jobTitle, selected, onToggleSelect, expanded, onToggleExpand, busy, onSelection, onReview, onMarkEmployment, onCompose, onUnlink, loadContact }) {
  const rejected = p.review_status === 'rejected';
  const shortlisted = p.selection === 'shortlisted';
  const gate = p.gating?.requires_acknowledgement;
  return (
    <li className={cn('px-4 py-3 sm:px-5', selected && 'bg-indigo-50/60 dark:bg-indigo-500/5', rejected && 'opacity-70')} data-testid={`person-${p.id}`}>
      <div className="flex items-start gap-3">
        <input type="checkbox" aria-label={`Select ${p.full_name}`} className="mt-1 size-4 shrink-0 rounded accent-indigo-600" checked={selected} onChange={() => onToggleSelect(p.id)} />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-xs text-zinc-400 tabular-nums" title="Rank for this job: identity first, then employment, then relevance">
              #{p.rank ?? '–'}
            </span>
            <Link to={`/contacts/${p.id}`} className="font-medium hover:underline">
              {p.full_name}
            </Link>
            {p.linkedin_url && (
              <a href={p.linkedin_url} target="_blank" rel="noopener noreferrer" aria-label={`${p.full_name} on LinkedIn`} className="text-zinc-400 hover:text-indigo-600">
                <ExternalLink className="size-3.5" />
              </a>
            )}
            <ReviewBadge status={p.review_status} />
            {SELECTION[p.selection] && <Badge tone={SELECTION[p.selection].tone}>{SELECTION[p.selection].label}</Badge>}
            {p.possible_duplicates?.length > 0 && <Badge tone="amber">Possible duplicate</Badge>}
          </div>
          <p className="truncate text-xs text-zinc-500">
            {p.designation || 'Designation not found'}
            {company ? ` · ${company}` : ''} · {ROLE_LEVEL_LABELS[p.role_level] || 'Other'}
          </p>
          <MeasureSummary person={p} relevance={p.relevance} />
          {gate && !rejected && (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
              <span>Needs a check before approving or shortlisting: {p.gating.messages.join('; ')}</span>
            </p>
          )}
        </div>
        <button type="button" onClick={() => onToggleExpand(p.id)} aria-expanded={expanded} aria-label={expanded ? 'Hide details' : 'Show details'} className="mt-0.5 rounded p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </button>
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5 pl-7">
        {!rejected &&
          (shortlisted ? (
            <Button size="sm" variant="secondary" icon={StarOff} loading={busy === 'unshortlist'} disabled={!!busy} onClick={() => onSelection(p, null)}>
              Remove from shortlist
            </Button>
          ) : (
            <Button size="sm" icon={Star} loading={busy === 'shortlist'} disabled={!!busy} onClick={() => onSelection(p, 'shortlisted')}>
              Shortlist
            </Button>
          ))}
        {!rejected && p.review_status !== 'approved' && (
          <Button size="sm" variant="secondary" icon={Check} loading={busy === 'approve'} disabled={!!busy} onClick={() => onReview(p, 'approved')}>
            Approve
          </Button>
        )}
        {rejected ? (
          <Button size="sm" variant="secondary" icon={RotateCcw} loading={busy === 'restore'} disabled={!!busy} onClick={() => onReview(p, 'pending')} title="Back to “Needs review”">
            Restore
          </Button>
        ) : (
          <Button size="sm" variant="ghost" icon={X} loading={busy === 'reject'} disabled={!!busy} onClick={() => onReview(p, 'rejected')}>
            Reject
          </Button>
        )}
        {onCompose && !rejected && <Button size="sm" variant="ghost" icon={PenLine} onClick={() => onCompose(p)} aria-label="Write message" title="Write a message (opens a draft; nothing is sent)" />}
        {onUnlink && <Button size="sm" variant="ghost" icon={Unlink} disabled={!!busy} onClick={() => onUnlink(p)} aria-label="Remove from job" title="Remove from this job" />}
      </div>

      {expanded && (
        <div className="mt-3 space-y-3 pl-7">
          <MeasureDetails person={p} relevance={p.relevance} jobTitle={jobTitle} onMarkEmployment={(status) => onMarkEmployment(p, status)} marking={busy?.startsWith?.('employment:') ? busy.slice(11) : null} />
          <div>
            <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-700 uppercase dark:text-zinc-300">Sources</h3>
            {p.sources?.length ? (
              <ul className="space-y-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                {p.sources.map((s, i) => (
                  <li key={i}>
                    <span className="font-medium">{SOURCE_LABEL[s.source_type] || humanize(s.source_type)}</span>
                    {s.source_url && (
                      <a href={s.source_url} target="_blank" rel="noopener noreferrer" className="ml-1 break-all text-indigo-600 hover:underline dark:text-indigo-400">
                        {s.source_url}
                      </a>
                    )}
                    {s.evidence_snippet && <span className="block italic">“{s.evidence_snippet}”</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-zinc-500">No sources (added manually).</p>
            )}
          </div>
          <PossibleDuplicates person={p} load={loadContact} />
        </div>
      )}
    </li>
  );
}
