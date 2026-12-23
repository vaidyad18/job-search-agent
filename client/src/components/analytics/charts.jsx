import { useState } from 'react';
import { bucketLabel, countTicks, funnelWidths, labelEvery } from '../../lib/analytics.js';
import { cn } from '../../lib/cn.js';

/**
 * M8.4 charts, SVG and CSS only (decision 8: no chart library). Categorical slots 1 and 2 of the validated reference
 * palette, stepped separately for light and dark. Every chart has a legend when it shows two series, a hover / focus
 * readout per column, and a table view with the same numbers, so nothing depends on colour or on hovering.
 */
export const SERIES_COLORS = {
  1: { fill: 'fill-[#257de0] dark:fill-[#338ced]', bg: 'bg-[#257de0] dark:bg-[#338ced]' },
  2: { fill: 'fill-[#f47230] dark:fill-[#e76624]', bg: 'bg-[#f47230] dark:bg-[#e76624]' },
};

const W = 640;
const H = 200;
const PAD = { top: 12, right: 8, bottom: 24, left: 32 };
const GAP = 2; // surface gap between stacked segments
const R = 4; // rounded data end

/** A column path with only the top corners rounded (square at the baseline). */
function columnPath(x, y, w, h, round) {
  if (h <= 0) return '';
  const r = round ? Math.min(R, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}${r ? `Q${x},${y} ${x + r},${y}` : ''}H${x + w - r}${r ? `Q${x + w},${y} ${x + w},${y + r}` : ''}V${y + h}Z`;
}

export function Legend({ series }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300" aria-label="Legend">
      {series.map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={cn('inline-block size-2.5 rounded-sm', SERIES_COLORS[s.slot].bg)} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Stacked columns over time on one count axis. `series` [{ key, label, slot }], `buckets` [{ key, [series.key]: n }].
 */
export function ColumnChart({ title, buckets, series, interval }) {
  const [active, setActive] = useState(null);
  const totals = buckets.map((b) => series.reduce((a, s) => a + (b[s.key] || 0), 0));
  const { top, ticks } = countTicks(Math.max(0, ...totals));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const band = buckets.length ? plotW / buckets.length : plotW;
  const barW = Math.max(2, Math.min(24, band * 0.7));
  const y = (v) => PAD.top + plotH - (v / top) * plotH;
  const every = labelEvery(buckets.length);
  const empty = totals.every((t) => t === 0);
  const a = active == null ? null : buckets[active];

  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-zinc-900 dark:text-white">{title}</span>
        <Legend series={series} />
      </figcaption>
      <div className="relative" onPointerLeave={() => setActive(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full overflow-visible" role="img" aria-label={`${title}, ${bucketLabel(buckets[0]?.key ?? '2000-01-01', interval, { long: true })} to ${bucketLabel(buckets.at(-1)?.key ?? '2000-01-01', interval, { long: true })}. The table below has every value.`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="stroke-zinc-200 dark:stroke-zinc-800" strokeWidth="1" />
              <text x={PAD.left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-zinc-500 text-[10px] tabular-nums dark:fill-zinc-400">
                {t}
              </text>
            </g>
          ))}
          {buckets.map((b, i) => {
            const x = PAD.left + i * band + (band - barW) / 2;
            let base = 0;
            const visible = series.filter((s) => (b[s.key] || 0) > 0);
            return (
              <g key={b.key}>
                {series.map((s) => {
                  const v = b[s.key] || 0;
                  if (!v) return null;
                  const isTop = s === visible.at(-1);
                  const y0 = y(base + v);
                  const h = y(base) - y0 - (base > 0 ? GAP : 0);
                  base += v;
                  return <path key={s.key} d={columnPath(x, y0, barW, h, isTop)} className={cn(SERIES_COLORS[s.slot].fill, active != null && active !== i && 'opacity-40')} />;
                })}
                {i % every === 0 && (
                  <text x={x + barW / 2} y={H - 6} textAnchor="middle" className="fill-zinc-500 text-[10px] dark:fill-zinc-400">
                    {bucketLabel(b.key, interval)}
                  </text>
                )}
                {/* hit target: the whole band, larger than the mark */}
                <rect
                  x={PAD.left + i * band}
                  y={PAD.top}
                  width={band}
                  height={plotH}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${bucketLabel(b.key, interval, { long: true })}: ${series.map((s) => `${b[s.key] || 0} ${s.label.toLowerCase()}`).join(', ')}`}
                  onPointerEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className="cursor-default outline-none"
                />
              </g>
            );
          })}
          <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="stroke-zinc-300 dark:stroke-zinc-700" strokeWidth="1" />
        </svg>
        {empty && <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-zinc-500 dark:text-zinc-400">Nothing in this period</p>}
        {a && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 min-w-36 -translate-x-1/2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
            style={{ left: `${Math.min(85, Math.max(15, ((PAD.left + (active + 0.5) * band) / W) * 100))}%` }}
          >
            <div className="mb-1 text-zinc-500 dark:text-zinc-400">{bucketLabel(a.key, interval, { long: true })}</div>
            {series.map((s) => (
              <div key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={cn('inline-block h-0.5 w-3 rounded', SERIES_COLORS[s.slot].bg)} />
                <span className="font-semibold tabular-nums text-zinc-900 dark:text-white">{a[s.key] || 0}</span>
                <span className="text-zinc-600 dark:text-zinc-300">{s.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <TableView buckets={buckets} series={series} interval={interval} title={title} />
    </figure>
  );
}

export function TableView({ buckets, series, interval, title }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200">Show as table</summary>
      <div className="mt-2 max-h-64 overflow-auto rounded-md border border-zinc-200 dark:border-zinc-800">
        <table className="w-full text-left">
          <caption className="sr-only">{title}</caption>
          <thead className="sticky top-0 bg-zinc-50 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
            <tr>
              <th scope="col" className="px-3 py-1.5 font-medium">
                {interval === 'week' ? 'Week (from Monday)' : interval === 'month' ? 'Month' : 'Day'}
              </th>
              {series.map((s) => (
                <th key={s.key} scope="col" className="px-3 py-1.5 text-right font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {buckets.map((b) => (
              <tr key={b.key}>
                <th scope="row" className="px-3 py-1 font-normal text-zinc-600 dark:text-zinc-300">
                  {bucketLabel(b.key, interval, { long: true })}
                </th>
                {series.map((s) => (
                  <td key={s.key} className="px-3 py-1 text-right tabular-nums">
                    {b[s.key] || 0}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** Horizontal bars, one series, value at the tip; widths relative to the first stage. */
export function FunnelBars({ stages, note }) {
  const widths = funnelWidths(stages);
  return (
    <div className="space-y-2.5">
      <ol className="space-y-2.5" aria-label="Campaign funnel">
        {stages.map((s, i) => (
          <li key={s.key} className="grid grid-cols-[minmax(7rem,11rem)_1fr] items-center gap-3 text-xs">
            <span className="text-zinc-600 dark:text-zinc-300">{s.label}</span>
            <span className="flex items-center gap-2">
              <span className="h-4 flex-1">
                <span className={cn('block h-full rounded-r-[4px]', SERIES_COLORS[1].bg, widths[i] === 0 && 'hidden')} style={{ width: `${Math.max(widths[i] * 100, 0.5)}%` }} />
              </span>
              <span className="w-10 shrink-0 text-right font-semibold tabular-nums text-zinc-900 dark:text-white">{s.count}</span>
            </span>
          </li>
        ))}
      </ol>
      {note && <p className="text-xs text-zinc-500 dark:text-zinc-400">{note}</p>}
    </div>
  );
}

export function StatTile({ label, value, hint, className }) {
  return (
    <div className={cn('rounded-xl border border-zinc-200 p-3 dark:border-zinc-800', className)}>
      <div className="text-[11px] leading-tight text-zinc-500 dark:text-zinc-400">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-white">{value}</div>
      {hint && <div className="mt-0.5 text-[11px] leading-tight text-zinc-500 dark:text-zinc-400">{hint}</div>}
    </div>
  );
}
