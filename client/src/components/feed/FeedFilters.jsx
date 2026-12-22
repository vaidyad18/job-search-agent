import { Search, X } from 'lucide-react';
import { Button } from '../ui/index.jsx';
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from '../../lib/constants.js';
import { EMPTY_FILTERS, MIN_SCORE_OPTIONS, SINCE_OPTIONS, SORT_OPTIONS, hasActiveFilters } from '../../lib/jobFeed.js';

/** Search, filters and sort for the Job Feed. Controlled: `filters` in, `onChange(next)` out. */
export default function FeedFilters({ filters, onChange }) {
  const set = (k) => (e) => onChange({ ...filters, [k]: e.target.value });
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute top-3 left-3 size-4 text-zinc-400" />
          <input className="input pl-9" placeholder="Search title, company or keywords…" value={filters.search} onChange={set('search')} aria-label="Search jobs" maxLength={200} />
        </div>
        <input className="input lg:w-48" placeholder="Location" value={filters.location} onChange={set('location')} aria-label="Filter by location" maxLength={200} />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <select className="input" value={filters.workplace_type} onChange={set('workplace_type')} aria-label="Filter by work mode">
          <option value="">Any work mode</option>
          {WORKPLACE_TYPES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select className="input" value={filters.employment_type} onChange={set('employment_type')} aria-label="Filter by employment type">
          <option value="">Any employment type</option>
          {EMPLOYMENT_TYPES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select className="input" value={filters.since_days} onChange={set('since_days')} aria-label="Filter by date discovered">
          {SINCE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.value ? `Discovered: ${o.label.toLowerCase()}` : 'Discovered: any time'}
            </option>
          ))}
        </select>
        <select className="input" value={filters.min_score ?? ''} onChange={set('min_score')} aria-label="Filter by match score">
          {MIN_SCORE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select className="input" value={filters.sort} onChange={set('sort')} aria-label="Sort jobs" title="Most relevant: match score, with newer jobs nudged up. Jobs without a score come last.">
          {SORT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {hasActiveFilters(filters) && (
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="ghost" icon={X} onClick={() => onChange({ ...EMPTY_FILTERS, sort: filters.sort })}>
            Clear filters
          </Button>
        </div>
      )}
    </div>
  );
}
