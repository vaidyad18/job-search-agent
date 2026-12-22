import { AlertTriangle, CheckCircle2, HelpCircle } from 'lucide-react';
import { Badge } from '../ui/index.jsx';
import { LIMITED_HINT, componentRows, coverageChip, coverageText, matchSummary, qualityInfo, rankingText } from '../../lib/jobMatch.js';

/**
 * Score pill ("82 · Strong match") plus, always, how much of the posting it is based on ("95% stated", or
 * "Limited info · 35% stated" in amber), so a sparse posting's score is never read as confidently as a detailed one's.
 */
export function MatchBadge({ match }) {
  const s = matchSummary(match);
  if (!s) return null;
  const chip = coverageChip(match);
  return (
    <>
      <Badge tone={s.tone} className="gap-1 tabular-nums">
        <span data-testid="match-score">{s.score}</span>
        <span aria-hidden="true">·</span>
        <span>{s.label}</span>
      </Badge>
      {chip && (
        <span title={chip.title} data-testid="match-coverage">
          <Badge tone={chip.tone} className="tabular-nums">
            {chip.text}
          </Badge>
        </span>
      )}
    </>
  );
}

/** "Most relevant" sorting only: the recency adjustment, shown apart from the score itself. */
export function RankingNote({ ranking }) {
  const t = rankingText(ranking);
  if (!t) return null;
  return (
    <p className="mt-1 text-xs text-zinc-500 tabular-nums" data-testid="ranking" title="Most relevant: the match score minus up to 10 points as a job ages (1 point per 3 days). The match score itself does not change.">
      {t}
    </p>
  );
}

/** Compact explanation for a job card: matching skills, up to two key reasons and the first potential mismatch. */
export function MatchSummary({ match }) {
  const s = matchSummary(match);
  if (!s || (!s.skills.length && !s.reasons.length && !s.concern)) return null;
  return (
    <div className="mt-2 space-y-1 text-xs" data-testid="match-summary">
      {s.skills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-zinc-500">Matching skills:</span>
          {s.skills.map((k) => (
            <Badge key={k} tone="indigo">
              {k}
            </Badge>
          ))}
          {s.moreSkills > 0 && <span className="text-zinc-500">+{s.moreSkills} more</span>}
        </div>
      )}
      {s.reasons.length > 0 && (
        <p className="flex items-start gap-1 text-zinc-600 dark:text-zinc-400">
          <CheckCircle2 className="mt-px size-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
          <span>{s.reasons.join(' · ')}</span>
        </p>
      )}
      {s.concern && (
        <p className="flex items-start gap-1 text-amber-700 dark:text-amber-400" data-testid="match-concern">
          <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {s.concern}
            {s.moreConcerns > 0 ? ` (+${s.moreConcerns} more)` : ''}
          </span>
        </p>
      )}
    </div>
  );
}

function List({ title, items, icon: Icon, className }) {
  if (!items?.length) return null;
  return (
    <div>
      <h4 className="text-xs font-medium text-zinc-500">{title}</h4>
      <ul className="mt-1 space-y-0.5 text-sm">
        {items.map((r) => (
          <li key={r} className="flex items-start gap-1.5">
            <Icon className={`mt-0.5 size-3.5 shrink-0 ${className}`} aria-hidden="true" />
            <span>{r}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Full explanation for the details panel: the score, how each part contributed, what matched, what the posting
 * does not state, and what does not fit. Everything comes from the server's deterministic scorer.
 */
export function MatchExplanation({ match }) {
  if (!match) return null;
  if (match.score == null) {
    return (
      <section className="rounded-lg border border-zinc-200 p-3 text-sm text-zinc-500 dark:border-zinc-800" data-testid="match-explanation">
        No relevance score: set target roles, skills or other discovery preferences to see how well jobs fit.
      </section>
    );
  }
  const q = qualityInfo(match.quality);
  const rows = componentRows(match);
  return (
    <section className="space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800" data-testid="match-explanation" aria-label="Match explanation">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">How well it fits</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <MatchBadge match={match} />
        </div>
      </div>
      {coverageText(match.coverage) && (
        <p className={q?.limited ? 'rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300' : 'text-xs text-zinc-500'} data-testid="coverage-note">
          {coverageText(match.coverage)}.{q?.limited ? ` ${LIMITED_HINT}` : ''} Details a posting leaves out get half credit rather than zero
          {match.score >= 80 && !match.quality?.startsWith('strong') ? ', and a match is only called strong when at least 75% is stated' : ''}.
        </p>
      )}
      {rows.length > 0 && (
        <table className="w-full text-sm">
          <caption className="sr-only">Score breakdown</caption>
          <thead>
            <tr className="text-left text-xs text-zinc-500">
              <th className="py-1 font-medium">Part</th>
              <th className="py-1 font-medium">Result</th>
              <th className="py-1 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-t border-zinc-100 align-top dark:border-zinc-800">
                <td className="py-1.5 pr-2 whitespace-nowrap">{r.label}</td>
                <td className="py-1.5 pr-2">
                  <Badge tone={r.status.tone} className="whitespace-nowrap">
                    {r.status.label}
                  </Badge>
                  {r.detail && <div className="mt-0.5 text-xs text-zinc-500">{r.detail}</div>}
                </td>
                <td className="py-1.5 text-right whitespace-nowrap tabular-nums">
                  {r.points}/{r.max}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {match.avoided_skills?.length > 0 && <p className="text-xs text-zinc-500">Mentioning a skill you want to avoid takes 10 points off (at most 20).</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <List title="Why it matched" items={match.reasons} icon={CheckCircle2} className="text-emerald-500" />
        <List title="Potential mismatches" items={match.mismatches} icon={AlertTriangle} className="text-amber-500" />
        <List title="Not stated in the posting" items={match.gaps} icon={HelpCircle} className="text-zinc-400" />
        {match.missing_skills?.length > 0 && (
          <div>
            <h4 className="text-xs font-medium text-zinc-500">Your skills it does not mention</h4>
            <div className="mt-1 flex flex-wrap gap-1">
              {match.missing_skills.map((k) => (
                <Badge key={k} tone="gray">
                  {k}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
