/** SQLite returns JSON columns as text: parse the listed fields in place. */
export function parseJsonFields(row, fields) {
  if (!row) return row;
  const out = { ...row };
  for (const f of fields) {
    if (typeof out[f] === 'string') {
      try {
        out[f] = JSON.parse(out[f]);
      } catch {
        /* leave as-is */
      }
    }
  }
  return out;
}

/** Stringify listed fields for insert/update (skips undefined so partial updates work). */
export function serializeJsonFields(data, fields) {
  const out = { ...data };
  for (const f of fields) if (out[f] !== undefined && out[f] !== null) out[f] = JSON.stringify(out[f]);
  return out;
}

export const toBool = (v) => v === 1 || v === true;
