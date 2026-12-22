import { HelpCircle, ExternalLink, UserCheck, UserX, RotateCcw } from 'lucide-react';
import { Badge, Button } from '../ui/index.jsx';
import { MEASURE_HELP, identityDisplay, employmentDisplay, emailTrustDisplay, relevanceDisplay, relevanceRows } from '../../lib/peopleReview.js';
import { formatDate, humanize } from '../../lib/format.js';
import { cn } from '../../lib/cn.js';

/** A labelled value with its explanation as a tooltip. Each measure keeps its own label so they can't be confused. */
function Indicator({ name, help, tone, children }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs" title={help}>
      <span className="text-zinc-500">{name}</span>
      <Badge tone={tone}>{children}</Badge>
    </span>
  );
}

/** One line per person: identity, employment, email trust, relevance, each separate. */
export function MeasureSummary({ person, relevance }) {
  const id = identityDisplay(person.identity);
  const emp = employmentDisplay(person.employment);
  const mail = emailTrustDisplay(person.email_trust);
  const rel = relevanceDisplay(relevance ?? person.relevance ?? { score: person.relevance_score });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="measure-summary">
      <Indicator name="Identity" help={MEASURE_HELP.identity} tone={id.tone}>
        {id.text}
      </Indicator>
      <Indicator name="Employment" help={MEASURE_HELP.employment} tone={emp.tone}>
        {emp.label}
        {emp.userMarked ? ' (you)' : ''}
      </Indicator>
      <Indicator name="Email" help={MEASURE_HELP.email_trust} tone={mail.trust.tone}>
        {mail.trust.label}
      </Indicator>
      <Indicator name="Relevance" help={MEASURE_HELP.relevance} tone={rel.tone}>
        {rel.score === null ? rel.label : `${rel.score} · ${rel.label}`}
      </Indicator>
    </div>
  );
}

