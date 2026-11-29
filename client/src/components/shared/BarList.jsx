/**
 * Horizontal single-series bar list (magnitude by category). One hue, thin bars with rounded data ends,
 * value labels in text colour, native tooltip on hover. Rows are a readable table of values as-is.
 */
export default function BarList({ rows, max, formatLabel = (r) => r.label, ariaLabel }) {
  const top = Math.max(1, max ?? Math.max(...rows.map((r) => r.value)));
  return (
    <table className="w-full text-sm" aria-label={ariaLabel}>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="group" title={`${formatLabel(r)}: ${r.value}${r.note ? ` (${r.note})` : ''}`}>
            <th scope="row" className="w-40 py-1.5 pr-3 text-left font-normal whitespace-nowrap text-zinc-600 dark:text-zinc-400">
              {formatLabel(r)}
            </th>
            <td className="w-full py-1.5">
              <div className="h-2.5 rounded-full bg-zinc-100 dark:bg-zinc-800">
                <div
                  className="h-2.5 rounded-full bg-indigo-500 transition-[width] group-hover:bg-indigo-600 dark:bg-indigo-400 dark:group-hover:bg-indigo-300"
                  style={{ width: r.value ? `max(${(r.value / top) * 100}%, 6px)` : 0 }}
                />
              </div>
            </td>
            <td className="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums">
              <span className="font-medium">{r.value}</span>
              {r.note && <span className="ml-1.5 text-xs text-zinc-500">{r.note}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
