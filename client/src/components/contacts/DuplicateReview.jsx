import { useState } from 'react';
import { Link } from 'react-router';
import { Copy, ExternalLink } from 'lucide-react';
import Modal from '../shared/Modal.jsx';
import { Badge, Button, ErrorState, Spinner } from '../ui/index.jsx';
import { compareDuplicates, identityDisplay } from '../../lib/peopleReview.js';
import { humanize } from '../../lib/format.js';
import { SOURCE_LABEL } from '../../lib/homeFlow.js';

const STATUS = { match: { label: 'Match', tone: 'green' }, conflict: { label: 'Conflict', tone: 'red' }, missing: { label: 'Not on both', tone: 'gray' } };

/** Show the part of a value that tells two records apart (a LinkedIn URL's profile path, not its common prefix). */
const shown = (key, v) => (v && key === 'linkedin_url' ? String(v).replace(/^https?:\/\/(www\.)?linkedin\.com/i, '').replace(/\/+$/, '') || v : v);

/** The comparison of two same-name contacts. Read-only: nothing is merged, split or deleted. */
export function DuplicateComparison({ a, b }) {
  const cmp = compareDuplicates(a, b);
  const sources = (c) => (c.sources || []).slice(0, 4);
  return (
    <div className="space-y-4 text-sm" data-testid="duplicate-comparison">
      <p className="rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-950/40 dark:text-zinc-400">
        Flagged because both are named “{a.full_name}” at this company and no identifier links them. {cmp.verdict}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[30rem] text-xs">
          <thead className="text-left text-zinc-500">
            <tr>
              <th className="py-1.5 pr-2 font-medium">Signal</th>
              <th className="py-1.5 pr-2 font-medium">
                <Link to={`/contacts/${a.id}`} className="hover:underline">
                  This contact
                </Link>
              </th>
              <th className="py-1.5 pr-2 font-medium">
                <Link to={`/contacts/${b.id}`} className="hover:underline">
                  The other contact
                </Link>
              </th>
              <th className="py-1.5 font-medium">Compared</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
            <tr>
              <td className="py-1.5 pr-2 text-zinc-500">Identity confidence</td>
              <td className="py-1.5 pr-2">{identityDisplay(a.identity).text}</td>
              <td className="py-1.5 pr-2">{identityDisplay(b.identity).text}</td>
              <td />
            </tr>
            {cmp.signals.map((s) => (
              <tr key={s.key}>
                <td className="py-1.5 pr-2 text-zinc-500">{s.label}</td>
                <td className="max-w-40 truncate py-1.5 pr-2" title={s.a || ''}>
                  {shown(s.key, s.a) || '—'}
                </td>
                <td className="max-w-40 truncate py-1.5 pr-2" title={s.b || ''}>
                  {shown(s.key, s.b) || '—'}
                </td>
                <td className="py-1.5">
                  <Badge tone={STATUS[s.status].tone}>{STATUS[s.status].label}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cmp.sharedSources.length > 0 && <p className="text-xs text-zinc-500">Both appear on: {cmp.sharedSources.join(', ')}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {[a, b].map((c, i) => (
          <div key={c.id} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <p className="text-xs font-semibold">{i === 0 ? 'This contact' : 'The other contact'}: evidence</p>
            <ul className="mt-1 space-y-1.5 text-xs text-zinc-600 dark:text-zinc-400">
              {sources(c).map((s, j) => (
                <li key={j}>
                  {SOURCE_LABEL[s.source_type] || humanize(s.source_type)}
                  {s.source_url && (
                    <a href={s.source_url} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex items-center text-indigo-600 hover:underline dark:text-indigo-400" aria-label="Open source">
                      <ExternalLink className="size-3" />
                    </a>
                  )}
                  {s.evidence_snippet && <span className="block italic">“{s.evidence_snippet}”</span>}
                </li>
              ))}
              {!c.sources?.length && <li>No sources.</li>}
            </ul>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-zinc-400">Nothing is merged or deleted automatically. If they are the same person, keep the better record and reject the other.</p>
    </div>
  );
}

/**
 * "Possible duplicate" notice with a Compare button. Both records are loaded with the contact detail API when you
 * open the comparison, so the full evidence is shown.
 */
export function PossibleDuplicates({ person, load }) {
  const [open, setOpen] = useState(null); // the duplicate being compared
  const [state, setState] = useState({ loading: false, error: null, pair: null });
  if (!person.possible_duplicates?.length) return null;
  async function compare(dup) {
    setOpen(dup);
    setState({ loading: true, error: null, pair: null });
    try {
      const [a, b] = await Promise.all([load(person.id), load(dup.contact_id)]);
      setState({ loading: false, error: null, pair: [a, b] });
    } catch (error) {
      setState({ loading: false, error, pair: null });
    }
  }
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs dark:border-amber-500/30 dark:bg-amber-500/5">
      <p className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
        <Copy className="size-3.5" aria-hidden="true" /> Possible duplicate
      </p>
      <ul className="mt-1 space-y-1">
        {person.possible_duplicates.map((d) => (
          <li key={d.contact_id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-zinc-600 dark:text-zinc-400">
              {d.full_name}
              {d.designation ? ` · ${d.designation}` : ''} — {d.reason}
            </span>
            <Button size="sm" variant="secondary" onClick={() => compare(d)}>
              Compare
            </Button>
          </li>
        ))}
      </ul>
      <Modal open={!!open} onClose={() => setOpen(null)} size="lg" title={`Compare: ${person.full_name}`} description="Same name at the same company. Review the evidence; nothing changes until you act.">
        {state.loading ? <Spinner label="Loading both records…" /> : state.error ? <ErrorState error={state.error} onRetry={() => compare(open)} /> : state.pair ? <DuplicateComparison a={state.pair[0]} b={state.pair[1]} /> : null}
      </Modal>
    </div>
  );
}