function Section({ title, help, aside, children }) {
  return (
    <section className="min-w-0 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <header className="mb-2 flex items-start justify-between gap-2">
        <h3 className="flex items-center gap-1 text-xs font-semibold tracking-wide text-zinc-700 uppercase dark:text-zinc-300">
          {title}
          <span title={help} className="cursor-help normal-case">
            <HelpCircle className="size-3.5 text-zinc-400" aria-hidden="true" />
            <span className="sr-only">{help}</span>
          </span>
        </h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

function IdentityDetails({ identity }) {
  const id = identityDisplay(identity);
  return (
    <Section title="Identity confidence" help={MEASURE_HELP.identity} aside={<Badge tone={id.tone}>{id.text}</Badge>}>
      {id.weak && <p className="mb-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-300">Weak identity (below 40): we may not have the right person. Check the sources before you use them.</p>}
      {identity?.reasons?.length ? (
        <ul className="space-y-1 text-xs">
          {identity.reasons.map((r, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="text-zinc-600 dark:text-zinc-400">{r.text}</span>
              <span className={cn('shrink-0 tabular-nums', r.points < 0 ? 'text-red-600 dark:text-red-400' : 'text-zinc-500')}>{r.points > 0 ? `+${r.points}` : r.points}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-zinc-500">{id.level === 'not_applicable' ? 'A team inbox, not a person: no identity score.' : 'No reasons recorded yet.'}</p>
      )}
    </Section>
  );
}

function EmploymentDetails({ employment, onMark, marking }) {
  const emp = employmentDisplay(employment);
  return (
    <Section
      title="Employment"
      help={MEASURE_HELP.employment}
      aside={
        <Badge tone={emp.tone}>
          {emp.label}
          {emp.confidence != null ? ` · ${emp.confidence}%` : ''}
        </Badge>
      }
    >
      <ul className="list-disc space-y-0.5 pl-4 text-xs text-zinc-600 dark:text-zinc-400">
        {(employment?.reasons || []).map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-zinc-400">
        {employment?.checked_at ? `Last checked ${formatDate(employment.checked_at)}` : 'Not checked yet'}
        {emp.userMarked && employment?.user_marked_at ? ` · You marked this ${formatDate(employment.user_marked_at)}` : ''}
      </p>
      {onMark && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {emp.userMarked !== 'current' && (
            <Button size="sm" variant="secondary" icon={UserCheck} loading={marking === 'current'} disabled={!!marking} onClick={() => onMark('current')}>
              Still works here
            </Button>
          )}
          {emp.userMarked !== 'former' && (
            <Button size="sm" variant="secondary" icon={UserX} loading={marking === 'former'} disabled={!!marking} onClick={() => onMark('former')}>
              Left the company
            </Button>
          )}
          {emp.userMarked && (
            <Button size="sm" variant="ghost" icon={RotateCcw} loading={marking === 'clear'} disabled={!!marking} onClick={() => onMark(null)}>
              Clear my mark
            </Button>
          )}
        </div>
      )}
    </Section>
  );
}

function EmailDetails({ person, emailSources }) {
  const mail = emailTrustDisplay(person.email_trust);
  return (
    <Section title="Email trust" help={MEASURE_HELP.email_trust} aside={<Badge tone={mail.trust.tone}>{mail.trust.label}</Badge>}>
      {person.email ? (
        <>
          <p className="truncate text-sm" title={person.email}>
            {person.email}
          </p>
          {emailSources?.length ? (
            <ul className="mt-1 space-y-1 text-xs text-zinc-500">
              {emailSources.map((s, i) => (
                <li key={i}>
                  {humanize(s.source_type || s.origin)}
                  {s.source_url && (
                    <a href={s.source_url} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex items-center gap-0.5 text-indigo-600 hover:underline dark:text-indigo-400">
                      source <ExternalLink className="size-3" />
                    </a>
                  )}
                  {s.evidence && <span className="block italic">“{s.evidence}”</span>}
                </li>
              ))}
            </ul>
          ) : person.email_source_url ? (
            <a href={person.email_source_url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline dark:text-indigo-400">
              Where it was found <ExternalLink className="size-3" />
            </a>
          ) : null}
          <p className={cn('mt-2 text-xs', mail.sendable ? 'text-emerald-700 dark:text-emerald-400' : 'text-zinc-500')}>{mail.sendable ? 'Can be emailed' : `Can’t be emailed: ${mail.blockReason || 'not eligible'}`}</p>
          <div className="mt-2 border-t border-zinc-100 pt-2 dark:border-zinc-800" title={MEASURE_HELP.deliverability}>
            <span className="text-xs text-zinc-500">Deliverability (separate from trust): </span>
            <Badge tone={mail.deliverability.tone}>{mail.deliverability.label}</Badge>
            {mail.deliverability.checkedAt && <span className="ml-1 text-[11px] text-zinc-400">{formatDate(mail.deliverability.checkedAt)}</span>}
          </div>
        </>
      ) : (
        <p className="text-xs text-zinc-500">{person.email_search_note || 'No email found.'}</p>
      )}
    </Section>
  );
}

export function RelevanceDetails({ relevance, jobTitle }) {
  const rel = relevanceDisplay(relevance);
  const rows = relevanceRows(relevance);
  return (
    <Section title={jobTitle ? `Relevance to ${jobTitle}` : 'Job relevance'} help={MEASURE_HELP.relevance} aside={<Badge tone={rel.tone}>{rel.score === null ? rel.label : `${rel.score} / 100`}</Badge>}>
      {rows.length ? (
        <ul className="space-y-1 text-xs">
          {rows.map((r) => (
            <li key={r.key} className="grid grid-cols-[6rem_1fr_auto] gap-2">
              <span className="text-zinc-500">{r.label}</span>
              <span className="text-zinc-600 dark:text-zinc-400">{r.detail}</span>
              <span className={cn('tabular-nums', r.points < 0 ? 'text-red-600 dark:text-red-400' : 'text-zinc-500')}>
                {r.points}/{r.max}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-zinc-500">No breakdown yet.</p>
      )}
      {relevance?.ai_included && <p className="mt-1 text-[11px] text-zinc-400">Includes the optional AI ranking you turned on (40%).</p>}
    </Section>
  );
}

/** The four measures in full, each with its explanation, side by side on wide screens. */
export function MeasureDetails({ person, relevance, jobTitle, emailSources, onMarkEmployment, marking }) {
  return (
    <div className="grid gap-3 md:grid-cols-2" data-testid="measure-details">
      <IdentityDetails identity={person.identity} />
      <EmploymentDetails employment={person.employment} onMark={onMarkEmployment} marking={marking} />
      <EmailDetails person={person} emailSources={emailSources} />
      {relevance !== undefined && <RelevanceDetails relevance={relevance} jobTitle={jobTitle} />}
    </div>
  );
}
