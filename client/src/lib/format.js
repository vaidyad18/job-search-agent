export const humanize = (s) => (s ? String(s).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '');

/** SQLite CURRENT_TIMESTAMP values are UTC without a zone marker. */
export function parseDbDate(v) {
  if (!v) return null;
  const s = String(v);
  return new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(' ', 'T') + 'Z' : s);
}

export function formatDate(v, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  const d = parseDbDate(v);
  return d && !isNaN(d) ? d.toLocaleDateString(undefined, opts) : '—';
}
