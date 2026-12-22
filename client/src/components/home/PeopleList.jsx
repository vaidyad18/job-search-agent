import { CheckCheck, ExternalLink, Mail, MailQuestion } from 'lucide-react';
import { Badge, Button } from '../ui/index.jsx';
import { EmailBadge } from '../shared/ContactBits.jsx';
import { ROLE_LEVEL_LABELS } from '../../lib/constants.js';
import { SOURCE_LABEL, confidenceLabel, emailInfo, initials } from '../../lib/homeFlow.js';
import { humanize } from '../../lib/format.js';
import { cn } from '../../lib/cn.js';

const COLS = 'md:grid md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.6fr)_minmax(0,1fr)_7.5rem] md:items-start md:gap-4';
const COLS_SELECT = 'md:grid md:grid-cols-[1.5rem_minmax(0,2.2fr)_minmax(0,1.6fr)_minmax(0,1fr)_7.5rem] md:items-start md:gap-4';

function Relevance({ score, confidence }) {
  const pct = Math.round(Math.max(0, Math.min(100, score || 0))); // 0–100 (M7.5)
  const conf = confidenceLabel(confidence);
  return (
    <div title={`Relevance to this job: ${pct}%`}>
      <div className="flex items-center gap-2">
        <div className="h-1.5 w-14 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div className="h-full rounded-full bg-indigo-500" style={{ width: `${pct}%` }} />
        </div>
        <span className="text-xs text-zinc-600 tabular-nums dark:text-zinc-300">{pct}%</span>
      </div>
      {conf && <p className="mt-1 text-[11px] text-zinc-400">{conf} source confidence</p>}
    </div>
  );
}

function Sources({ sources = [] }) {
  if (!sources.length) return <span className="text-xs text-zinc-400">—</span>;
  const seen = new Set();
  const unique = sources.filter((s) => (seen.has(s.source_type) ? false : seen.add(s.source_type)));
  return (
    <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-zinc-600 dark:text-zinc-400">
      {unique.map((s, i) => {
        const label = SOURCE_LABEL[s.source_type] || humanize(s.source_type);
        return s.source_url ? (
          <a key={i} href={s.source_url} target="_blank" rel="noopener noreferrer" title={s.evidence_snippet || s.source_url} className="hover:text-indigo-600 hover:underline dark:hover:text-indigo-400">
            {label}
          </a>
        ) : (
          <span key={i}>{label}</span>
        );
      })}
    </div>
  );
}

function EmailCell({ person }) {
  const e = emailInfo(person);
  if (!e.address)
    return (
      <p className="flex items-start gap-1.5 text-xs text-zinc-400" title={e.note}>
        <MailQuestion className="mt-px size-3.5 shrink-0" aria-hidden="true" />
        <span className="line-clamp-2">{e.note}</span>
      </p>
    );
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-sm text-zinc-800 dark:text-zinc-200">
        <Mail className="size-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
        <span className="truncate" title={e.address}>
          {e.address}
        </span>
      </p>
      <div className="mt-1">
        <EmailBadge status={e.status} />
      </div>
    </div>
  );
}

/** Under the email: why this person can't be picked, or a one-click confirm for a publicly listed address. */
function Eligibility({ person, state, onConfirmEmail, confirming }) {
  if (state.selectable) return null;
  if (state.kind === 'emailed')
    return (
      <p className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
        <CheckCheck className="size-3.5" aria-hidden="true" /> {state.reason}
      </p>
    );
  if (state.canConfirm && onConfirmEmail)
    return (
      <div className="mt-1.5">
        <p className="text-xs text-zinc-500">{state.reason}</p>
        <Button type="button" size="sm" variant="secondary" className="mt-1" loading={confirming} onClick={() => onConfirmEmail(person)} title={`Only confirm if you know ${person.email} is correct`}>
          I checked this address
        </Button>
      </div>
    );
  if (state.kind === 'no_email') return null; // the email cell already explains
  return <p className="mt-1.5 text-xs text-zinc-500">{state.reason}</p>;
}

/**
 * Discovered people for a job, most useful first. With `selection`, each row gets a checkbox: only people with an
 * eligible (verified or user-confirmed) email can be ticked. Every value shown is what discovery stored.
 */
export default function PeopleList({ people, company, selection = null }) {
  const cols = selection ? COLS_SELECT : COLS;
  return (
    <div>
      <div className={`hidden border-b border-zinc-200 px-5 py-2.5 text-xs font-medium text-zinc-500 dark:border-zinc-800 ${cols}`}>
        {selection && (
          <span>
            <span className="sr-only">Select</span>
          </span>
        )}
        <span>Person</span>
        <span>Professional email</span>
        <span>Found via</span>
        <span>Relevance</span>
      </div>
      <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {people.map((p) => {
          const state = selection?.stateOf(p);
          const checked = !!selection?.isSelected(p.id);
          return (
            <li key={p.id} className={cn(`relative space-y-3 px-5 py-4 md:space-y-0 ${cols}`, checked && 'bg-indigo-50/60 dark:bg-indigo-500/5')}>
              {selection && (
                <div className="absolute top-4 left-5 md:static md:pt-2">
                  <input
                    type="checkbox"
                    aria-label={`Select ${p.full_name}`}
                    className="size-4 rounded border-zinc-300 accent-indigo-600 disabled:opacity-40"
                    checked={checked}
                    disabled={!state.selectable}
                    title={state.reason || ''}
                    onChange={() => selection.toggle(p.id)}
                  />
                </div>
              )}
              <div className={cn('flex min-w-0 gap-3', selection && 'pl-7 md:pl-0')}>
                <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-xs font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {initials(p.full_name)}
                </span>
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 font-medium text-zinc-900 dark:text-white">
                    <span className="truncate">{p.full_name}</span>
                    {p.linkedin_url && (
                      <a href={p.linkedin_url} target="_blank" rel="noopener noreferrer" aria-label={`${p.full_name} on LinkedIn`} title="LinkedIn profile" className="text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400">
                        <ExternalLink className="size-3.5" />
                      </a>
                    )}
                  </p>
                  <p className="truncate text-xs text-zinc-500">
                    {p.designation || 'Designation not found'}
                    {company ? ` · ${company}` : ''}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <Badge tone={p.priority === 1 ? 'indigo' : 'gray'}>{ROLE_LEVEL_LABELS[p.role_level] || 'Other'}</Badge>
                    {p.gating?.requires_acknowledgement && (
                      <span title={`${p.gating.messages.join('; ')}. Open the contact to check before writing to them.`}>
                        <Badge tone="amber">Needs a check</Badge>
                      </span>
                    )}
                  </div>
                  {p.relevance_reason && <p className="mt-1.5 line-clamp-2 text-xs text-zinc-500 dark:text-zinc-400">{p.relevance_reason}</p>}
                </div>
              </div>
              <div className={selection ? 'pl-[4.75rem] md:pl-0' : 'pl-12 md:pl-0'}>
                <EmailCell person={p} />
                {selection && <Eligibility person={p} state={state} onConfirmEmail={selection.onConfirmEmail} confirming={selection.confirmingId === p.id} />}
              </div>
              <div className={selection ? 'pl-[4.75rem] md:pl-0' : 'pl-12 md:pl-0'}>
                <Sources sources={p.sources} />
              </div>
              <div className={selection ? 'pl-[4.75rem] md:pl-0' : 'pl-12 md:pl-0'}>
                <Relevance score={p.relevance_score} confidence={p.confidence_score} />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
